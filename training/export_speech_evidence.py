"""离线导出单段发言评分器，用训练时冻结的验证集重新校准量化模型。"""

import argparse
from hashlib import sha256
import json
import math
from pathlib import Path
import re
from tempfile import TemporaryDirectory

import numpy as np
import torch
from torch import nn

from behavior_inputs import require
from team_data import read_games
from team_loss import Game
from train_speech_evidence import Head, MAXLEN, SCALES, check_vocab, sample_digest


class ExportHead(nn.Module):
    def __init__(self, head):
        super().__init__()
        self.head = head

    def forward(self, input_ids, attention_mask):
        # 直接给 eager 注意力传递加性掩码，避免把追踪样本的长度固化进图。
        additive = (1. - attention_mask.float())[:, None, None, :] * -10000.
        return self.head(input_ids, additive)


def load_graph(path):
    import onnx
    import onnxruntime as ort
    onnx.checker.check_model(str(path))
    options = ort.SessionOptions()
    options.intra_op_num_threads = options.inter_op_num_threads = 1
    options.enable_cpu_mem_arena = False
    session = ort.InferenceSession(str(path), options, providers=["CPUExecutionProvider"])

    def score(ids, mask):
        values, = session.run(["logit"], {"input_ids": ids.numpy(), "attention_mask": mask.numpy()})
        require(values.shape == (len(ids),) and np.isfinite(values).all(), "图输出无效")
        return torch.from_numpy(values)
    return score


@torch.inference_mode()
def quantize(head, output, examples):
    from onnxruntime.quantization import QuantType, quantize_dynamic
    net = ExportHead(head.float().eval()).eval()
    first = examples[0][1][0]
    ids = torch.tensor([first])
    mask = torch.ones_like(ids)
    pairs = [(ids, mask), (ids[:, :2], mask[:, :2])]
    full = torch.zeros(2, MAXLEN, dtype=torch.long)
    full[0, :len(first)] = ids
    full[1] = first[0]
    visible = torch.ones_like(full)
    visible[0, len(first):] = 0
    pairs.append((full, visible))
    reference = [head(x, m) for x, m in pairs]
    for (x, m), expected in zip(pairs, reference, strict=True):
        torch.testing.assert_close(net(x, m), expected, atol=1e-5, rtol=1e-5)
    with TemporaryDirectory(dir=output.parent) as directory:
        source = Path(directory) / "float.onnx"
        dynamic = {0: "batch", 1: "sequence"}
        torch.onnx.export(net, (ids, mask), str(source), opset_version=17, dynamo=False,
                          input_names=["input_ids", "attention_mask"], output_names=["logit"],
                          dynamic_axes={"input_ids": dynamic, "attention_mask": dynamic, "logit": {0: "batch"}})
        fp = load_graph(source)
        for (x, m), expected in zip(pairs, reference, strict=True):
            torch.testing.assert_close(fp(x, m), expected, atol=1e-4, rtol=1e-4)
        del fp
        quantize_dynamic(str(source), str(output), weight_type=QuantType.QInt8, per_channel=True, reduce_range=True)
    require(output.stat().st_size <= 160 * 1024 * 1024, "图超出本地推理器上限")
    score = load_graph(output)
    error = max((score(x, m) - y).abs().max().item() for (x, m), y in zip(pairs, reference, strict=True))
    return score, error


