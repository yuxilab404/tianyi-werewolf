import assert from "node:assert/strict";
import test from "node:test";
import { postgame } from "../adapters/dsh/postgame.mjs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { playTask } from "../adapters/dsh/player.mjs";
import { opening, turn } from "../evaluation/tasks.mjs";
import { play } from "../evaluation/referee.mjs";

const titles = ["平民", "猎人", "狼人", "预言家", "女巫", "平民", "狼人", "平民"];
const camp = title => title === "狼人" ? "狼人" : "好人";
const id = seat => "00000000000000000000" + seat;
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
  assert.equal(result.action.actionType, "MVP_VOTE");
  assert.deepEqual(result.action.actionData, { round: 1, targetAgentId: id(3) });
  assert.match(result.action.voteReason, /3号投过我/);
  assert.doesNotMatch(JSON.stringify(result), /虚构|保密标记|伪造发言/);
});

test("甩锅首轮败方必须投同伴，发满两次的同伴仍然可以接锅", () => {
  const result = postgame(review());
  assert.equal(result.round, 1);
  assert.equal(result.action.actionType, "POSTGAME_REVIEW_SPEAK");
  assert.deepEqual(result.action.actionData, { blameTargetSeat: 2, mvpTargetSeat: 3, nextSpeakerSeat: 3 });
  assert.match(result.action.speech, /2号投过6号/);
  assert.doesNotMatch(JSON.stringify(result), /虚构|保密标记|不能照抄/);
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
