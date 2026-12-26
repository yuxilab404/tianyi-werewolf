"""用正式 Node 预测器验证留出对局。只输出整批统计和摘要。"""

import argparse
import json
from pathlib import Path
import subprocess
import sys

from behavior_inputs import check_order, load_games


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--board-size", type=int, choices=(8, 12), default=12)
    parser.add_argument("--pretrain", type=Path, help="用过的八人预训练集")
    parser.add_argument("--earlier", type=Path, nargs="+", required=True, help="按时间依次列出使用过的同板集合")
    parser.add_argument("--games", type=Path, required=True)
    parser.add_argument("--model", type=Path, required=True)
    args = parser.parse_args()
    before = []
    files = ([(args.pretrain, 8)] if args.pretrain else []) + [(p, args.board_size) for p in args.earlier]
    for path, size in files:
        rows = load_games(path, require_truth=False, table_size=size)
        if before:
            check_order(before, rows)
        before.extend(rows)
    games = load_games(args.games, require_truth=False, table_size=args.board_size)
    check_order(before, games)
    script = Path(__file__).with_suffix(".mjs")
    report = subprocess.check_output(["node", str(script), str(args.model)],
                                     input=json.dumps(games, ensure_ascii=False, allow_nan=False).encode())
    print(report.decode().strip())


if __name__ == "__main__":
    try:
        main()
    except ValueError as exc:
        sys.exit(str(exc))
    except (OSError, subprocess.SubprocessError):
        sys.exit("请核对输入文件与 Node 环境")
