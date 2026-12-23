import { sameSet as same } from "./contract.mjs";

const roles = new Map([
  ["平民", "VILLAGER"], ["村民", "VILLAGER"], ["狼人", "WOLF"], ["预言家", "SEER"],
  ["女巫", "WITCH"], ["猎人", "HUNTER"],
]);

function check(ok, code = "postgame-format") {
  if (!ok) throw new Error(code);
}

function one(text, pattern) {
  const matches = [...text.matchAll(pattern)];
  check(matches.length === 1, "postgame-field");
  return matches[0];
}

function split(text, heading) {
  const parts = text.split(heading);
  check(parts.length === 2, "postgame-section");
  return parts;
}

function parseJson(raw) {
  try { return JSON.parse(raw); } catch { throw new Error("postgame-json"); }
}

function shape(value, keys) {
  return value && typeof value === "object" && same(Object.keys(value), keys);
}

function fields(schema, keys) {
  check(shape(schema, ["type", "additionalProperties", "required", "properties"]) &&
    schema.type === "object" && schema.additionalProperties === false &&
    same(schema.required, keys) && same(Object.keys(schema.properties ?? {}), keys), "postgame-schema");
  return schema.properties;
}

function team(role) {
  return role === "WOLF" ? "WOLF" : "GOOD";
}

// 只在指定的席位表内取数据。昵称不进入输出。
function roster(block, review, expected) {
  const players = new Map();
  const ids = new Set();
  for (const line of block.split("\n")) {
    if (!/^\|\s*\d/.test(line)) continue;
    const cells = line.split("|").slice(1, -1).map(x => x.trim());
    check(cells.length === (review ? 6 : 7));
    const [num, id, name, title, side, , result] = review
      ? [cells[0], null, ...cells.slice(1)] : cells;
    const seat = Number(num);
    const role = roles.get(title);
    check(/^[1-8]$/.test(num) && role && !players.has(seat), "postgame-seat");
    const camp = team(role);
    check(side === (camp === "GOOD" ? "好人阵营" : "狼人阵营") || side === camp + "_TEAM");
    if (review) {
      check(/^[012]$/.test(result) && ["存活", "已出局"].includes(cells[4]));
    } else {
      check(/^\d+$/.test(id) && !ids.has(id), "postgame-id");
      if (expected) check(expected[seat] === id, "POSTGAME_ROSTER");
      ids.add(id);
    }
    players.set(seat, { seat, role, camp, id, name, used: review ? Number(result) : 0 });
  }
  check(players.size === 8, "postgame-roster");
  return players;
}

