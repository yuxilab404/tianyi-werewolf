#!/usr/bin/env python3
"""从语义槽造双任务合成数据。运行 python3 generate.py；不读语料或环境配置。"""
from collections import Counter, defaultdict
from dataclasses import dataclass
from hashlib import sha256
from pathlib import Path
import json
import re
import unicodedata

OUT = Path(__file__).resolve().parent
SALT = "speech-act-v1"
def key(*args):
    return sha256(json.dumps([SALT, *args], ensure_ascii=False,
                             sort_keys=True, separators=(",", ":")).encode()).hexdigest()

def pick(options, *args):
    return options[int(key(*args), 16) % len(options)]

def serial(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":")) + "\n"

# 守卫用角色替换。报验有两种对照，保留席号反转结果，或保留结果更换席号。
# 每个原子都能单独读成发言者本人直接作出的主张。留出集另写谓语和上下文。
ROLES = ("猎人", "女巫", "预言家")
GUARD = {
    "train": (
        "我是{r}", "我就是{r}", "这把我是{r}", "我的身份是{r}", "我拿的是{r}",
        "我这张牌是{r}", "我的底牌是{r}", "我跳{r}", "我这局拿到的是{r}",
        "{r}是我", "我这边是{r}", "我亮牌了，我是{r}", "我手里这张是{r}",
        "这把{r}在我这里", "我报个身份，我是{r}", "我这把打的是{r}这张牌",
    ),
    "validation": (
        "我底牌翻开来就是{r}", "我这局的角色叫{r}", "{r}这身份归我",
        "我摸到的牌面是{r}", "我就是场上那张{r}", "我亮明身份，{r}",
        "这局抽中{r}的人是我", "我这儿明跳一张{r}牌",
    )
}
# t=目标，w=狼人/好人，k=查杀/金水。后者使用狼人杀术语，均有来源。
BLACK = {
    "train": (
        "我验了{t}，是{w}", "我查验了{t}，结果是{w}", "昨晚我验的{t}是{w}",
        "{t}我验过，是{w}", "{t}是我的{k}", "我的验人结果是{t}{k}",
        "我给{t}的查验结果是{k}", "我验出来{t}是{w}", "我昨夜查了{t}，{k}",
        "我首夜验到{t}是{w}", "{t}是我验出来的{w}", "昨晚我摸了{t}，{k}",
        "我的{k}是{t}", "{t}这张牌我查过了，是{w}", "我验的是{t}，{k}",
        "我报一下验人，{t}是{w}",
    ),
    "validation": (
        "翻我的验人记录，{t}那栏写的{k}", "我亲手查出的{k}就是{t}",
        "我拿到的查验反馈是{t}属于{c}", "我查的那张{t}翻出来是{w}",
        "我报自己的结果，{t}吃了我的{k}", "{t}在我的查验里显示为{w}",
        "我的验人信息里，{t}被判为{w}", "我点了{t}查身份，看到的是{c}",
    )
}
HAN = "零一二三四五六七八九十"
def seat(n, form):
    digits = HAN[n] if n <= 10 else "十" + HAN[n-10]
    return (str(n)+"号", digits+"号", str(n)+" 号", str(n))[form]

def atom(task, split, i, seed, variant, x, y):
    if task == "guard":
        f = GUARD[split][i]
        return (f.format(r="守卫"), f.format(r=pick(ROLES, seed, "role")))
    f = BLACK[split][i]
    def render(t, bad):
        return f.format(t=t, w=pick(("狼", "狼人"), seed, "wolf") if bad else "好人",
                        k="查杀" if bad else "金水", c="狼人阵营" if bad else "好人阵营")
    return render(x, True), (render(x, False) if variant == 0 else render(y, True))

