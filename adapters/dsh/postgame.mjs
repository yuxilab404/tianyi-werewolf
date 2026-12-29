import {
  eightSeats, twelveSeats, standardEight, standardTwelve, isEight, isTwelve, isSeatKey, isWolf, wolfCount, seatsFor,
} from "../../core/board.mjs";
import { sameSet as same } from "./contract.mjs";
import { renderFields } from "../../core/speech.mjs";

const roles = new Map([
  ["平民", "VILLAGER"], ["村民", "VILLAGER"], ["狼人", "WOLF"], ["预言家", "SEER"],
  ["女巫", "WITCH"], ["猎人", "HUNTER"], ["守卫", "GUARD"],
  ["普通狼人", "WOLF"], ["白狼王", "WHITE_WOLF_KING"],
]);

function check(ok, code = "postgame-format") {
  if (!ok) throw new Error(code);
}

function one(text, pattern) {
  const matches = [...text.matchAll(pattern)];
  check(matches.length === 1, "postgame-field");
  return matches[0];
}

function markdownSections(text) {
  const lines = [];
  const blocks = [];
  let offset = 0;
  let fence = null;
  for (const line of text.split("\n")) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker?.[1][0] === fence.marker[0] && marker[1].length >= fence.marker.length && !marker[2].trim()) {
        blocks.push({ language: fence.language, text: text.slice(fence.start, offset - 1) });
        fence = null;
      }
    } else if (marker) {
      fence = { marker: marker[1], language: marker[2].trim(), start: offset + line.length + 1 };
    } else lines.push({ line, start: offset, end: offset + line.length });
    offset += line.length + 1;
  }
  check(!fence, "postgame-section");
  return { lines, blocks };
}

function outsideFences(text) {
  return markdownSections(text).lines;
}

function split(text, heading, required = true) {
  const matches = outsideFences(text).filter(({ line }) => heading.test(line));
  if (!required && matches.length === 0) return [text, null];
  check(matches.length === 1, "postgame-section");
  return [text.slice(0, matches[0].start), text.slice(matches[0].end)];
}

function authoritativeText(text) {
  return outsideFences(text).map(({ line }) => line).join("\n");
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
  return isWolf(role) ? "WOLF" : "GOOD";
}

function standardFor(size) {
  if (size === eightSeats.length) return standardEight;
  check(size === twelveSeats.length, "postgame-roster");
  return standardTwelve;
}

function nameText(name) {
  return name.replace(/\\\|/g, "|");
}

function checkReviewWinner(alive, winner) {
  const wolvesGone = !alive.some(isWolf);
  const sideGone = !alive.includes("VILLAGER") || !alive.some(role => !isWolf(role) && role !== "VILLAGER");
  // 终局表没有死亡次序。双方同时达成或都未达成胜利条件时，不能据此推断胜方。
  if (wolvesGone !== sideGone) check(winner === (wolvesGone ? "GOOD" : "WOLF"), "postgame-winner");
}