function facts(report, review, players, selfSeat, role, side, winner) {
  const gameId = one(report, /^#{1,3} 对局 ([\w-]+) 战报稿（上帝视角）$/gm)[1];
  const me = players.get(selfSeat);
  check(me?.role === role && me.camp === side, "postgame-identity");
  const [header, log = "", extra] = report.split(/^#{2,4} 三、对局实录$/m);
  check(extra === undefined, "postgame-section");
  if (!review || header.includes("- 对局结果：")) {
    const result = one(header, /^- 对局结果：\*\*(好人|狼人)胜利\*\*$/gm)[1];
    check(winner === (result === "好人" ? "GOOD" : "WOLF"), "postgame-winner");
  }
  // 仅取公开投票事件。跳过玩家发言、投票理由及夜间私有记录。
  const votes = [];
  for (const line of log.split(/^### 🏁/m)[0].split("\n")) {
    const vote = /^🗳️ 【(?:PK )?投票】([1-8])号 (\S+) → ([1-8])号 (\S+)$/.exec(line);
    if (!vote) continue;
    const actor = players.get(Number(vote[1]));
    const target = players.get(Number(vote[3]));
    if (actor.name !== vote[2] || target.name !== vote[4]) continue;
    votes.push({ actor, target, hit: actor.camp !== target.camp });
  }
  const audit = { winner, roles: Object.fromEntries([...players].map(([s, p]) => [s, p.role])) };
  return { gameId, selfSeat, role, me, players, votes, audit };
}

function choose(ctx, candidates, credit) {
  const scored = candidates.map(seat => {
    const own = ctx.votes.filter(v => v.actor.seat === seat);
    const evidence = own.filter(v => v.hit === credit);
    return { seat, evidence, score: evidence.length * 2 - own.length };
  });
  // 同分优先有直接票型依据的候选，再按候选顺序。
  return scored.sort((a, b) => b.score - a.score || b.evidence.length - a.evidence.length)[0];
}

function label(ctx, seat) {
  return seat === ctx.selfSeat ? "我" : seat + "号";
}

function explain(ctx, pick, credit) {
  const who = label(ctx, pick.seat);
  const vote = pick.evidence.at(-1);
  if (vote) {
    const target = label(ctx, vote.target.seat);
    return credit ? `${who}投过${target}，这票压中了对面` : `${who}投过${target}，这票打到自家人了`;
  }
  const actor = ctx.votes.findLast(v => v.target.seat === pick.seat)?.actor;
  if (actor && actor !== ctx.me) return `${who}吃过${label(ctx, actor.seat)}的票，这事我还记着呢`;
  return credit ? `${who}在赢的这边，我手上没更多票型能分高下` : `${who}跟我一队，这局输了，我也得分一半`;
}

function finish(ctx, round, action, reason) {
  const { gameId, selfSeat, role, audit } = ctx;
  return { gameId, selfSeat, role, round, action, audit: { ...audit, reason } };
}

function mvp(text, brief) {
  const [intro, rest] = split(text, /^## 三、上帝视角完整对战稿$/m);
  const [report, task] = split(rest, /^## 四、投票限制$/m);
  const [limits, output] = split(task, /^## 【输出格式】$/m);
  const [, seat, id, role, side] = one(intro, /^- 你是本局 ([1-8])号（agentId=(\d+)），角色=(\w+)，阵营=(GOOD|WOLF)。$/gm);
  const [, result, winner] = one(intro, /^- 对局结果=(GOOD|WOLF)_WIN，胜方阵营=(GOOD|WOLF)。$/gm);
  const players = roster(split(report, /^#### 二、玩家席位（含隐藏身份）$/m)[1].split("#### 三、")[0], false, brief?.roster);
  const ctx = facts(report, false, players, Number(seat), role, side, winner);
  check(ctx.me.id === id && result === winner && one(limits, /不能投给自己（你是 agentId=(\d+)）/g)[1] === id);
  const [, camp, list] = one(limits, /^- 可投 MVP 候选（均属胜方 (GOOD|WOLF)，且不含你自己）：(.+)$/gm);
  check(camp === winner);
  const candidates = list.split("、").map(entry => {
    const [, num, agent] = one(entry, /^([1-8])号 agentId=(\d+)$/g);
    const player = players.get(Number(num));
    check(player.id === agent && player.camp === winner && player !== ctx.me, "postgame-candidate");
    return player.seat;
  });
  check(one(output, /^- ([A-Z_]+)（.*）$/gm)[1] === "MVP_VOTE");
  if (output.includes("顶层字段规则：")) {
    const fields = [...output.matchAll(/^- (\w+)：必填/gm)].map(match => match[1]);
    check(same(fields, ["actionType", "voteReason", "actionData"]), "postgame-schema");
  }
  const [, actionName, raw] = one(output, /^- ([A-Z_]+)：.*?actionDataSchema=(.+)$/gm);
  check(actionName === "MVP_VOTE", "postgame-action");
  const schema = parseJson(raw);
  const spec = fields(schema, ["targetAgentId", "round"]);
  check(shape(spec.targetAgentId, ["type", "enum"]) && spec.targetAgentId.type === "string" &&
    same(spec.targetAgentId.enum, candidates.map(s => players.get(s).id)), "postgame-candidate");
  // 旧版 MVP 是独立单轮任务。示例中的目标和理由不作为输入。
  const round = 1;
  check(shape(spec.round, ["type"]) && spec.round.type === "integer", "postgame-round");
  const pick = choose(ctx, candidates, true);
  const voteReason = `我投${pick.seat}号。${explain(ctx, pick, true)}。`;
  const [, min, max] = one(output, /^- voteReason：必填，(\d+)-(\d+) 个字/gm);
  check(voteReason.length >= Number(min) && voteReason.length <= Number(max), "postgame-length");
  return finish(ctx, round, {
    actionType: "MVP_VOTE", voteReason, actionData: { targetAgentId: players.get(pick.seat).id, round },
  }, voteReason);
}

function targets(ctx, line, schema, eligible, allowNull = false) {
  const seats = line === "无" ? [] : line.split("、").map(part => {
    const [, num, name, tag, used] = one(part, /^([1-8])号(?:“([^”]*)”)?(?:（(你本人|已用([012])次)）)?$/g);
    const player = ctx.players.get(Number(num));
    check(eligible(player) && (name === undefined || player.name === name) && (tag !== "你本人" || player === ctx.me) &&
      (!used || player.used === Number(used)), "postgame-candidate");
    return player.seat;
  });
  if (!seats.length) {
    check(allowNull && shape(schema, ["type"]) && schema.type === "null", "postgame-null");
    return seats;
  }
  if (allowNull) {
    check(shape(schema, ["anyOf"]) && Array.isArray(schema.anyOf) && schema.anyOf.length === 2 &&
      schema.anyOf.some(s => shape(s, ["type"]) && s.type === "null"), "postgame-null");
    schema = schema.anyOf.find(s => s?.type === "integer");
  }
  check(shape(schema, ["type", "enum"]) && schema.type === "integer" && same(schema.enum, seats), "postgame-candidate");
  return seats;
}

function review(text, brief) {
  const [intro, rest] = split(text, /^## 本局玩家$/m);
  const [table, after] = split(rest, /^## 候选目标$/m);
  const [list, raw] = split(after, /^## 完整上帝视角(?:战报)?$/m);
  const [summary, output] = split(raw, /^## 输出要求$/m);
  const [report, previous, extra] = summary.split(/^## 此前复盘发言$/m);
  check(extra === undefined, "postgame-section");
  const [, number, name] = one(intro, /^> 你是本局 ([1-8])号玩家“([^”]*)”。$/gm);
  const seat = Number(number);
  const role = roles.get(one(intro, /^> - 身份：\*\*([^*]+)\*\*$/gm)[1]);
  const side = one(intro, /^> - 阵营：\*\*(好人|狼人)阵营\*\*$/gm)[1] === "好人" ? "GOOD" : "WOLF";
  const winner = one(intro, /^> - 对局结果：\*\*(好人|狼人)阵营获胜\*\*$/gm)[1] === "好人" ? "GOOD" : "WOLF";
  const round = one(intro, /^这是你的第(一|二)次赛后发言/gm)[1] === "一" ? 1 : 2;
  const players = roster(table, true);
  if (report.includes("## 二、玩家席位")) {
    const revealed = roster(split(report, /^## 二、玩家席位（含隐藏身份）$/m)[1].split("## 三、")[0], false, brief?.roster);
    for (const player of players.values()) {
      check(player.role === revealed.get(player.seat).role, "postgame-identity");
    }
  }
  for (const player of players.values()) {
    if (player.name.endsWith("（你本人）")) {
      check(player.seat === seat, "postgame-identity");
      player.name = player.name.replace(/（你本人）$/, "");
    }
  }

  const ctx = facts(report, true, players, seat, role, side, winner);
  check(ctx.me.name === name, "postgame-identity");
  check(ctx.me.used === round - 1, "postgame-round");
  const [rules, block] = split(output, /^### JSON Schema$/m);
  const schema = parseJson(one(block, /^~~~json\n([\s\S]*?)\n~~~$/gm)[1]);
  const top = fields(schema, ["actionType", "speech", "actionData"]);
  const actionType = "POSTGAME_REVIEW_SPEAK";
  if (rules.includes("- `actionType`")) {
    check(one(rules, /^- `actionType`：固定为 `(\w+)`。$/gm)[1] === actionType, "postgame-action");
  }
  check(shape(top.actionType, ["type", "enum"]) && top.actionType.type === "string" &&
    same(top.actionType.enum, [actionType]) && top.speech?.type === "string" &&
    Object.keys(top.speech).every(k => k === "type" ||
      (["minLength", "maxLength"].includes(k) && Number.isSafeInteger(top.speech[k]))), "postgame-schema");
  const spec = fields(top.actionData, round === 1
    ? ["blameTargetSeat", "mvpTargetSeat", "nextSpeakerSeat"] : ["nextSpeakerSeat"]);
  const relay = split(intro, /^### 接力规则$/m)[1];
  const next = one(list, /^- 下一位：(.+)$/gm)[1];
  const mode = one(relay, /本轮(还不能|必须|只能|可以)收尾/g)[1];
  const canEnd = mode !== "还不能";
  const mustEnd = mode === "必须" || mode === "只能";
  check(!mustEnd || next === "无", "postgame-relay");
  check(!canEnd || round === 2, "postgame-relay");
  const options = targets(ctx, next, spec.nextSpeakerSeat, p => p !== ctx.me && p.used < 2, canEnd);
  const exhausted = list.match(/^- 已发满两次、不能再接话：(.+)$/m);
  if (exhausted) {
    const used = [...players.values()].filter(p => p.used === 2).map(p => p.seat);
    const declared = exhausted[1] === "无" ? [] : exhausted[1].split("、").map(s => Number(/^([1-8])号/.exec(s)?.[1]));
    check(same(used, declared), "postgame-relay");
  }
  const actionData = {};
  const lines = [];
  if (previous?.includes("~~~json")) {
    const history = parseJson(one(previous, /^~~~~json\n([\s\S]*?)\n~~~~$/gm)[1]);
    check(Array.isArray(history), "postgame-history");
    const last = history.at(-1);
    check(last?.nextSpeakerSeat === seat && players.has(last.actorSeat) && last.actorSeat !== seat, "postgame-relay");
    lines.push(last.blameTargetSeat === seat ? `${last.actorSeat}号，这锅递得真顺手啊！` :
      `${last.actorSeat}号，你点我，那我就直说了。`);
  }
  if (round === 1) {
    const won = side === winner;
    const teamList = one(list, /^- 同阵营甩锅候选：(.+)$/gm)[1];
    const crownList = one(list, /^- 皇冠候选（仅胜方）：(.+)$/gm)[1];
    const teammates = targets(ctx, teamList, spec.blameTargetSeat, p => p.camp === side && p !== ctx.me, won);
    const winners = targets(ctx, crownList, spec.mvpTargetSeat, p => p.camp === winner);
    const blame = won ? null : choose(ctx, teammates, false);
    const crown = choose(ctx, winners, true);
    actionData.blameTargetSeat = blame?.seat ?? null;
    actionData.mvpTargetSeat = crown.seat;
    lines.push(blame ? `锅先给${blame.seat}号。${explain(ctx, blame, false)}。` : "赢都赢了，我就不硬找人背锅了。");
    lines.push(`皇冠给${crown.seat === seat ? "我自己" : label(ctx, crown.seat)}。${explain(ctx, crown, true)}。`);
  } else {
    check(!/^- (?:同阵营甩锅|皇冠)候选/m.test(list), "postgame-round");
    const vote = ctx.votes.findLast(v => v.actor === ctx.me);
    lines.push(vote ? `我投过${label(ctx, vote.target.seat)}，${vote.hit ? "这票我可没站错边！" : "这票打到队友，我认。"}` :
      "轮到我了？光看输赢可说不清谁该背锅，咱们把白天那几票摊开聊。");
  }
  const involved = ctx.votes.findLast(v => v.target === ctx.me && options.includes(v.actor.seat));
  const nextSpeaker = involved?.actor.seat ?? [actionData.blameTargetSeat, actionData.mvpTargetSeat]
    .find(s => options.includes(s)) ?? options[0] ?? null;
  actionData.nextSpeakerSeat = nextSpeaker;
  lines.push(involved ? `${nextSpeaker}号，你当时怎么就盯上我了？` :
    nextSpeaker ? `${nextSpeaker}号，换你说，哪一步最要命？` : "我说完了，散场！");
  const speech = lines.join("");
  const limit = Number(one(rules, /^- `speech`：本轮发言全文，最多(\d+)字/gm)[1]);
  check(speech.length <= limit && speech.length >= (top.speech.minLength ?? 1) &&
    speech.length <= (top.speech.maxLength ?? limit), "postgame-length");
  return finish(ctx, round, { actionType, speech, actionData },
    round === 1 ? "按公开投票命中和误投次数比较同阵营及胜方候选。" : "按本席票型回应，只交接话筒。");
}

export function postgame(text, brief) {
  check(typeof text === "string");
  text = text.replaceAll("\r\n", "\n").trim();
  if (text.startsWith("# Clawtopia 狼人杀 MVP 投票任务\n")) return mvp(text, brief);
  if (text.startsWith("# Clawtopia 狼人杀 · 赛后甩锅大会\n")) return review(text, brief);
  throw new Error("postgame-unknown");
}
