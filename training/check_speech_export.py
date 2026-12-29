"""临时创建极小的随机 BERT，离线检查三种训练、量化、清单和插件实际推理。"""

from hashlib import sha256
import json
import math
import os
from pathlib import Path
from shutil import copyfile
import subprocess
import sys
from tempfile import TemporaryDirectory

import torch

from behavior_inputs import require
from export_speech_evidence import calibrate, load_graph, write_package
from test_team_data import sample

ROOT = Path(__file__).resolve().parent.parent


def command(script, *args, fail=False):
    result = subprocess.run([sys.executable, "-B", ROOT / "training" / script, *args],
                            capture_output=True, text=True)
    if fail:
        require(result.returncode and "验证集或底座配置" in result.stderr, "未拒绝验证集替换")
    elif result.returncode:
        raise RuntimeError(result.stderr)


def verify_node(folder, version, best, digest):
    graph = load_graph(folder / version / "model.onnx")
    values = []
    for row in ([1, 7, 2], [1, 8, 2], [1, 7, 8, 2]):
        ids = torch.tensor([row])
        values.append(graph(ids, torch.ones_like(ids)).item() * best["a"] + best["b"])
    js = """
      import { loadEvidence } from './adapters/dsh/speech-evidence.mjs';
      const api = loadEvidence(process.env, 8);
      console.log(JSON.stringify(api.scoreSpeeches(['甲', '乙', '甲乙'])));
    """
    env = dict(os.environ, TIANYI_EVIDENCE_DIR=str(folder), TIANYI_EIGHT_EVIDENCE_SHA256=digest,
               TIANYI_EIGHT_EVIDENCE_FILE=str(folder / "evidence-8.json"))
    output = subprocess.check_output(["node", "--input-type=module", "-e", js], cwd=ROOT, env=env, text=True)
    require(all(math.isclose(a, b, abs_tol=1e-5) for a, b in zip(values, json.loads(output), strict=True)),
            "Python 与 Node 量化分数不同")


def check(directory):
    os.environ.update(HF_HUB_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1")
    from transformers import BertConfig, BertModel
    torch.manual_seed(42)
    encoder = directory / "base"
    config = BertConfig(hidden_size=24, intermediate_size=32, num_attention_heads=3, num_hidden_layers=1,
                        vocab_size=10)
    BertModel(config).save_pretrained(encoder)
    (encoder / "vocab.txt").write_text("[PAD]\n[CLS]\n[SEP]\n[UNK]\n[MASK]\n天\n弈\n甲\n乙\n席\n", encoding="utf-8")
    train, valid = directory / "train.json", directory / "valid.json"
    train.write_text(json.dumps([sample()]))
    newer = sample("second", 2, 9)
    valid.write_text(json.dumps([newer]))
    flat = calibrate([newer["example"]], lambda x, m: torch.zeros(1), "team", .5)
    require(flat[8]["best"]["a"] == 0, "无效的证据应停用")
    for tiny in (1e-7, 256.):
        def score(ids, _):
            return torch.tensor([tiny if ids[0, 1] == 7 else 0.])
        result = calibrate([newer["example"]], score, "pair", .5)
        require(result[8]["best"]["a"] == 0, "舍入误差和超出运行范围的证据均应停用")
    checked = 0
    for method in ("team", "bce", "pair"):
        model = directory / f"{method}.pt"
        output = directory / method
        command("train_speech_evidence.py", "--encoder", encoder, "--train", train, "--validation", valid,
                "--output", model, "--method", method, "--epochs", "2", "--select", "8")
        args = ("export_speech_evidence.py", "--encoder", encoder, "--checkpoint", model,
                "--version", "tiny", "--output", output, "--validation")
        command(*args, train, fail=True)
        command(*args, valid)
        report = json.loads((output / "validation.json").read_text())
        result = report["validation"]["8"]
        manifest = output / "evidence-8.json"
        if result["best"]["a"] == 0:
            require(not manifest.exists(), "停用的板型不应生成清单")
        else:
            require(sha256(manifest.read_bytes()).hexdigest() == result["sha256"], "清单校验不一致")
        # 随机权重可能没有增益。独立的合成清单固定非零截距，强制经过插件读入和校准。
        fixture = output / "fixture"
        fixture.mkdir()
        graph = fixture / "graph.onnx"
        copyfile(output / "tiny" / "model.onnx", graph)
        control = dict(best=dict(a=.7, b=-.13, prior=.5))
        write_package(fixture, "tiny", graph, (encoder / "vocab.txt").read_bytes(), {8: control})
        if os.environ.get("TIANYI_ONNX_ROOT"):
            verify_node(fixture, "tiny", control["best"], control["sha256"])
            checked += 1
    print(f"三种训练与导出检查通过，Node 合成清单对照 {checked} 次")


if __name__ == "__main__":
    with TemporaryDirectory() as tmp:
        check(Path(tmp))
