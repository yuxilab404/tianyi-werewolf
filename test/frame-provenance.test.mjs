import assert from 'node:assert/strict';
import test from 'node:test';
import { seatsFor, standardEight, standardTwelve } from '../core/board.mjs';
import { citationTable } from '../core/citations.mjs';
import { createDecider, decide, twelveVersions, versions } from '../core/engine.mjs';
import { readTable } from '../core/evidence.mjs';

const say = (text, day = 3, seat = 2) => ({ type: 'speech', day, round: 1, seat, text });
const shown = table => citationTable(table.confirmed ?? table);
const rows = table => table.signals.map(s => [s.actor, s.night, s.target, s.kind]);
const first = say('我是预言家。首夜我验5号查杀。', 1);
const second = say('第二夜我验4号金水。', 2);
const wolf = [2, 1, 5, 'checkWolf'], good = [2, 2, 4, 'checkGood'];
const hit = '【查验结果】首夜5号查杀。';

// 故意把所有查杀、金水和角色词标为本人表态，包括引文和上局。锚点使用原文下标。
function classify({ text }) {
  const matches = [];
  for (const m of text.matchAll(/(\d+)号(查杀|金水)|(女巫|守卫)/gu)) {
    const kind = m[3] ? m[3] === '女巫' ? 'WITCH' : 'GUARD' : m[2] === '查杀' ? 'wolf' : 'good';
    matches.push({ kind, target: m[1] ? +m[1] : 0, score: .99,
      anchor: [m.index, m.index + (m[1] ?? m[3]).length] });
  }
  return matches;
}