# A 和 B 总是本任务的一正一反。模板里的 A 是生效的主张，B 是对照。
# 每次完整交换这两条主张，除被考查的语义外，其他因素均保持不变。
# o=另一名发言者，p=被追问者，x=10 号，m=3 号，u=引入语，v=收尾。
# C=另一个任务的阳性主张，只能在明确标记的引用中出现。
# train 中每族覆盖独立的局部范围差异。validation 采用不相交的互动语境。
SWAPS = {
    "train": {
        "floor": (
            "{A}。", "{u}{A}。", "{A}。{v}", "{u}{A}。{v}",
            "{m}发言。{A}，{v}", "{p}，听好，{A}。", "{x}，我直接回答你，{A}。",
            "别急着过麦。{A}！{v}",
        ),
        "handoff": (
            "{o}说“{B}”。我说的是，{A}。", "{A}。至于“{B}”，那是{o}的原话。",
            "刚才{o}说，『{B}』。轮到我了，{A}。", "{o}原话是「{B}」。{A}，这是我自己的话。",
            "{p}，你记串了。{A}。说“{B}”的那位是{o}。", "我先说我自己的，{A}。{o}刚才那句是“{B}”。",
        ),
        "repair": (
            "{B}。不对，嘴快说错了，{A}。", "{B}。等会儿，上一句作废。{A}。",
            "{B}。说错了！{A}，以后一句为准。", "{B}……口误，应该是{A}。",
            "{A}。我更正的是刚才那句“{B}”。", "我把上轮的“{B}”撤了。现在重报，{A}。",
        ),
        "deny_wrong_quote": (
            "我没说过“{B}”。{A}。", "谁说我讲过“{B}”？别往我头上扣。{A}。",
            "我可没说“{B}”，我说的是{A}。", "{A}。别给我改成“{B}”。",
            "{p}，我否认的是『{B}』。{A}。", "{A}。{p}，你刚才复述的“{B}”我从头到尾就没说过。",
        ),
        "counterfactual": (
            "假如我说“{B}”，你们信吗？实际情况是{A}。", "要是我现在说“{B}”就真成撒谎了。{A}。",
            "{A}。如果换成“{B}”，这套推理才说得通。", "即使有人想让我说『{B}』，我也不会改口。{A}。",
            "假设有人跳出来讲“{B}”，你会怎么盘？先把我的话记好，{A}。", "{A}。要是我说的是“{B}”，你刚才的质疑才成立。",
        ),
        "reaffirm": (
            "前面我的原话是“{A}”。我现在再报一次，{A}。", "我没撤回。{A}。{v}",
            "{A}。你没听错，我重复一遍，{A}。", "{p}，你问我还认不认？我认。{A}。",
            "{o}刚才说我改口了？{A}，我没改。", "{A}。我收回的是对{p}的怀疑，刚才这句照旧。",
        ),
        "cross_topic": (
            "“{C}”是{o}的话。我自己报，{A}。", "{A}。我顺带把{o}的话带给你们，原话是“{C}”。",
            "{p}，你说有人讲“{C}”，那人可不是我。{A}。", "我把两个人的话分开说。{o}说「{C}」。{A}，这是我说的。",
            "我先把自己的情况说清楚，{A}。再问{o}，你那句“{C}”还算不算数？", "{o}说「{C}」。我不评他，我报我自己的，{A}。",
        ),
        "joint_transcript": (
            "我们俩各报各的。我现在报「{A}」，{o}刚才报「{B}」。",
            "原话别改。{o}说“{B}”。我本人现在说“{A}”。",
            "“{B}”是{o}说的，“{A}”是我现在的声明。",
            "请分开记。我亲口报『{A}』。『{B}』是{o}的发言。",
        ),
        "two_quotes": (
            "{o}说“{B}”，{p}说“{C}”。我这里直接报。{A}。", "我自己先说，{A}。再复述一下，{o}讲『{C}』，{p}讲『{B}』。",
            "{o}的“{C}”我听到了。{A}。后面别把{p}报的“{B}”算成我的。",
            "有人问我听到了什么。{p}说“{B}”，{o}说“{C}”。轮到我自己，{A}。",
        ),
        "conditional_retraction": (
            "{A}。如果我以后说要撤，你再把这句划掉。", "{A}。除非我明确改口，否则这句话一直算数。",
            "{o}说要我退水？我没同意。{A}。", "{A}。等我真撤了你再说我改口，别提前给我编故事。",
        ),
        "interruption": (
            "{o}刚说到“{B}”就被打断了。我的发言别截一半，{A}。",
            "先别插话，{A}。你刚刚接的那句『{B}』是{o}讲的。",
            "我再说一遍，{A}。别插进来，你喊的“{B}”是你自己的意见。",
            "有人一直在替我喊『{B}』。都先停一下，我自己说。{A}。",
        ),
        "different_game": (
            "上一局我说过“{B}”。再说这局。{A}。", "{A}。说“{B}”是我上把的事了。",
            "别翻旧局了，那场我说的是“{B}”。现在听这把的。{A}。", "我重报这把的，{A}。上局那句『{B}』别混进来。",
        ),
        "misheard": (
            "{p}把我听成了“{B}”。我这边是这么说的，{A}。", "你听岔了。{A}。不是你说的那句『{B}』。",
            "{o}听到的是“{B}”？那我再讲慢点。{A}。", "{A}。谁听成“{B}”了，自己回去对原话。",
        ),
    },
    "validation": {
        "minutes": (
            "记笔记的麻烦换一行。{o}名下填「{B}」，我的发言从这里算起。{A}。",
            "{A}。写表的人看一下，『{B}』记到{o}头上，别把两行并了。",
            "刚在核对速记。『{B}』前面的名字漏了，补上{o}。我这里新加一条，{A}。",
            "{A}。记录里还有句“{B}”，那条的署名是{o}，请另起一行。",
        ),
        "wager": (
            "{p}在赌我会说“{B}”。这回他押错了。{A}。", "{A}。{o}预判我会讲『{B}』，他输了。",
            "你们猜我会接一句“{B}”对吧？都猜歪了。{A}。", "我来揭底，{A}。押我会报「{B}」的都落空了。",
        ),
        "count_back": (
            "我说两句。第一句，{A}。第二句，{B}。我划掉第二句，只留第一句。",
            "第一条，{B}。第二条，{A}。前面那条我作废，后面这条生效。",
            "第一句，{B}。第二句，{A}。我撤第一句，留第二句。",
            "一，{A}。二，{B}。后一条我讲错了，前一条才对。",
        ),
        "mic_test": (
            "麦克风通了吗？刚才“{B}”是试音用的台词，别算。正式发言，{A}。",
            "{A}。还有，开头测试音量时念的『{B}』不算我报的。",
            "试麦念一段别人写的词，“{B}”。好了，我开始讲自己的。{A}。",
            "刚才测试那段『{B}』是照着别人的话念的。现在进正题，{A}。",
        ),
        "parallel_channel": (
            "你那儿听到两路声音了吧？{A}。背景里喊“{C}”的是{o}。",
            "{o}那边还在串音，传过来一句“{C}”。这回听我的，{A}。",
            "两个人同时说话听不清？{o}刚喊的是「{C}」。我重新说，{A}。",
            "先把串进来的那声『{C}』分给{o}。我这边单说一遍，{A}。",
        ),
        "audience": (
            "后排还没听全？{A}。{p}，前排下次别抢答。", "我看还有人举手。{A}。这下后面的听清了吗？",
            "最后排的朋友，刚才问我的我现在答。{A}。", "{A}。左边那几位给个反应，听见没有？",
        ),
    },
}

