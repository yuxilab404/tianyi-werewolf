"""离线影子对照。先换输入，另以同种子重训，保持首投名单标签和评分一致。"""

import argparse
from dataclasses import replace
from hashlib import sha256
import json
from pathlib import Path
import subprocess

import torch

from behavior_inputs import check_order, load_games, require
import leader_sets as leaders


def project_days(windows):
    texts = [[s["text"] for s in w["speeches"]] for w in windows]
    source = json.dumps(dict(size=leaders.SIZE, texts=texts), ensure_ascii=False).encode()
    script = Path(__file__).with_name("project_numerals.mjs")
    result = subprocess.check_output(["node", str(script)], input=source)
    rows = json.loads(result)
    return [dict(w, speeches=[dict(s, text=t) for s, t in zip(w["speeches"], row, strict=True)])
            for w, row in zip(windows, rows, strict=True)]


def project(data):
    public = project_days(data.public)
    inputs, elapsed = leaders.encode(public)
    return replace(data, inputs=inputs, public=public, encode_ms=elapsed)


def changes(original, shadow):
    (x, t, live), (u, v, keep) = original.inputs, shadow.inputs
    require(torch.equal(live, keep), "投影改变在场名单")
    changed = (x != u).flatten(1).any(1) | (t != v).flatten(1).any(1)
    return dict(games=original.games, windows=len(original.labels), changedWindows=int(changed.sum()),
                changedCounts=int((x[..., 6] != u[..., 6]).sum()),
                changedContexts=int((t != v).flatten(3).any(3).sum()),
                changedRelations=int((x[..., 10:] != u[..., 10:]).any(-1).sum()))


def infer(models, data):
    return dict(original=leaders.predictions(models["original"], data["original"])[0],
                frozen=leaders.predictions(models["original"], data["shadow"])[0],
                refit=leaders.predictions(models["shadow"], data["shadow"])[0])


def simulate(data, strength):
    return dict(original=leaders.project_many(data["original"], strength)[0],
                frozen=leaders.project_many(data["shadow"], strength)[0])


def score(dev_p, test_p, dev, held):
    threshold = {k: leaders.select_threshold(p[:, leaders.TIES].sum(1), leaders.TIES[dev.labels])
                 for k, p in dev_p.items()}
    return dict(validation=leaders.compare(dev_p, threshold, dev, reference="original"),
                held=leaders.compare(test_p, threshold, held, reference="original"))


def compare(groups, device="cpu", reference=None, seeds=range(441, 446), epochs=14):
    require(len(groups) == 3 and epochs >= 1 and 1 <= len(seeds) <= 8 and len(set(seeds)) == len(seeds),
            "组数、种子或训练轮次不符")
    for i, group in enumerate(groups):
        for earlier in groups[:i]:
            check_order(earlier, group)
    base, dev = (leaders.sample(group) for group in groups[:2])
    require((base.answers >= 0).any() and (dev.answers >= 0).any(), "逐席对照需要有目标票")
    training = dict(original=base, shadow=project(base))
    validation = dict(original=dev, shadow=project(dev))
    report = dict(device=device, seeds=list(seeds), epochs=epochs,
                  train=changes(base, training["shadow"]), validation=changes(dev, validation["shadow"]))
    trained = {}
    for method in ("direct", "matched"):
        trained[method] = {
            k: leaders.learn(training[k].training(device), validation[k].training(device),
                             method == "direct", seeds, epochs)
            for k in training
        }

    if reference is not None:
        dev_tables = {k: leaders.encode(v.public, reference)[0] for k, v in validation.items()}
        report["strength"] = leaders.choose_strength(dev_tables["original"], dev.labels)

    held = leaders.sample(groups[2])
    test = dict(original=held, shadow=project(held))
    report["held"] = changes(held, test["shadow"])
    for method, models in trained.items():
        report[method] = dict(fitted={k: stats for k, (_, stats) in models.items()},
                              **score(infer(models, validation), infer(models, test), dev, held))

    if reference is not None:
        test_tables = {k: leaders.encode(v.public, reference)[0] for k, v in test.items()}
        for name, strength in (("independent", 0.), ("shared", report["strength"])):
            report[name] = score(simulate(dev_tables, strength), simulate(test_tables, strength), dev, held)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ("train", "validation", "test"):
        parser.add_argument("--" + key, required=True, type=Path)
    parser.add_argument("--device", choices=["cpu", "mps", "cuda"], default="cpu")
    parser.add_argument("--model", type=Path, help="可选，配套逐席模型")
    parser.add_argument("--sha256", help="与逐席模型同时提供")
    args = parser.parse_args()
    require(bool(args.model) == bool(args.sha256), "逐席模型及摘要须成对传入")
    model = None
    if args.model:
        raw = args.model.read_bytes()
        require(sha256(raw).hexdigest() == args.sha256, "逐席模型摘要不符")
        model = json.loads(raw)
        require(model.get("boardSize") == leaders.SIZE, "需要八人逐席模型")
    torch.set_num_threads(1)
    groups = [load_games(path, table_size=leaders.SIZE, require_truth=False)
              for path in (args.train, args.validation, args.test)]
    report = compare(groups, args.device, model)
    print(json.dumps(dict(report, modelSha256=args.sha256), allow_nan=False))


if __name__ == "__main__":
    main()