for (const [counts, role, name, version] of [
  [standardEight, 'WITCH', '女巫', versions], [standardTwelve, 'GUARD', '守卫', twelveVersions],
]) {
  const state = events => ({
    day: 3, round: 1, phase: 'day', sheriffSeat: null, counts, role, selfSeat: 5, alive: seatsFor(counts), events,
    privateInfo: role === 'WITCH' ? { potions: [{ day: 1, seat: 4, kind: 'save' }] } : { guards: [{ day: 1, seat: 4 }] },
    options: [{ actionType: 'DAY_SPEAK', targets: [] }], limits: { speech: 260 },
  });
  const withModel = createDecider({ ...version, classify, semanticVersion: 'frame-test' });

  test(name + '不会因他人的稿件、否认、计划、举例或异局身份公开技能', () => {
    const roleText = '我是' + name + '。';
    const record = '【身份声明】我是预言家。' + hit;
    const examples = ['3号的“查验结果”：首夜5号查杀。', '3号发言记录：查验结果：首夜5号查杀。',
      '他写的“查验结果”：首夜5号查杀。', '我不认可：' + hit, '我替3号念稿：' + hit,
      '我没验5号查杀。', '我否认我验5号查杀。', '我未验5号查杀。',
      '3号说：“' + hit + '”', '上局，' + roleText, '上一盘' + roleText, '3号的“身份声明”：' + roleText,
      '举例：我验5号查杀。', '3号昨天说：“昨晚我验5号查杀”。我现在确认是本局我的查验。'];
    for (const lead of ['我照着3号的稿子念：', '我明天准备报：', '我否认：', '拟验：', '警徽流：']) {
      examples.push(lead + hit, lead + record);
    }
    for (const run of [decide, withModel]) {
      for (const text of examples) {
        const { action, audit } = run(state([say(text)]));
        assert.deepEqual(rows(audit.evidence), [], text);
        assert.notEqual((audit.evidence.confirmed ?? audit.evidence).claims[2], role, text);
        if (text.startsWith('上')) assert.notEqual(audit.evidence.claims[2], role, text);
        assert.equal(audit.plan.identity, undefined, text);
        assert.equal(audit.plan.potions, undefined, text);
        assert.equal(audit.plan.guards, undefined, text);
        assert.doesNotMatch(action.speech, /报我查杀|对跳|女巫|解药|守卫|守护/u, text);
      }
    }
  });

  test(name + '只回应本人肯定的标题或当前对跳，切换话题后恢复举证', () => {
    for (const text of [hit, '我的“查验结果”：首夜5号查杀。', '2号发言记录：' + hit,
      '我对3号说：' + hit, '我明天准备报：“我是预言家。”' + hit, '3号说：“我是预言家。”' + hit, '上局，我是平民。说回本局，' + hit,
      '3号的“查验结果”：首夜4号金水。' + hit, '我明天准备报：' + hit + '至于我，' + hit,
      '我是' + name + '。', '上局，我是平民。本局我是' + name + '。']) {
      for (const run of [decide, withModel]) {
        const { action, audit } = run(state([say(text)]));
        assert.equal(audit.plan.identity, role, text);
        assert.match(action.speech, /解药救了4号|守护了4号/u, text);
      }
    }
  });

  test(name + '核对撤回本身的主体和语境，仅本人实际撤回会生效', () => {
    for (const model of [undefined, classify]) {
      for (const text of ['举例：我撤回首夜的查验。', '我撤回首夜的查验。这是3号的原话。',
        '我撤回首夜的查验。以上是设例。', '这是他替我写的：我收回预言家身份。',
        '我退水。以上是3号说的。', '上局，我撤回首夜的查验。', '我明天打算说：我撤回所有查验。']) {
        const table = readTable(state([first, second, say(text)]), model);
        for (const view of [table, shown(table)]) {
          assert.equal(view.claims[2], 'SEER', text);
          assert.deepEqual(rows(view), [wolf, good], text);
        }
      }
      const direct = readTable(state([first, second, say('举例：我撤回首夜的查验。我收回第二夜的查验。')]), model);
      assert.deepEqual(rows(shown(direct)), [wolf]);
    }
  });

  test(name + '模型按原文位置核对归属，引文和旧局不影响同段本人报验', () => {
    const visible = '本局我验6号金水。';
    for (const text of ['上一局：首夜5号查杀。' + visible, '3号说：“' + hit + '”' + visible,
      '我照着3号的稿子念：' + hit + visible]) {
      const table = readTable(state([say(text)]), classify);
      assert.deepEqual(rows(table), [[2, undefined, 6, 'checkGood']], text);
      assert.deepEqual(rows(shown(table)), rows(table), text);
      assert.equal(table.statements.find(s => s.target === 5).estimate.withheld, 'quotation', text);
    }
    const same = say('上一局：首夜5号查杀。说回本局，' + hit);
    assert.deepEqual(rows(readTable(state([same]), input => classify(input).slice(0, 1))), []);
    assert.deepEqual(rows(readTable(state([same]), classify)), [wolf]);
  });

  test(name + '同一目标跨夜的模型命中按夜次保留，另一夜撤回后仍可引用原记录', () => {
    const fresh = '第三夜我验5号查杀。';
    const clash = '首夜我验5号查杀。首夜我验6号金水。';
    for (const model of [undefined, classify]) {
      for (const text of [clash + fresh, fresh + clash]) {
        const table = readTable(state([say(text)]), model);
        assert.deepEqual(rows(table), [[2, 3, 5, 'checkWolf']], text);
        assert.deepEqual(rows(shown(table)), rows(table), text);
      }
      const opposite = '第三夜我验5号金水。';
      assert.deepEqual(rows(shown(readTable(state([first, say(opposite)]), model))), []);
      const table = readTable(state([first, second, say(opposite + '我撤回第三夜的查验。')]), model);
      assert.deepEqual(rows(shown(table)), [wolf, good]);
    }
  });
}

test('未来时间只限定所在分句的拟验，换回昨夜或另一栏仍可给出本人结果', () => {
  for (const [counts, target] of [[standardEight, 5], [standardTwelve, 12]]) {
    const actual = '昨晚我验6号金水。';
    const state = text => ({ counts, day: 3, round: 1, phase: 'day', selfSeat: 1, role: 'VILLAGER',
      alive: seatsFor(counts), events: [say(text)] });
    for (const text of ['我明晚才会验' + target + '号查杀，' + actual, '今夜我再验' + target + '号查杀。' + actual,
      '下一夜我会验' + target + '号查杀。' + actual, '【行动计划】首夜' + target + '号查杀。【查验结果】' + actual]) {
      for (const model of [undefined, classify]) {
        const table = readTable(state(text), model);
        assert.deepEqual(rows(table), [[2, 3, 6, 'checkGood']], text);
        assert.deepEqual(rows(shown(table)), rows(table), text);
      }
    }
  }
});
