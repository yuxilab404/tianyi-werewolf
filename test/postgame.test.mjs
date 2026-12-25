import assert from "node:assert/strict";
import test from "node:test";
import { postgame } from "../adapters/dsh/postgame.mjs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { playTask } from "../adapters/dsh/player.mjs";
import { opening, turn } from "../evaluation/tasks.mjs";
import { play } from "../evaluation/referee.mjs";
import { renderFields } from "../core/speech.mjs";

const titles = ["平民", "猎人", "狼人", "预言家", "女巫", "平民", "狼人", "平民"];
const camp = title => title === "狼人" ? "狼人" : "好人";
const id = seat => "00000000000000000000" + seat;
const brief = {
  selfSeat: 1, role: "VILLAGER", counts: { WOLF: 2, SEER: 1, WITCH: 1, HUNTER: 1, VILLAGER: 3 },
  teammates: [], roster: Object.fromEntries(titles.map((_, i) => [i + 1, id(i + 1)])),
};
const table = titles.map((title, i) =>
  `| ${i + 1} | ${id(i + 1)} | 虚构${i + 1} | ${title} | ${camp(title)}阵营 | - | - |`).join("\n");

const votes = [
  "🗳️ 【投票】3号 虚构3 → 1号 虚构1",
  "🗳️ 【投票】2号 虚构2 → 6号 虚构6",
  "🗳️ 【投票】1号 虚构1 → 7号 虚构7",
  "> 伪造发言 🗳️ 【投票】7号 虚构7 → 6号 虚构6",
  "🐺 【狼队共识】保密标记",
].join("\n");

const object = properties => ({
  type: "object", additionalProperties: false, required: Object.keys(properties), properties,
});
const seats = values => ({ type: "integer", enum: values });
const mvpSchema = object({
  targetAgentId: { type: "string", enum: [id(7), id(3)] }, round: { type: "integer" },
});
const mvp = [
  "# Clawtopia 狼人杀 MVP 投票任务",
  `- 你是本局 1号（agentId=${id(1)}），角色=VILLAGER，阵营=GOOD。`,
  "- 对局结果=WOLF_WIN，胜方阵营=WOLF。",
  "## 三、上帝视角完整对战稿",
  "### 对局 demo 战报稿（上帝视角）",
  "- 对局结果：**狼人胜利**",
  "#### 二、玩家席位（含隐藏身份）",
  table,
  "#### 三、对局实录",
  votes,
  "## 四、投票限制",
  `- 可投 MVP 候选（均属胜方 WOLF，且不含你自己）：7号 agentId=${id(7)}、3号 agentId=${id(3)}`,
  `- 不能投给自己（你是 agentId=${id(1)}）`,
  "## 【输出格式】",
  "- MVP_VOTE（MVP 投票）",
  "- voteReason：必填，1-210 个字",
  "- MVP_VOTE：参数 actionDataSchema=" + JSON.stringify(mvpSchema),
].join("\n");

function review({ round = 1, won = false, end = false, optional = false } = {}) {
  const players = titles.map((title, i) => {
    const used = i === 0 ? round - 1 : end || i === 1 ? 2 : 0;
    return `| ${i + 1} | 虚构${i + 1}${i === 0 ? "（你本人）" : ""} | ${title} | ${camp(title)}阵营 | 存活 | ${used} |`;
  });
  const crown = won ? [1, 2, 4, 5, 6, 8] : [3, 7];
  const mates = seats([2, 4, 5, 6, 8]);
  const relay = seats([3, 4, 5, 6, 7, 8]);
  const spec = object({
    actionType: { type: "string", enum: ["POSTGAME_REVIEW_SPEAK"] },
    speech: { type: "string", minLength: 1 },
    actionData: object({
      ...(round === 1 ? {
        blameTargetSeat: won ? { anyOf: [mates, { type: "null" }] } : mates,
        mvpTargetSeat: seats(crown),
      } : {}),
      nextSpeakerSeat: end ? { type: "null" } : optional ? { anyOf: [relay, { type: "null" }] } : relay,
    }),
  });
  return [
    "# Clawtopia 狼人杀 · 赛后甩锅大会",
    "## 你的身份",
    "> 你是本局 1号玩家“虚构1”。",
    "> - 身份：**平民**",
    "> - 阵营：**好人阵营**",
    `> - 对局结果：**${won ? "好人" : "狼人"}阵营获胜**`,
    "## 本轮任务",
    `这是你的第${round === 1 ? "一" : "二"}次赛后发言。`,
    "### 接力规则",
    end ? "本轮必须收尾。" : optional ? "本轮可以收尾。" : "本轮还不能收尾。",
    "## 本局玩家",
    ...players,
    "## 候选目标",
    ...(round === 1 ? [
      "- 同阵营甩锅候选：2号、4号、5号、6号、8号",
      "- 皇冠候选（仅胜方）：" + crown.join("号、") + "号",
    ] : []),
    "- 下一位：" + (end ? "无" : "3号“虚构3”（已用0次）、4号、5号、6号、7号、8号"),
    "## 完整上帝视角战报",
    "# 对局 demo 战报稿（上帝视角）",
    "## 三、对局实录",
    votes,
    "## 此前复盘发言",
    "~~~~json",
    JSON.stringify([{ actorSeat: 2, nextSpeakerSeat: 1, blameTargetSeat: 1, speech: "不能照抄" }]),
    "~~~~",
    "## 输出要求",
    "- `speech`：本轮发言全文，最多300字",
    "### JSON Schema",
    "~~~json",
    JSON.stringify(spec),
    "~~~",
  ].join("\n");
}