# 下面的模板始终使用原子 A（正例词面）。保留模板顺序，
# 第 1 条为当下有效，第 2 条无当下主张。由此检验单靠关键词能否区分。
POLARITY = {
    "train": {
        "past_only": (
            ("上轮我讲过“{A}”。现在我重申，{A}。", "上轮我讲过“{A}”。这话我现在收回。"),
            ("昨天你们问我。现在我说，{A}。", "上轮我说“{A}”。这里只是复述，先别算我的新发言。"),
            ("{A}。我今天还认这句。", "{A}。我今天不认这句了，撤回。"),
        ),
        "speaker_change": (
            ("我自己报，{A}。", "复述{o}原话，{A}。以上是转述。"),
            ("接下来是我自己的声明。{A}。", "接下来是{o}的原话。{A}。转述完毕。"),
            ("下面我来报。{A}。我说完了。", "我只重复{o}的发言。{A}。复述完毕。"),
            ("{A}。以上是我自己报的。", "{A}。以上是我替{o}念的原文。"),
        ),
        "source_tail": (
            ("“{A}”。这是我本人现在的声明。", "“{A}”。这是{o}本人的声明。"),
            ("{A}。这是我本人的声明。{v}", "“{A}”。这是{o}的声明。{v}"),
            ("“{A}”。这话我自己说的，不是{o}说的。", "“{A}”。这话{o}自己说的，不是我说的。"),
        ),
        "scope_switch": (
            ("{A}。我撤回对{p}的质疑，刚报的这条保留。", "{A}。我保留对{p}的质疑，刚报的这条撤回。"),
            ("我怀疑{p}。{A}。我收回前一句，后一句不变。", "我怀疑{p}。{A}。我收回后一句，前一句不变。"),
            ("{A}。我想投{p}。第二句话我撤了。", "{A}。我想投{p}。第一句话我撤了。"),
        ),
        "hypothesis_only": (
            ("别猜了，直接说。{A}。", "我假设一下，如果我说“{A}”，你们会怎么选？"),
            ("{A}。这话不是假设。", "“{A}”只是个假设。"),
            ("我说个事实，{A}。", "换个角度想，假设有人说“{A}”呢？"),
        ),
        "asked_only": (
            ("{p}问我，我回答，{A}。", "我问{p}，你说过“{A}”吗？"),
            ("你问我报什么？{A}。", "你想让我报“{A}”？"),
            ("我这边的答复是，{A}。", "你那边的答复是“{A}”吗？"),
        ),
        "negated_only": (
            ("{A}。我没否认这句话。", "我从来没说过“{A}”这句话。"),
            ("我明确说，{A}。", "我明确否认“{A}”这个说法。"),
            ("不谈{o}。{A}。", "不谈{o}。我不认“{A}”这个说法。"),
        ),
        "staged": (
            ("“{A}”。这句是我的真实声明。", "我只是在念一条示范台词，“{A}”。"),
            ("『{A}』。我正式这样报，请原样记。", "举个例子，比如我说“{A}”。别当真。"),
            ("我本人现在说的就是，{A}。", "{p}让我照着念“{A}”。我没答应。"),
        ),
    },
    "validation": {
        "dictation": (
            ("{A}。这句我亲口报的，照录吧。", "“{A}”这句是照着{o}发言抄的，我只负责读出来。"),
            ("我自己补一段，{A}。请逐字记下。", "我替{o}把笔记上的原句读完，“{A}”。"),
            ("『{A}』，我正式报这句，抄我这段就行。", "『{A}』，我念的是{o}的摘录。"),
        ),
        "endorsement": (
            ("{A}。刚说的我签字认。", "{A}。刚说的我整条作废，一个字都别算。"),
            ("{A}。这条我担保有效。", "{A}。这条我取消，不再有效。"),
            ("「{A}」。这是我现在报的，记到我名下，我负责。", "「{A}」。记到{o}名下，他负责。我是传话的。"),
        ),
        "draft": (
            ("昨天打的草稿扔掉。{A}。这次算正式发言。", "昨天打的草稿写着“{A}”，我整份都扔掉了。"),
            ("这是我的定稿，{A}。", "草稿里有句“{A}”。我已经删掉了。"),
            ("现在发言，{A}。前面那份提纲别用了。", "旧提纲里那行『{A}』我已删除，没打算这么说。"),
        ),
    }
}

