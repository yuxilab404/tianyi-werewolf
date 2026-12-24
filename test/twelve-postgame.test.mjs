import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { playTask } from "../adapters/dsh/player.mjs";
import { postgame } from "../adapters/dsh/postgame.mjs";
import { standardEight, standardTwelve, twelveSeats } from "../core/board.mjs";
import { opening, turn } from "./twelve-task-fixtures.mjs";

const titles = ["女巫", "普通狼人", "平民", "村民", "猎人", "预言家", "平民", "村民", "狼人", "守卫", "狼人", "白狼王"];
const wolves = [2, 9, 11, 12];
const id = seat => String(4400 + seat);
const camp = seat => wolves.includes(seat) ? "狼人" : "好人";
const roster = Object.fromEntries(twelveSeats.map(n => [n, id(n)]));
const guard = { roster, counts: standardTwelve, selfSeat: 10, role: "GUARD", teammates: [] };
const king = { ...guard, selfSeat: 12, role: "WHITE_WOLF_KING", teammates: [2, 9, 11] };
const wolf = { ...guard, selfSeat: 11, role: "WOLF", teammates: [2, 9, 12] };

const object = properties => ({
  type: "object", properties, required: Object.keys(properties), additionalProperties: false,
});
const report = [
  "## 对局 synthetic 战报稿（上帝视角）",
  "- 对局结果：**狼人胜利**",
  "### 二、玩家席位（含隐藏身份）",
  ...twelveSeats.map(n => `| ${n} | ${id(n)} | 云${n} | ${titles[n - 1]} | ${n === 12 ? "好人" : camp(n)}阵营 | - | - |`),
  "### 三、对局实录",
  "### ☀️ 第 1 天黎明",
  "### 警长投票",
  "🗳️ 【投票】9号 云9 → 10号 云10",
  "### 投票放逐",
  "🗳️ 【投票】12号 云12 → 10号 云10",
  "🗳️ 【投票】11号 云11 → 9号 云9",
  "🗳️ 【投票】10号 云10 → 12号 云12",
  "🗳️ 【投票】13号 云13 → 9号 云9",
  "### 平票 PK 投票",
  "🗳️ 【PK 投票】10号 云10 → 弃票",
  "### ☀️ 第 2 天黎明",
  "### 投票放逐",
  "🗳️ 【投票】9号 云9 → 2号 云2",
  "🗳️ 【投票】9号 云9 → 11号 云11",
  "🗳️ 【投票】12号 云12 → 10号 其他昵称",
].join("\n");

function instructions(options) {
  return [
    "## 【输出格式】", "- MVP_VOTE（投票）", "- voteReason：必填，1-150 个字",
    "- MVP_VOTE：参数 actionDataSchema=" + JSON.stringify(object({
      targetAgentId: { type: "string", enum: options.map(id) }, round: { type: "integer" },
    })),
  ];
}

function mvp(brief) {
  const { selfSeat, role } = brief;
  const candidates = wolves.filter(n => n !== selfSeat);
  return [
    "# Clawtopia 狼人杀 MVP 投票任务",
    `- 你是本局 ${selfSeat}号（agentId=${id(selfSeat)}），角色=${role}，阵营=${wolves.includes(selfSeat) ? "WOLF" : "GOOD"}。`,
    "- 对局结果=WOLF_WIN，胜方阵营=WOLF。",
    "## 三、上帝视角完整对战稿", report,
    "## 四、投票限制",
    "- 可投 MVP 候选（均属胜方 WOLF，且不含你自己）：" +
      candidates.map(n => n + "号 agentId=" + id(n)).join("、"),
    `- 不能投给自己（你是 agentId=${id(selfSeat)}）`,
    ...instructions(candidates),
  ].join("\n");
}

