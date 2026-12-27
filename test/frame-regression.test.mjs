import assert from 'node:assert/strict';
import test from 'node:test';
import { seatsFor, standardEight, standardTwelve } from '../core/board.mjs';
import { citationTable } from '../core/citations.mjs';
import { createDecider, decide, versions, twelveVersions } from '../core/engine.mjs';
import { readTable } from '../core/evidence.mjs';

for (const [counts, role, selfSeat, version] of [
  [standardEight, 'WITCH', 8, versions], [standardTwelve, 'GUARD', 11, twelveVersions],
]) {
  const view = text => ({ counts, role, selfSeat, alive: seatsFor(counts), day: 1, round: 1, phase: 'day',
    sheriffSeat: null, options: [{ actionType: 'DAY_SPEAK', targets: [] }], limits: { speech: 210 },
    events: [{ type: 'speech', seat: 5, day: 1, round: 1, text }],
    privateInfo: role === 'WITCH' ? { potions: [{ day: 1, kind: 'save', seat: 6 }] } :
      { guards: [{ day: 1, seat: 6 }] } });
  const check = '第1夜我验' + selfSeat + '号查杀。';
  const classify = ({ text }) => {
    const at = text.lastIndexOf(selfSeat + '号');
    return [{ kind: 'wolf', target: selfSeat, score: .99, anchor: [at, at + String(selfSeat).length] }];
  };
  const model = createDecider({ ...version, classify, semanticVersion: 'synthetic-check' });

  test(role + '转述或试读中的预言家自报未获认可，连带查杀也不能触发亮身份', () => {
    for (const cue of ['3号说。', '请跟我念。', '我的发言稿：', '这是举例。', '我举个例。']) {
      for (const claim of ['我拿的是预言家。', '我是预言家。']) {
        const v = view(cue + claim + check);
        const raw = readTable(v);
        const copy = structuredClone(raw);
        const proof = citationTable(raw);
        assert.deepEqual(raw, copy);
        assert.deepEqual(proof.claims, {}, v.events[0].text);
        assert.deepEqual(proof.signals, [], v.events[0].text);
        for (const run of [decide, model]) {
          const { action, audit } = run(v);
          assert.equal(audit.plan.identity, undefined, v.events[0].text);
          assert.doesNotMatch(action.speech, /报我查杀|守卫|女巫|守护|解药/u, v.events[0].text);
        }
      }
    }
  });

  test(role + '说回本人后新报验可用，完整转述或对前例的否认也不妨碍本人的报验', () => {
    for (const cue of ['3号说他投2号。', '我没举例。', '请不要跟读。', '大家好。', '请跟我念。说回我本人，',
      '3号说。我拿的是预言家。说回我本人，', '我的发言稿：说回本局，']) {
      const text = cue + '我是预言家。' + check;
      assert.deepEqual(citationTable(readTable(view(text))).claims, { 5: 'SEER' }, text);
      assert.equal(decide(view(text)).audit.plan.identity, role, text);
    }
  });
}