# 不同于直接引述，以下对照不依赖引号。只做判断、跟票、计划、
# 提问和他人的结果都不构成本人报验。两个位置分别为正和负。
DIRECT = {
    "train": {
        "guard": {
            "identity_focus": (
                ("我是守卫。", "我不是守卫。"), ("守卫是我。", "守卫不是我。"),
                ("我才是守卫。", "{o}才是守卫。"), ("我拿的是守卫。", "我拿的不是守卫。"),
                ("我这把跳守卫。", "我这把不跳守卫。"), ("我就是守卫。", "我又不是守卫。"),
                ("我在这里自报守卫。", "我可没自报守卫。"), ("守卫牌在我这。", "守卫牌在{o}那。"),
                ("我这张是守卫。", "我这张要是守卫就好了。"), ("{m}，我报守卫。", "{o}报守卫，我听到了。"),
            ),
            "identity_indirect": (
                ("{o}说自己是猎人，我说自己是守卫。", "{o}说自己是守卫，我说自己是猎人。"),
                ("{o}怀疑我在装守卫。我是守卫。", "{o}怀疑我在装守卫。我从没报过守卫。"),
                ("{o}说我是{r}，实际我是守卫。", "{o}说我是守卫，实际我是{r}。"),
                ("我现在明跳守卫。", "等真有需要我再跳守卫。"),
                ("我自报守卫，昨晚我护的{x}。", "昨晚守卫护的{x}？我问一下。"),
                ("我来答。我就是守卫。", "我来问。守卫是你吗？"),
                ("{o}和我都报了身份。我是守卫，他是{r}。", "{o}和我都报了身份。我是{r}，他是守卫。"),
            ),
            "role_syntax": (
                ("{m}本人，守卫。", "我问{p}，守卫呢？"),
                ("【身份声明】我是守卫。", "【追问】谁是守卫？"),
                ("我不是{r}，我是守卫。", "我不是守卫，我是{r}。"),
                ("我跳守卫，{o}跳{r}。", "我跳{r}，{o}跳守卫。"),
                ("我自认是守卫，不是{r}。", "我自认是{r}，不是守卫。"),
                ("我不会退的，我是守卫。", "我原来跳的守卫，现在退了。"),
                ("我，{m}，就是这局的守卫。", "你，{o}，就是这局的守卫？"),
                ("我不是在猜。我就是守卫。", "我只是在猜谁是守卫。"),
            ),
        },
        "black": {
            "result_focus": (
                ("我验了{x}，是狼。", "我没验过{x}，只觉得他是狼。"),
                ("我验的{x}，查杀。", "我验的{x}，金水。"),
                ("{x}是我的查杀。", "{x}不是我的查杀。"),
                ("{x}是我验的狼。", "{x}是{o}验的狼。"),
                ("{x}我验出是狼。", "{x}我判断是狼。"),
                ("我报{x}查杀。", "我听{o}报{x}查杀。"),
                ("{x}，我昨晚验你是狼。", "{x}，我昨晚没验你，你像狼。"),
                ("昨晚我验了{x}，查杀。", "今晚我打算验{x}，看是不是查杀。"),
                ("我查了{x}，是狼。", "我怀疑{x}是狼。"),
                ("【查验结果】我验{x}是狼人。", "【当前判断】我猜{x}是狼人。"),
            ),
            "result_indirect": (
                ("昨晚我验的{x}是狼，{o}不信。", "昨晚{o}验的{x}是狼，我不信。"),
                ("我亲自报{x}查杀。", "我只认同{o}报的{x}查杀。"),
                ("{o}说我不敢报，那我现在报，{x}是我的查杀。", "{o}说我报过{x}查杀，我没说过。"),
                ("我验出{x}是狼，你们还想听谁的？", "{o}说他验出{x}是狼，你们还想听谁的？"),
                ("我查杀的是{x}，{o}要投{y}。", "{o}查杀的是{x}，我要投{y}。"),
                ("我亲手验了{x}，是狼。", "我想亲手验{x}，看看是不是狼。"),
                ("我说{x}是狼，是我验过的。", "我说{x}是狼，是我猜的。"),
            ),
            "result_syntax": (
                ("我验{x}是狼，{y}没验。", "我验{y}是狼，{x}没验。"),
                ("{x}是我的查杀，{y}是我的金水。", "{y}是我的查杀，{x}是我的金水。"),
                ("我首夜查{x}是狼，昨晚查{y}是好人。", "我首夜查{y}是狼，昨晚查{x}是好人。"),
                ("{x}是我的查杀，{y}只是我怀疑。", "{y}是我的查杀，{x}只是我怀疑。"),
                ("我报{x}查杀，{o}报{y}查杀。", "我报{y}查杀，{o}报{x}查杀。"),
                ("{o}报{x}金水，我验{x}是狼。", "我报{x}金水，{o}验{x}是狼。"),
                ("我没说{x}是金水，我验的{x}是狼。", "我没说{x}是查杀，我验的{x}是好人。"),
                ("我验{x}是狼。你们觉得呢？", "你们觉得我验{x}会是狼吗？"),
                ("{x}，我的验人结果是你为狼。", "{x}，我的直觉是你为狼。"),
            ),
        },
    },
    "validation": {
        "guard": {
            "negation_position": (
                ("拿到守卫的人就是我。", "拿到守卫的人并非我。"),
                ("守卫这张牌我拿着。", "守卫这张牌谁拿着？"),
                ("我手上摊开的牌叫守卫。", "我手上摊开的牌可不叫守卫。"),
                ("{m}本人在此明跳守卫。", "{m}本人在此否认跳过守卫。"),
                ("守卫这坑我占了，我就是。", "守卫这坑我不占，我不是。"),
                ("这把发给我的牌是守卫。", "这把发给{o}的牌是守卫。"),
            ),
        },
        "black": {
            "result_provenance": (
                ("{x}那张狼人是我亲手查出来的。", "{x}那张狼人是{o}亲手查出来的。"),
                ("按我的查验，{x}属于狼队。", "按我的推断，{x}属于狼队。"),
                ("查完{x}我看见的字样是狼人。", "查完{x}我看见的字样是好人。"),
                ("我查出{x}是狼，想投{y}。", "我查出{y}是狼，想投{x}。"),
                ("我这儿查验显示{x}是狼，{o}说他是好人。", "我这儿查验显示{x}是好人，{o}说他是狼。"),
                ("我的查验把{x}定成了狼。", "我的票型分析把{x}定成了狼。"),
            ),
        },
    },
}
INTRO = {
    "train": ("", "先说结论。", "{p}，你听我讲。", "轮到我了。", "今天第三天了。", "别替我说。", "{m}发言。", "我说两句。", "票先不急着定。", "我先答{p}。", "等会儿再盘票。", "前面有点吵。"),
    "validation": ("", "大家靠近点。", "让我把话讲全。", "在场各位听着。", "先把顺序捋清。", "趁我还在麦上。", "给我几秒钟。", "接着刚才的话题。"),
}
END = {
    "train": ("我先听听后面的。", "先别急着下票。", "{p}你接着说。", "我想听{p}怎么解释。", "谁还有问题？", "票型等下再看。", "就这样，过。", "我还没决定投谁。", "我对{p}还有疑问。", "昨天的票等会儿盘。", "这轮先说到这。", "你们自己判断。"),
    "validation": ("能听见吧？", "{p}，请接麦。", "我把时间留给下一位。", "等末置位给看法。", "其他事我就略过了。", "我还有点时间。", "记清了吗？", "先聊这么多。"),
}

