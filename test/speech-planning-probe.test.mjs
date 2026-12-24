import assert from 'node:assert/strict';
import test from 'node:test';
import { eightSeats } from '../core/board.mjs';
import { express } from '../core/speech.mjs';
import { probe, recognition } from '../evaluation/speech-planning-probe.mjs';
import { legacyExpress, greedyExpress } from '../evaluation/speech-selectors.mjs';

test('识别按受话人和主题评分，区分问票和问怀疑依据，排除他席、引文与条件', () => {
  for (const seat of eightSeats) {
    const rows = recognition(seat);
    assert.equal(rows.filter(row => row.expected).length, 7);
    assert.equal(rows.filter(row => row.expected === 'suspicion').length, 2);
    for (const row of rows) {
      assert.ok(row.correct, seat + '号 ' + row.name);
    }
  }
});

test('轮换本席和问话人，保留必选栏目、事实及承诺，不因排版变更立场', () => {
  for (const seat of eightSeats) {
    for (const limit of [12, 24, 38, 210]) {
      for (const { plan, baseline, greedy, candidate, name, before, after, source, target } of probe(limit, seat)) {
        const note = `${seat}号 ${name} ${limit}字 ${candidate}`;
        assert.equal(legacyExpress(plan, limit), baseline, note);
        assert.equal(greedyExpress(plan, limit), greedy, note);
        assert.equal(express(plan, limit), candidate, note);
        assert.ok([...candidate].length <= limit, note);
        for (const key of plan.required) {
          assert.ok([plan.fields[key]].flat().some(text => candidate.includes(text)), note);
        }
        if (limit === 210) assert.equal(candidate, baseline, note);
        for (const metric of ['identity', 'datedCheck', 'basis']) if (before[metric]) assert.ok(after[metric], note);
        if (before.answer !== undefined) {
          assert.ok(after.answer, note);
          if (limit >= 38) assert.ok(after.addressed, note);
        }
        if (name === '女巫藏身份') {
          assert.doesNotMatch(candidate, /女巫|解药|救|毒|刀/, note);
          assert.ok(!plan.identity && !plan.potions, note);
        }
        if (name === '同分未定') assert.ok(plan.tied, note);
        if (name === '同分未定' || name === '首位') {
          assert.doesNotMatch(candidate, /(?:怀疑|倾向|投)\d/, note);
        }
        if (name === '他人报验') {
          assert.ok(plan.lean && !plan.committed, note);
          assert.doesNotMatch(candidate, /我投|我验|我第1晚验/, note);
          if (limit === 210) assert.ok(candidate.includes(`${source}号报过${target}号查杀`), note);
        }
        if (name.startsWith('查杀后')) {
          assert.ok(plan.committed, note);
          assert.match(candidate, new RegExp(`${target}号查杀|验${target}号是狼`), note);
          assert.ok(candidate.includes(`投${target}`), note);
        }
      }
    }
  }
});

test('给出实质答复先于称呼，短版留住查验夜次及已批准身份', () => {
  const find = (limit, name) => probe(limit, 1).find(row => row.name === name);
  const short = find(12, '女巫藏身份');
  assert.equal(short.before.answer, false);
  assert.equal(short.after.answer, true);
  assert.equal(short.after.addressed, false);

  const reply = find(24, '查杀后问票');
  assert.equal(reply.before.answer, true);
  assert.equal(reply.after.addressed, true);
  assert.equal(reply.before.datedCheck, true);
  assert.equal(reply.after.datedCheck, true);

  const noResult = find(38, '无验可报');
  assert.equal(noResult.after.addressed, true);
  assert.equal(noResult.before.identity, true);
  assert.equal(noResult.after.identity, true);
  assert.equal(find(24, '无验可报').before.answer, false);
  assert.equal(find(24, '无验可报').after.answer, true);
});

test('原计划的最短必选句也超限时保留引擎报错', () => {
  assert.throws(() => probe(1, 1), /发言上限不足/);
});