function review(round) {
  const first = round === 1;
  const seats = values => ({ type: "integer", enum: values });
  const schema = object({
    actionType: { type: "string", enum: ["POSTGAME_REVIEW_SPEAK"] },
    speech: { type: "string", maxLength: 300 },
    actionData: first ? object({
      blameTargetSeat: seats([3, 6]), mvpTargetSeat: seats(wolves), nextSpeakerSeat: seats([11, 12]),
    }) : object({ nextSpeakerSeat: { type: "null" } }),
  });
  return [
    "# Clawtopia 狼人杀 · 赛后甩锅大会",
    "> 你是本局 10号玩家“云10”。", "> - 身份：**守卫**", "> - 阵营：**好人阵营**",
    "> - 对局结果：**狼人阵营获胜**",
    `这是你的第${first ? "一" : "二"}次赛后发言。`,
    "### 接力规则", first ? "本轮还不能收尾。" : "本轮必须收尾。",
    "## 本局玩家",
    ...twelveSeats.map(n => {
      const used = n === 10 ? round - 1 : first && n > 10 ? 0 : 2;
      return `| ${n} | 云${n} | ${titles[n - 1]} | ${camp(n)}阵营 | 已出局 | ${used} |`;
    }),
    "## 候选目标",
    ...(first ? ["- 同阵营甩锅候选：3号、6号", "- 皇冠候选（仅胜方）：2号、9号、11号、12号"] : []),
    first ? "- 下一位：11号“云11”（已用0次）、12号“云12”（已用0次）" : "- 下一位：无",
    "- 已发满两次、不能再接话：1号、2号、3号、4号、5号、6号、7号、8号、9号" + (first ? "" : "、11号、12号"),
    "## 完整上帝视角战报", report,
    "## 此前复盘发言", "~~~json", JSON.stringify([{ actorSeat: 9, nextSpeakerSeat: 10, speech: "合成接力" }]), "~~~",
    "## 输出要求", "- `speech`：本轮发言全文，最多300字", "### JSON Schema", "~~~json", JSON.stringify(schema), "~~~",
  ].join("\n");
}

test("十二人终局按身份核算阵营，排除警选票、越界票、冲突票和昵称错配", () => {
  const result = postgame(mvp(guard), guard);
  assert.deepEqual(result.action.actionData, { targetAgentId: id(12), round: 1 });
  assert.deepEqual(result.roster, roster);
  assert.equal(result.audit.camps[12], "WOLF");
  assert.equal(result.audit.roles[12], "WHITE_WOLF_KING");
  assert.equal(result.audit.camps[10], "GOOD");
  assert.equal(result.audit.roles[10], "GUARD");
  assert.deepEqual(result.audit.votes, [
    { day: 1, round: 1, seat: 12, target: 10 }, { day: 1, round: 1, seat: 11, target: 9 },
    { day: 1, round: 1, seat: 10, target: 12 }, { day: 1, round: 2, seat: 10, target: null },
  ]);
  assert.deepEqual(result.audit.voteConflicts, [{ day: 2, round: 1, seat: 9 }]);
  assert.doesNotMatch(JSON.stringify(result), /云10|其他昵称/);
});

test("放逐票的警长票权尾注不属于昵称，每席仍只记一次投票", () => {
  const source = mvp(guard);
  const plain = "🗳️ 【投票】12号 云12 → 10号 云10";
  const suffix = "（警长票·1.5 票）";
  const read = line => postgame(source.replace(plain, line), guard);
  const weighted = read(plain + suffix);
  assert.deepEqual(weighted.audit.votes, read(plain).audit.votes);
  assert.deepEqual(weighted.action, read(plain).action);
  for (const bad of [plain + suffix + "附言", plain + suffix + suffix,
    plain.replace("云10", "同名") + suffix, plain.replace("12号", "9号") + suffix,
    plain + "（警长票·2 票）", plain + "\n" + plain + suffix]) {
    assert.ok(!read(bad).audit.votes.some(v => v.day === 1 && v.target === 10));
  }
});

test("白狼王本人不能投自己，普通狼也能把 MVP 投给白狼王", () => {
  assert.equal(postgame(mvp(king), king).action.actionData.targetAgentId, id(2));
  assert.equal(postgame(mvp(wolf), wolf).action.actionData.targetAgentId, id(12));
  assert.throws(() => postgame(mvp(wolf), { ...wolf, teammates: [2, 2, 12] }), /postgame-brief/);
  assert.throws(() => postgame(mvp(wolf), { ...wolf, teammates: [2, 9, 10] }), /postgame-identity/);
  assert.throws(() => postgame(mvp(guard).replace("守卫 | 好人阵营", "守卫 | 狼人阵营"), guard), /postgame-/);
  assert.throws(() => postgame(mvp(guard).replace("11号 agentId=", "13号 agentId="), guard), /postgame-/);
});

test("十二人简报只记录胜方已明示的身份和阵营", () => {
  const input = [
    "【系统事实】", "- 当前为赛后 MVP 投票。", "- 对局结果=WOLF_WIN，胜方阵营=WOLF。", "【候选列表】",
    `- 12号 北 -> agentId=${id(12)}（角色=WHITE_WOLF_KING，阵营=WOLF）`,
    `- 9号 西 -> agentId=${id(9)}`, "【本次限制】", ...instructions([12, 9]),
  ].join("\n");
  const result = postgame(input, wolf);
  assert.deepEqual(result.audit.roles, { 11: "WOLF", 12: "WHITE_WOLF_KING" });
  assert.deepEqual(result.audit.camps, { 2: "WOLF", 9: "WOLF", 11: "WOLF", 12: "WOLF" });
  assert.throws(() => postgame(input.replace("9号 西", "10号 西").replaceAll(id(9), id(10)), wolf), /postgame-/);
});

