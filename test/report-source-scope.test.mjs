import test from 'node:test';
import assert from 'node:assert/strict';
import { seatsFor, standardEight, standardTwelve } from '../core/board.mjs';
import { citationTable } from '../core/citations.mjs';
import { decide } from '../core/engine.mjs';
import { readTable, reportSources } from '../core/evidence.mjs';
import { interpret } from '../core/language.mjs';

const say = (text, seat = 3, day = 3) => ({ type: 'speech', day, round: 1, seat, text });
const rows = signals => signals.filter(s => s.kind === 'checkWolf' || s.kind === 'checkGood')
  .map(s => [s.actor, s.eventIndex, s.night, s.target, s.kind]);
const model = ({ text }) => [...text.matchAll(/([1-9]\d*)号(查杀|金水)/gu)].map(m => ({
  kind: m[2] === '查杀' ? 'wolf' : 'good', target: Number(m[1]), score: .99, anchor: [m.index, m.index + m[1].length],
}));

for (const [counts, selfSeat, role, name] of [
  [standardEight, 8, 'WITCH', '女巫'], [standardTwelve, 10, 'GUARD', '守卫'],
]) {
  const alive = seatsFor(counts);
  const view = events => ({
    counts, alive, selfSeat, role, events, day: 3, phase: 'day', round: 1, sheriffSeat: null,
    privateInfo: role === 'WITCH' ? { potions: [{ day: 1, kind: 'save', seat: 5 }] } : { guards: [{ day: 1, seat: 5 }] },
    options: [{ actionType: 'DAY_SPEAK', targets: [] }], limits: { speech: 300 },
  });
  const hit = '昨夜我验' + selfSeat + '号查杀';
  const other = '昨夜我验7号金水';
  const current = [3, 0, 3, selfSeat, 'checkWolf'];
  const history = [3, 0, 2, 7, 'checkGood'];
  function verify(events, expected, classify) {
    const input = view(events);
    const raw = readTable(input, classify);
    for (const table of [raw, citationTable(raw.confirmed ?? raw)]) {
      assert.deepEqual(rows(table.signals), expected, events.at(-1).text);
      assert.deepEqual(rows(reportSources(table)), expected, events.at(-1).text);
    }
    return raw;
  }

  test(name + '遇到他人转述、异局、否认和询问原话时，不能借引文触发亮牌或冲掉独立报验', () => {
    for (const wrap of [
      x => '上一场比赛，' + x + '。', x => '6号这段话是，' + x + '。', x => '6号的意思是，' + x + '。',
      x => '我可没说，' + x + '。', x => '我否认说过，' + x + '。', x => '昨天我没说，' + x + '。',
      x => '下一轮我会说：' + x + '。', x => x + '，我可没这么说。', x => x + '，谁告诉你的？',
      x => x + '，这是谁说的？', x => x + '，仅作假设。', x => x + '。这是我明天的发言稿。',
    ]) {
      for (const line of [hit, hit.slice(2), '我是' + name]) {
        const event = say(wrap(line));
        const { action, audit } = decide(view([event]));
        assert.equal(audit.plan.identity, undefined, event.text);
        assert.doesNotMatch(action.speech, /守护|守卫|女巫|解药|对跳|报我查杀/u, event.text);
        assert.deepEqual(verify([event], []).claims, {}, event.text);
      }
      for (const classify of [undefined, model]) verify([say(hit + '。' + wrap(other))], [current], classify);
    }
    const relay = interpret([say('6号这段话是，' + hit + '。')], alive.length).statements.at(-1);
    assert.deepEqual([relay.speaker, relay.actor, relay.mode], [3, 6, 'reported']);
    for (const text of ['上一场，我是平民。说回本场，' + hit + '。', hit + '，你相信吗？', hit + '。谁说7号是狼？']) {
      assert.equal(decide(view([say(text)])).audit.plan.identity, role, text);
    }
  });

  test(name + '否认词前的修饰语不提供声明，回指和新引语分别约束前后文', () => {
    for (const line of [hit, '我是' + name]) {
      for (const prefix of ['我根本没说，', '我压根没讲过，', '我今天没说过，', '我保证没有说过：',
        '大家都说，', '我问过，', '6号问过，', '6号让我念，', '6号的台词是，', '后天我会说，']) {
        const text = prefix + line + '。';
        assert.equal(decide(view([say(text)])).audit.plan.identity, undefined, text);
      }
      for (const tail of ['我绝没这样说。', '这段话我没说过。', '我没说过这句话。']) {
        const text = hit + '。' + line + '，' + tail;
        assert.equal(decide(view([say(line + '，' + tail)])).audit.plan.identity, undefined, tail);
        verify([say(text)], [current]);
      }
    }
    for (const lead of ['我对6号说：', '我再次声明，', '重新声明：', '昨天我说的是，']) {
      const text = lead + hit + '。';
      assert.equal(decide(view([say(text)])).audit.plan.identity, role, text);
    }
  });

  test(name + '复述相对夜次以原发言日为准，发言日、事件位置和本席技能仍各自保留', () => {
    for (const classify of [undefined, model]) {
      for (const lead of ['昨天我说的是，', '我昨日报的是：', '昨天我说：']) {
        const event = say(hit + '。' + lead + other + '。');
        const input = [event, { ...say('我撤回昨夜的查验。'), private: true }, say('我退水。', 3, 4)];
        const raw = verify(input, [current, history], classify);
        assert.deepEqual(raw.eventIndices, [0]);
        assert.ok(raw.signals.every(s => s.day === 3));
        assert.equal(raw.statements.some(s => 'source' in s), false);
      }
      verify([say('前天我说的是，' + other + '。' + hit + '。')], [[3, 0, 1, 7, 'checkGood'], current], classify);
      verify([say('昨天我说的是，' + hit + '。', 3, 1)], [], classify);
      verify([say(hit + '。上轮我说，' + other + '。')], [current], classify);
    }
  });

  test(name + '引号是撤回的宾语，核对目标、方向、发言人和夜次，不能退水或撤票', () => {
    const lead = '我是预言家。我投4号。首夜我验5号金水。' + hit + '。';
    const keep = [3, 0, 1, 5, 'checkGood'];
    const rival = say(hit + '。', 6);
    const rest = [keep, [6, 1, 3, selfSeat, 'checkWolf']];
    for (const undo of ['我撤回“' + hit + '”', '我收回：『' + hit + '。』', '「' + hit + '」这句话我撤回']) {
      for (const classify of [undefined, model]) {
        const table = verify([say(lead), rival, say(undo + '。')], rest, classify);
        const action = table.statements.find(s => s.scope === 'check');
        assert.deepEqual([action.actor, action.target, action.report, action.eventIndex, action.night],
          [3, selfSeat, 'checkWolf', 2, 3]);
        if (!classify) {
          assert.deepEqual(table.announced, { 3: 4 });
          assert.deepEqual(citationTable(table).announced, { 3: 4 });
          assert.equal(interpret([say(undo + '。')], alive.length).statements.at(-1).source, undo);
        }
        assert.deepEqual(table.claims, { 3: 'SEER' });
      }
      const { action, audit } = decide(view([say(lead + undo + '。')]));
      assert.equal(audit.plan.identity, undefined);
      assert.doesNotMatch(action.speech, /守护|守卫|女巫|解药|报我查杀/u);
    }
    const undo = '我撤回“' + hit + '”';
    for (const text of ['6号说：' + undo + '。', undo + '？', '如果' + undo + '。', undo + '，前提是7号跳神。',
      '上一场，' + undo + '。', '我否认说过，' + undo + '。', '昨天我说的是，' + undo + '。',
      undo.replace('昨夜', '首夜'), undo.replace('查杀', '金水'), undo.replace('我验', '6号验')]) {
      const table = verify([say(lead), say(text)], [keep, current]);
      assert.deepEqual(citationTable(table).announced, { 3: 4 }, text);
    }
  });

  test(name + '“这条”只收回紧邻的本人查验，旧夜和同席重报需要独立的锚点', () => {
    for (const undo of ['我撤回这条报验。', '这条查验我收回。', '我收回刚才的话。']) {
      const line = '首夜我验5号金水。' + hit + '。' + undo;
      for (const classify of [undefined, model]) verify([say(line)], [[3, 0, 1, 5, 'checkGood']], classify);
    }
    const event = say(hit + '。我撤回“' + hit + '”。' + hit + '。');
    for (const i of [0, 1, 2]) {
      const raw = verify([event], i === 2 ? [current] : [], row => [model(row)[i]]);
      const estimate = raw.statements.find(s => s.estimate).estimate;
      assert.deepEqual(estimate.anchor, model(event)[i].anchor);
      if (i !== 2) assert.equal(estimate.withheld, 'withdrawn');
    }
  });
}
