import assert from 'node:assert/strict';
import test from 'node:test';
import { seatsFor, standardEight, standardTwelve } from '../core/board.mjs';
import { citationTable } from '../core/citations.mjs';
import { decide } from '../core/engine.mjs';
import { readTable } from '../core/evidence.mjs';

const speech = (seat, text, day = 2) => ({ type: 'speech', seat, text, day, round: 1 });
const view = (events, counts = standardTwelve) => ({
  counts, alive: seatsFor(counts), selfSeat: 1, role: 'VILLAGER', events, day: 2, phase: 'day', round: 1,
  options: [{ actionType: 'DAY_SPEAK', targets: [] }], privateInfo: {}, limits: { speech: 240 }, sheriffSeat: null,
});
const checks = table => table.signals.filter(s => s.kind === 'checkGood' || s.kind === 'checkWolf')
  .map(s => [s.actor, s.target, s.kind]).sort((a, b) => a[1] - b[1]);

for (const [counts, speaker, a, b] of [[standardEight, 6, 3, 7], [standardTwelve, 10, 11, 12]]) {
  const name = seatsFor(counts).length + ' 人';
  const proof = (...texts) => citationTable(readTable(view(texts.map(t =>
    typeof t === 'string' ? speech(speaker, t) : t), counts)));
  const rows = '第一夜' + a + '号查杀、第2夜' + b + '号金水。';
  const claim = '我是预言家，' + rows;
  const hit = '我验' + a + '号是狼。';
  const miss = '我验' + a + '号是好人。';
  const wolf = [speaker, a, 'checkWolf'], good = [speaker, b, 'checkGood'];

  test(name + '省略查验动作要求完整的本人清单，区分普通判断和带栏目的报验', () => {
    for (const text of [claim, '【身份声明】我是预言家。【查验结果】' + rows,
      '查验结果：第1夜' + a + '号狼人，昨夜' + b + '号好人。']) {
      assert.deepEqual(checks(proof(text)), [wolf, good], text);
    }
    for (const text of [rows, '我是预言家，第1夜' + a + '号狼。', '如果' + claim,
      '2号说：“' + claim + '”', claim + '以上不是我报的。', claim + '以上是2号报的。',
      claim + '我退水。', claim.replace('第2夜', '第1夜'), claim.replace('第2夜', '第3夜'),
      claim.replace(a + '号', '99号'), claim.replace('。', '？')]) {
      assert.deepEqual(checks(proof(text)), [], text);
    }
    assert.deepEqual(checks(proof(claim + '以上是我报的。')), [wolf, good]);
  });

  test(name + '报验夜次以发言当天为准，拟验标题可限定多项，独立的昨夜结果保留', () => {
    const dated = '我第2晚验' + a + '号是狼。';
    assert.deepEqual(checks(proof(speech(speaker, dated, 1))), []);
    assert.deepEqual(checks(proof(dated)), [wolf]);
    assert.deepEqual(checks(proof('今晚验' + b + '号，昨晚验' + a + '号查杀。')), [wolf]);
    for (const text of ['警徽流：先验' + b + '号，' + a + '号查杀。', '【行动计划】' + hit,
      '拟验：' + hit, '我第三夜验' + a + '号是狼。', '我否认：' + hit]) {
      assert.deepEqual(checks(proof(text)), [], text);
    }
  });

  test(name + '更正只处理本人的同一受验席，保留身份、其他报验和原有票向', () => {
    const lead = '我是预言家。我投2号。' + hit + '我验' + b + '号金水。';
    for (const tail of ['我更正：' + miss, '更正：' + a + '号不是查杀，是金水。',
      '我改口：' + a + '号查杀改为金水。']) {
      for (const table of [proof(lead, tail), proof(lead + tail)]) {
        assert.deepEqual(table.claims, { [speaker]: 'SEER' });
        assert.deepEqual(table.announced, { [speaker]: 2 });
        assert.deepEqual(checks(table), [[speaker, a, 'checkGood'], good]);
      }
    }
    for (const tail of ['如果我更正：' + miss, '2号说：“我更正：' + miss + '”',
      '我更正：“' + miss + '”', '我更正：' + miss.replace('。', '？'), '我没更正：' + miss,
      '我更正：99号金水。', { ...speech(speaker, '我更正：' + miss), private: true },
      speech(speaker, '我更正：' + miss, 3)]) {
      assert.deepEqual(checks(proof(lead, tail)), [wolf, good]);
    }
    assert.deepEqual(checks(proof(lead, miss)), [good]);
    assert.deepEqual(checks(proof(claim, '我撤回对' + a + '号的查杀。')), [good]);
  });
}