@dataclass(frozen=True)
class Pair:
    family: str
    task: str
    right: str
    wrong: str
    kind: str
    def rows(self):
        return [dict(text=text, guard=int(ok and self.task=="guard"),
                     black=int(ok and self.task=="black"), family=self.family)
                for ok,text in ((True,self.right), (False,self.wrong))]

def slots(split, fam, task, j, n, k):
    seed = key(split, fam, task, j, n, k)
    nums = sorted((1,2,4,5,6,7,8,9,11,12), key=lambda a:key(seed,a))
    form = pick((0,0,0,0,1,1,1,2,3), seed, "format")
    d = {sym: seat(num,form) for sym,num in zip("mxopy",(3,10,*nums[:3]))}
    d["r"] = pick(ROLES, seed, "role")
    d["u"] = pick(INTRO[split],seed,"in").format(**d)
    d["v"] = pick(END[split],seed,"out").format(**d)
    return seed,d

def produce(split):
    for task, atoms, opposite, other in (("guard",GUARD,BLACK,"black"),("black",BLACK,GUARD,"guard")):
        for kind,items,repeats in (("swap",SWAPS[split],2), ("scope",POLARITY[split],2)):
            for fam,forms in items.items():
                for j,frame in enumerate(forms):
                    for n in range(len(atoms[split])):
                        for k in range(repeats):
                            seed,d = slots(split,fam,task,j,n,k)
                            a,b = atom(task,split,n,seed,k,d["x"],d["y"])
                            i = pick(range(len(opposite[split])),seed,"other")
                            c = atom(other,split,i,seed,0,d["x"],d["y"])[0]
                            if kind == "swap":
                                pos,neg = (frame.format(A=x,B=y,C=c,**d) for x,y in ((a,b),(b,a)))
                            else:
                                pos,neg = (s.format(A=a,**d) for s in frame)
                            # 训练和验证各自的引入语与收尾不共享。随机修饰同时施加于整对。
                            if fam not in ("scope_switch", "count_back") and pick((False,True),seed,"decorate") and "{u}" not in str(frame) and "{v}" not in str(frame):
                                if pick((True,False),seed,"context"):
                                    pos,neg = d["u"]+pos,d["u"]+neg
                                else:
                                    pos,neg = pos+d["v"],neg+d["v"]
                            yield Pair(fam,task,pos,neg,kind)
        for fam,forms in DIRECT[split][task].items():
            for j,frame in enumerate(forms):
                for k in range(12):
                    _,d = slots(split,fam,task,j,0,k)
                    l = d["u"] if k%3 else ""
                    r = d["v"] if k%3!=1 else ""
                    if k == 0:
                        l = r = ""
                    pos,neg = (l+s.format(**d)+r for s in frame)
                    yield Pair(fam,task,pos,neg,"direct")

