import test from 'node:test';
import assert from 'node:assert/strict';
import { standardEight, standardTwelve, seatsFor, wolfCount, isWolf } from '../core/board.mjs';
import { createDecider, decide, versions, twelveVersions } from '../core/engine.mjs';
import { teamGame, teamWindow } from '../training/team_rows.mjs';

const tokens = text => [1, ...Array.from(text, c => c.codePointAt(0)), 2];
const bit = seat => 1 << (seat - 1);

function example(counts) {
  const seats = seatsFor(counts);
  const deal = Object.entries(counts).flatMap(([role, n]) => Array(n).fill(role));
  const roles = Object.fromEntries(seats.map(s => [s, deal[s - 1]]));
  const views = seats.filter(s => roles[s] === 'VILLAGER').map(selfSeat => ({
    counts, selfSeat, role: roles[selfSeat], alive: seats, sheriffSeat: null, day: 1, phase: 'day',
    round: 1, pk: false, limits: {}, options: [{ actionType: 'DAY_VOTE', targets: seats }],
    events: seats.map(seat => ({ day: 1, type: 'speech', round: 1, seat, text: '合成发言' + seat })),
    privateInfo: { checks: [], teammates: [] },
  }));
  return { group: 'synthetic', startedAt: 123, roles, views };
}

for (const counts of [standardEight, standardTwelve]) {
  const seats = seatsFor(counts), size = seats.length;
  const { roles } = example(counts);
  const pack = seats.filter(s => isWolf(roles[s]));
  test(size + ' 席按队聚合的训练先验与运行端逐席一致，加入语言证据也只加一次', () => {
    const game = example(counts);
    const input = game.views[0];
    const { live, actor, lines, teams } = teamWindow(input, tokens);
    assert.equal(live, (1 << size) - 1);
    assert.equal(lines.length, size - 1);
    assert.equal(teams.length, size === 8 ? 21 : 330);
    assert.ok(Math.abs(teams.reduce((s, [, q]) => s + Math.exp(q), 0) - 1) < 1e-12);
    for (const [m] of teams) {
      assert.equal(m & bit(actor), 0);
      assert.equal(seats.filter(s => m & bit(s)).length, wolfCount(counts));
    }
    const chosen = pack.at(-1);
    for (const scale of [0, 1.5, -2]) {
      const run = scale === 0 ? decide : createDecider({
        ...(size === 8 ? versions : twelveVersions), evidenceVersion: 'synthetic',
        scoreSpeeches: texts => texts.map(t => t === '合成发言' + chosen ? scale : 0),
      });
      const { audit } = run(input);
      assert.equal(audit.teamWeights, undefined);
      const weighted = teams.map(([m, q]) => [m, Math.exp(q + (m & bit(chosen) ? scale : 0))]);
      const mass = weighted.reduce((s, [, w]) => s + w, 0);
      for (const s of seats) {
        const p = weighted.reduce((z, [m, w]) => z + (m & bit(s) ? w : 0), 0) / mass;
        assert.ok(Math.abs(p - audit.wolfProbabilities[s]) < 1e-9);
      }
    }
  });

  test(size + ' 席原文索引按局复用，结算标签不能改变输入', () => {
    const a = example(counts);
    const b = structuredClone(a);
    const seer = wolfCount(counts) + 1;
    [b.roles[1], b.roles[seer]] = [b.roles[seer], b.roles[1]];
    const [, x, y, actual, windows] = teamGame(a, tokens).example;
    const [, x2, y2, actual2, other] = teamGame(b, tokens).example;
    assert.deepEqual(x, x2);
    assert.deepEqual(windows, other);
    assert.notEqual(actual, actual2);
    assert.notDeepEqual(y, y2);
    assert.equal(actual, (1 << wolfCount(counts)) - 1);
    assert.equal(x.length, size);
    assert.equal(windows.length, 1);
    for (const [actor, sources] of windows[0][1]) {
      assert.deepEqual(sources[actor - 1], []);
      assert.equal(sources.flat().length, size - 1);
    }
    b.views.push(b.views[0]);
    assert.throws(() => teamGame(b, tokens), /重复/);
    b.views.pop();
    b.views[1].events[0].text = '另一份记录';
    assert.throws(() => teamGame(b, tokens), /公开发言/);
  });

  test(size + ' 席训练窗口排除当轮实投、其他席私有资料、本席原话和未来', () => {
    const { views: [v] } = example(counts);
    const before = teamWindow(v, tokens);
    const event = { type: 'speech', day: 1, seat: 1, round: 1, text: '不应交给编码器' };
    v.events.push({ ...event, private: true }, { ...event, day: 2 }, { ...event, round: 2 },
      { ...event, afterVote: true }, { type: 'vote', day: 1, round: 1, seat: 1, target: 2 });
    v.events[v.selfSeat - 1].text = event.text;
    v.privateInfo.checks.push({ day: 2, seat: 2, wolf: true });
    assert.deepEqual(teamWindow(v, text => {
      assert.notEqual(text, event.text);
      return tokens(text);
    }), before);
    assert.equal(teamWindow({ ...v, pk: true }, tokens), undefined);
    assert.equal(teamWindow({ ...v, role: 'WOLF' }, tokens), undefined);
    assert.equal(teamWindow({ ...v, events: v.events.slice(1) }, tokens), undefined);
  });
}

test('同一人两段警上原话在多个投票视角中按顺序复用', () => {
  const game = example(standardTwelve);
  for (const view of game.views) {
    view.events.unshift(...['我参选。', '我退水。'].map(text => ({
      type: 'speech', seat: 1, round: 1, day: 1, sheriff: true, text,
    })));
  }
  const [, words, , , windows] = teamGame(game, tokens).example;
  assert.equal(words.length, 14);
  for (const [, source] of windows[0][1]) {
    assert.deepEqual(source[0].map(i => words[i]), ['我参选。', '我退水。', '合成发言1'].map(tokens));
  }
});

test('同日同一席的公开原文须在词元归一前核验，数字归一不能掩盖报验目标冲突', () => {
  const g = example(standardTwelve);
  for (const v of g.views) v.events[1].text = '我验4号是狼人。';
  const normalized = text => tokens(text.replace(/\d+/gu, 'N'));
  assert.doesNotThrow(() => teamGame(g, normalized));
  g.views[1].events[1].text = '我验5号是狼人。';
  assert.throws(() => teamGame(g, normalized), /公开发言/);
});
