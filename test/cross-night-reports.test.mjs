import assert from 'node:assert/strict';
import test from 'node:test';
import { seatsFor, standardEight, standardTwelve } from '../core/board.mjs';
import { citationTable } from '../core/citations.mjs';
import { decide } from '../core/engine.mjs';
import { readTable, reportSources } from '../core/evidence.mjs';

const say = (day, text, seat = 6) => ({ type: 'speech', day, round: 1, seat, text });
const claim = '我是预言家。';
const checks = rows => rows.filter(s => s.kind === 'checkWolf' || s.kind === 'checkGood')
  .map(s => [s.actor, s.target, s.kind, s.eventIndex, s.night]);
const classify = ({ text }) => [...text.matchAll(/(\d+)号(查杀|金水)/gu)].map(m => ({
  kind: m[2] === '查杀' ? 'wolf' : 'good', target: +m[1], score: .97, anchor: [m.index, m.index + m[1].length],
}));
const wolf = [6, 2, 'checkWolf', 0, 1];
const good = [6, 2, 'checkGood', 1, 2];
const older = say(1, claim + '首夜验2号查杀。');
const newer = say(2, '第二夜我验2号金水。');

for (const counts of [standardEight, standardTwelve]) {
  const alive = seatsFor(counts);
  const label = alive.length + ' 人';
  const state = events => ({
    counts, events, day: 3, phase: 'day', round: 1, selfSeat: 1, role: 'VILLAGER', alive, sheriffSeat: null,
    privateInfo: {}, limits: { voteReason: 160 }, options: [{ actionType: 'DAY_VOTE', targets: alive.filter(s => s !== 1) }],
  });
  function verify(events, expected, models = [undefined, classify]) {
    for (const model of models) {
      const table = readTable(state(events), model);
      assert.deepEqual(checks(table.signals), expected);
      assert.deepEqual(checks(reportSources(table)), expected);
      assert.deepEqual(checks(citationTable(table.confirmed ?? table).signals), expected);
      if (model) assert.deepEqual(checks(table.confirmed.signals), expected);
    }
  }

  test(label + '同人同目标给相反结果，缺夜次、反向先后和模型漏听都不能选边', () => {
    verify([say(3, older.text + newer.text)], []);
    verify([say(2, newer.text), say(3, older.text)], []);
    for (const a of ['首夜', '']) for (const b of ['第二夜', '']) {
      for (const [first, second] of [['查杀', '金水'], ['金水', '查杀']]) {
        const events = [say(1, claim + a + '我验2号' + first + '。'), say(2, b + '我验2号' + second + '。')];
        verify(events, [], [undefined, classify, ...events.map(e => x => x.text === e.text ? classify(x) : [])]);
        const table = readTable(state(events));
        assert.deepEqual(table.events, events);
        assert.deepEqual(checks(table.statements).map(s => s.slice(3)), [[0, a ? 1 : undefined], [1, b ? 2 : undefined]]);
        assert.deepEqual(table.claims, { 6: 'SEER' });
      }
    }
  });

  test(label + '规则未识别的两条相反模型估计同样停用，不改变引用资格', () => {
    const events = [say(1, '我给2号红色。'), say(2, '我给2号蓝色。')];
    const estimate = ({ text }) => [{ kind: text.includes('红') ? 'wolf' : 'good', target: 2,
      score: .91, anchor: [2, 3] }];
    const first = readTable(state(events.slice(0, 1)), estimate);
    assert.deepEqual(checks(first.signals), [[6, 2, 'checkWolf', 0, undefined]]);
    assert.deepEqual(checks(first.confirmed.signals), []);
    verify(events, [], [estimate]);
  });

  test(label + '异向报验不能靠重说解冻，晚到的撤回只处理本人所指的结果', () => {
    const clash = [older, newer];
    for (const text of ['首夜我验2号查杀。', '我验2号金水。', '如果我撤回首夜的查验。',
      '我没有撤回第二夜的查验。', '4号说我撤回首夜的查验。']) verify([...clash, say(3, text)], []);
    verify([...clash, say(3, '我撤回首夜的查验。')], [good]);
    verify([...clash, say(3, '我收回昨天公布的查验。')], [wolf]);
    verify([...clash, say(3, '我更正：第二夜我验4号金水。')], [wolf, [6, 4, 'checkGood', 2, 2]]);
    const unknown = [say(1, claim + '我验2号查杀。'), say(2, '我验2号金水。')];
    // 无夜次反口后只撤回了金水，查杀可以恢复估值，公开举证仍须重新明确表态。
    for (const model of [undefined, classify]) {
      const restored = readTable(state([...unknown, say(3, '我撤回对2号的金水。')]), model);
      assert.deepEqual(checks(restored.signals), [[6, 2, 'checkWolf', 0, undefined]]);
      assert.deepEqual(checks(citationTable(restored.confirmed ?? restored).signals), []);
    }
    verify([...unknown, say(3, '我更正：我验2号金水。')], [[6, 2, 'checkGood', 2, undefined]]);
  });

  test(label + '仅看当前窗口，独立的其他报验、票意和已冻结的另一夜分别核对', () => {
    const other = say(3, '第三夜我验5号金水。我投4号。');
    const rival = say(2, '第二夜我验2号查杀。', 7);
    const events = [older, newer, rival, other];
    verify(events, [[7, 2, 'checkWolf', 2, 2], [6, 5, 'checkGood', 3, 3]]);
    assert.deepEqual(readTable(state(events)).announced, { 6: 4 });
    for (const hidden of [{ private: true }, { day: 4 }, { day: 3, round: 2 }]) {
      verify([older, { ...newer, ...hidden }], [wolf]);
      verify([older, newer, { ...say(3, '我撤回首夜的查验。'), ...hidden }], []);
    }
    // 第二夜同夜多目标已整夜停用。模型只听到其中一条，仍不影响独立的首夜。
    const frozen = [older, newer, say(3, '第二夜我验4号查杀。')];
    const partial = x => classify(x).filter(m => m.target === 2);
    for (const model of [undefined, classify, partial]) {
      const table = readTable(state(frozen), model);
      assert.deepEqual(checks(table.signals), [wolf]);
      assert.deepEqual(checks(reportSources(table)), [wolf]);
    }
  });

  test(label + '冲突不影响身份估计、实投选择，也不能触发本席技能披露', () => {
    const control = decide(state([say(1, claim), say(2, '我再听听。')]));
    for (const events of [[older, newer], [say(1, claim + '首夜验2号金水。'), say(2, '第二夜我验2号查杀。')]]) {
      const result = decide(state(events));
      assert.deepEqual(result.audit.wolfProbabilities, control.audit.wolfProbabilities);
      assert.deepEqual(result.audit.roleCertainty, control.audit.roleCertainty);
      assert.deepEqual(result.action, control.action);
    }
    const witch = counts === standardEight;
    const speak = events => decide({ ...state(events), selfSeat: 2, role: witch ? 'WITCH' : 'GUARD',
      privateInfo: witch ? { potions: [{ day: 1, seat: 4, kind: 'save' }] } : { guards: [{ day: 1, seat: 4 }] },
      limits: { speech: 270 }, options: [{ actionType: 'DAY_SPEAK', targets: [] }] });
    const repeat = say(3, '我再说一遍。我验2号查杀。');
    const result = speak([say(1, claim + '首夜我验2号金水。'), say(2, '我验2号查杀。'), repeat]);
    assert.equal(result.audit.plan.identity, undefined);
    assert.doesNotMatch(result.action.speech, /守护记录|用药记录|报我查杀/u);
    assert.equal(speak([repeat]).audit.plan.identity, witch ? 'WITCH' : 'GUARD');
  });
}
