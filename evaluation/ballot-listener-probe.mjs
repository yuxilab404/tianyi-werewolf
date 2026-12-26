import assert from 'node:assert/strict';
import { isWolf } from '../core/board.mjs';
import { runTwelveArena } from './twelve-arena.mjs';
import { createTwelvePool } from './twelve-pool.mjs';
import { createTwelveOpponent } from './twelve-opponent.mjs';
import { appendExchange, oldView, verifyExchange, audienceRows, fitListener, chooseFromRows } from './ballot-listener.mjs';

function arena(seed, factory, wrap) {
  const behaviorSeed = seed * 37 + 97;
  const make = () => wrap(factory(behaviorSeed));
  return runTwelveArena({ seed, behaviorSeed, decider: make(), opponentFactory: make });
}

export function train(first, count) {
  const examples = [];
  for (let seed = first; seed < first + count; seed++) {
    const save = [];
    const game = arena(seed, createTwelvePool, play => view => {
      const batch = audienceRows(view);
      if (batch) for (const r of batch.rows) if (r.known === undefined) save.push(r);
      return play(view);
    });
    for (const r of save) examples.push({ ...r, label: Number(isWolf(game.roles[r.seat])) });
  }
  return { ...fitListener(examples), candidates: examples.length };
}

const marker = '\n【核票】';
const query = e => e.type === 'speech' && e.text.includes(marker) && !e.text.includes(marker + '答');
const voter = (a, q) => a.seat === q.seat && a.day === q.day && !a.pk &&
  ['DAY_VOTE', 'DAY_VOTE_ABSTAIN'].includes(a.action.actionType);

// 除核票附栏外，负控严格核对完整公开事件、动作与结果。按牌缓存原策略的纯函数输出。
// 键包括整个旧策略输入，分支更改此前任意动作后，各席按收到的新视图重算。
function clean(game) {
  const { events } = oldView({ events: game.events, prior: [] });
  const actions = game.actions.map(a => a.action.speech ? { ...a, action: { ...a.action,
    speech: a.action.speech.split(marker)[0] } } : a);
  return { ...game, events, actions };
}

function run(seed, factory, model, cache, mode, listener) {
  let trace;
  const game = arena(seed, factory, play => view => {
    const old = oldView(view);
    const key = JSON.stringify(old);
    if (!cache.has(key)) cache.set(key, play(old));
    const base = cache.get(key);
    if (mode === 'original') return base;
    const q = view.events.find(query);
    if (view.options[0].actionType === 'DAY_VOTE' && !view.pk && q?.day === view.day &&
        q.seat === view.selfSeat && listener !== 'off') {
      const request = verifyExchange(view);
      assert(request);
      const batch = audienceRows(view);
      const picked = batch && chooseFromRows(batch, model, view.selfSeat, listener === 'auto');
      trace = { request, picked, prefix: old };
      if (picked) return { action: { actionType: 'DAY_VOTE', actionData: { targetSeat: picked.target },
        voteReason: '按当前公开记录及本席查验比较。' } };
    }
    return { action: appendExchange(view, base.action, mode) };
  });
  return { game, trace, clean: clean(game) };
}

function record(game, q, seat) {
  const get = f => game.events.find(e => e.day === q.day && f(e));
  const vote = get(e => e.type === 'vote' && e.round === 1 && e.seat === q.seat)?.target;
  const pk = get(e => e.type === 'exileRunoff')?.seats ?? [];
  const exile = get(e => e.type === 'death' && e.cause === 'exile')?.seat ?? null;
  return { vote, hit: isWolf(game.roles[vote]), pk, exile, exiledWolf: isWolf(game.roles[exile]),
    speakerExiled: exile === seat, winner: game.winner, gap: game.gap };
}

export function trial(seed, factory, model) {
  const cache = new Map();
  const play = (mode, listener) => run(seed, factory, model, cache, mode, listener);
  const original = play('original', 'off');
  const control = play('exact', 'off');
  assert.deepEqual(original.clean, control.clean);
  const ref = play('generic');
  const arm = play('exact');
  const q = ref.game.events.find(query);
  const info = { seed, questioned: !!q, answered: arm.game.events.some(e => e.text?.includes(marker + '答')),
    originalWinner: original.game.winner, winner: ref.game.winner };
  if (q) {
    info.day = q.day;
    info.wolfListener = isWolf(ref.game.roles[q.seat]);
  }
  assert.deepEqual(ref.trace?.prefix, arm.trace?.prefix);
  const para = play('paraphrase');
  const rumor = play('rumor');
  const auto = play('generic', 'auto');
  assert.deepEqual(arm.clean, para.clean);
  assert.deepEqual(ref.clean, rumor.clean);
  if (info.answered) assert.deepEqual(arm.clean, auto.clean);
  if (!ref.trace) {
    assert.deepEqual(ref.clean, arm.clean);
    return { ...info, reason: q ? 'noVote' : 'noWindow' };
  }
  const { request } = arm.trace;
  assert.equal(ref.trace.request.status, 'missing');
  if (info.answered) {
    assert.equal(request.status, 'verified');
    assert.equal(rumor.trace.request.status, 'contradicted');
    assert.equal(para.trace.request.status, 'verified');
  }
  const at = ref.game.actions.findIndex(a => voter(a, q));
  assert(at >= 0);
  assert.deepEqual(ref.clean.actions.slice(0, at), arm.clean.actions.slice(0, at));
  if (!arm.trace.picked || !info.answered) {
    assert.deepEqual(ref.clean, arm.clean);
    return { ...info, reason: !info.answered ? 'noAnswer' : info.wolfListener ? 'wolf' : 'noChoice' };
  }
  const speaker = request.other;
  const camp = isWolf(arm.game.roles[speaker]) ? 'WOLF' : 'GOOD';
  const a = record(ref.game, q, speaker);
  const b = record(arm.game, q, speaker);
  const raw = record(original.game, q, speaker);
  const scores = arm.trace.picked.scores;
  const row = scores.find(s => s.seat === speaker);
  const changed = a.vote !== b.vote;
  if (!changed) assert.deepEqual(ref.clean, arm.clean);
  return { ...info, reason: 'eligible', request, camp, a, b, raw,
    delta: row?.delta ?? 0, ...(changed && { scores }) };
}
