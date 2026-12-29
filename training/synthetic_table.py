"""生成虚构的普通放逐窗口。先依次发言，再根据公开回应和各自打算出票。"""

import argparse
from collections import Counter
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
from random import Random


def window(rng, size=12):
    # 每个样本只截取一个仍在继续的投票窗口，不把独立生成的几天拼成同一局。
    n = rng.randint(3, size)
    seats = rng.sample(range(1, size + 1), n)
    day = 1 + (size - n) // 2
    focus, rival = rng.sample(seats, 2)
    spoken, signals, replies, wishes = [], {}, {}, {}
    requests = set()
    order = seats[:]
    rng.shuffle(order)
    names = {s: f"{s}号" for s in seats}
    for i, actor in enumerate(order):
        others = [s for s in seats if s != actor]
        heard = Counter(t for t in signals.values() if t != actor)
        leaders = sorted(others, key=lambda s: -heard[s])
        pool = [s for s in [focus] * 4 + [rival] * 2 if s != actor] + others
        aim = rng.choice(pool)
        if heard and rng.random() < .42:
            aim = leaders[0]
        other = rng.choice([s for s in others if s != aim])
        target, alternate = names[aim], names[other]
        prefix = ""
        if actor in requests:
            replies[actor] = rng.choice([True, False])
            prefix = rng.choice(["前面问我为什么变票，我认错了。", "先补一句，我换票是因为有人撤回查杀。"]
                                if replies[actor] else ["那张票我不想解释。", "先别问我，听完再说。"])
        elif rng.random() < .35:
            prefix = rng.choice(["我是平民。", f"我先听了{alternate}的说法。", "【当前判断】", "先把昨天的账放下。"])
        style = rng.choice(["direct", "direct", "lean", "change", "quote", "deny", "pressure",
                            "conditional", "follow", "open"])
        later = order[i + 1:]
        if ((style == "conditional" and not later) or (style == "quote" and not signals)
                or (style == "follow" and not heard)):
            style = "lean"
        if style == "direct":
            text = rng.choice([f"我投{target}。", f"今天就出{target}，不用分票。",
                               f"【行动计划】这张票给{target}。", f"{target}是我今天的放逐对象。"])
        elif style == "change":
            text = rng.choice([f"原本我想投{alternate}，听完改投{target}。",
                               f"改了，我出{target}，之前说的{alternate}作废。",
                               f"我的票从{alternate}转到{target}。"])
        elif style == "quote":
            speaker = rng.choice(list(signals))
            earlier = signals[speaker]
            if earlier == aim:
                aim, target = other, alternate
            text = rng.choice([f"{names[speaker]}说要投{names[earlier]}，我不同意。我投{target}。",
                               f"我出{target}。说要出{names[earlier]}的是{names[speaker]}，别记到我头上。"])
        elif style == "conditional":
            aim = rng.choice(later)
            other = rng.choice([s for s in others if s != aim])
            text = rng.choice([f"{names[aim]}不解释改票我才投他，说清了就投{names[other]}。",
                               f"我现在倾向{names[other]}。要是{names[aim]}不答，我会改票给他。"])
        elif style == "deny":
            text = rng.choice([f"不投{alternate}，我更怀疑{target}。", f"谁说我要投{alternate}？我想下的是{target}。",
                               f"{target}我准备出，{alternate}先不动。"])
        elif style == "pressure":
            text = rng.choice([f"{target}前后说法对不上。{alternate}能聊聊吗？",
                               f"我不信{target}，他昨天还在保{alternate}。",
                               f"如果今天一定要在{alternate}和{target}里挑，我留前一个。"])
        elif style == "follow":
            aim = leaders[0]
            text = rng.choice(["我跟目前票最多的走。", f"别分了，跟大家一起下{names[aim]}。",
                               f"我也怀疑{names[aim]}，这一轮先合票。"])
        elif style == "open":
            text = rng.choice(["我还没想好，先听后面。", f"{alternate}，你怎么看这张票？",
                               "暂时不定，最后看大家往哪投。"])
        else:
            text = rng.choice([f"目前偏{target}，再听听。", f"我更想先下{target}。",
                               f"{alternate}像好人，{target}的问题更大。"])
        if rng.random() < .025 and actor not in requests:
            spoken.append({"seat": actor, "text": None})
            continue
        spoken.append({"seat": actor, "text": prefix + text})
        wishes[actor] = style, aim, other
        if style == "conditional":
            requests.add(aim)
        if style not in ("conditional", "open"):
            signals[actor] = aim

    actual = {}
    for actor, (style, aim, other) in wishes.items():
        votes = Counter(t for s, t in signals.items() if s != actor and t != actor)
        if style == "conditional":
            if replies.get(aim):
                aim = other
        elif style == "open" or (style in ("lean", "pressure") and rng.random() < .25):
            if votes:
                aim = votes.most_common(1)[0][0]
        if rng.random() < .035:
            aim = rng.choice([s for s in seats if s != actor])
        actual[str(actor)] = aim
    # 合成时让缺席者同时缺发言和缺票。实际样本中两者独立标注。
    missed = sorted(s for s in seats if s not in wishes)
    return dict(day=day, alive=sorted(seats), speeches=spoken, actual=actual, missed=missed)


def generate(count, seed, offset=0, *, size=12):
    if type(size) is not int or size not in (8, 12):
        raise ValueError("当前生成器仅支持八人和十二人标准板")
    if type(seed) is not int or seed < 0:
        raise ValueError("合成种子须为非负整数")
    if count < 1 or offset < 0:
        raise ValueError("至少生成一桌且时间偏移不能为负")
    rng = Random(seed)
    # 时间偏移不进入样本标识。同一随机种子的重复内容不能靠改时间穿过隔离检查。
    start = datetime(2000, 1, 1, tzinfo=timezone.utc) + timedelta(seconds=offset)
    return [dict(group=f"synthetic-{seed}-{i}", boardSize=size,
                 at=(start + timedelta(seconds=i)).isoformat(), days=[window(rng, size)])
            for i in range(count)]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--board-size", type=int, choices=(8, 12), default=12)
    parser.add_argument("--count", type=int, required=True)
    parser.add_argument("--seed", type=int, default=1907)
    parser.add_argument("--offset", type=int, default=0, help="合成时间向后偏移的秒数")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    try:
        games = generate(args.count, args.seed, args.offset, size=args.board_size)
    except ValueError as exc:
        parser.error(str(exc))
    with args.output.open("x", encoding="utf-8") as output:
        json.dump(games, output, ensure_ascii=False)