@torch.inference_mode()
def calibrate(examples, score, method, prior):
    require(method in ("team", "bce", "pair") and 0 <= prior <= 1, "训练目标或采样比例无效")
    offsets = [0.]
    if method == "bce" and 0 < prior < 1:
        offsets.append(-math.log(prior / (1 - prior)))
    scales = torch.tensor(SCALES)
    totals = {}
    ranges = {}
    for row in examples:
        game = Game(row, "cpu")
        # 动态量化受同批极值影响。与插件一致，每次只输入一段无补齐的发言。
        logits = []
        for words in game.words:
            ids = torch.tensor([words])
            logits.append(score(ids, torch.ones_like(ids)))
        z = torch.cat(logits)
        # 适配器逐段检查校准后的分数。记录量化分数极值，先排除插件无法接受的配置。
        lo, hi = z.amin().item(), z.amax().item()
        old_lo, old_hi = ranges.get(game.size, (lo, hi))
        ranges[game.size] = min(lo, old_lo), max(hi, old_hi)
        metrics = torch.stack([game.measure(z + b, scales) for b in offsets], 1).double()
        totals.setdefault(game.size, torch.zeros_like(metrics)).add_(metrics)
    result = {}
    for size, tensor in totals.items():
        candidates = []
        for a, group in zip(SCALES, tensor.tolist(), strict=True):
            for b, (brier, nll, low, high, count) in zip(offsets, group, strict=True):
                require(count > 0 and math.isfinite(brier + nll), "量化验证分数无效")
                if any(abs(a * x + a * b) > 32 for x in ranges[size]):
                    continue
                candidates.append(dict(a=a, b=a * b, prior=.5, brier=brier / count, nll=nll / count,
                                       low=int(low), high=int(high), count=int(count)))
        # 游戏内指标先按 float32 计算，再按局累加。舍入范围内的改善优先停用。
        best = min(candidates, key=lambda row: row["brier"])
        if candidates[0]["brier"] - best["brier"] <= np.finfo(np.float32).eps:
            best = candidates[0]
        result[size] = dict(base=candidates[0], best=best)
    return result


def write_package(directory, version, model, vocab, results):
    folder = directory / version
    folder.mkdir(mode=0o700)
    model.rename(folder / "model.onnx")
    (folder / "vocab.txt").write_bytes(vocab)
    files = {name: {"sha256": sha256((folder / name).read_bytes()).hexdigest()}
             for name in ("model.onnx", "vocab.txt")}
    for size, result in results.items():
        best = result["best"]
        if best["a"] == 0:
            continue
        manifest = dict(version=version, files=files, maxlen=MAXLEN, seats=[size],
                        calib={k: best[k] for k in ("a", "b", "prior")})
        data = (json.dumps(manifest, indent=2, allow_nan=False) + "\n").encode()
        (directory / f"evidence-{size}.json").write_bytes(data)
        result["sha256"] = sha256(data).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--encoder", required=True, type=Path)
    parser.add_argument("--checkpoint", required=True, type=Path)
    parser.add_argument("--validation", required=True, type=Path, nargs="+")
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--version", required=True)
    args = parser.parse_args()
    require(re.fullmatch("[a-z][a-z0-9-]{0,63}", args.version) and not args.output.exists(),
            "版本无效或输出目录已存在")
    checkpoint = torch.load(args.checkpoint, map_location="cpu", weights_only=True)
    examples = [g["example"] for path in args.validation for g in read_games(path)]
    require(sample_digest(examples) == checkpoint["validation"] and
            sha256((args.encoder / "config.json").read_bytes()).hexdigest() == checkpoint["config"],
            "验证集或底座配置与训练时不一致")
    head = Head(args.encoder, attention="eager")
    vocab = check_vocab(args.encoder, head.enc.config, examples)
    require(sha256(vocab).hexdigest() == checkpoint["vocab"], "词表与训练时不一致")
    head.load_state_dict(checkpoint.pop("state"), strict=True)
    with TemporaryDirectory(dir=args.output.parent) as directory:
        folder = Path(directory)
        model = folder / "quantized.onnx"
        score, error = quantize(head, model, examples)
        results = calibrate(examples, score, checkpoint["method"], checkpoint["prior"])
        write_package(folder, args.version, model, vocab, results)
        report = dict(method=checkpoint["method"], epoch=checkpoint["epoch"], verificationMaxError=error,
                      validation=results)
        data = json.dumps(report, indent=2, allow_nan=False)
        (folder / "validation.json").write_text(data + "\n", encoding="utf-8")
        folder.rename(args.output)
        print(data)


if __name__ == "__main__":
    main()
