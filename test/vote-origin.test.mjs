import assert from 'node:assert/strict';
import test from 'node:test';
import { boardSize, standardEight, standardTwelve, seatsFor } from '../core/board.mjs';
import { citationTable } from '../core/citations.mjs';
import { createDecider, versions } from '../core/engine.mjs';
import { readTable } from '../core/evidence.mjs';
import { permitsForecast } from '../core/language.mjs';

const speech = text => ({ type: 'speech', seat: 4, day: 1, round: 1, text });
const permits = (text, start = text.indexOf('1')) => permitsForecast(speech(text), 12, 1, [start, start + 1]);
const model = ({ text }) => [{ kind: 'vote', target: 1, anchor: [text.indexOf('1'), text.indexOf('1') + 1], score: 0.9 }];
const proof = (text, classify, ...after) => {
  const table = readTable({ day: 1, round: 1, events: [speech(text), ...after] }, classify);
  return citationTable(table.confirmed ?? table);
};

test('双板同一处改向切断预测、公开引用和次日追责，后置理由保留原承诺', () => {
  for (const counts of [standardEight, standardTwelve]) {
    const size = boardSize(counts);
    const cast = { type: 'vote', seat: 4, day: 1, round: 1, target: size };
    const anchor = [2, 3];
    for (const classify of [undefined, row => row.text.startsWith('我投1号') ? model(row) : []]) {
      const shown = (...events) => {
        const table = readTable({ counts, day: 1, events }, classify);
        return citationTable(table.confirmed ?? table);
      };
      for (const tail of [`我的票改给${size}号。`, `这票转投${size}号。`, `这票改为${size}号。`, `我的票先搁${size}号。`,
        '我的票不在1号。', '我撤回这句话。']) {
        const text = '我投1号。' + tail;
        assert.equal(permitsForecast(speech(text), size, 1, anchor), false, text);
        for (const parts of [[speech(text)], [speech('我投1号。'), speech(tail)]]) {
          const proof = shown(...parts);
          assert.deepEqual(proof.announced, {}, text);
          assert.deepEqual(proof.tentative, {}, text);
          assert.deepEqual(proof.signals, [], text);
          assert.equal(shown(...parts, cast).ballots[0].promised, null, text);
        }
        const renewed = speech(text + '我决定投1号。');
        // 只命中已撤回的第一次提及，不能据此确认第二次独立表态。
        const stale = classify && tail === '我撤回这句话。';
        assert.equal(shown(renewed).announced[4], stale ? undefined : 1, text);
        assert.equal(shown(renewed, cast).ballots[0].promised, stale ? null : 1, text);
      }
      const ref = speech('我是预言家。我投1号。我的票改给2号。上一句是口误。');
      assert.equal(shown(ref).claims[4], 'SEER');
      assert.equal(shown(ref).announced[4], undefined);
      assert.equal(permitsForecast(ref, size, 2, [ref.text.indexOf('2'), ref.text.indexOf('2') + 1]), false);
      for (const tail of ['这票是因为他没解释清楚。', '2号那一票也值得问。', '我的票不会改给2号。',
        '如果他拍身份，我的票改给2号。', '3号说：“我的票改给2号。”', '我的票改给2号？',
        ...(size === 12 ? ['警徽票，我的票改给2号。'] : [])]) {
        const row = speech('我投1号。' + tail);
        assert.equal(permitsForecast(row, size, 1, anchor), true, tail);
        assert.equal(shown(row).announced[4], 1, tail);
        assert.equal(shown(row, cast).ballots[0].promised, 1, tail);
      }
    }
  }
});