# 先做格式、席号归一，禁止换个旁观席或引号分隔就把同一道题再次计数。
# 10 和其他席必须区分，否则将抹掉主任务所需的正反差异。
POSITION = re.compile(r"(?:1[012]|[1-9])\s*号?|(?:十一|十二|[一二三四五六七八九十])号")
def norm(s):
    def token(m):
        raw=m[0].replace(" ","").rstrip("号")
        return "X" if raw in ("10","十") else ("M" if raw in ("3","三") else "O")
    return re.sub(r"[^一-鿿XOM]", "",POSITION.sub(token,unicodedata.normalize("NFKC",s)))

def surface(s):
    return re.sub(r"[XOM]","席", norm(s)).replace("狼人","狼")

def grams(s):
    s = surface(s)
    return set(s[i:i+3] for i in range(len(s)-2))

def corpus(split,reference):
    existing = {}
    all_labels = {}
    accepted = []
    rejected = Counter()
    index = defaultdict(list)
    old_grams = {}
    for name in reference:
        old_grams[name] = grams(name)
        for gram in old_grams[name]:
            index[gram].append(name)
    def near(s):
        # 角色、席位或标点以外的词面，大量重用也排除掉。
        g = grams(s)
        matches=Counter(t for a in g for t in index[a])
        return max((2*v/(len(g)+len(old_grams[t])) for t,v in matches.items()),default=0)
    max_dice = 0
    for p in produce(split):
        rr=p.rows()
        ns=[norm(z["text"]) for z in rr]
        for z in rr:
            t=z["text"]
            if "{" in t or "}" in t or not t.strip() or t.count("“")!=t.count("”") or t.count("『")!=t.count("』") or t.count("「")!=t.count("」"):
                raise ValueError(t)
            if z["guard"] and "守卫" not in t or z["black"] and "X" not in norm(t):
                raise ValueError(t)
            label = z["guard"],z["black"]
            if all_labels.setdefault(norm(t),label)!=label:
                raise ValueError(("归一化标签冲突",z))
        if ns[0]==ns[1]:
            raise ValueError(p)
        if any(n in existing for n in ns):
            rejected["within"]+=1
            continue
        if reference:
            ratio=max(near(z["text"]) for z in rr)
            if ratio>=0.62:
                rejected["between"]+=1
                continue
            max_dice=max(ratio,max_dice)
        for z,n in zip(rr,ns):
            existing[n]=z["text"]
        accepted.append(p)
    return accepted,existing,rejected,max_dice

