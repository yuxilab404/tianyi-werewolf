import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';
import { isWolf, standardTwelve as counts } from '../core/board.mjs';
import { resolveBallot } from '../core/consequences.mjs';
import { decide } from '../core/engine.mjs';
import { readTable } from '../core/evidence.mjs';
import { forecastVotes } from '../core/forecast.mjs';
import { twelveEvidence } from '../core/twelve-likelihood.mjs';
import { deliver } from '../core/speech.mjs';
import { runTwelveArena } from './twelve-arena.mjs';
import { createTwelveOpponent } from './twelve-opponent.mjs';

const length = text => [...text].length;

// 阴性对照只增加无席号、无身份、无行动建议的整句。按码点凑足差额，不截断句子。
const neutral = new Map([[0, '']]);
for (const sentence of [
  '我先说说自己整理信息的习惯。', '我把公开的记录按时间顺序排列。',
  '相近的几段话我会放在一起看。', '我会把前面的部分也读一遍。',
  '这样看起来更方便。', '我一般会在心里做个小结。', '有时我也会回到前面看看。',
  '每个人习惯不同。', '有的句子很长，有的句子很短。', '语速也会有快有慢。',
  '一段话可以有几层意思。', '我习惯慢慢说。', '大家辛苦了。', '说完了。', '谢谢。', '好。',
]) {
  for (const [n, prefix] of [...neutral]) {
    const size = n + length(sentence);
    if (!neutral.has(size)) neutral.set(size, prefix + sentence);
  }
}

function rendered(plan, limit, fields) {
  const required = Object.keys(fields);
  const dependsOn = Object.fromEntries(Object.entries(plan.dependsOn ?? {}).filter(([k]) => required.includes(k)));
  const draft = { ...plan, fields, required, dependsOn, priority: [], answers: [] };
  return { plan: draft, ...deliver(draft, limit) };
}

function proposals(view, { action, audit }) {
  const { plan, delivery: { speech } } = audit;
  const limit = view.limits.speech;
  const original = { plan, text: action.speech, delivery: speech };
  // “过”仅是离线消融。DAY_SPEAK 契约要求非空，不把原计划中的承诺留给下一轮。
  const pass = { text: '过。' };
  const menu = { original, pass };
  const spoken = Object.fromEntries(speech.selected.map(({ field, variant }) =>
    [field, [plan.fields[field]].flat()[variant]]));
  const pick = keys => {
    const fields = {};
    const add = key => {
      if (!spoken[key] || fields[key]) return;
      fields[key] = spoken[key];
      for (const need of plan.dependsOn?.[key] ?? []) add(need);
    };
    for (const key of keys) add(key);
    return rendered(plan, limit, fields);
  };
  const common = [...plan.required, '身份声明', '查验结果', '用药记录', '守护记录', '开枪结果',
    '改票说明', '当前判断', '行动计划'];
  menu.generic = pick(common);
  const aimed = plan.defense || ['attention', 'lean', 'pledge'].includes(plan.stance?.strength);
  const target = aimed && plan.target !== view.selfSeat && view.alive.includes(plan.target) ? plan.target : null;
  const { selection, inquiry } = plan.outreach ?? {};
  const appeal = spoken.争票 && selection?.actors?.length === 1;
  const ask = spoken.追问 && inquiry?.target === target && view.speaking?.pending.slice(1).includes(inquiry.actor);
  const listener = appeal ? selection.actors[0] : ask ? inquiry.actor : null;
  if (!target || !listener || listener === target || listener === view.selfSeat || !view.alive.includes(listener) ||
      !spoken.判断依据 && !spoken.查验结果 && !spoken.回应质疑) return { menu, target, listener: null };
  const reasons = [...common, '回应质疑', '判断依据', '改票条件'];
  if (plan.stance?.condition?.includes(spoken.跟进)) reasons.push('跟进');
  const basis = pick(reasons);
  const directed = pick([...reasons, appeal ? '争票' : '追问']);
  const extra = length(directed.text) - length(menu.generic.text) - length('【判断依据】');
  const padding = neutral.get(extra);
  if (!padding || !speech.labeled || menu.generic.plan.fields.判断依据) return { menu, target, listener: null };
  const control = rendered(plan, limit, { ...menu.generic.plan.fields, 判断依据: padding });
  assert.equal(length(directed.text), length(control.text));
  Object.assign(menu, { basis, directed, control });
  return { menu, target, listener, kind: appeal ? 'appeal' : 'question' };
}