test('两种理解模式都不能在次日把已改向的表态当作失约', () => {
  const events = [speech('我投1号。我的票改给2号。'), { type: 'vote', seat: 4, day: 1, round: 1, target: 2 },
    { ...speech('1号，你怎么看4号？'), seat: 3, day: 2 }];
  for (const counts of [standardEight, standardTwelve]) {
    const view = { counts, events, day: 2, round: 1, selfSeat: 1, role: 'VILLAGER', phase: 'day',
      alive: seatsFor(counts), privateInfo: {}, options: [{ actionType: 'DAY_SPEAK', targets: [] }], limits: { speech: 210 } };
    for (const settings of [versions, { ...versions, semanticVersion: 'test-vote', classify: row => row.seat === 4 ? model(row) : [] }]) {
      const decide = createDecider(settings);
      const { action, audit } = decide(view);
      assert.equal(audit.evidence.ballots[0].target, 2);
      assert.ok(audit.plan.questions.some(q => q.actor === 3 && q.about?.includes(4)));
      assert.doesNotMatch(action.speech, /说投1号|改票理由/);
      const control = decide({ ...view, events: [speech('我投1号。这票是因为他没解释清楚。'), ...events.slice(1)] });
      assert.match(control.action.speech, /4号第1天首投说投1号，实际投了2号/);
    }
  }
});

test('预测核对同一处席号之后的本人撤销、改口和归属，不能借用重申后的方向', () => {
  for (const vote of ['我的票先搁1号。', '我投1号。']) {
    for (const after of ['上一句是口误。', '我撤回这句话。', '刚才那句作废。', '我撤回投1号。',
      '我不投1号。', '我改投2号。', '我弃票。', '这句话是2号说的。', '我改主意了。']) {
      assert.equal(permits(vote + after), false, vote + after);
    }
    for (const after of ['', '我撤回投3号。', '我撤回身份声明。', '2号说：“刚才那句作废。”',
      '我没有撤回。', '你撤回吗？', '如果我撤回，你会怎么办？', '警选，刚才那句作废。',
      '我怀疑2号。上一句是口误。']) {
      assert.equal(permits(vote + after), true, vote + after);
    }
    const text = vote + '我撤回这句话。' + vote;
    assert.equal(permits(text), false);
    assert.equal(permits(text, text.lastIndexOf('1')), true);
  }
});

test('模型独立预测需要指向对象的肯定谓词，保留原始估计，不补公开承诺', () => {
  for (const text of ['我的票肯定排除1号。', '这票避开1号。', '我的票绕开1号。', '我的票还得问1号。']) {
    assert.equal(permits(text), false, text);
    assert.equal(readTable({ day: 1, events: [speech(text)] }, model).tentative[4], 1);
  }
  for (const text of ['我的票先搁1号。', '这票就压在1号。', '我的票落到1号。']) {
    assert.equal(permits(text), true, text);
    assert.equal(proof(text, model).announced[4], undefined);
    assert.equal(proof(text, model).tentative[4], undefined);
  }
});

test('同一段同方向以最后一次本人表态核对依赖和实投前承诺', () => {
  const cast = { type: 'vote', seat: 4, day: 1, round: 1, target: 2 };
  for (const classify of [undefined, model]) {
    for (const text of ['说不清楚，我投1号。【行动计划】我投1号。', '说不清楚，我投1号。我决定投1号。',
      '说不清楚，我投1号。刚才那句作废。我投1号。']) {
      const shown = proof(text, classify);
      const stale = classify && text.includes('作废');
      assert.equal(shown.announced[4], stale ? undefined : 1, text);
      assert.equal(shown.voteMentions, undefined, text);
      assert.equal(proof(text, classify, cast).ballots[0].promised, stale ? null : 1, text);
    }
    const reverse = '我决定投1号。说不清楚，我投1号。';
    assert.equal(proof(reverse, classify).announced[4], undefined);
    assert.equal(proof(reverse, classify).voteMentions[4].target, 1);
    assert.equal(proof(reverse, classify, cast).ballots[0].promised, null);
    for (const after of ['我撤回这句话。', '我改投2号。', '2号说：“我投1号。”', '如果不解释，我投1号。']) {
      assert.notEqual(proof(reverse + after, classify).announced[4], 1, after);
    }
  }
});