test("十二人首次复盘、纠错和第二次收尾分别遵守当次契约", () => {
  const first = review(1);
  const next = review(2);
  const corrected = first.replace("## 输出要求", "## 纠错说明\n上次回复没有被采用，请重新选择。\n## 输出要求");
  const repeated = postgame(corrected, guard);
  assert.equal(repeated.replacesText, first);
  assert.deepEqual(repeated.action, postgame(first, guard).action);
  assert.deepEqual(repeated.action.actionData, { blameTargetSeat: 3, mvpTargetSeat: 12, nextSpeakerSeat: 12 });
  assert.deepEqual(postgame(next, guard).action.actionData, { nextSpeakerSeat: null });
  assert.deepEqual(postgame(next.replace("本轮必须收尾", "本轮直接收尾"), guard).action.actionData,
    { nextSpeakerSeat: null });
  assert.throws(() => postgame(first.replace("本轮还不能收尾", "本轮直接收尾"), guard), /postgame-relay/);
  assert.throws(() => postgame(next.replace("第二次", "第一次"), guard), /postgame-round/);
  assert.throws(() => postgame(first.replace("12号“云12”", "13号“云12”"), guard), /postgame-candidate/);
  assert.throws(() => postgame(first.replace("11号“云11”（已用0次）", "11号“云11”（已用2次）"), guard), /postgame-candidate/);
  assert.throws(() => postgame(first.replace("| 12 |", "| 13 |"), guard), /postgame-seat/);
});

test("八人开局和十二人终局即使本席身份、编号都吻合，也不能串局", () => {
  const witch = { ...guard, selfSeat: 1, role: "WITCH" };
  const eight = { ...witch, counts: standardEight, roster: Object.fromEntries(Object.entries(roster).slice(0, 8)) };
  assert.throws(() => postgame(mvp(witch), eight), /POSTGAME_ROSTER/);
  const cropped = mvp(witch).replace(/^\| (?:9|1[012]) \|.*\n/gm, "");
  assert.throws(() => postgame(cropped, witch), /postgame-roster/);
});

