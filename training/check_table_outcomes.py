#!/usr/bin/env python3
"""独立穷举合成普通票型，核对 tableOutcomes 的概率结果。"""

import argparse
import json
import math
from pathlib import Path
import subprocess
import sys
import time

import torch


def load_cases(args):
    if args.cases:
        if args.full:
            raise ValueError("--cases 与 --full 不能同时使用")
        with Path(args.cases).open(encoding="utf-8") as stream:
            payload = json.load(stream)
    else:
        root = Path(__file__).resolve().parents[1]
        command = ["node", "evaluation/table-outcomes-probe.mjs"]
        if args.full:
            command.append("--full")
        result = subprocess.run(command, cwd=root, check=True, capture_output=True, text=True)
        payload = json.loads(result.stdout)
    cases = payload["cases"] if isinstance(payload, dict) else payload
    if not isinstance(cases, list) or not cases:
        raise ValueError("cases 必须是非空数组")
    return cases


@torch.no_grad()
def run_case(case, device):
    badge = int(case["badge"])
    rows = case["rows"]
    reference = case["reference"]
    voters = len(rows) + 1
    ordered_rows = [rows[str(seat)] if str(seat) in rows else rows[seat]
                    for seat in range(2, voters + 1)]
    matrix = torch.tensor(ordered_rows, dtype=torch.float64, device=device)
    support = matrix > 0
    widths = support.sum(1)
    width = int(widths.min().item())
    if not bool((widths == width).all().item()):
        raise ValueError("每位模拟投票人的非零选项数必须相同")
    if not bool(torch.isfinite(matrix).all().item()) or bool((matrix < 0).any().item()):
        raise ValueError("投票概率必须是有限非负数")
    if not bool(torch.allclose(matrix.sum(1), torch.ones(voters - 1, dtype=matrix.dtype, device=device),
                               atol=1e-10, rtol=0)):
        raise ValueError("每位模拟投票人的概率和必须为 1")

    choices = support.nonzero()[:, 1].reshape(voters - 1, width)
    probabilities = matrix[support].reshape(voters - 1, width)
    units = torch.tensor([3 if seat == badge else 2 for seat in range(2, voters + 1)],
                         device=device, dtype=torch.int32)
    own = torch.eye(voters + 1, device=device, dtype=torch.int32).roll(1, 0)[:, :voters]
    own *= 3 if badge == 1 else 2
    powers = torch.tensor([width ** i for i in range(voters - 1)], device=device, dtype=torch.long)
    actors = torch.arange(voters - 1, device=device)
    pattern_count = width ** (voters - 1)
    if "patterns" in case and int(case["patterns"]) != pattern_count:
        raise ValueError("patterns 与概率支持数不一致")

    total = torch.zeros(voters + 1, voters + 1, device=device, dtype=torch.float64)
    begin = time.monotonic()
    block = 2 ** 18
    for start in range(0, pattern_count, block):
        labels = torch.arange(start, min(start + block, pattern_count), device=device)
        votes = labels[:, None] // powers % width
        seats = choices[actors, votes]
        mass = probabilities[actors, votes].prod(1)
        scores = torch.zeros(len(mass), voters + 1, device=device, dtype=torch.int32)
        scores.scatter_add_(1, seats, units.expand(len(mass), -1))
        final = scores[:, None, :voters] + own
        best, leader = final.max(-1)
        unique = (final == best[:, :, None]).sum(-1) == 1
        outcome = torch.where(unique & (best > 0), leader + 1, 0)
        total.scatter_add_(1, outcome.T, mass.expand(voters + 1, -1))

    expected = torch.tensor(reference, device=device, dtype=torch.float64)
    if expected.shape != total.shape:
        raise ValueError(f"reference 形状错误：{tuple(expected.shape)} != {tuple(total.shape)}")
    error = (total - expected).abs().max().item()
    elapsed = round(time.monotonic() - begin, 2)
    print(f"voters {voters} badge {badge} patterns {pattern_count} max_error {error:.3g} sec {elapsed}",
          flush=True)
    if not math.isfinite(error) or error >= 2e-8:
        raise AssertionError(f"最大误差超限：{error}")
    return pattern_count


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--device", choices=("cpu", "cuda"), default="cpu")
    parser.add_argument("--full", action="store_true", help="运行六组完整合成 case，共 251284151 种票型")
    parser.add_argument("--cases", help="从 JSON 文件读取合成 case，跳过 Node 子进程")
    args = parser.parse_args()
    if args.device == "cuda" and not torch.cuda.is_available():
        parser.error("请求了 CUDA，但当前 PyTorch 没有可用 CUDA 设备")
    device = torch.device(args.device)
    cases = load_cases(args)
    print(f"torch {torch.__version__} device {device}", flush=True)
    total = sum(run_case(case, device) for case in cases)
    print(f"PASS {total}", flush=True)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, json.JSONDecodeError, subprocess.CalledProcessError) as error:
        print(f"ERROR {error}", file=sys.stderr)
        raise SystemExit(2) from error
