import assert from 'node:assert/strict';
import test from 'node:test';
import { seatsFor, standardEight, standardTwelve } from '../core/board.mjs';
import { citationTable } from '../core/citations.mjs';
import { readTable, reportSources } from '../core/evidence.mjs';
import { decide } from '../core/engine.mjs';

const say = (text, day = 3, seat = 3) => ({ type: 'speech', day, round: 1, seat, text });
const rows = t => t.signals.filter(s => s.kind === 'checkGood' || s.kind === 'checkWolf')
  .map(s => [s.actor, s.target, s.kind, s.night, s.eventIndex]);

for (const [counts, role, selfSeat, word] of [[standardEight, 'WITCH', 8, '八'], [standardTwelve, 'GUARD', 11, '十一']]) {
  const state = events => ({
    counts, alive: seatsFor(counts), role, selfSeat, events, day: 3, round: 1, phase: 'day', sheriffSeat: null,
    options: [{ actionType: 'DAY_SPEAK', targets: [] }], limits: { speech: 300 },
    privateInfo: role === 'WITCH' ? { potions: [{ day: 1, kind: 'save', seat: 6 }] } :
      { guards: [{ day: 1, seat: 6 }] },
  });
  const label = state([]).alive.length + ' 人';
  const seat = selfSeat + '号';
  const report = '首夜我验' + seat + '查杀。';
  const denial = '我没给' + seat + '发过查杀';
  const first = say('我是预言家。' + report, 1);
  const old = [[3, selfSeat, 'checkWolf', 1, 0]];
  const shown = events => rows(citationTable(readTable(state(events))));

  test(label + '发、报的时态和宾语语序不改变本人否认的对象，不据此反推阵营', () => {
    const full = String(selfSeat).replace(/\d/gu, n => '０１２３４５６７８９'[n]);
    for (const name of [word, full, String(selfSeat)]) for (const verdict of ['金水', '查杀']) {
      const original = '第1晚我验' + seat + verdict + '。';
      for (const predicate of ['我没给X发过', '我并没有给X报过', '我从未给X发过', '我没说过自己给X发过',
        '我给X发的不是', 'X我没发过', '我没给X发', '我没给X发过一张', '我未向X报过', '本人没给X发过']) {
        const text = predicate.replace('X', name + '号') + verdict + '。';
        assert.deepEqual(shown([say(original + text)]), [], text);
        assert.deepEqual(shown([say(original, 1), say(text)]), [], text);
        assert.deepEqual(shown([say(text + original)]), shown([say(original)]), text);
        assert.deepEqual(rows(readTable(state([say(text)]))), [], text);
      }
    }
  });

  test(label + '只停用本人同向报验，保留其他身份、承诺、发言人、目标和明确的另一夜', () => {
    const other = say('第二夜我验5号金水。我投4号。');
    const rival = say(report, 3, 6);
    const input = state([first, other, rival, say(denial + '。')]);
    const raw = readTable(input);
    const original = structuredClone(raw);
    const proof = citationTable(raw);
    assert.deepEqual(rows(proof), [[3, 5, 'checkGood', 2, 1], [6, selfSeat, 'checkWolf', 1, 2]]);
    assert.deepEqual(proof.claims, { 3: 'SEER' });
    assert.deepEqual(proof.announced, { 3: 4 });
    assert.deepEqual(raw, original);
    assert.deepEqual(rows(raw), [...old, ...rows(proof)]);
    for (const verb of [denial, '我没给' + seat + '发查杀', '我没查验过' + seat, seat + '不是我的查杀']) {
      for (const prefix of ['第2夜', '昨夜', '前晚，', '第４夜', '第2夜，']) {
        assert.deepEqual(shown([first, say(prefix + verb)]), old, prefix + verb);
      }
      for (const prefix of ['首夜', '第一晚，']) assert.deepEqual(shown([first, say(prefix + verb)]), [], prefix + verb);
    }
    for (const later of [say(denial, 3, 6), say(denial, 4), { ...say(denial), private: true },
      say('我没给5号发过查杀。'), say('我没有说过“第二夜我验' + seat + '查杀”。'),
      say('本人第二夜没给' + seat + '发过查杀。'), say('我没给' + seat + '发过金水。')]) {
      assert.deepEqual(shown([first, later]), old, later.text);
    }
    assert.deepEqual(shown([first, say('我没有说过“首夜我验' + seat + '查杀”。')]), []);
    assert.deepEqual(shown([first, say(denial), say(report)]), [[3, selfSeat, 'checkWolf', 1, 2]]);
  });

  test(label + '别人原话、反问、双重否定、假设、否认别人的指控均不能替本人撤销', () => {
    for (const phrase of [denial, denial.replace('过', '')]) for (const text of [
      '4号说' + phrase, '4号说：“' + phrase + '。”', phrase + '。这是4号的原话。',
      phrase + '？', phrase + '吗', phrase + '，是吗？', phrase + '，对不对？', '如果' + phrase + '，你信吗？',
      '举例：' + phrase, '上局，' + phrase, phrase + '，前提是4号退水。', phrase + '。以上只是举例。',
      '我没说4号给' + seat + '发过查杀。', '我否认4号给' + seat + '发过查杀。', '我不是没给' + seat + '发过查杀。',
      '我没给' + seat + '。', '我没给' + seat + '发过查杀和金水。', '我不认可4号对' + seat + '的指控。',
    ]) assert.deepEqual(shown([first, say(text)]), old, text);
  });

  test(label + '原始估值不变，模型命中否认分句须拦下，不能触发身份或技能披露', () => {
    const model = ({ text }) => {
      const start = text.indexOf(seat);
      return [{ kind: 'wolf', target: selfSeat, score: .99, anchor: [start, start + seat.length - 1] }];
    };
    for (const tail of ['吗', '吧', '，对不对？', '。这是4号的原话。']) {
      assert.deepEqual(rows(readTable(state([say(denial + tail)]), model)), [], tail);
    }
    const current = say(first.text);
    const before = decide(state([current]));
    const events = [current, say('我第1夜没给' + seat + '发过查杀。')];
    const mixed = readTable(state(events), model);
    assert.deepEqual(rows(mixed), old);
    assert.deepEqual(rows(mixed.confirmed), old);
    assert.deepEqual(rows(citationTable(mixed.confirmed)), []);
    assert.deepEqual(reportSources(citationTable(mixed.confirmed)), []);
    assert.equal(mixed.statements.find(s => s.estimate && s.eventIndex === 1).estimate.withheld, 'denied');
    const { action, audit } = decide(state(events));
    assert.equal(before.audit.plan.identity, role);
    assert.equal(audit.plan.identity, undefined);
    assert.doesNotMatch(action.speech, /女巫|守卫|解药|守护记录|报我查杀/u);
    for (const field of ['wolfProbabilities', 'votePredictions', 'alternatives', 'selected']) {
      assert.deepEqual(audit[field], before.audit[field]);
    }
  });
}