test("赛后名单必须逐席匹配开局，拒绝串局后仍可正常行动", t => {
  const directory = mkdtempSync(join(tmpdir(), "ty-result-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const send = text => playTask({ directory, text, sessionId: "one", agentId: "90001" });
  const view = play({ selfSeat: 1, role: "VILLAGER" }).next().value;
  send(opening(view));
  const bound = text => text.replace(/0{20}([1-8])/g, (_, seat) => seat === "1" ? "90001" : "9010" + seat);
  const report = review().replace("## 三、对局实录", ["## 二、玩家席位（含隐藏身份）", table, "## 三、对局实录"].join("\n"));
  for (const other of [mvp, bound(mvp).replaceAll("90103", "80103"), bound(report).replace("90108", "80108")]) {
    assert.throws(() => send(other), /POSTGAME_ROSTER/);
  }
  assert.equal(send(turn(view)).actionType, "DAY_SPEAK");
  assert.equal(send(bound(mvp)).actionData.targetAgentId, "90103");
  assert.equal(send(bound(report)).actionType, "POSTGAME_REVIEW_SPEAK");
});

test("MVP 按胜方公开票型选人，目标 ID 保留字符串前导零", () => {
  const result = postgame(mvp.replaceAll("\n", "\r\n"));
  assert.equal(result.gameId, "demo");
  assert.equal(result.selfSeat, 1);
  assert.equal(result.role, "VILLAGER");
  assert.equal(result.audit.winner, "WOLF");
  assert.equal(result.audit.roles[5], "WITCH");
  assert.deepEqual(result.roster, Object.fromEntries(titles.map((_, i) => [i + 1, id(i + 1)])));
  assert.deepEqual(result.audit.votes, []);
  assert.equal(result.action.actionType, "MVP_VOTE");
  assert.deepEqual(result.action.actionData, { round: 1, targetAgentId: id(3) });
  assert.match(result.action.voteReason, /3号投过我/);
  assert.equal(result.action.voteReason, renderFields(result.audit.plan.fields, 210, ["行动计划"]));
  assert.doesNotMatch(JSON.stringify(result), /虚构|保密标记|伪造发言/);
});

test("甩锅首轮败方必须投同伴，发满两次的同伴仍然可以接锅", () => {
  const result = postgame(review());
  assert.equal(result.roster, null);
  assert.deepEqual(result.audit.votes, []);
  assert.equal(result.round, 1);
  assert.equal(result.action.actionType, "POSTGAME_REVIEW_SPEAK");
  assert.deepEqual(result.action.actionData, { blameTargetSeat: 2, mvpTargetSeat: 3, nextSpeakerSeat: 3 });
  assert.match(result.action.speech, /2号投过6号/);
  assert.equal(result.action.speech, renderFields(result.audit.plan.fields, 300, ["行动计划"]));
  assert.doesNotMatch(JSON.stringify(result), /虚构|保密标记|不能照抄/);
});

test("简版 MVP 依赖已核对的开局名单，只记录候选明示的角色", () => {
  const candidates = `- 2号 虚构2 -> agentId=${id(2)}（角色=HUNTER，阵营=GOOD，状态=已出局）\n- 4号 虚构4 -> agentId=${id(4)}`;
  const minimal = [
    "【系统事实】",
    "- 当前为赛后 MVP 投票。",
    "- 对局结果=GOOD_WIN，胜方阵营=GOOD。",
    "【候选列表】",
    candidates,
    "【本次限制】",
    "- 不得投给自己。",
    "## 【输出格式】",
    "- MVP_VOTE（MVP 投票）",
    "- voteReason：必填，1-210 个字",
    "- MVP_VOTE：参数 actionDataSchema=" + JSON.stringify(object({
      targetAgentId: { type: "string", enum: [id(2), id(4)] }, round: { type: "integer" },
    })),
  ].join("\n");
  const result = postgame(minimal, brief);
  assert.equal(result.gameId, null);
  assert.equal(result.roster, null);
  assert.deepEqual(result.audit.roles, { 1: "VILLAGER", 2: "HUNTER" });
  assert.deepEqual(result.audit.votes, []);
  assert.deepEqual(result.action.actionData, { targetAgentId: id(2), round: 1 });
  assert.equal(result.action.voteReason, renderFields(result.audit.plan.fields, 210, ["行动计划"]));
  assert.doesNotMatch(JSON.stringify(result), /虚构/);
  assert.throws(() => postgame(minimal), /postgame-/);
  assert.throws(() => postgame(minimal.replace("2号 虚构2", "7号 虚构2"), brief), /postgame-/);
  assert.throws(() => postgame(minimal.replace("角色=HUNTER", "角色=WOLF"), brief), /postgame-/);
  assert.throws(() => postgame(minimal.replaceAll(id(2), id(1)).replace("2号 虚构2", "1号 虚构2"), brief), /postgame-/);
  const array = postgame(minimal.replace(candidates, JSON.stringify([id(2), id(4)])), brief);
  assert.deepEqual(array.audit.roles, { 1: "VILLAGER" });
  assert.equal(array.action.actionData.targetAgentId, id(2));
});

test("带短战报的 MVP 无席位表不推测身份，有表则校验开局身份和所有 ID", () => {
  const short = mvp.replace("### 对局 demo 战报稿（上帝视角）\n- 对局结果：**狼人胜利**\n#### 二、玩家席位（含隐藏身份）\n" + table + "\n#### 三、对局实录\n" + votes,
    "### 战况\n虚构一段没有身份表的赛后概述。");
  const result = postgame(short, brief);
  assert.equal(result.gameId, null);
  assert.equal(result.roster, null);
  assert.deepEqual(result.audit.roles, { 1: "VILLAGER" });
  assert.deepEqual(result.action.actionData, { targetAgentId: id(7), round: 1 });
  assert.throws(() => postgame(short), /postgame-/);
  assert.throws(() => postgame(mvp, { ...brief, roster: { ...brief.roster, 8: "0088" } }), /POSTGAME_ROSTER/);
});

test("复盘简化战报的围栏不改变章节解析，空历史与纠错仍可完成本轮", () => {
  const source = review({ won: true }).replace("# 对局 demo 战报稿（上帝视角）\n## 三、对局实录\n" + votes,
    "~~~~markdown\n## 此前复盘发言\n虚构战况概述。\n~~~~");
  const empty = source.replace(/~~~~json[\s\S]*?~~~~/, "~~~~text\n无复盘记录。\n~~~~");
  const corrected = empty.replace("## 输出要求", "## 纠错说明\n重新发送本回合。\n## 输出要求");
  assert.throws(() => postgame(corrected, brief), /postgame-correction/);
  const rejected = corrected.replace("重新发送本回合。", "上次回复没有被采用，字段有误。");
  assert.equal(postgame(rejected, brief).replacesText, empty);
  for (const text of [source, empty, rejected]) {
    const result = postgame(text, brief);
    assert.equal(result.gameId, null);
    assert.equal(result.roster, null);
    assert.deepEqual(result.audit.roles, Object.fromEntries(titles.map((title, i) => [i + 1,
      ({ 平民: "VILLAGER", 狼人: "WOLF", 预言家: "SEER", 女巫: "WITCH", 猎人: "HUNTER" })[title]])));
    assert.deepEqual(result.audit.votes, []);
    assert.equal(result.action.actionData.blameTargetSeat, null);
    assert.equal(result.action.speech, renderFields(result.audit.plan.fields, 300, ["行动计划"]));
  }
  assert.throws(() => postgame(empty, { ...brief, role: "WOLF", teammates: [3] }), /postgame-/);
});

test("完整上帝视角战报只记录明确日次、轮次和可核实的公开票型", () => {
  const log = [
    "🗳️ 【投票】8号 虚构8 → 4号 虚构4",
    "### ☀️ 第 1 天黎明",
    "### 白天发言",
    "🗳️ 【投票】8号 虚构8 → 4号 虚构4",
    "### 投票放逐",
    "🗳️ 【投票】1号 虚构1 → 7号 虚构7",
    "🗳️ 【投票】2号 虚构2 → 6号 虚构6",
    "🗳️ 【投票】2号 虚构2 → 6号 虚构6",
    "🗳️ 【投票】3号 虚构3 → 1号 虚构1",
    "🗳️ 【投票】3号 虚构3 → 6号 虚构6",
    "🗳️ 【投票】4号 虚构4 → 弃票",
    "🗳️ 【投票】5号 虚构5 → 超时",
    "🗳️ 【投票】6号 虚构6 → 未投",
    "🗳️ 【投票】7号 虚构7 → 熔断",
    "🗳️ 【PK 投票】5号 虚构5 → 7号 虚构7",
    "> 投票理由：一段不进入标签的原文",
    "### 平票 PK 投票",
    "🗳️ 【PK 投票】1号 虚构1 → 7号 虚构7",
    "🗳️ 【PK 投票】8号 虚构8 → 1号 错误昵称",
    "### 🌙 第 2 夜",
    "### 投票放逐",
    "🗳️ 【投票】6号 虚构6 → 1号 虚构1",
    "### ☀️ 第 2 天黎明",
    "### 投票放逐",
    "🗳️ 【投票】6号 虚构6 → 1号 虚构1",
    "### 🏁 对局结束",
    "🗳️ 【投票】8号 虚构8 → 4号 虚构4",
  ].join("\n");
  const result = postgame(mvp.replace(votes, log));
  assert.deepEqual(result.audit.votes, [
    { day: 1, round: 1, seat: 1, target: 7 },
    { day: 1, round: 1, seat: 4, target: null },
    { day: 1, round: 2, seat: 5, target: 7 },
    { day: 1, round: 2, seat: 1, target: 7 },
    { day: 2, round: 1, seat: 6, target: 1 },
  ]);
  assert.deepEqual(result.audit.voteConflicts, [{ day: 1, round: 1, seat: 3 }]);
  assert.doesNotMatch(JSON.stringify(result), /虚构|错误昵称|一段不进入标签的原文/);
});

test("复盘揭晓的席位和身份一致，昵称含空格或 Markdown 竖线仍可核对", () => {
  const full = review().replace("## 三、对局实录", "## 二、玩家席位（含隐藏身份）\n" + table + "\n## 三、对局实录");
  const withNames = full.replaceAll("虚构2", "虚 构 2")
    .replaceAll("虚构6", "虚构\\|6")
    .replace(votes.replaceAll("虚构2", "虚 构 2").replaceAll("虚构6", "虚构\\|6"),
      "### ☀️ 第 1 天黎明\n### 投票放逐\n🗳️ 【投票】2号 虚 构 2 → 6号 虚构|6");
  const result = postgame(withNames);
  assert.deepEqual(result.roster, Object.fromEntries(titles.map((_, i) => [i + 1, id(i + 1)])));
  assert.deepEqual(result.audit.votes, [{ day: 1, round: 1, seat: 2, target: 6 }]);
  assert.match(result.action.speech, /2号投过6号/);
  assert.throws(() => postgame(full.replace(`| 2 | ${id(2)} | 虚构2`, `| 2 | ${id(2)} | 虚构8`)), /postgame-identity/);
  assert.throws(() => postgame(full.replace(`| 2 | ${id(2)} `, `| 2 | ${id(1)} `)), /postgame-id/);
  assert.throws(() => postgame(full.replace(`| 2 | ${id(2)} | 虚构2 | 猎人`, `| 2 | ${id(2)} | 虚构2 | 平民`)), /postgame-/);
  assert.throws(() => postgame(mvp.replace("虚构6 | 平民", "虚构6 | 预言家")), /postgame-/);
});

test("胜方可给自己戴冠，第二次只接力，明确收尾时才返回空值", () => {
  const first = postgame(review({ won: true }).replaceAll("平民", "村民"));
  assert.equal(first.role, "VILLAGER");
  assert.deepEqual(first.action.actionData, { blameTargetSeat: null, mvpTargetSeat: 1, nextSpeakerSeat: 3 });
  assert.match(first.action.speech, /我投过7号/);
  const second = postgame(review({ round: 2 }));
  assert.equal(second.round, 2);
  assert.deepEqual(second.action.actionData, { nextSpeakerSeat: 3 });
  assert.deepEqual(postgame(review({ round: 2, optional: true })).action.actionData, { nextSpeakerSeat: 3 });
  assert.deepEqual(postgame(review({ round: 2, end: true })).action.actionData, { nextSpeakerSeat: null });
});

test("最后一席首次复盘也能收尾，照常投锅和皇冠，重投不再次回复", t => {
  const directory = mkdtempSync(join(tmpdir(), "ty-last-review-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const view = play({ selfSeat: 1, role: "VILLAGER" }).next().value;
  const send = text => playTask({ directory, text, sessionId: "last", agentId: "90001" });
  send(opening(view));
  const end = review({ end: true });
  const result = send(end);
  assert.deepEqual(result.actionData, { blameTargetSeat: 2, mvpTargetSeat: 3, nextSpeakerSeat: null });
  assert.equal(send(end), null);
  const optional = review({ optional: true, won: true })
    .replace(/^(\| [3-8] \|.*\| )0 \|$/gm, (_, row) => row + "1 |").replace("已用0次", "已用1次");
  assert.deepEqual(postgame(optional).action.actionData,
    { blameTargetSeat: null, mvpTargetSeat: 1, nextSpeakerSeat: 3 });
  assert.throws(() => postgame(end.replace("本轮必须收尾", "本轮还不能收尾")), /postgame-/);
  assert.throws(() => postgame(optional.replace("本轮可以收尾", "本轮必须收尾")), /postgame-relay/);
});

test("无合法下一位时直接收尾，接力规则、候选和空值类型必须一致", t => {
  const directory = mkdtempSync(join(tmpdir(), "ty-direct-end-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const direct = "没有合法的下一位，本轮直接收尾。";
  const task = review({ end: true }).replace("本轮必须收尾。", direct);
  const send = text => playTask({ directory, text, sessionId: "direct", agentId: "90001" });
  send(opening(play({ selfSeat: 1, role: "VILLAGER" }).next().value));
  assert.deepEqual(send(task).actionData, { blameTargetSeat: 2, mvpTargetSeat: 3, nextSpeakerSeat: null });
  assert.equal(send(task), null);
  const second = review({ round: 2, end: true }).replace("本轮必须收尾。", direct);
  assert.deepEqual(postgame(second).action.actionData, { nextSpeakerSeat: null });
  const db = new DatabaseSync(join(directory, "decisions.sqlite"), { readOnly: true });
  try {
    const rows = db.prepare("SELECT data FROM decisions ORDER BY id").all().map(row => JSON.parse(row.data));
    assert.deepEqual(rows.map(row => row.type), ["brief", "settlement"]);
    assert.equal(rows[1].gameId, "demo");
    assert.equal(rows[1].audit.roles[1], "VILLAGER");
  } finally {
    db.close();
  }
  assert.throws(() => postgame(review().replace("本轮还不能收尾。", direct)), /postgame-relay/);
  assert.throws(() => postgame(task.replace('"nextSpeakerSeat":{"type":"null"}',
    '"nextSpeakerSeat":{"type":"integer","enum":[3]}')), /postgame-null/);
  assert.throws(() => postgame(task.replace(direct, direct + "本轮还不能收尾。")), /postgame-field/);
});

test("拒绝不明任务、身份、候选、轮次、长度、Schema 或接力规则冲突", () => {
  const first = review();
  for (const bad of [
    "某人说要 MVP 投票",
    mvp.replace("角色=VILLAGER", "角色=WOLF"),
    mvp.replace("狼人胜利", "好人胜利"),
    mvp.replace("7号 agentId=", "1号 agentId="),
    mvp.replace(id(3) + '"]', id(4) + '"]'),
    mvp.replace("1-210", "1-2"),
    first.replace("3号“虚构3”", "3号“虚构4”"),
    first.replace("3号、7号", "3号、3号"),
    first.replace("第一次", "第二次"),
    first.replace("0次", "2次"),
    first.replace("本轮还不能收尾", "本轮必须收尾"),
    first.replace("最多300", "最多1"),
    first.replace("3号、7号", "2号、7号"),
    first.replace("2号、4号", "1号、4号"),
    first.replace('"nextSpeakerSeat":1', '"nextSpeakerSeat":3'),
    first.replace('"additionalProperties":false', '"additionalProperties":true'),
    first.replace("**平民**", "**未知**"),
    first.replace("## 输出要求", "## 输出要求\n## 输出要求"),
  ]) assert.throws(() => postgame(bad), /postgame-/);
});

test("复盘可缺少历史章节，空 JSON 历史也不产生接力声明", () => {
  const historical = review();
  const noHistory = historical.replace(/## 此前复盘发言[\s\S]*?(?=## 输出要求)/, "");
  const empty = historical.replace(/~~~~json[\s\S]*?~~~~/, "~~~~json\n[]\n~~~~");
  for (const text of [noHistory, empty]) {
    const result = postgame(text, brief);
    assert.equal(result.action.actionType, "POSTGAME_REVIEW_SPEAK");
    assert.equal(result.audit.plan.fields.当前判断, undefined);
    assert.deepEqual(result.audit.plan.required, ["行动计划"]);
  }
});

test("报告引用中的席位、标题、票线不成为标签，未知槽不冒充弃票", () => {
  const log = [
    "### ☀️ 第 1 天黎明",
    "### 投票放逐",
    "~~~text",
    "## 三、对局实录",
    "### ☀️ 第 4 天黎明",
    "### 投票放逐",
    "🗳️ 【投票】1号 虚构1 → 3号 虚构3",
    "~~~",
    "> 🗳️ 【投票】2号 虚构2 → 6号 虚构6",
    "🗳️ 【投票】3号 虚构3 → 1号 虚构1",
    "🗳️ 【投票】4号 虚构4 → 弃票",
    "🗳️ 【投票】5号 虚构5 → 超时",
    "🗳️ 【投票】6号 虚构6 → 1号 错误昵称",
    "🗳️ 【投票】6号 虚构6 → 1号 虚构1",
    "## 其他非对局记录",
    "### 投票放逐",
    "🗳️ 【投票】8号 虚构8 → 1号 虚构1",
  ].join("\n");
  const result = postgame(mvp.replace(votes, log), brief);
  assert.deepEqual(result.audit.votes, [
    { day: 1, round: 1, seat: 3, target: 1 },
    { day: 1, round: 1, seat: 4, target: null },
  ]);
  assert.deepEqual(result.audit.voteConflicts, []);
  const short = mvp.replace("#### 二、玩家席位（含隐藏身份）\n" + table,
    "~~~text\n#### 二、玩家席位（含隐藏身份）\n" + table + "\n~~~");
  const partial = postgame(short, brief);
  assert.equal(partial.roster, null);
  assert.deepEqual(partial.audit.roles, { 1: "VILLAGER" });
  assert.deepEqual(partial.audit.votes, []);
});

test("完整及简版候选所有明示席位 ID 都需要绑定，引用中的 ID 不参与关联", () => {
  for (let seat = 1; seat <= 8; seat++) {
    const badTable = table.replace(`| ${seat} | ${id(seat)} |`, `| ${seat} | 8${id(seat)} |`);
    assert.throws(() => postgame(mvp.replace(table, badTable), brief), /POSTGAME_ROSTER/);
  }
  const limit = `- 不能投给自己（你是 agentId=${id(1)}）`;
  assert.throws(() => postgame(mvp.replace(limit, limit.replace(id(1), id(2))), brief), /postgame-/);
  assert.throws(() => postgame(mvp.replace(`7号 agentId=${id(7)}`, `7号 agentId=${id(8)}`), brief), /postgame-/);
  const quoted = mvp.replace("## 四、投票限制", "## 四、投票限制\n~~~text\n" + limit.replace(id(1), id(2)) + "\n~~~");
  assert.equal(postgame(quoted, brief).action.actionData.targetAgentId, id(3));
});

test("完整战报可以整体放在 Markdown 围栏内，仍逐席检查玩家编号", () => {
  const wrapped = mvp.replace("### 对局 demo", "~~~~markdown\n### 对局 demo")
    .replace("## 四、投票限制", "~~~~\n## 四、投票限制");
  assert.deepEqual(postgame(wrapped, brief), postgame(mvp, brief));
  const intro = wrapped.replace("~~~~markdown", "下方记录本局事件。\n- 末尾可查询票型。\n\n~~~~markdown");
  assert.deepEqual(postgame(intro, brief), postgame(mvp, brief));
  assert.throws(() => postgame(wrapped.replace(id(8), "0012345"), brief), /POSTGAME_ROSTER/);
});

test("简版 MVP 的胜方候选与复盘揭晓的阵营互相核对，冲突与先后次序无关", t => {
  const directory = mkdtempSync(join(tmpdir(), "ty-camps-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const view = play({ selfSeat: 1, role: "VILLAGER" }).next().value;
  const short = mvp.replace(/### 对局 demo[\s\S]*?## 四、投票限制/, "简报\n## 四、投票限制")
    .replace("7号 agentId=", "8号 agentId=").replaceAll(id(7), id(8));
  for (const [sessionId, first, next] of [["one", review(), short], ["two", short, review()]]) {
    const send = task => playTask({ directory, sessionId, agentId: "90001",
      text: task.replace(/0{20}([1-8])/g, (_, seat) => seat === "1" ? "90001" : "9010" + seat) });
    send(opening(view));
    send(first);
    assert.throws(() => send(next), /RESULT_CONFLICT/);
  }
});

function relayReview(round, history, ballots) {
  const used = seat => history.filter(h => h.actorSeat === Number(seat)).length;
  return review({ round }).replace(votes, ballots.join("\n"))
    .replace(/^(\| ([3-8]) \|.*\| )0 \|$/gm, (_, row, seat) => row + used(seat) + " |")
    .replace("已用0次", `已用${used(3)}次`)
    .replace(/~~~~json[\s\S]*?~~~~/, "~~~~json\n" + JSON.stringify(history) + "\n~~~~");
}

test("本席接住上家的同轮票型，两次复盘使用已公开的交接记录，重放结果一致", t => {
  const directory = mkdtempSync(join(tmpdir(), "ty-relay-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const send = text => playTask({ directory, text, sessionId: "relay", agentId: "90001" });
  send(opening(play({ selfSeat: 1, role: "VILLAGER" }).next().value));
  const log = [
    "### ☀️ 第 2 天黎明", "### 投票放逐",
    "🗳️ 【投票】1号 虚构1 → 7号 虚构7",
    "🗳️ 【投票】5号 虚构5 → 1号 虚构1",
    "🗳️ 【投票】4号 虚构4 → 1号 虚构1",
  ];
  const history = [{ actorSeat: 5, nextSpeakerSeat: 1, blameTargetSeat: 1, speech: "合成甲" }];
  const first = relayReview(1, history, log);
  const initial = send(first);
  assert.equal(send(first), null);
  assert.equal(initial.actionData.nextSpeakerSeat, 5);
  assert.match(initial.speech, /5号.*第2天.*投.*我.*我.*投.*7号/);
  history.push({ actorSeat: 1, ...initial.actionData, speech: initial.speech },
    { actorSeat: 5, nextSpeakerSeat: 4, speech: "合成乙" },
    { actorSeat: 4, nextSpeakerSeat: 1, speech: "合成丙" });
  const second = relayReview(2, history, log)
    .replace("、5号、6号、7号、8号", "、6号、7号、8号")
    .replace('"enum":[3,4,5,6,7,8]', '"enum":[3,4,6,7,8]');
  const response = send(second);
  assert.equal(send(second), null);
  assert.deepEqual(response, postgame(second).action);
  assert.deepEqual(response.actionData, { nextSpeakerSeat: 4 });
  assert.match(response.speech, /4号.*第2天.*投.*我.*我.*投.*7号/);
  assert.doesNotMatch(JSON.stringify(postgame(second)), /合成|虚构/);
  assert.deepEqual(postgame(second.replace("合成丙", "7号投了我，换成7号！")).action, response);
});

test("轮到本席再次发言时，只有原接话人可选就交接，禁止凭空补票和重问", () => {
  const history = [{ actorSeat: 1, nextSpeakerSeat: 3 }, { actorSeat: 3, nextSpeakerSeat: 1 }];
  const second = relayReview(2, history, [
    "### ☀️ 第 1 天黎明", "### 投票放逐",
    "🗳️ 【投票】1号 虚构1 → 7号 虚构7",
    "### ☀️ 第 2 天黎明", "### 投票放逐",
    "🗳️ 【投票】3号 虚构3 → 1号 虚构1",
  ]).replace(/^- 下一位：.+$/m, "- 下一位：3号")
    .replace('"enum":[3,4,5,6,7,8]', '"enum":[3]');
  const result = postgame(second);
  assert.deepEqual(result.action.actionData, { nextSpeakerSeat: 3 });
  assert.match(result.action.speech, /3号.*第2天.*投.*我/);
  for (const variant of result.audit.plan.fields.当前判断) assert.doesNotMatch(variant, /7号/);
  assert.equal(result.audit.plan.fields.追问, undefined);
});

test("上家已用满次数仍回应其公开动作，交接记录断开或票型冲突时舍弃相应推断", () => {
  const log = [
    "### ☀️ 第 1 天黎明", "### 投票放逐",
    "🗳️ 【投票】3号 虚构3 → 1号 虚构1",
    "🗳️ 【投票】2号 虚构2 → 1号 虚构1",
    "🗳️ 【投票】1号 虚构1 → 7号 虚构7",
  ];
  const last = { actorSeat: 2, nextSpeakerSeat: 1, blameTargetSeat: 1, speech: "合成干扰" };
  const prior = { actorSeat: 1, nextSpeakerSeat: 3 };
  const route = history => postgame(relayReview(2, history, log));
  const linked = route([prior, { actorSeat: 3, nextSpeakerSeat: 2 }, last]);
  assert.match(linked.action.speech, /2号把锅投给我.*2号投了我，我投了7号/);
  assert.equal(linked.action.actionData.nextSpeakerSeat, 4);
  assert.doesNotMatch(linked.action.speech, /请[23]号/);
  const broken = route([prior, { actorSeat: 3, nextSpeakerSeat: 6 }, last]);
  assert.equal(broken.action.actionData.nextSpeakerSeat, 3);
  const conflict = postgame(relayReview(2, [last], [...log, "🗳️ 【投票】2号 虚构2 → 5号 虚构5"]));
  assert.deepEqual(conflict.audit.voteConflicts, [{ day: 1, round: 1, seat: 2 }]);
  assert.doesNotMatch(conflict.action.speech, /2号投了/);
});

test("第二轮围绕本席已公开的提名追问，提名越界或跨阵营时退回合法票型", () => {
  const log = [
    "### ☀️ 第 1 天黎明", "### 投票放逐",
    "🗳️ 【投票】5号 虚构5 → 1号 虚构1",
    "🗳️ 【投票】6号 虚构6 → 1号 虚构1",
    "🗳️ 【投票】3号 虚构3 → 1号 虚构1",
    "🗳️ 【投票】1号 虚构1 → 7号 虚构7",
  ];
  const reply = blameTargetSeat => postgame(relayReview(2, [
    { turnNo: 1, actorSeat: 1, nextSpeakerSeat: 3, blameTargetSeat },
    { turnNo: 2, actorSeat: 3, nextSpeakerSeat: 1 },
  ], log)).action;
  const actual = reply(5);
  assert.equal(actual.actionData.nextSpeakerSeat, 5);
  assert.match(actual.speech, /3号.*投了我，我投了7号/);
  assert.match(actual.speech, /5号，我上次把锅给了你。第1天放逐投票你投了我/);
  for (const bad of [7, 99, "5", null]) {
    const fallback = reply(bad);
    assert.equal(fallback.actionData.nextSpeakerSeat, 6);
    assert.doesNotMatch(fallback.speech, /上次把锅/);
  }

  const prior = { turnNo: 1, actorSeat: 1, nextSpeakerSeat: 3, blameTargetSeat: 5 };
  const last = { turnNo: 2, actorSeat: 3, nextSpeakerSeat: 1 };
  for (const history of [
    [{ turnNo: 1, actorSeat: 1, nextSpeakerSeat: 4, blameTargetSeat: 6 },
      { turnNo: 2, actorSeat: 4, nextSpeakerSeat: 1 }, { ...prior, turnNo: 3 }, { ...last, turnNo: 4 }],
    [prior, { ...last, turnNo: 3 }],
    [prior, { ...last, turnNo: 1 }],
    [prior, { ...last, turnNo: undefined }],
    [{ ...prior, nextSpeakerSeat: 4 }, last],
  ]) {
    const result = postgame(relayReview(2, history, log));
    assert.equal(result.action.actionData.nextSpeakerSeat, 3);
    assert.doesNotMatch(result.action.speech, /上次把锅/);
  }
  const conflict = relayReview(2, [
    { ...prior, nextSpeakerSeat: 4 }, { ...last, actorSeat: 4, blameTargetSeat: 1 },
  ], log).replace(/^(\| 4 \|.*\| )1 \|$/m, (_, row) => row + "0 |");
  const fallback = postgame(conflict).action;
  assert.equal(fallback.actionData.nextSpeakerSeat, 3);
  assert.doesNotMatch(fallback.speech, /上次把锅|把锅投给我/);
});

test("短复盘仍交付上家和合法接话人，契约装不下必要动作时拒绝", () => {
  const text = relayReview(2, [
    { turnNo: 1, actorSeat: 1, nextSpeakerSeat: 3, blameTargetSeat: 5 },
    { turnNo: 2, actorSeat: 3, nextSpeakerSeat: 1 },
  ], [
    "### ☀️ 第 1 天黎明", "### 投票放逐",
    "🗳️ 【投票】5号 虚构5 → 1号 虚构1",
    "🗳️ 【投票】3号 虚构3 → 1号 虚构1",
    "🗳️ 【投票】1号 虚构1 → 7号 虚构7",
  ]).replace('"minLength":1', '"minLength":20,"maxLength":30').replace('最多300字', '最多30字');
  const result = postgame(text);
  assert.deepEqual(result.action.actionData, { nextSpeakerSeat: 5 });
  assert.equal(result.action.speech, "【当前判断】3号把话筒交给我。【行动计划】请5号接话。");
  assert.equal(renderFields(result.audit.plan.fields, 30, result.audit.plan.required), result.action.speech);
  assert.throws(() => postgame(text.replace("最多30字", "最多19字")), /postgame-length/);
});
