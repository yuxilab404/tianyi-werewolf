"""按整局和时间核对样本，统计票向预测和反事实首投计票结果。"""
import argparse
import json
from pathlib import Path
import subprocess
import sys

from behavior_inputs import check_order, load_games


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--earlier", type=Path, nargs="+", required=True,
                        help="按时间依次列出先前使用的训练、校准及验证集")
    parser.add_argument("--games", type=Path, required=True)
    parser.add_argument("--encoder", type=Path, required=True)
    parser.add_argument("--forecast", type=Path, required=True)
    parser.add_argument("--abstain", choices=["allow", "forbid"], required=True)
    args = parser.parse_args()
    before = []
    for path in args.earlier:
        rows = load_games(path, require_truth=False)
        if before:
            check_order(before, rows)
        before.extend(rows)
    games = load_games(args.games, require_truth=False)
    check_order(before, games)
    script = Path(__file__).with_suffix(".mjs")
    run = subprocess.run(["node", str(script), str(args.encoder), str(args.forecast), args.abstain],
                         input=json.dumps(games, allow_nan=False).encode(), stdout=subprocess.PIPE, check=True)
    print(run.stdout.decode("utf-8").strip())


if __name__ == "__main__":
    try:
        main()
    except ValueError as exc:
        sys.exit(str(exc))
    except (OSError, subprocess.SubprocessError):
        sys.exit("评测失败，请核对输入文件与 Node 环境")