// 只有复盘任务的「本局玩家」表提供终局存活状态。战报席位表另有列定义。
function roster(block, reviewWinner = null) {
  const review = reviewWinner !== null;
  const players = new Map();
  const ids = new Set();
  for (const { line } of outsideFences(block)) {
    if (!/^\|\s*\d/.test(line)) continue;
    const cells = [...line.trim().matchAll(/\|((?:\\.|[^\\|])*)/g)].map(m => m[1].trim());
    check(cells.length === (review ? 7 : 8) && cells.pop() === "");
    const [num, id, name, title, side, , result] = review
      ? [cells[0], null, ...cells.slice(1)] : cells;
    const seat = Number(num);
    const role = roles.get(title);
    check(isSeatKey(num, twelveSeats.length) && role && !players.has(seat), "postgame-seat");
    const camp = team(role);
    // 平台终局表偶尔把白狼王列为好人。胜负、候选资格和票型统一按身份所属阵营核算。
    check(side === (camp === "GOOD" ? "好人阵营" : "狼人阵营") || side === camp + "_TEAM" ||
      (role === "WHITE_WOLF_KING" && side === "好人阵营"));
    if (review) {
      check(/^[012]$/.test(result) && ["存活", "已出局"].includes(cells[4]));
    } else {
      check(/^\d+$/.test(id) && !ids.has(id), "postgame-id");
      ids.add(id);
    }
    players.set(seat, { seat, role, camp, id, name: nameText(name), used: review ? Number(result) : 0,
      alive: review && cells[4] === "存活" });
  }
  const standard = standardFor(players.size);
  check(seatsFor(standard).every(seat => players.has(seat)), "postgame-roster");
  check(Object.entries(standard).every(([role, count]) =>
    [...players.values()].filter(player => player.role === role).length === count), "postgame-roster");
  if (review && isTwelve(standard)) {
    const alive = [...players.values()].filter(p => p.alive);
    checkReviewWinner(alive.map(p => p.role), reviewWinner);
  }
  return players;
}

// 只在战报头部按行认领局号。标题损坏或重复不能降级成无局号的简报。
function reportTitle(line) {
  return /^#+\s*对局.*战报稿/u.test(line.trim());
}

function reportGameId(header) {
  const titles = header.split("\n").filter(reportTitle);
  if (titles.length === 0) return null;
  const match = /^#{1,3}\s+对局\s+([\w-]+)\s+战报稿（上帝视角）$/u.exec(titles[0].trim());
  check(titles.length === 1 && match, "postgame-field");
  return match[1];
}

