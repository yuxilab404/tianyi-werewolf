import assert from 'node:assert/strict';
import test from 'node:test';
import { seatsFor, standardEight, standardTwelve } from '../core/board.mjs';
import { citationTable } from '../core/citations.mjs';
import { createDecider, decide, twelveVersions, versions } from '../core/engine.mjs';
import { readTable } from '../core/evidence.mjs';

for (const [counts, selfSeat, role, name, version] of [
  [standardEight, 8, 'WITCH', '女巫', versions], [standardTwelve, 10, 'GUARD', '守卫', twelveVersions],
]) {
  const view = text => ({
    counts, alive: seatsFor(counts), selfSeat, role, day: 3, round: 1, phase: 'day', sheriffSeat: null,
    events: [{ type: 'speech', day: 3, round: 1, seat: 3, text }],
    privateInfo: role === 'WITCH' ? { potions: [{ day: 1, kind: 'save', seat: 5 }] } : { guards: [{ day: 1, seat: 5 }] },
    options: [{ actionType: 'DAY_SPEAK', targets: [] }], limits: { speech: 300 },
  });
  const hit = '昨夜我验' + selfSeat + '号查杀';
  const claim = '我是' + name;
  // 故意让分类器对所有提及都确信。最终公开仍须分别核实来源。
  const classify = ({ text }) => [...text.matchAll(/女巫|守卫|([1-9]\d*)号查杀/gu)].map(m => ({
    kind: m[1] ? 'wolf' : role, target: Number(m[1] ?? 0), score: .99,
    anchor: [m.index, m.index + (m[1] ?? m[0]).length],
  }));
  const merged = createDecider({ ...version, classify, semanticVersion: 'synthetic-context' });
  function check(text, expected) {
    for (const run of [decide, merged]) {
      const { action, audit } = run(view(text));
      assert.equal(audit.plan.identity, expected ? role : undefined, text);
      if (expected) assert.match(action.speech, /解药救了5号|守护了5号/u, text);
      else assert.doesNotMatch(action.speech, /对跳|报我查杀|女巫|守卫|解药|守护/u, text);
    }
  }

  test(name + '文稿和缺少正文的转述可跨句引出内容，不能凭第一人称亮身份', () => {
    for (const line of [claim, hit]) {
      for (const lead of ['6号说过。', '以下是他编的对白。', '这只是我计划中的台词，',
        '上个游戏，', '我给你们一段台词。各位，']) check(lead + line + '。', false);
    }
    check('6号的原文如下。我是预言家。' + hit + '。', false);
  });

  test(name + '只让本人对前一句的否认和虚构说明收紧披露，保留已明确的原话和真实重报', () => {
    for (const line of [claim, hit]) {
      for (const tail of ['我撤销这句话。', '这段话我不认可。', '这句话是我虚构的。', '这是我未来的台词。']) {
        check(line + '。' + tail, false);
      }
      for (const tail of ['这是我的原话。', '我没有撤销这句话。', '他不认可这句话。', '这句话是我的真心话。']) {
        check(line + '。' + tail, true);
      }
      check('3号发言：' + line + '。', true);
      check('6号说过。' + line + '。说回我本人，' + line + '。', true);
      check(line + '。这句话是虚构的。说回本局，' + line + '。', true);
    }
  });

  test(name + '只收紧公开证据，保留原始估计、其他目标和有效票意', () => {
    const text = '我投7号。首夜我验4号金水。' + hit + '。我撤销这句话。';
    for (const fn of [undefined, classify]) {
      const raw = readTable(view(text), fn);
      const table = raw.confirmed ?? raw;
      const original = structuredClone(table);
      const shown = citationTable(table);
      assert.deepEqual(table, original);
      assert.ok(table.signals.some(s => s.kind === 'checkWolf' && s.target === selfSeat));
      assert.deepEqual(shown.signals.filter(s => s.kind.startsWith('check')).map(s => [s.kind, s.target]),
        fn ? [] : [['checkGood', 4]]);
      assert.deepEqual(shown.announced, table.announced);
      if (!fn) assert.deepEqual(shown.announced, { 3: 7 });
    }
  });
}
