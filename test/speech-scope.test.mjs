import assert from 'node:assert/strict';
import test from 'node:test';
import { standardEight, standardTwelve, seatsFor } from '../core/board.mjs';
import { citationTable } from '../core/citations.mjs';
import { decide } from '../core/engine.mjs';
import { readTable } from '../core/evidence.mjs';

const speak = (text, day = 2) => ({ type: 'speech', day, round: 1, seat: 4, text });
const role = '我是女巫。';
const check = '第一夜我验了6号是狼。';
const vote = '【行动计划】我投7号。';
const report = '【查验结果】' + check;
const undo = '我收回女巫身份。';

for (const counts of [standardEight, standardTwelve]) {
  const alive = seatsFor(counts);
  const source = alive.length - 2;
  const view = events => ({ day: 2, round: 1, selfSeat: 6, counts, alive, phase: 'day', role: 'WITCH',
    events, sheriffSeat: null, privateInfo: { potions: [{ day: 1, seat: alive.at(-2), kind: 'save' }] },
    limits: { speech: 420 }, options: [{ actionType: 'DAY_SPEAK', targets: [] }] });
  const disclosure = (events, expected) => {
    const { audit, action } = decide(view(events));
    const text = events.at(-1).text;
    assert.equal(audit.plan.identity, expected ? 'WITCH' : undefined, text);
    if (expected) assert.match(action.speech, /我是女巫.*解药救了/u, text);
    else assert.doesNotMatch(action.speech, /女巫|用药|解药|对跳|报我查杀/u, text);
    return audit.evidence;
  };

  test(alive.length + ' 人转述、复读要求和设例不能授权披露或改变本人身份、票向和报验', () => {
    for (const lead of ['6号，请你跟我重复一遍：', '6号，请照着下面的台词念：', '举个反例：', '比如，',
      source + '号自述：', '据' + source + '号自述，', source + '号在警上说：', source + '号说过下面这句话：', source + '号说了两句：']) {
      for (const body of [role, '【身份声明】' + role, check, vote + report, report + vote]) {
        const text = lead + body;
        const evidence = disclosure([speak(text)], false);
        assert.deepEqual([evidence.claims, evidence.signals, evidence.announced], [{}, [], {}], text);
      }
    }
  });

  test(alive.length + ' 人按明确来源和多句范围归属，独立的本人发言仍可举证', () => {
    const lead = source + '号说了两句：';
    for (const body of [vote + report, report + vote, '我投7号。' + check]) {
      const text = lead + body;
      const t = readTable(view([speak(text)]));
      const said = t.statements.filter(s => s.kind === 'vote' || s.kind === 'checkWolf');
      assert.equal(said.length, 2, text);
      assert.ok(said.every(s => s.actor === source && s.mode === 'reported'), text);
      assert.deepEqual(t.announced, {});
    }
    disclosure([speak('比如，我验6号是狼。')], false);
    for (const text of ['我再重复一遍：' + role, '我本人正式确认：' + role,
      '我对' + source + '号说：' + role, '我不是在举例，' + role, role,
      '请你跟我重复一遍：“我是平民。”说回本局，' + role, '请复述：“我是平民。”' + role,
      '举个反例：“我是平民。”' + role, '举个反例：我是平民。说回本局，' + role,
      lead + vote + report + '【身份声明】说回我本人，' + role,
      source + '号说：“我是平民。”' + report, vote + report, report + vote]) {
      disclosure([speak(text)], true);
    }
  });

  test(alive.length + ' 人引文和独立的本人撤回不能相互覆盖，旧声明只按本人表态更新', () => {
    const first = speak(role, 1);
    disclosure([first, speak('例如：' + role + undo)], false);
    for (const quote of [source + '号说：' + role, '举个反例：' + role, '【身份声明】' + role + '这是举例。']) {
      disclosure([first, speak(quote)], true);
      for (const text of [quote + '说回我本人，' + undo, undo + quote, '我不是女巫。' + quote]) {
        const t = readTable(view([first, speak(text)]));
        assert.deepEqual(t.claims, {}, text);
        assert.deepEqual(citationTable(t).claims, {}, text);
        disclosure([first, speak(text)], false);
      }
    }
  });

  test(alive.length + ' 人查验栏目中的本人撤回限定夜次，引文中的撤回不能改变本人估计', () => {
    const history = [speak('我是预言家。' + check, 1), speak('第二夜我验了7号是好人。')];
    const stop = '【查验结果】我收回第一夜的查验。';
    for (const lead of ['', source + '号自述：', '比如，', '请你跟我重复一遍：']) {
      const t = readTable(view([...history, speak(lead + stop)]));
      for (const table of [t, citationTable(t)]) {
        assert.deepEqual(table.signals.map(s => s.night).sort(), lead ? [1, 2] : [2], lead + stop);
      }
    }
  });
}