// 另行审定方案也只读本轮公开信息和获准计划。去掉私有技能、其他候选分数和跨轮私有审计。
function additions(approved, view, plan) {
  if (!approved) return {};
  const { day, selfSeat, counts, phase, round, pk, pkSeats, sheriffSeat, alive, speaking, events, limits } = view;
  // 合并窗口可能同时允许白狼王自爆。审批器只需要已选择的公共发言契约。
  const frame = { day, selfSeat, counts, phase, round, pk, pkSeats, sheriffSeat, alive, speaking, events, limits,
    options: [{ actionType: 'DAY_SPEAK', targets: [] }] };
  const { fields, required, priority, dependsOn, answers, actionType, self, target, defense, degraded,
    point, stance, response, outreach, continuity } = plan;
  const choices = { fields, required, priority, dependsOn, answers, actionType, self, target, defense, degraded, point,
    stance: stance && { strength: stance.strength, topicSeat: stance.topicSeat, evidenceRefs: stance.evidenceRefs },
    response: response && { actor: response.actor },
    challenges: plan.challenges?.map(({ actor }) => ({ actor })),
    outreach: outreach && { audience: outreach.audience, inquiry: outreach.inquiry,
      selection: outreach.selection && { actors: outreach.selection.actors } },
    continuity: continuity && { suppressProbe: continuity.suppressProbe } };
  const result = approved(structuredClone(frame), structuredClone(choices));
  if (!result || Object.getPrototypeOf(result) !== Object.prototype) throw new Error('需要已审批候选表');
  return result;
}

// approved 是可信的本席审批器。新增的条件式争票句由它审定；其余栏目只能取本轮原批准句。
// 拒绝替换动作、目标、披露和承诺，跨轮记录只保留原判定与重新核对的交付。
function extraProposal(candidate, prior, view) {
  const { plan, text } = candidate;
  if (plan.actionType !== prior.actionType || plan.self !== prior.self || plan.target !== prior.target ||
      prior.required.some(k => !plan.required.includes(k))) throw new Error('附加计划改变动作或必选栏目');
  for (const [key, options] of Object.entries(plan.fields)) {
    if (key !== '争票' && [options].flat().some(s => ![prior.fields[key]].flat().includes(s)) ||
        prior.dependsOn?.[key]?.some(k => !plan.dependsOn?.[key]?.includes(k))) {
      throw new Error('附加计划改变获准主张或依赖');
    }
  }
  const expanded = [plan.fields.争票 ?? []].flat().some(s => ![prior.fields.争票].flat().includes(s));
  if (expanded && (!prior.defense && !['lean', 'pledge'].includes(prior.stance?.strength) ||
      !plan.dependsOn?.争票?.includes('判断依据') ||
      !plan.dependsOn.争票.includes(prior.fields.当前判断 ? '当前判断' : '行动计划'))) {
    throw new Error('新增争票缺少获准方向或依据');
  }
  const { fields, required, dependsOn, priority, answers } = plan;
  const checked = { ...prior, fields, required, dependsOn, priority, answers };
  const output = deliver(checked, view.limits.speech);
  if (text !== output.text) throw new Error('附加计划与实发文字不符');
  const actor = candidate.selected?.actor ?? null;
  if (actor != null && (!view.alive.includes(actor) || actor === view.selfSeat)) throw new Error('附加计划听众无效');
  return { plan: checked, ...output, actor };
}

function atTurn(v, day, round) {
  return v.day === day && v.round === round && v.options[0].actionType === 'DAY_SPEAK';
}