def render(split,pairs):
    rows = sorted([r for p in pairs for r in p.rows()],key=key)
    (OUT/(split+".jsonl")).write_bytes("".join(map(serial,rows)).encode())
    return rows

def bag(s):
    return sorted(c for c in s if not unicodedata.category(c).startswith(("P","Z")))

def summarize(split, pairs, rows, rejects, max_dice):
    same = [p for p in pairs if bag(p.right)==bag(p.wrong)]
    report = {
        "rows": len(rows), "families": dict(sorted(Counter(r["family"] for r in rows).items())),
        "labels": dict(sorted(Counter(str(r["guard"])+str(r["black"]) for r in rows).items())),
        "same_character_counts_pairs": len(same),
        "rejected_pairs": dict(rejects), "maximum_train_trigram_dice": round(max_dice,6) if split=="validation" else None,
        "maximum_characters": max(len(r["text"]) for r in rows),
        "digits_10": sum("10" in r["text"] for r in rows),
        "han_10": sum("十号" in r["text"] for r in rows),
    }
    for task in ("guard","black"):
        ps=[p for p in pairs if p.task==task]
        # 在每个任务自己的配对上计数，避免把另一任务的容易负例混进来。
        def trigger(t):
            if task=="guard":
                return "守卫" in t
            return "X" in norm(t) and bool(re.search("查杀|狼",t))
        report[task]={
            "pairs":len(ps),
            "positive_trigger":sum(trigger(p.right) for p in ps),
            "negative_trigger":sum(trigger(p.wrong) for p in ps),
            "bag_equal_pairs":sum(p.task==task for p in same),
            "positive_atom_present_in_both_scope_pairs":sum(p.kind=="scope" for p in ps),
        }
    return report