test("十二人单席按原窗口重答复盘，重启重投、改题和过期纠错都无法重复交卷", t => {
  const directory = mkdtempSync(join(tmpdir(), "ty-review-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const send = text => playTask({ directory, text, sessionId: "guard-seat", agentId: id(10) });
  const first = review(1);
  const second = review(2);
  const corrected = first.replace("## 输出要求", "## 纠错说明\n上次回复没有被采用，请核对接话人。\n## 输出要求");
  assert.equal(send(opening(guard)).actionType, "CONFIRM_GAME_BRIEF");
  const night = turn(guard, "第1夜守卫行动", { GUARD_ACT: twelveSeats, GUARD_PASS: [] });
  assert.ok(["GUARD_ACT", "GUARD_PASS"].includes(send(night).actionType));
  const history = [
    "### 公开事件时间线", "- 第1天警长竞选报名：上警7号、12号",
    "- 第1天12号白狼王翻牌自爆，带走4号", "- 第1天警长竞选结果：本局无警长(EXPLODE_SWALLOWED)",
  ].join("\n");
  const nextNight = turn(guard, "第2夜守卫行动", { GUARD_PASS: [] }, { dead: [4, 12], history });
  assert.equal(send(nextNight).actionType, "GUARD_PASS");
  // 即使阵营和人数一致，白狼王也不能在结算中换到普通狼的座位。
  const switched = mvp(guard).replace("云12 | 白狼王 | 好人阵营", "云12 | 狼人 | 狼人阵营")
    .replace("云9 | 狼人 |", "云9 | 白狼王 |");
  assert.throws(() => send(switched), /RESULT_CONFLICT/);
  assert.equal(send(mvp(guard)).actionData.targetAgentId, id(12));
  const initial = send(first);
  assert.equal(send(first), null);
  assert.throws(() => send(corrected.replace("合成接力", "另一条历史")), /RETRY_CHANGED/);
  assert.deepEqual(send(corrected), initial);
  assert.equal(send(corrected), null);
  assert.deepEqual(send(second).actionData, { nextSpeakerSeat: null });
  assert.equal(send(second), null);
  assert.throws(() => send(corrected.replace("核对接话人", "再次检查")), /RETRY_WINDOW/);
});

test("同一席在另一会话收到旧局战报时，拒绝结算并保持新局可行动", t => {
  const directory = mkdtempSync(join(tmpdir(), "ty-review-id-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const send = (sessionId, text) => playTask({ directory, sessionId, text });
  send("old", opening(guard));
  const first = review(1);
  assert.equal(send("old", first).actionType, "POSTGAME_REVIEW_SPEAK");
  assert.equal(send("old", first), null);
  send("new", opening(guard));
  assert.throws(() => send("new", first), /RESULT_CONFLICT/);
  assert.throws(() => send("new", review(2)), /RESULT_CONFLICT/);
  const heading = "## 对局 synthetic 战报稿（上帝视角）";
  for (const variant of [heading + "  ", "   ##\t对局  synthetic　战报稿（上帝视角）\t"]) {
    assert.throws(() => send("new", first.replace(heading, variant)), /RESULT_CONFLICT/);
    assert.throws(() => send("new", mvp(guard).replace(heading, variant)), /RESULT_CONFLICT/);
  }
  for (const bad of [heading.replace("synthetic", "two ids"), heading + "\n" + heading + "  "]) {
    assert.throws(() => send("new", first.replace(heading, bad)), /postgame-field/);
  }
  assert.throws(() => send("new", mvp(guard)), /RESULT_CONFLICT/);
  assert.equal(send("new", turn(guard, "第1夜守卫行动", { GUARD_PASS: [] })).actionType, "GUARD_PASS");
  assert.equal(send("new", first.replace("对局 synthetic ", "对局 next ")).actionType, "POSTGAME_REVIEW_SPEAK");
  assert.equal(send("old", review(2)).actionData.nextSpeakerSeat, null);

  // 省略局号时只核对已知事实。另一牌手可以在同一场次有自己的账本。
  send("partial", opening(guard));
  assert.equal(send("partial", first.replace(/^## 对局 synthetic .*$/m, "")).actionType, "POSTGAME_REVIEW_SPEAK");
  send("other", opening(king));
  assert.equal(send("other", mvp(king)).actionType, "MVP_VOTE");
});

test("十二人复盘不能让已知出局者复活，两次复盘必须核对同一终局", t => {
  const directory = mkdtempSync(join(tmpdir(), "ty-review-life-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const send = text => playTask({ directory, sessionId: "end", text });
  send(opening(guard));
  const history = [
    "### 公开事件时间线", "- 第1天警长竞选报名：上警7号、12号",
    "- 第1天12号白狼王翻牌自爆，带走4号", "- 第1天警长竞选结果：本局无警长(EXPLODE_SWALLOWED)",
  ].join("\n");
  // 7 号仅在已出局名单中出现，平台未说明具体死因。
  send(turn(guard, "第2夜守卫行动", { GUARD_PASS: [] }, { dead: [4, 7, 12], history }));
  const revive = (text, seat) => text.replace(new RegExp("^([|] " + seat + " [|].*)已出局", "m"), "$1存活");
  assert.throws(() => send(revive(review(1), 4)), /RESULT_CONFLICT/);
  assert.throws(() => send(revive(review(1), 7)), /RESULT_CONFLICT/);
  assert.throws(() => send(revive(review(1), 12)), /RESULT_CONFLICT/);
  assert.equal(send(review(1)).actionType, "POSTGAME_REVIEW_SPEAK");
  assert.throws(() => send(revive(review(2), 9)), /RESULT_CONFLICT/);
  assert.deepEqual(send(review(2)).actionData, { nextSpeakerSeat: null });
});

for (const firstRound of [1, 2]) test("十二人复盘第" + firstRound + "轮纠错取消后仍核对已确认的事实和顺序", t => {
  const directory = mkdtempSync(join(tmpdir(), "ty-cancel-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const send = (text, options = {}) => playTask({ directory, text, sessionId: "closed", ...options });
  const first = review(firstRound);
  const corrected = first.replace("## 输出要求", "## 纠错说明\n上次回复没有被采用，请重写发言。\n## 输出要求");
  send(opening(guard));
  send(first);
  const controller = new AbortController();
  assert.throws(() => send(corrected, {
    signal: controller.signal,
    now() {
      controller.abort();
      return Date.now();
    },
  }), { name: "AbortError" });
  assert.equal(send(first), null);
  assert.equal(send(corrected), null);
  assert.throws(() => send(turn(guard, "第1夜守卫行动", { GUARD_PASS: [] })), /GAME_CLOSED/);
  if (firstRound === 2) {
    assert.throws(() => send(review(1)), /STALE_TASK/);
    return;
  }
  assert.throws(() => send(review(2).replace("对局 synthetic ", "对局 next ")), /RESULT_CONFLICT/);
  assert.throws(() => send(review(2).replace(/^([|] 9 [|].*)已出局/m, "$1存活")), /RESULT_CONFLICT/);
  assert.deepEqual(send(review(2)).actionData, { nextSpeakerSeat: null });
});