// 只有本席当前公开窗口进入 policy。绝不传入种子、角色表、别席审计或后续轨迹。
// 指定 policy 只重跑所选句与原稿。缺省重跑全部可用稿件。外部函数均需同步且按局独立。
export function compareTwelveSpeech({
  seed = 1, behaviorSeed = 0, selfSeat = 1, day = 1, round = 1,
  policy, approved, opponentFactory = () => decide,
} = {}) {
  if (!Number.isSafeInteger(day) || day < 1 || ![1, 2].includes(round)) throw new Error('发言日或轮次无效');
  const play = decider => runTwelveArena({ seed, behaviorSeed, selfSeat, decider, opponentFactory });
  let before, window, menu, selectedKey;
  const original = play(view => {
    const decision = decide(view);
    if (!atTurn(view, day, round) || decision.action.actionType !== 'DAY_SPEAK') return decision;
    assert.equal(before, undefined);
    before = structuredClone(view);
    const offered = proposals(view, decision);
    menu = offered.menu;
    const { alive, sheriffSeat, speaking, events, pkSeats, limits: { speech: limit } } = view;
    const { target, listener, kind } = offered;
    menu.original.actor = listener;
    if (menu.directed) menu.directed.actor = listener;
    for (const [key, candidate] of Object.entries(additions(approved, view, decision.audit.plan))) {
      if (!/^[a-z][A-Za-z0-9_]*$/.test(key) || key in menu || key === 'policy') throw new Error('附加候选名无效');
      menu[key] = extraProposal(structuredClone(candidate), decision.audit.plan, view);
    }
    const choices = Object.fromEntries(Object.entries(menu).map(([key, draft]) => [key, draft.text]));
    window = { day, round, selfSeat, alive, sheriffSeat, speaking, pkSeats, limit, target, listener, kind, choices,
      eventIndex: events.length, strength: decision.audit.plan.stance?.strength };
    if (policy) {
      // 同文可能对应不同审批和听众。只按候选键取回原记录，禁止凭文字反查。
      const records = Object.fromEntries(Object.entries(menu).map(([key, draft]) =>
        [key, { key, text: draft.text, listener: draft.actor ?? null }]));
      const choice = policy(structuredClone({ ...window, choices: records, events, original: records.original }));
      selectedKey = typeof choice === 'string' ? choice : choice?.key;
      if (typeof selectedKey !== 'string' || !Object.hasOwn(records, selectedKey) ||
          typeof choice !== 'string' && !isDeepStrictEqual(choice, records[selectedKey])) {
        throw new Error('策略未返回获准候选键或原记录');
      }
    }
    return decision;
  });
  const games = { original };
  if (!before) return { window: null, games };
  const at = original.actions.findIndex(a => a.seat === selfSeat && a.day === day &&
    a.round === round && a.action.actionType === 'DAY_SPEAK');
  assert(at >= 0);
  const branches = policy ? { original: menu.original, policy: menu[selectedKey] } : menu;
  for (const [key, draft] of Object.entries(branches)) {
    if (key === 'original') continue;
    let changed = 0;
    const game = play(view => {
      if (!atTurn(view, day, round)) return decide(view);
      assert.deepEqual(view, before);
      const { action, audit } = decide(view);
      assert.deepEqual(action, original.actions[at].action);
      changed++;
      if (draft === menu.original) return { action, audit };
      action.speech = draft.text;
      audit.plan = draft.plan;
      audit.delivery = draft.delivery ? { speech: draft.delivery } : {};
      return { action, audit };
    });
    assert.equal(changed, 1);
    assert.deepEqual(game.roles, original.roles);
    assert.deepEqual(game.actions.slice(0, at), original.actions.slice(0, at));
    assert.deepEqual(game.events.slice(0, window.eventIndex), before.events);
    assert.equal(game.events[window.eventIndex].text, draft.text);
    if (draft === menu.original) assert.deepEqual(game, original);
    games[key] = game;
  }
  const audiences = Object.fromEntries(Object.entries(branches).map(([key, draft]) => [key, draft.actor ?? null]));
  return { window, games, audiences, ...(policy && { selectedKey }) };
}

// 每桌每类只取首个符合条件的窗口。记录器不向任何行动返回结果。
// 在两类桌上都只选奇数席，保留无机会的发牌。先盲跑原策，再以本席重跑，核对全局零差。
export function* speechTrials(seed) {
  const behaviorSeed = (37 * seed + 97) >>> 0;
  for (const table of ['engine', 'mixed']) {
    const found = {};
    const player = collect => {
      const opponent = createTwelveOpponent(behaviorSeed);
      return v => {
        if (table === 'mixed' && !(v.selfSeat % 2)) return opponent(v);
        const decision = decide(v);
        if (collect && v.selfSeat % 2 && !v.pk && decision.action.actionType === 'DAY_SPEAK') {
          const { kind } = proposals(v, decision);
          const { strength } = decision.audit.plan.stance;
          if (kind === 'appeal' && strength === 'lean' ||
              kind === 'question' && strength === 'attention' && v.day >= 2) {
            found[kind] ??= { selfSeat: v.selfSeat, day: v.day };
          }
        }
        return decision;
      };
    };
    const base = runTwelveArena({ seed, behaviorSeed, decider: player(true), opponentFactory: () => player(true) });
    for (const kind of ['appeal', 'question']) {
      const trial = { seed, behaviorSeed, table, kind };
      if (!found[kind]) {
        yield { ...trial, window: null };
        continue;
      }
      const result = compareTwelveSpeech({ seed, behaviorSeed, ...found[kind], opponentFactory: () => player(false) });
      assert.deepEqual(result.games.original, { ...base, selfSeat: found[kind].selfSeat });
      assert.equal(result.window.kind, kind);
      yield { ...trial, ...result };
    }
  }
}