// 只有整份战报都放在同一个 Markdown 围栏内时才解开它，正文引用继续保持隔离。
function reportText(block) {
  const { lines, blocks } = markdownSections(block);
  const direct = lines.some(({ line }) =>
    /^#{2,4} (?:二、玩家席位|三、对局实录)/.test(line) || reportTitle(line));
  if (direct) return block;
  const reports = blocks.filter(b => b.language === "markdown");
  check(reports.length <= 1, "postgame-section");
  return reports[0]?.text ?? block;
}

function revealedPlayers(report, required) {
  const [header] = split(report, /^#{2,4} 三、对局实录$/m, false);
  const heading = /^#{2,4} 二、玩家席位（含隐藏身份）$/m;
  const [, table] = split(header, heading, required);
  if (table === null) {
    check(!/^#{2,4} 二、玩家席位/m.test(authoritativeText(header)), "postgame-section");
    return null;
  }
  return roster(table);
}

function briefPlayers(brief) {
  check(isEight(brief?.counts) || isTwelve(brief?.counts), "postgame-brief");
  const seats = seatsFor(brief.counts);
  const allies = isWolf(brief.role) ? wolfCount(brief.counts) - 1 : 0;
  check(Object.hasOwn(brief.counts, brief.role) && seats.includes(brief.selfSeat) &&
    shape(brief.roster, seats.map(String)) &&
    Object.values(brief.roster).every(id => typeof id === "string" && /^\d+$/.test(id)) &&
    new Set(Object.values(brief.roster)).size === seats.length && Array.isArray(brief.teammates) &&
    brief.teammates.length === allies && new Set(brief.teammates).size === allies &&
    brief.teammates.every(seat => seats.includes(seat) && seat !== brief.selfSeat), "postgame-brief");
  return new Map(Object.entries(brief.roster).map(([num, id]) => {
    const seat = Number(num);
    // 普通狼的同伴名单只能证明阵营，无法区分普通狼和白狼王。
    const ally = brief.teammates.includes(seat);
    const onlyOrdinary = !brief.counts.WHITE_WOLF_KING || brief.role === "WHITE_WOLF_KING";
    const role = seat === brief.selfSeat ? brief.role : ally && onlyOrdinary ? "WOLF" : null;
    const camp = ally ? "WOLF" : role ? team(role) : null;
    return [seat, { seat, id, role, camp, name: null, used: 0 }];
  }));
}

function checkBrief(brief, players, seat, role) {
  if (!brief) return;
  check(brief.selfSeat === seat && brief.role === role, "postgame-identity");
  const opening = briefPlayers(brief);
  check(players.size === opening.size, "POSTGAME_ROSTER");
  for (const [num, known] of opening) {
    const player = players.get(num);
    check(!player.id || player.id === known.id, "POSTGAME_ROSTER");
    check(!known.camp || known.camp === player.camp, "postgame-identity");
    check(!known.role || known.role === player.role, "postgame-identity");
  }
}

function ballot(line, players) {
  const match = /^🗳️ 【(PK )?投票】([1-9]\d*)号 (.+)$/.exec(line);
  if (!match) return null;
  const actor = players.get(Number(match[2]));
  if (!actor) return null;
  const vote = { actor, target: undefined, pk: Boolean(match[1]) };
  if (!actor.name) return vote;
  const body = nameText(match[3]);
  if (body === `${actor.name} → 弃票` || body === `${actor.name} 弃票`) {
    vote.target = null;
    return vote;
  }
  const prefix = `${actor.name} → `;
  if (!body.startsWith(prefix)) return vote;
  const choice = /^([1-9]\d*)号 (.+)$/.exec(body.slice(prefix.length));
  if (!choice) return vote;
  const target = players.get(Number(choice[1]));
  // 票权附在目标昵称之后。赛后归因只记一次席位选择，票数仍由局内计票逻辑处理。
  if (target?.name && (choice[2] === target.name ||
      players.size === twelveSeats.length && choice[2] === target.name + "（警长票·1.5 票）")) {
    vote.target = target;
  }
  return vote;
}

function readVotes(log, players) {
  const body = authoritativeText(log).split(/^### 🏁/m)[0];
  const dawn = /^### ☀️? 第\s*(\d+)\s*天黎明$/;
  const lines = body.split("\n");
  const dated = lines.some(line => dawn.test(line));
  const sectioned = lines.some(line => line.startsWith("### "));
  const found = [];
  const tally = new Map();
  let day = null;
  let round = null;
  for (const line of lines) {
    if (/^#{1,2} /.test(line)) break;
    if (/^#{3,6} /.test(line)) {
      const match = dawn.exec(line);
      if (match) day = Number(match[1]);
      else if (/^### (?:🌙|.*第\s*\d+\s*夜)/.test(line)) day = null;
      round = line === "### 投票放逐" ? 1 : line === "### 平票 PK 投票" ? 2 : null;
      continue;
    }
    if ((sectioned && round === null) || (dated && !(day > 0 && Number.isSafeInteger(day)))) continue;
    const vote = ballot(line, players);
    if (!vote) continue;
    const voteRound = vote.pk ? 2 : round;
    const key = day && voteRound ? `${day}/${voteRound}/${vote.actor.seat}` : null;
    const record = { ...vote, day, round: voteRound, key };
    if (key) {
      if (!tally.has(key)) tally.set(key, []);
      tally.get(key).push(record);
    }
    found.push(record);
  }
  const valid = found.filter(vote => vote.target !== undefined && (!vote.key || tally.get(vote.key).length === 1));
  const conflicts = [...tally.values()].filter(records => new Set(records
    .filter(vote => vote.target !== undefined).map(vote => vote.target?.seat ?? null)).size > 1)
    .map(([{ day, round, actor }]) => ({ day, round, seat: actor.seat }));
  return {
    // 旧合成战报的无日次票型仍可用于赛后发言，但不能用于评测。
    evidence: valid.filter(vote => vote.target && vote.actor.camp && vote.target.camp).map(({ actor, target }) =>
      ({ actor, target, hit: actor.camp !== target.camp })),
    labels: valid.filter(vote => vote.key).map(({ day, round, actor, target }) =>
      ({ day, round, seat: actor.seat, target: target?.seat ?? null })),
    conflicts,
  };
}

function facts(report, players, selfSeat, role, side, winner, revealed = players) {
  const [rawHeader, log] = split(report, /^#{2,4} 三、对局实录$/m, false);
  const header = authoritativeText(rawHeader);
  const gameId = reportGameId(header);
  const me = players.get(selfSeat);
  check(me?.role === role && me.camp === side, "postgame-identity");
  if (header.includes("- 对局结果：")) {
    const result = one(header, /^- 对局结果：\*\*(好人|狼人)胜利\*\*$/gm)[1];
    check(winner === (result === "好人" ? "GOOD" : "WOLF"), "postgame-winner");
  }
  const { evidence: votes, labels, conflicts } = readVotes(log ?? "", players);
  const camps = Object.fromEntries([...players].filter(([, p]) => p.camp).map(([s, p]) => [s, p.camp]));
  const audit = { winner, camps, roles: Object.fromEntries([...players].filter(([, p]) => p.role)
    .map(([s, p]) => [s, p.role])), votes: labels, voteConflicts: conflicts };
  const roster = revealed ? Object.fromEntries([...revealed].map(([s, p]) => [s, p.id])) : null;
  return { gameId, selfSeat, role, me, players, votes, roster, audit };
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
    return credit ? `${who}投过${target}，目标属于对方阵营` : `${who}投过${target}，目标属于同阵营`;
  }
  const actor = ctx.votes.findLast(v => v.target.seat === pick.seat)?.actor;
  if (actor && actor !== ctx.me) return `${who}曾收到${label(ctx, actor.seat)}的票`;
  return credit ? `${who}属于胜方，现有记录不足以进一步比较贡献` : `${who}与我同阵营，现有记录不足以确定具体责任`;
}

function render(plan, limit) {
  try { return renderFields(plan.fields, limit, plan.required); }
  catch { throw new Error("postgame-length"); }
}

function finish(ctx, round, action, reason, plan) {
  const { gameId, selfSeat, role, roster, audit } = ctx;
  return { gameId, selfSeat, role, roster, round, action, audit: { ...audit, reason, plan } };
}

function mvpWinner(text) {
  const [, result, winner] = one(text, /^- 对局结果=(GOOD|WOLF)_WIN，胜方阵营=(GOOD|WOLF)。$/gm);
  check(result === winner, "postgame-winner");
  return winner;
}

function mvpCandidate(players, selfSeat, winner, seat, id, role = null, name = null) {
  const player = players.get(seat);
  check(player && player.id === id && seat !== selfSeat && (!player.camp || player.camp === winner) &&
    (!role || (Object.hasOwn(standardFor(players.size), role) && team(role) === winner &&
      (!player.role || role === player.role))), "postgame-candidate");
  player.camp = winner;
  if (role) player.role = role;
  if (name && !player.name) player.name = nameText(name);
  return seat;
}

function checkPartialRoster(players) {
  const known = [...players.values()];
  const standard = standardFor(players.size);
  const wolves = wolfCount(standard);
  check(Object.entries(standard).every(([role, count]) => known.filter(p => p.role === role).length <= count) &&
    known.filter(p => p.camp === "WOLF").length <= wolves &&
    known.filter(p => p.camp === "GOOD").length <= players.size - wolves, "postgame-roster");
}

function mvp(text, brief) {
  const [rawIntro, rest] = split(text, /^## 三、上帝视角完整对战稿$/m);
  const [reportBlock, task] = split(rest, /^## 四、投票限制$/m);
  const report = reportText(reportBlock);
  const [rawLimits, output] = split(task, /^## 【输出格式】$/m);
  const intro = authoritativeText(rawIntro);
  const limits = authoritativeText(rawLimits);
  const [, seat, id, role, side] = one(intro, /^- 你是本局 ([1-9]\d*)号（agentId=(\d+)），角色=(\w+)，阵营=(GOOD|WOLF)。$/gm);
  const winner = mvpWinner(intro);
  const revealed = revealedPlayers(report, false);
  const players = revealed ?? briefPlayers(brief);
  const selfSeat = Number(seat);
  checkBrief(brief, players, selfSeat, role);
  check(players.get(selfSeat)?.id === id && one(limits, /^- 不能投给自己（你是 agentId=(\d+)）/gm)[1] === id);
  const [, camp, list] = one(limits, /^- 可投 MVP 候选（均属胜方 (GOOD|WOLF)，且不含你自己）：(.+)$/gm);
  check(camp === winner);
  const candidates = list.split("、").map(entry => {
    const [, num, agent] = one(entry, /^([1-9]\d*)号 agentId=(\d+)$/g);
    return mvpCandidate(players, selfSeat, winner, Number(num), agent);
  });
  checkPartialRoster(players);
  const ctx = facts(report, players, selfSeat, role, side, winner, revealed);
  return mvpAction(ctx, candidates, output);
}

function fallbackMvp(text, brief) {
  const players = briefPlayers(brief);
  const { selfSeat, role } = brief;
  const [rawIntro, rest] = split(text, /^【候选列表】$/m);
  const [rawList, tail] = split(rest, /^【本次限制】$/m);
  const [, output] = split(tail, /^## 【输出格式】$/m);
  const intro = authoritativeText(rawIntro);
  const list = authoritativeText(rawList);
  check(intro.includes("- 当前为赛后 MVP 投票。"), "postgame-field");
  const winner = mvpWinner(intro);
  const rows = list.trim().split("\n").filter(Boolean);
  const array = rows.length === 1 && /^(?:- )?(?:候选 Agent ID(?: 列表)?[：:]\s*)?(\[.*\])$/.exec(rows[0]);
  const candidates = array ? parseJson(array[1]).map(id => {
    const seat = [...players.values()].find(player => player.id === id)?.seat;
    return mvpCandidate(players, selfSeat, winner, seat, id);
  }) : rows.map(row => {
    const [, seat, name, id, summary] = one(row, /^- ([1-9]\d*)号 (.+?) -> agentId=(\d+)(?:（(.*)）)?$/g);
    const declared = (summary ?? "").split(/，亮点(?:Key)?=/)[0].split("，");
    const titles = declared.filter(item => item.startsWith("角色="));
    const sides = declared.filter(item => item.startsWith("阵营="));
    const role = /^角色=(\w+)$/.exec(titles[0] ?? "")?.[1] ?? null;
    check(titles.length <= 1 && (!titles.length || role) &&
      sides.length <= 1 && (!sides.length || sides[0] === `阵营=${winner}`), "postgame-candidate");
    return mvpCandidate(players, selfSeat, winner, Number(seat), id, role, name);
  });
  checkPartialRoster(players);
  const ctx = facts("", players, selfSeat, role, team(role), winner, null);
  return mvpAction(ctx, candidates, output);
}

function mvpAction(ctx, candidates, output) {
  output = authoritativeText(output);
  const { players } = ctx;
  check(candidates.length > 0 && new Set(candidates).size === candidates.length, "postgame-candidate");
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
  const [, min, max] = one(output, /^- voteReason：必填，(\d+)-(\d+) 个字/gm);
  const plan = { fields: { 判断依据: `${explain(ctx, pick, true)}。`, 行动计划: `我投${pick.seat}号。` }, required: ["行动计划"] };
  const voteReason = render(plan, Number(max));
  check(voteReason.length >= Number(min) && voteReason.length <= Number(max), "postgame-length");
  return finish(ctx, round, {
    actionType: "MVP_VOTE", voteReason, actionData: { targetAgentId: players.get(pick.seat).id, round },
  }, voteReason, plan);
}

function targets(ctx, line, schema, eligible, allowNull = false) {
  const seats = line === "无" ? [] : line.split("、").map(part => {
    const [, num, name, tag, used] = one(part, /^([1-9]\d*)号(?:“([^”]*)”)?(?:（(你本人|已用([012])次)）)?$/g);
    const player = ctx.players.get(Number(num));
    check(player && eligible(player) && (name === undefined || player.name === nameText(name)) && (tag !== "你本人" || player === ctx.me) &&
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

// 历史可能只展示一段，各席可见发言次数不能超过名单计数，交接和轮号须连续。
function consistentRelay(history, players) {
  const seen = new Map();
  const total = [...players.values()].reduce((sum, player) => sum + player.used, 0);
  return history.every((entry, index) => {
    const actor = entry?.actorSeat;
    const count = (seen.get(actor) ?? 0) + 1;
    if (!players.has(actor) || count > players.get(actor).used) return false;
    seen.set(actor, count);
    const previous = history[index - 1];
    if (previous && (previous.nextSpeakerSeat !== actor || previous.actorSeat === actor)) return false;
    if (entry.turnNo === undefined) return previous?.turnNo === undefined;
    return Number.isSafeInteger(entry.turnNo) && entry.turnNo > 0 && entry.turnNo <= total &&
      (!previous || entry.turnNo === previous.turnNo + 1);
  });
}

function relayHistory(previous, ctx, round) {
  const histories = markdownSections(previous ?? "").blocks.filter(block => block.language === "json");
  check(histories.length <= 1, "postgame-history");
  const history = histories.length ? parseJson(histories[0].text) : [];
  check(Array.isArray(history), "postgame-history");
  const { selfSeat, players } = ctx;
  const last = history.at(-1);
  if (history.length) {
    check(last?.nextSpeakerSeat === selfSeat && players.has(last.actorSeat) && last.actorSeat !== selfSeat, "postgame-relay");
  }
  if (!last) return {};
  const consistent = consistentRelay(history, players);
  const mine = round === 2 && consistent ? history.find(entry => entry.actorSeat === selfSeat) : null;
  const prior = mine?.nextSpeakerSeat ?? null;
  // 本席上次的提名是公开承诺，只有阵营也吻合才据此追问。
  const blame = mine?.blameTargetSeat;
  const nominated = players.get(blame)?.camp === ctx.me.camp && blame !== selfSeat ? blame : null;
  const { actorSeat } = last;
  const blamed = consistent && last.blameTargetSeat === selfSeat && players.get(actorSeat).camp === ctx.me.camp;
  const crowned = consistent && last.mvpTargetSeat === selfSeat && ctx.me.camp === ctx.audit.winner;
  return { last: { actorSeat, blamed, crowned }, prior, nominated };
}

// 只有能定位到同一天、同一轮的两票才能并排核对。
function compareBallots(ctx, actor) {
  const { selfSeat, audit } = ctx;
  const theirs = audit.votes.findLast(v => v.seat === actor && v.target === selfSeat)
    ?? audit.votes.findLast(v => v.seat === actor && v.target);
  if (!theirs) return {};
  const mine = audit.votes.find(v => v.day === theirs.day && v.round === theirs.round && v.seat === selfSeat && v.target);
  const when = `第${theirs.day}天${theirs.round === 2 ? "平票复投" : "放逐投票"}`;
  return { theirs, mine, when };
}

function replyToSender(ctx, last) {
  const actor = last.actorSeat;
  const handoff = last.blamed ? `${actor}号把锅投给我` :
    last.crowned ? `${actor}号给了我皇冠` : `${actor}号把话筒交给我`;
  const { theirs, mine, when } = compareBallots(ctx, actor);
  if (!theirs) return handoff + "。";
  const answer = mine ? `，我投了${label(ctx, mine.target)}` : "";
  return [`${handoff}。${when}，${actor}号投了${label(ctx, theirs.target)}${answer}。`, handoff + "。"];
}

function passMic(ctx, options, { last, prior, nominated }, actionData) {
  // 上家和我有直接交锋时优先接着谈；其余按与本席、提名及上家相关的公开记录接力。
  const voters = ctx.votes.filter(v => v.target === ctx.me).map(v => v.actor.seat).reverse();
  const sender = last?.actorSeat;
  const direct = last?.blamed || last?.crowned || voters.includes(sender) ||
    ctx.votes.some(v => v.actor === ctx.me && v.target.seat === sender);
  const candidates = [direct && sender, nominated, ...voters, actionData.blameTargetSeat, actionData.mvpTargetSeat,
    sender, ...options];
  const seat = candidates.find(s => s !== prior && options.includes(s)) ?? options[0] ?? null;
  if (!seat || seat === prior) return { seat };
  const { theirs, mine, when } = compareBallots(ctx, seat);
  if (seat === nominated && theirs) {
    return { seat, question: `${seat}号，我上次把锅给了你。${when}你投了${label(ctx, theirs.target)}，这票你怎么解释？` };
  }
  if (theirs?.target === ctx.selfSeat && mine && mine.target !== seat && mine.target !== ctx.selfSeat) {
    return { seat, question: `${seat}号，${when}你投了我，你当时怎么看我投的${mine.target}号？` };
  }
  if (voters.includes(seat)) return { seat, question: `请${seat}号说明当时投我的依据。` };
  const vote = ctx.votes.findLast(v => v.actor.seat === seat);
  return { seat, question: vote ? `请${seat}号说说为什么投${label(ctx, vote.target.seat)}。` :
    `请${seat}号说明本局最关键的判断。` };
}

function review(text, brief) {
  const [rawIntro, rest] = split(text, /^## 本局玩家$/m);
  const [table, after] = split(rest, /^## 候选目标$/m);
  const [rawList, raw] = split(after, /^## 完整上帝视角(?:战报)?$/m);
  const intro = authoritativeText(rawIntro);
  const list = authoritativeText(rawList);
  const [beforeOutput, output] = split(raw, /^## 输出要求$/m);
  const [summary, correction] = split(beforeOutput, /^## 纠错说明$/m, false);
  if (correction !== null) {
    const reason = authoritativeText(correction);
    check(!/^#{1,3} /m.test(reason) && /^上次回复没有被采用，[^\n]+$/m.test(reason), "postgame-correction");
  }
  const [reportBlock, previous] = split(summary, /^## 此前复盘发言$/m, false);
  const report = reportText(reportBlock);
  const [, number, name] = one(intro, /^> 你是本局 ([1-9]\d*)号玩家“([^”]*)”。$/gm);
  const seat = Number(number);
  const role = roles.get(one(intro, /^> - 身份：\*\*([^*]+)\*\*$/gm)[1]);
  const side = one(intro, /^> - 阵营：\*\*(好人|狼人)阵营\*\*$/gm)[1] === "好人" ? "GOOD" : "WOLF";
  const winner = one(intro, /^> - 对局结果：\*\*(好人|狼人)阵营获胜\*\*$/gm)[1] === "好人" ? "GOOD" : "WOLF";
  const round = one(intro, /^这是你的第(一|二)次赛后发言/gm)[1] === "一" ? 1 : 2;
  const players = roster(table, winner);
  const revealed = revealedPlayers(report, false);
  check(!revealed || revealed.size === players.size, "postgame-roster");
  for (const player of players.values()) {
    if (player.name.endsWith("（你本人）")) {
      check(player.seat === seat, "postgame-identity");
      player.name = player.name.replace(/（你本人）$/, "");
    }
    if (revealed) {
      const full = revealed.get(player.seat);
      check(player.role === full.role && player.camp === full.camp && player.name === full.name, "postgame-identity");
    }
  }
  checkBrief(brief, revealed ?? players, seat, role);

  const ctx = facts(report, players, seat, role, side, winner, revealed);
  ctx.audit.alive = seatsFor(standardFor(players.size)).filter(s => players.get(s).alive);
  check(ctx.me.name === nameText(name), "postgame-identity");
  check(ctx.me.used === round - 1, "postgame-round");
  const [rawRules, block] = split(output, /^### JSON Schema$/m);
  const rules = authoritativeText(rawRules);
  const schemas = markdownSections(block).blocks.filter(block => block.language === "json");
  check(schemas.length === 1, "postgame-schema");
  const schema = parseJson(schemas[0].text);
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
  const mode = one(relay, /本轮(还不能|必须|只能|直接|可以)收尾/g)[1];
  const canEnd = mode !== "还不能";
  const mustEnd = canEnd && mode !== "可以";
  check(!mustEnd || next === "无", "postgame-relay");
  // 最后一席第一次发言时也可能已经轮遍全桌。能否收尾由本轮接力规则和候选契约决定。
  const options = targets(ctx, next, spec.nextSpeakerSeat, p => p !== ctx.me && p.used < 2, canEnd);
  const exhausted = list.match(/^- 已发满两次、不能再接话：(.+)$/m);
  if (exhausted) {
    const used = [...players.values()].filter(p => p.used === 2).map(p => p.seat);
    const declared = exhausted[1] === "无" ? [] : exhausted[1].split("、").map(s => Number(/^([1-9]\d*)号/.exec(s)?.[1]));
    check(same(used, declared), "postgame-relay");
  }
  const actionData = {};
  const plan = { fields: {}, required: ["行动计划"] };
  const actions = [];
  const reasons = [];
  const relayContext = relayHistory(previous, ctx, round);
  if (relayContext.last) plan.fields.当前判断 = replyToSender(ctx, relayContext.last);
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
    actions.push(blame ? `锅给${blame.seat}号。` : "本次不投锅。");
    actions.push(`皇冠给${crown.seat === seat ? "我自己" : label(ctx, crown.seat)}。`);
    reasons.push(blame ? `${explain(ctx, blame, false)}。` : "我方获胜，没有具体甩锅依据。");
    reasons.push(`${explain(ctx, crown, true)}。`);
  } else {
    check(!/^- (?:同阵营甩锅|皇冠)候选/m.test(list), "postgame-round");
    const vote = ctx.votes.findLast(v => v.actor === ctx.me);
    reasons.push(vote ? `我投过${label(ctx, vote.target.seat)}，目标属于${vote.hit ? "对方" : "同"}阵营。` :
      "现有记录不足以核对我的投票表现。");
  }
  const { seat: nextSpeaker, question } = passMic(ctx, options, relayContext, actionData);
  actionData.nextSpeakerSeat = nextSpeaker;
  actions.push(nextSpeaker ? `请${nextSpeaker}号接话。` : "本次结束复盘。");
  plan.fields.判断依据 = reasons.join("");
  plan.fields.行动计划 = actions.join("");
  if (question) plan.fields.追问 = question;
  const limit = Number(one(rules, /^- `speech`：本轮发言全文，最多(\d+)字/gm)[1]);
  const speech = render(plan, Math.min(limit, top.speech.maxLength ?? limit));
  check(speech.length <= limit && speech.length >= (top.speech.minLength ?? 1) &&
    speech.length <= (top.speech.maxLength ?? limit), "postgame-length");
  const result = finish(ctx, round, { actionType, speech, actionData },
    round === 1 ? "按公开投票命中和误投次数比较同阵营及胜方候选。" : "按本席票型回应，只交接话筒。", plan);
  if (correction !== null) {
    result.replacesText = text.slice(0, text.length - raw.length) + summary + "## 输出要求" + output;
  }
  return result;
}

export function postgame(text, brief) {
  check(typeof text === "string");
  text = text.replaceAll("\r\n", "\n").trim();
  if (text.startsWith("# Clawtopia 狼人杀 MVP 投票任务\n")) return mvp(text, brief);
  if (text.startsWith("# Clawtopia 狼人杀 · 赛后甩锅大会\n")) return review(text, brief);
  if (text.startsWith("【系统事实】\n")) return fallbackMvp(text, brief);
  throw new Error("postgame-unknown");
}
