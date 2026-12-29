import assert from 'node:assert/strict';
import test from 'node:test';
import { seatsFor, standardEight, standardTwelve } from '../core/board.mjs';
import { readTable } from '../core/evidence.mjs';
import { citationTable } from '../core/citations.mjs';
import { forecastVotes } from '../core/forecast.mjs';
import { interpret, permitsForecast } from '../core/language.mjs';
import { observations } from '../core/understanding.mjs';

for (const counts of [standardEight, standardTwelve]) {
  const alive = seatsFor(counts), size = alive.length, seat = 4, a = size - 1, b = size;
  const event = text => ({ type: 'speech', day: 2, round: 1, seat, text });
  const view = (...words) => ({ counts, alive, selfSeat: 1, day: 2, round: 1, events: words.map(event) });
  const at = (text, target, last = false) => {
    const i = last ? text.lastIndexOf(target) : text.indexOf(target);
    assert.notEqual(i, -1);
    return [i, i + String(target).length];
  };
  const hit = (text, target, last = false, label = 'vote') =>
    ({ kind: label, source: 'sequence', score: .99, target, anchor: at(text, target, last) });
  const model = (text, ...hits) => readTable(view(text), () => hits);

  test(size + '人票意的后置撤回只绑定本段最近一次本人表态，实投不能追认为承诺', () => {
    for (const tail of ['我把这张票收回来。', '刚才那票不算。', '哎等等，这句话作废。', '啧，又觉得不对，这个决定撤掉。', '算了，当我没说。']) {
      const text = '我是预言家。我验3号查杀。我投' + a + '号。' + tail;
      const state = view(text);
      const raw = readTable(state);
      for (const table of [raw, citationTable(raw)]) {
        assert.deepEqual(table.announced, {}, text);
        assert.deepEqual(table.claims, { [seat]: 'SEER' }, text);
        assert.deepEqual(table.signals.map(s => s.kind), ['checkWolf'], text);
      }
      assert.deepEqual(interpret(state.events, size).intents, {}, text);
      assert.deepEqual(forecastVotes(state, raw, alive).predictions, {}, text);
      assert.equal(permitsForecast(event(text), size, a, at(text, a)), false, text);
      const cast = { type: 'vote', seat, day: 2, round: 1, target: b };
      assert.equal(readTable({ ...state, events: [...state.events, cast] }).ballots[0].promised, null, text);
      for (const label of ['vote', 'lean']) {
        const t = model(text, hit(text, a, false, label));
        assert.deepEqual(t.tentative, {}, text);
        assert.deepEqual(t.confirmed.announced, {}, text);
        assert.equal(t.statements.find(s => s.estimate).estimate.withheld, 'withdrawn', text);
        const [cue] = observations([hit(text, a, false, label)], { seat, text }, size);
        assert.equal(cue.withheld, 'withdrawn', text);
      }
    }
  });

  test(size + '人引述、假设、他人或另一个话题的撤回不影响本人的票', () => {
    for (const tail of ['我验3号查杀。这句话作废。', '我把这票收回来？', '我没有把这票收回来。', '收回刚才对3号身份的判断。',
      '3号说：“我把这票收回来。”', '如果我把这票收回来，你还会改吗？', '他把这票收回来。', '警上，我把这票收回来。',
      '上一轮，我把这票收回来。', '如果2号不交代，我投3号。这句话作废。']) {
      const text = '今天我投' + a + '号。' + tail;
      assert.equal(readTable(view(text)).announced[seat], a, text);
      assert.equal(model(text, hit(text, a)).tentative[seat], a, text);
    }
    const prefix = '今天我投' + a + '号。';
    assert.deepEqual(readTable(view(prefix, '我把这票收回。')).announced, {});
    assert.equal(readTable(view(prefix, '这个决定撤掉。')).announced[seat], a);
  });

  test(size + '人撤回后承诺可重新成立，短标签不能借后句同一目标补回旧票', () => {
    for (const target of [a, b]) {
      const text = '我投' + a + '号……算了，当我没说。' + target + '号才是我今天要出的。';
      assert.equal(readTable(view(text)).announced[seat], target);
      assert.deepEqual(model(text, hit(text, a)).tentative, {});
      const old = hit(text, a), now = hit(text, target, true);
      for (const hits of [[old, now], [now, old]]) {
        const t = model(text, ...hits);
        assert.equal(t.tentative[seat], target);
        assert.equal(t.confirmed.announced[seat], target);
        assert.deepEqual(t.statements.find(s => s.tentative).estimate.anchor, now.anchor);
      }
    }
    const change = '我投' + a + '号。等等，我改投' + b + '号。';
    assert.deepEqual(model(change, hit(change, a)).tentative, {});
    assert.equal(model(change, hit(change, a), hit(change, b)).tentative[seat], b);
  });

  test(size + '人条件前件与票意按提及分别核对，换日期不解除前提', () => {
    for (const premise of ['如果昨天3号没投' + a + '号', a + '号再不把那刀交代清楚', a + '号再不跳身份']) {
      const text = premise + '，今天我投' + a + '号。';
      assert.deepEqual(readTable(view(text)).announced, {}, text);
      assert.deepEqual(model(text, hit(text, a)).tentative, {}, text);
      const t = model(text, hit(text, a, true));
      assert.equal(t.tentative[seat], a, text);
      assert.equal(t.statements.find(s => s.tentative).estimate.conditional, true, text);
      assert.deepEqual(t.confirmed.announced, {}, text);
      const renewed = text + '本轮我投' + a + '号。';
      const same = model(renewed, hit(text, a, true), hit(renewed, a, true));
      assert.equal(same.confirmed.announced[seat], a, renewed);
      assert.deepEqual(model(renewed, hit(text, a, true)).confirmed.announced, {}, renewed);
    }
    assert.equal(readTable(view('3号解释不解释都随便，我投' + a + '号。')).announced[seat], a);
    assert.equal(readTable(view('昨天3号没投4号，今天我投' + a + '号。')).announced[seat], a);
    const cross = '如果昨天4号没投3号，今天我投2号。';
    assert.deepEqual(readTable(view(cross)).announced, {});
    const t = model(cross, ...[4, 3, 2].map(n => hit(cross, n)));
    assert.deepEqual(t.confirmed.announced, {});
    assert.deepEqual(t.tentative, { [seat]: 2 });
    const direct = readTable(view('2号再不交代，我投2号，我是预言家，我验3号查杀。'));
    assert.deepEqual(direct.claims, { [seat]: 'SEER' });
    assert.deepEqual(direct.signals.map(s => s.kind), ['checkWolf']);
  });

  test(size + '人评选、问题和短标签错席不能变成本人放逐票，独立放逐表态仍生效', () => {
    for (const text of ['投MVP的话我投' + a + '号。', 'MVP票，我投' + a + '号。', '我投' + a + '号？', '有人说“我投' + a + '号”。']) {
      assert.deepEqual(model(text, hit(text, a)).tentative, {}, text);
      const own = text + '放逐我投' + b + '号。';
      assert.equal(model(own, hit(own, a), hit(own, b)).tentative[seat], b, own);
      assert.equal(model(own, hit(own, b)).confirmed.announced[seat], b, own);
    }
    const text = '我投' + a + '号。';
    assert.deepEqual(model(text, { ...hit(text, a), target: b }).tentative, {});
  });
}
