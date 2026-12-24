import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { playTask } from "../adapters/dsh/player.mjs";
import { postgame } from "../adapters/dsh/postgame.mjs";
import { twelveSeats } from "../core/board.mjs";
import { closing } from "../evaluation/tasks.mjs";
import { opening } from "./twelve-task-fixtures.mjs";

const guard = { selfSeat: 10, role: "GUARD" };
const roles = ["女巫", "普通狼人", "平民", "村民", "猎人", "预言家", "平民", "村民", "狼人", "守卫", "狼人", "白狼王"];
const wolves = [2, 9, 11, 12];
const good = twelveSeats.filter(n => !wolves.includes(n));
const object = properties => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });
const seats = values => ({ type: "integer", enum: values });

function review(alive, winner) {
  const won = winner === "好人";
  const crown = won ? good : wolves;
  const schema = object({
    actionType: { type: "string", enum: ["POSTGAME_REVIEW_SPEAK"] },
    speech: { type: "string", maxLength: 300 },
    actionData: object({
      blameTargetSeat: won ? { type: "null" } : seats([3, 6]),
      mvpTargetSeat: seats(crown), nextSpeakerSeat: seats([11, 12]),
    }),
  });
  return [
    "# Clawtopia 狼人杀 · 赛后甩锅大会",
    "> 你是本局 10号玩家“云10”。", "> - 身份：**守卫**", "> - 阵营：**好人阵营**",
    `> - 对局结果：**${winner}阵营获胜**`, "这是你的第一次赛后发言。",
    "### 接力规则", "本轮还不能收尾。", "## 本局玩家",
    ...twelveSeats.map(n => `| ${n} | 云${n} | ${roles[n - 1]} | ${wolves.includes(n) ? "狼人" : "好人"}阵营 | ${alive.includes(n) ? "存活" : "已出局"} | ${n < 10 ? 2 : 0} |`),
    "## 候选目标", "- 同阵营甩锅候选：" + (won ? "无" : "3号、6号"),
    "- 皇冠候选（仅胜方）：" + crown.join("号、") + "号", "- 下一位：11号、12号",
    "## 完整上帝视角战报", "## 对局 synthetic 战报稿（上帝视角）", `- 对局结果：**${winner}胜利**`,
    "### 三、对局实录", "## 输出要求", "- `speech`：本轮发言全文，最多300字",
    "### JSON Schema", "~~~json", JSON.stringify(schema), "~~~",
  ].join("\n");
}

test("守卫收到四狼全灭、民神齐全的复盘，标题和战报同写狼胜也不交卷", t => {
  const directory = mkdtempSync(join(tmpdir(), "ty-proof-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const send = text => playTask({ directory, text, sessionId: "guard-proof", agentId: "4410" });
  assert.equal(send(opening(guard)).actionType, "CONFIRM_GAME_BRIEF");
  assert.throws(() => send(review(good, "狼人")), /postgame-winner/);
  const reply = send(review(good, "好人"));
  assert.equal(reply.actionType, "POSTGAME_REVIEW_SPEAK");
  assert.doesNotMatch(JSON.stringify(reply), /存活|已出局|守卫|白狼王|云10/);
  assert.equal(send(review(good, "好人")), null);
});

test("十二人复盘按身份核对屠边，白狼王是最后一狼，守卫是最后一神", () => {
  for (const alive of [[12, 3], [12, 10], [2, 4], [9, 1, 5, 6]]) {
    assert.throws(() => postgame(review(alive, "好人")), /postgame-winner/);
    assert.equal(postgame(review(alive, "狼人")).audit.winner, "WOLF");
  }
  assert.throws(() => postgame(review([3, 10], "狼人")), /postgame-winner/);
  assert.equal(postgame(review([3, 10], "好人")).audit.winner, "GOOD");
  const mislabeled = review([12, 3], "好人").replace("白狼王 | 狼人阵营", "白狼王 | 好人阵营");
  assert.throws(() => postgame(mislabeled), /postgame-winner/);
});

test("双方条件同时满足或均未满足时沿用平台结果，围栏和战报正文不能改写终局表", () => {
  for (const alive of [[], [3], [10], [12, 3, 10], twelveSeats]) {
    assert.equal(postgame(review(alive, "好人")).audit.winner, "GOOD");
    assert.equal(postgame(review(alive, "狼人")).audit.winner, "WOLF");
  }
  const row = "| 12 | 云12 | 白狼王 | 狼人阵营 | 存活 | 0 |";
  const quoted = review(good, "狼人").replace("## 候选目标", "~~~\n" + row + "\n~~~\n## 候选目标")
    .replace("### 三、对局实录", "### 三、对局实录\n" + row);
  assert.throws(() => postgame(quoted), /postgame-winner/);
});

test("旧八人复盘继续按平台明示结果处理", () => {
  const game = {
    selfSeat: 1, winner: "WOLF", alive: [1, 2], events: [],
    roles: [null, "SEER", "VILLAGER", "HUNTER", "WITCH", "WOLF", "WOLF", "VILLAGER", "VILLAGER"],
  };
  assert.equal(postgame(closing(game, 1)).audit.winner, "WOLF");
});