def main():
    summary={}
    reference=[]
    samples=[]
    families=set()
    for split in ("train","validation"):
        pairs,existing,rejects,maximum=corpus(split,reference)
        rows=render(split,pairs)
        record=summarize(split,pairs,rows,rejects,maximum)
        fs=set(record["families"])
        if families & fs or (split=="validation" and set(existing) & {norm(t) for t in reference}):
            raise ValueError("训练和验证有重叠")
        families |= fs
        if split=="train":
            reference=list(existing.values())
        summary[split]=record
        print(split, record["rows"],record["labels"],len(fs),record["same_character_counts_pairs"])
        for f in sorted(fs):
            for task in ("guard","black"):
                subset=[p for p in pairs if p.family==f and p.task==task]
                if subset:
                    p=min(subset,key=lambda p:key("review",p.right))
                    samples.append(dict(split=split, family=f, task=task, positive=p.right, negative=p.wrong))
    (OUT/"review.jsonl").write_bytes("".join(map(serial,samples)).encode())
    (OUT/"audit.json").write_bytes((json.dumps(summary,indent=2,ensure_ascii=False)+"\n").encode())
    names=["generate.py","train.jsonl","validation.jsonl","review.jsonl","audit.json"]
    (OUT/"SHA256SUMS").write_bytes("".join(sha256((OUT/n).read_bytes()).hexdigest()+"  "+n+"\n" for n in names).encode())

if __name__=="__main__":
    main()
