import assert from 'node:assert/strict';
import test from 'node:test';
import { standardEight, standardTwelve, seatsFor } from '../core/board.mjs';
import { readTable } from '../core/evidence.mjs';
import { planSpeech } from '../core/plans.mjs';
import { deliver } from '../core/speech.mjs';
import { resolveBallot } from '../core/consequences.mjs';
import { strategy } from '../core/candidates.mjs';

const speech = { actionType: 'DAY_SPEAK', targets: [] };
const say = (seat, text) => ({ type: 'speech', day: 3, round: 1, seat, text });
const vote = (seat, target, round = 1) => ({ type: 'vote', day: 2, seat, round, target });
const gone = { type: 'death', day: 2, seat: 2, cause: 'exile' };
const scored = (target, own, support = 0) =>
  ({ actionType: 'DAY_SPEAK', target, own, support, impact: 0, score: own + .8 + support * strategy.support });

for (const counts of [standardEight, standardTwelve]) {
  const seats = seatsFor(counts);
  const n = seats.length;
  const target = n - 1, rival = n - 2, peer = n;
  const self = 3;
  const view = { counts, selfSeat: self, role: 'VILLAGER', alive: seats.filter(s => s !== 2),
    day: 3, phase: 'day', round: 1, sheriffSeat: n === 12 ? peer : null,
    options: [speech], limits: { speech: 210 } };
  const events = [vote(target, 2), vote(rival, 4), vote(peer, 2), gone];
  const rows = [scored(target, .4), scored(rival, .2)];
  function run(input = {}, comparison = rows, queries = {}, classify) {
    const state = { ...view, events, ...input };
    const table = readTable(state, classify);
    const plan = planSpeech(state, comparison[0], table.confirmed ?? table, [], undefined, {
      compare: () => comparison,
      estimate: s => ({ wolf: s === target ? .7 : .6, certain: { wolf: null } }),
      ...queries,
    });
    return { plan, text: deliver(plan, state.limits.speech).text };
  }

  test(n + '席只按同日同轮放逐票比较，用仍能改票的同票人核对分歧', () => {
    const { plan, text } = run();
    assert.equal(plan.stance.strength, 'attention');
    assert.equal(plan.committed, false);
    assert.deepEqual(plan.stance.evidenceRefs, [0, 1, 3]);
    assert.ok(text.includes(`第2天首投${target}号投了2号，${rival}号投了4号`));
    assert.ok(text.includes(`${peer}号`));
    assert.match(text, /票型不能定狼/);
    assert.doesNotMatch(text, /我投|我会投|是狼|保证|确定票|概率/);
    const outreach = plan.outreach;
    assert.equal(outreach.audience, peer);
    assert.equal(outreach.listeners.find(l => l.actor === peer).sharedBallot.eventIndex, 2);
    const { from, before, after, otherVotes } = outreach.selection;
    const outcome = target => resolveBallot({ ...view, targets: view.alive,
      ballots: { ...otherVotes, [peer]: target } });
    assert.deepEqual(outcome(from[peer]), before);
    assert.deepEqual(outcome(target), after);
    assert.notEqual(before.exile, target);
    assert.equal(after.exile, target);
    for (const limit of [4, 19, 43, 77, 120, 210]) {
      const limited = run({ limits: { speech: limit } });
      const { delivery, text } = deliver(limited.plan, limit);
      assert.ok([...text].length <= limit);
      const kept = delivery.selected.map(item => item.field);
      if (kept.includes('争票') || kept.includes('跟进')) {
        assert.ok(kept.includes('判断依据') && kept.includes('当前判断'));
        assert.ok(text.includes(target + '号投了2号'));
      }
    }
  });

  test(n + '席争取同票人时核对原票票种，不能用竞选票和未知票作证', () => {
    for (const flag of [{ sheriff: true }, { ballot: 'unknown' }, { type: 'sheriffVote' }]) {
      const altered = events.map(e => e.seat === peer ? { ...e, ...flag } : e);
      const { plan, text } = run({ events: altered });
      assert.equal(plan.outreach.listeners.find(l => l.actor === peer).sharedBallot, undefined);
      assert.equal(plan.outreach.audience, undefined);
      assert.doesNotMatch(text, /你当时也投|你们当时也投/);
    }
    const table = readTable({ ...view, events: [
      { ...vote(peer, 4), ballot: 'unknown' }, vote(peer, 2), gone] });
    assert.deepEqual(table.ballots.map(b => [b.actor, b.target, b.eventIndex]), [[peer, 2, 1]]);
  });

  test(n + '席一张普通预测票足以抹平的排序差保留为接近，平分和纯合票不点名', () => {
    const close = [scored(target, .2 + strategy.support), scored(rival, .2)];
    const result = run({ events: [say(rival, '我是平民。')] }, close);
    assert.equal(result.plan.stance.comparison.close, true);
    assert.equal(result.plan.stance.suspicion, undefined);
    assert.match(result.text, /自称平民.*接近/);
    assert.match(result.text, new RegExp('不能凭自述排除' + rival + '号.*不能作为指认' + target + '号的依据'));
    assert.equal(run({}, close).plan.outreach.appeal, undefined);
    for (const ranking of [[scored(target, .2), scored(rival, .2)], [scored(target, .2, 1), scored(rival, .2)]]) {
      const { plan, text } = run({}, ranking);
      assert.equal(plan.stance.strength, 'none');
      assert.equal(plan.outreach.appeal, undefined);
      assert.doesNotMatch(text, /号|更怀疑|这票投/);
    }
    const alternate = run({}, [scored(target, .4, 1), scored(rival, .3, 2), scored(1, .39)]);
    assert.equal(alternate.plan.stance.comparison.close, true);
    assert.equal(alternate.plan.outreach.appeal, undefined);
  });

  test(n + '席比较认民人数只数公开且仍有效的本人声明，不用本席真身份补数', () => {
    const group = [target, ...view.alive.filter(s => ![self, target, rival].includes(s)).slice(0, counts.VILLAGER)];
    const claims = group.map(actor => say(actor, '我是平民。'));
    const { plan, text } = run({ events: claims });
    assert.ok(text.includes(`本局只有${counts.VILLAGER}个平民`));
    assert.equal(plan.stance.evidenceRefs.length, group.length);
    assert.equal(plan.outreach.appeal, undefined);
    assert.doesNotMatch(text, /一定|撒谎|冒充|必有狼/);
    for (const subset of [claims.slice(1), [...claims, say(target, '我不是平民。')],
      [...claims.slice(1), { ...claims[0], private: true }], [...claims.slice(1), say(self, '我是平民。')],
      [...claims.slice(1), say(rival, target + '号说他是平民。')]]) {
      assert.doesNotMatch(run({ events: subset }).text, /本局只有/);
    }
  });

  test(n + '席票权未知、票种不符、已同向、被放逐者身份未知时各守边界', () => {
    const mute = { ...view, sheriffSeat: n === 12 ? undefined : peer };
    assert.equal(run(mute).plan.outreach.appeal, undefined);
    for (const subset of [
      [vote(target, 2), vote(rival, 4, 2), vote(peer, 2), gone],
      [vote(target, 2), vote(rival, 4), vote(peer, 2, 2), gone],
      [vote(target, 2), vote(rival, 4), { ...vote(peer, 2), type: 'sheriffVote' }, gone],
      [vote(target, 2), vote(rival, 4), { ...vote(peer, 2), private: true }, gone],
      [vote(target, 2), vote(rival, 4), vote(peer, 2), { ...gone, cause: 'night' }],
      [...events, say(peer, '我投' + target + '号。')],
      [...events, say(peer, '我倾向投' + target + '号。')],
      [...events, say(4, '我验' + target + '号是好人。')],
    ]) {
      const obs = run({ events: subset });
      assert.equal(obs.plan.outreach.appeal, undefined);
      assert.doesNotMatch(obs.text, /【争票】|放逐了好人|铁狼/);
    }
    assert.equal(run({}, rows, { prediction: s => s === peer ? target : undefined }).plan.outreach.appeal, undefined);
    assert.equal(run({ alive: view.alive.filter(s => s !== peer) }).plan.outreach.appeal, undefined);
    for (const role of n === 12 ? ['WHITE_WOLF_KING', 'WOLF'] : ['WOLF']) {
      // 狼人照平民的句式点名，否则不表态本身就暴露阵营。点名记作虚构，也不去争票。
      const { plan, text } = run({ role });
      const pattern = new RegExp(`我先关注${target}号，还没定票。【判断依据】我现在更怀疑${target}号。`);
      assert.match(text, pattern);
      assert.match(run({}, rows, { ballotImpact: () => undefined }).text, pattern);
      assert.deepEqual(plan.stance.fiction, { kind: 'suspicion', seat: target });
      assert.equal(plan.stance.suspicion, undefined);
      assert.doesNotMatch(text, /争票|同伴|队友/);
    }
  });

  test(n + '席保留本人的公开方向，撤票、转述、假设和未获印证的模型线索不得进入举证', () => {
    const direction = '我投5号。';
    const other = run({ events: [say(peer, `我怀疑${target}号。`)] });
    assert.match(other.text, /被点名不能定狼/);
    assert.ok(other.text.includes(`${peer}号怀疑${target}号`));
    assert.equal(other.plan.outreach.appeal, undefined);
    const active = run({ events: [say(target, direction)] });
    assert.ok(active.text.includes(target + '号说要投5号'));
    assert.deepEqual(active.plan.stance.evidenceRefs, [0]);
    const soft = run({ events: [say(target, '我倾向投5号。')] });
    assert.match(soft.text, /倾向投5号/);
    assert.doesNotMatch(soft.text, /说要投5号/);
    for (const msg of [direction + '我不投5号。', '他说他投5号。', '如果他不解释我才投5号。',
      '警徽票，我投5号。']) {
      assert.doesNotMatch(run({ events: [say(target, msg)] }).text, /说要投5号|倾向投5号/);
    }
    const split = run({ events: [say(target, direction)] }, rows, {}, () => []);
    assert.doesNotMatch(split.text, /说要投5号|倾向投5号/);
  });
}