function after(game, window) {
  const { selfSeat, day, round, eventIndex } = window;
  const rest = game.events.slice(eventIndex + 1).filter(e => e.day === day);
  const inRound = type => rest.filter(e => e.type === type && e.round === round);
  const votes = inRound('vote').map(e => [e.seat, e.target]);
  const replies = inRound('speech').filter(e => !e.sheriff && !e.lastWord && e.seat !== selfSeat);
  const exile = rest.find(e => e.type === 'death' && e.cause === 'exile')?.seat ?? null;
  // 次夜出局不抹去当日存活。白天被带走或中枪仍算当日出局。
  const died = rest.some(e => e.type === 'death' && e.seat === selfSeat);
  const dayFinished = game.days > day || Boolean(game.winner);
  const survived = died ? false : dayFinished ? true : null;
  const side = isWolf(game.roles[selfSeat]) ? 'WOLF' : 'GOOD';
  const won = game.gap || game.winner === 'DRAW' ? null : game.winner === side;
  return {
    votes: Object.fromEntries(votes), replies: Object.fromEntries(replies.map(e => [e.seat, e.text])),
    runoff: rest.find(e => e.type === 'exileRunoff')?.seats ?? [], exile, survived, side, won,
    winner: game.winner, gap: game.gap, days: game.days,
  };
}

// 仅作赛后核算。保持参考组其余首投或复投不变，单换听众一票能否改变结算。
// 这个指标不等于愿意改票或一定得救，不能用来选局、选听众或生成文案。
function pivotal({ alive, sheriffSeat, round, pkSeats, listener, target }, ballots) {
  const pk = round === 2;
  const targets = pk ? pkSeats : alive;
  if (!targets.includes(target) || !Object.hasOwn(ballots, listener) || ballots[listener] === target) return false;
  const outcome = vote => {
    const result = resolveBallot({ counts, alive, sheriffSeat, pk, targets, ballots: { ...ballots, [listener]: vote } });
    assert.notEqual(result.kind, 'pending');
    if (result.kind === 'pk') return result.leaders;
    return result.exile ?? null;
  };
  return !isDeepStrictEqual(outcome(ballots[listener]), outcome(target));
}

function difference(window, a, b) {
  const { selfSeat, target, listener } = window;
  const shared = (x, y) => Object.keys(x).map(Number).filter(s => Object.hasOwn(y, s));
  const speakers = shared(a.replies, b.replies);
  const voters = shared(a.votes, b.votes);
  const changedSpeakers = speakers.filter(s => a.replies[s] !== b.replies[s]);
  const changedVotes = voters.filter(s => a.votes[s] !== b.votes[s]);
  const peers = changedVotes.filter(s => s !== selfSeat);
  const moved = changedVotes.includes(listener);
  const resolved = a.won !== null && b.won !== null;
  const decisive = pivotal(window, a.votes);
  return {
    speaking: speakers.includes(listener), repliedDifferently: changedSpeakers.includes(listener),
    anySpeechChanged: changedSpeakers.length > 0,
    speechWindowChanged: Object.keys(a.replies).length !== Object.keys(b.replies).length,
    voting: voters.includes(listener), sharedVotes: voters.length,
    ballotWindowChanged: Object.keys(a.votes).length !== Object.keys(b.votes).length,
    alreadyAligned: a.votes[listener] === target && target != null, pivotal: decisive,
    pivotalAgainstSpeaker: decisive && a.votes[listener] === selfSeat,
    listenerChanged: moved, toward: moved && target != null && b.votes[listener] === target,
    away: moved && target != null && a.votes[listener] === target,
    againstSpeaker: a.votes[listener] === selfSeat, diverted: moved && target != null &&
      a.votes[listener] === selfSeat && b.votes[listener] === target,
    turnedOnSpeaker: moved && b.votes[listener] === selfSeat,
    selfChanged: changedVotes.includes(selfSeat), peerChanged: peers.length > 0, peerVotesChanged: peers.length,
    speakerOnTargetBefore: target != null && a.votes[selfSeat] === target,
    speakerOnTargetAfter: target != null && b.votes[selfSeat] === target,
    runoffChanged: !isDeepStrictEqual(a.runoff, b.runoff),
    exileChanged: a.exile !== b.exile,
    avoidedExile: a.exile === selfSeat && b.exile !== selfSeat && (b.exile !== null || b.survived !== null),
    survivedReference: a.survived, survivedIntervention: b.survived,
    saved: a.exile === selfSeat && b.survived === true,
    selfExiled: a.exile !== selfSeat && b.exile === selfSeat,
    gap: Boolean(a.gap || b.gap), draw: a.winner === 'DRAW' || b.winner === 'DRAW',
    resolved, winsBefore: resolved && a.won, winsAfter: resolved && b.won,
    won: resolved && !a.won && b.won, lost: resolved && a.won && !b.won,
  };
}