test('守卫逐夜自报需要本人席号、合法目标和不重复的夜次，不能补写成夜间事实', () => {
  const text = '１０号报守卫：第1夜空守、第2夜守十一号。';
  const table = (seat, body, counts) => citationTable(readTable(view([speech(seat, body)], counts)));
  for (const body of [text, text.replace('、', '，'), '我报守卫：第一夜空守、昨夜守11号。']) {
    const result = table(10, body);
    assert.deepEqual(result.claims, { 10: 'GUARD' });
    assert.deepEqual(result.signals, []);
    assert.deepEqual(result.events, [speech(10, body)]);
  }
  assert.deepEqual(table(2, text).claims, {});
  assert.deepEqual(table(2, '2号报守卫：第1夜空守。', standardEight).claims, {});
  for (const body of [text.replace('第2夜', '第1夜'), text.replace('第2夜', '第3夜'),
    text.replace('十一号', '19号'), '如果' + text, '2号说：“' + text + '”',
    text + '我撤回守卫身份。', text + '以上是转述。', text.replace('。', '？')]) {
    assert.deepEqual(table(10, body).claims, {}, body);
  }
});

test('只有可引用的本人查杀会触发本席守卫回应，模型单方命中和计划都不能授权', () => {
  const claim = '我是预言家，第1夜11号查杀，第2夜12号金水。';
  const state = text => ({ ...view([speech(10, text)]), selfSeat: 11, role: 'GUARD',
    privateInfo: { guards: [{ day: 1, seat: 8 }] } });
  assert.equal(decide(state(claim)).audit.plan.identity, 'GUARD');
  for (const text of [claim + '我更正：11号金水。', claim + '以上是2号的原话。',
    '警徽流：先验12号，11号查杀。', '我第三夜验11号查杀。']) {
    const { action, audit } = decide(state(text));
    assert.equal(audit.plan.identity, undefined, text);
    assert.doesNotMatch(action.speech, /守卫|守护|报我查杀/u);
  }
  const classify = ({ text }) => {
    const at = text.indexOf('11号');
    return [{ kind: 'wolf', target: 11, score: .99, anchor: [at, at + 2] }];
  };
  const approved = text => checks(citationTable(readTable(state(text), classify).confirmed));
  assert.deepEqual(approved(claim), [[10, 11, 'checkWolf']]);
  assert.deepEqual(approved('拟验：我验11号是狼。'), []);
});

test('缺少更正引导的反转只排除被否认的方向，不能新建查验或跨主体撤销', () => {
  const check = (old, extra) => citationTable(readTable(view([speech(10, old),
    typeof extra === 'string' ? speech(10, extra) : extra])));
  const wolf = '我是预言家。我验11号是狼。我验12号是好人。';
  const good = '我验11号是好人。';
  const change = '11号不是查杀，是金水。';
  assert.deepEqual(checks(check(wolf, change)), [[10, 12, 'checkGood']]);
  assert.deepEqual(checks(check(wolf, '11号查杀改为金水。')), [[10, 12, 'checkGood']]);
  assert.deepEqual(checks(check(good, change)), [[10, 11, 'checkGood']]);
  assert.deepEqual(checks(check(good, '11号不是金水，是查杀。')), []);
  for (const text of ['2号说：“' + change + '”', '假设' + change, change.replace('。', '？'),
    '警徽流：' + change, speech(2, change)]) {
    assert.deepEqual(checks(check(wolf, text)), [[10, 11, 'checkWolf'], [10, 12, 'checkGood']]);
  }
  const other = check('我是平民。', '我不是预言家，查验结果：第1夜11号查杀。');
  assert.deepEqual(checks(other), []);
});
