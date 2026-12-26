#!/usr/bin/env python3
"""核对冻结文件和最小语义对照，离线执行，不重新写文件。"""
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import re
import sys
import unicodedata

sys.dont_write_bytecode = True
import generate

ROOT = Path(__file__).resolve().parent

def insist(ok, context):
    if not ok:
        raise ValueError(context)

def chars(s):
    return Counter(ch for ch in s if unicodedata.category(ch)[:1] not in ("P","Z"))

def check_digests():
    required = {"generate.py","train.jsonl","validation.jsonl","review.jsonl","audit.json"}
    expected = {}
    for line in (ROOT/"frozen.sha256").read_text(encoding="utf-8").splitlines():
        digest, name = line.split("  ")
        expected[name] = digest
    insist(set(expected) == required, "冻结清单不完整")
    for name, digest in expected.items():
        insist(sha256((ROOT/name).read_bytes()).hexdigest() == digest, name)

def read(split):
    rows = []
    with (ROOT/(split+".jsonl")).open(encoding="utf-8") as f:
        for line in f:
            row = json.loads(line)
            insist(set(row) == {"text","guard","black","family"}, row)
            for label in ("guard","black"):
                insist(type(row[label]) is int and row[label] in (0,1),row)
            insist(isinstance(row["text"],str) and row["text"].strip(),row)
            insist(isinstance(row["family"],str) and row["family"].strip(),row)
            rows.append(row)
    return rows

def marker_report(rows,split):
    for task in ("guard","black"):
        def trigger(text):
            if task == "guard":
                return "守卫" in text
            return bool(re.search(r"10|十号",text) and re.search(r"查杀|狼",text))
        hits = [r for r in rows if trigger(r["text"])]
        tp = sum(r[task] for r in hits)
        total = sum(r[task] for r in rows)
        insist(tp == total and tp < len(hits), "关键词应必要但不充分")
        print(split,task,"仅用关键词", "TP",tp, "FP", len(hits)-tp,
              "P",round(tp/len(hits),4),"F1",round(2*tp/(len(hits)+total),4))

def main():
    check_digests()
    review = read_review()
    seen = set()
    families = set()
    reference = []
    audit = json.loads((ROOT/"audit.json").read_text(encoding="utf-8"))
    for split in ("train","validation"):
        rows = read(split)
        marker_report(rows,split)
        texts = {r["text"]:r for r in rows}
        insist(len(texts)==len(rows)==audit[split]["rows"], "行数或重复")
        keys = {generate.norm(t) for t in texts}
        fams = {r["family"] for r in rows}
        insist(not seen.intersection(keys) and len(keys)==len(texts),"归一化文本重复")
        insist(not families.intersection(fams),"语境族重叠")
        seen.update(keys)
        families.update(fams)
        # 内存重建，不覆盖冻结文件。逐对核对保存标签、家族、顺序和词袋冲突。
        pairs, _, _, similarity = generate.corpus(split, reference)
        if split == "train":
            reference = list(texts)
        else:
            insist(similarity < 0.62 and round(similarity,6)==audit[split]["maximum_train_trigram_dice"],
                   "与训练集过近")
        frozen = sorted([r for p in pairs for r in p.rows()],key=generate.key)
        insist(frozen == rows, "重建结果与冻结文件不同")
        insist(sum(chars(p.right)==chars(p.wrong) for p in pairs)==audit[split]["same_character_counts_pairs"],
               "同字异序对计数错误")
        by_group = Counter((p.family,p.task) for p in pairs)
        insist(set(by_group)=={(r["family"],r["task"]) for r in review if r["split"]==split},
               "审阅样本未覆盖全部任务与家族组合")
        for r in review:
            if r["split"]!=split:
                continue
            a,b = texts[r["positive"]],texts[r["negative"]]
            insist(a["family"]==b["family"]==r["family"] and a[r["task"]]==1 and
                   b["guard"]==b["black"]==0, "审阅样本与冻结数据不一致")
        # 引入额外句子会改变第一句、第二句的指代。
        for r in rows:
            if r["family"]=="scope_switch" and "句话我撤了" in r["text"]:
                insist(r["text"].count("。")==3,r)
    print("校验通过",len(seen),"条",len(families),"族",len(review),"对抽查样本")

def read_review():
    with (ROOT/"review.jsonl").open(encoding="utf-8") as f:
        return [json.loads(line) for line in f]

if __name__=="__main__":
    main()