export function scoreTwelveSpeech({ window, games, audiences }, from = 'generic', to = 'directed') {
  if (!window || !games[from] || !games[to]) return null;
  const before = after(games[from], window);
  const afterChange = after(games[to], window);
  // 旧记录只保存了内建定向组的听众。显式 null（无主听众）不能沿用原策略的听众。
  const listener = audiences && Object.hasOwn(audiences, to) ? audiences[to] :
    ['original', 'directed'].includes(to) ? window.listener ?? null : null;
  const comparison = difference({ ...window, listener }, before, afterChange);
  const later = game => game.events.slice(window.eventIndex + 1);
  const votes = game => later(game).filter(e => e.type === 'vote');
  const speeches = game => later(game).filter(e => e.type === 'speech' && e.seat !== window.selfSeat);
  return { listener, ...comparison, laterPeerSpeechChanged: !isDeepStrictEqual(speeches(games[from]), speeches(games[to])),
    laterBallotsChanged: !isDeepStrictEqual(votes(games[from]), votes(games[to])) };
}

// 事后定位反应缺口。截到发言刚结束，固定同一公开听众，只比较规则读者的输入。
// 不代入真实身份或私有药史，不推断另一种读者一定能听懂。
function uptake(game, { day, round, listener, alive, eventIndex }) {
  const view = { day, round, selfSeat: listener, alive, phase: 'day', counts, pk: false,
    events: game.events.slice(0, eventIndex + 1) };
  const table = readTable(view);
  const { signals, announced, tentative, claims } = table;
  return { observed: { signals, announced, tentative, claims }, evidence: twelveEvidence(view, table),
    predictions: forecastVotes(view, table, alive).predictions };
}

// 分母是有同一窗口的配对发牌；只比较两路都有机会说话或投票的席，窗口消失另报。
export function summarizeSpeechTrials(trials) {
  const groups = {};
  for (const trial of trials) {
    const { seed, table, kind, window, games } = trial;
    const group = groups[table + '-' + kind] ??= {
      deals: 0, eligible: 0, engineListeners: 0, readers: {}, contrasts: {}, examples: [],
    };
    group.deals++;
    if (!window) continue;
    group.eligible++;
    const { day, selfSeat, listener, target, choices } = window;
    if (table === 'engine' || listener % 2) group.engineListeners++;
    const a = uptake(games.generic, window);
    const b = uptake(games.directed, window);
    for (const key of Object.keys(a)) {
      group.readers[key] = (group.readers[key] ?? 0) + Number(!isDeepStrictEqual(a[key], b[key]));
    }
    for (const [from, to] of [['generic', 'directed'], ['control', 'directed'], ['basis', 'directed'],
      ['original', 'directed'], ['pass', 'directed'], ['generic', 'basis'], ['generic', 'control']]) {
      const row = scoreTwelveSpeech(trial, from, to);
      const totals = group.contrasts[from + '-' + to] ??= {};
      row.identicalText = choices[from] === choices[to];
      for (const [key, value] of Object.entries(row)) {
        if (key !== 'listener') totals[key] = (totals[key] ?? 0) + Number(value);
      }
      if (from === 'generic' && to === 'directed' && (row.listenerChanged || row.exileChanged || row.won || row.lost)) {
        const records = [games[from], games[to]].map(game => {
          const { votes, exile, winner } = after(game, window);
          return { votes, exile, winner };
        });
        group.examples.push({ seed, day, selfSeat, listener, target, records });
      }
    }
  }
  return groups;
}

export function probeTwelveSpeech(deals = 1, firstSeed = 47001) {
  if (!Number.isSafeInteger(deals) || deals < 1 || !Number.isSafeInteger(firstSeed) ||
      firstSeed < 0 || firstSeed + deals > 2 ** 32) throw new Error('发牌范围无效');
  function* trials() {
    for (let seed = firstSeed; seed < firstSeed + deals; seed++) yield* speechTrials(seed);
  }
  return summarizeSpeechTrials(trials());
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , deals = 1, seed = 47001] = process.argv;
  console.log(JSON.stringify(probeTwelveSpeech(Number(deals), Number(seed)), null, 2));
}
