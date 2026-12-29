import assert from 'node:assert/strict';
import test from 'node:test';
import { standardEight, standardTwelve, seatsFor } from '../core/board.mjs';
import { decide } from '../core/engine.mjs';

for (const counts of [standardEight, standardTwelve]) {
  const alive = seatsFor(counts);
  const size = alive.length;
  const target = size - 2;
  function play(prompts, speech, extra = {}, before = []) {
    const round = extra.pk ? 2 : 1;
    const events = prompts.map((text, i) => ({ type: 'speech', seat: [1, 2, 5, 7][i], day: 1,
      round, text: '3号，' + text }));
    return decide({ counts, alive, selfSeat: 3, role: 'VILLAGER', day: 1, phase: 'day', round,
      sheriffSeat: null, privateInfo: {}, options: [{ actionType: 'DAY_SPEAK', targets: [] }],
      limits: { speech }, events: [...before, ...events], ...extra });
  }
  const replies = (result, topic) => result.audit.delivery.speech.answers.filter(a => a.topic === topic)
    .toSorted((a, b) => a.actor - b.actor).map(a => a.delivered);

  test(size + ' 席实际票向和理由只回答本轮同一对象及泛问', () => {
    const prompts = ['你今天想投4号吗？为什么？', '你今天想投' + target + '号吗？为什么？',
      '这轮投给谁？为什么？', '今天想投4号或' + target + '号吗？为什么？'];
    for (const limit of [15, 36, 210]) {
      const result = play(prompts, limit, { role: 'SEER',
        privateInfo: { checks: [{ day: 1, seat: target, wolf: true }] } });
      const text = result.action.speech;
      assert.ok(text.includes('投' + target), text);
      assert.deepEqual(replies(result, 'plan'), [false, true, true, false], text);
      assert.deepEqual(replies(result, 'basis'), [false, true, true, false], text);
      assert.doesNotMatch(text, /回应[^。]*[17]号/);
    }
  });

  test(size + ' 席泛问票向可交代尚未定票，省掉未定语义的短句不能核销', () => {
    for (const limit of [1, 2, 7, 210]) {
      const result = play(['你打算投谁？', '今天想投4号吗？'], limit);
      const text = result.action.speech;
      assert.deepEqual(replies(result, 'plan'), [/没定票|待定/.test(text), false], text);
      assert.doesNotMatch(text, /回应[^。]*2号/);
    }
  });

  test(size + ' 席自辩求生解释的是复投建议，只有长版说明该票与身份的关系', () => {
    const prompts = ['你最怀疑谁？为什么？', '你准备投谁？为什么？'];
    const outcomes = new Set();
    for (const limit of [6, 28, 39, 210]) {
      const result = play(prompts, limit, { pk: true, pkSeats: [3, target] });
      const text = result.action.speech;
      const survival = text.includes('我想留下');
      const judgment = text.includes('不能证明对方的身份');
      assert.deepEqual(replies(result, 'plan'), [true], text);
      assert.deepEqual(replies(result, 'suspicion'), [judgment], text);
      assert.deepEqual(replies(result, 'basis'), [judgment, survival], text);
      outcomes.add(survival + '/' + judgment);
    }
    assert.equal(outcomes.size, 3);
    const review = play(['你准备投谁？'], 210, { pk: true });
    assert.match(review.action.speech, /复查/);
    assert.deepEqual(replies(review, 'plan'), [false]);
  });

  test(size + ' 席同一题中的怀疑与投票可以分别指向不同席位', () => {
    const prompts = ['你怀疑4号和今天投' + target + '号吗？', '你怀疑' + target + '号和今天投4号吗？',
      '你怀疑4号和今天投谁？'];
    const result = play(prompts, 210, { role: 'SEER',
      privateInfo: { checks: [{ day: 1, seat: target, wolf: true }] } });
    assert.deepEqual(replies(result, 'plan'), [true, false, true]);
    assert.deepEqual(replies(result, 'suspicion'), [false, true, false]);
  });

  test(size + ' 席缩成关注对象时不冒充票向，不把泛答及其依据认作对某席的指认', () => {
    const reports = [{ type: 'speech', day: 1, round: 1, seat: 4, text: '我验7号是狼。' },
      { type: 'speech', day: 1, round: 1, seat: 1, text: '我验7号是好人。' }];
    const prompt = ['你今天打算投谁？'];
    const short = play(prompt, 5, {}, reports);
    assert.equal(short.audit.plan.stance.strength, 'attention');
    assert.match(short.action.speech, /^关注\d+号$/);
    assert.deepEqual(replies(short, 'plan'), [false]);
    assert.deepEqual(replies(play(prompt, 210, {}, reports), 'plan'), [true]);

    const hidden = { role: 'WOLF', privateInfo: { teammates: size === 8 ? [8] : [2, 4, 8] } };
    const open = play(['你最怀疑谁？为什么？'], 210, hidden);
    const named = play(['你怀疑' + open.audit.plan.target + '号吗？为什么？'], 210, hidden);
    assert.equal(named.audit.plan.target, open.audit.plan.target);
    for (const topic of ['suspicion', 'basis']) {
      assert.deepEqual(replies(open, topic), [true]);
      assert.deepEqual(replies(named, topic), [false]);
    }
  });

  test(size + ' 席同一人问两席，另一人追问其中一席，按原题与交付版本核对理由', () => {
    const prompts = ['你怎么看5号？你怎么看4号？为什么？', '你怎么看5号？为什么？'];
    const facts = [5, 4].map(seat => ({ type: 'speech', day: 1, round: 1, seat,
      text: '我投' + (seat === 5 ? 6 : 7) + '号。' }));
    const seen = new Set();
    for (const limit of [7, 18, 31, 45, 65, 110, 210]) {
      const result = play(prompts, limit, {}, facts);
      const text = result.action.speech;
      const first = text.includes('5号说要投6号');
      const second = text.includes('4号说要投7号');
      assert.deepEqual(replies(result, 'assessment'), [first, second, first], text);
      assert.deepEqual(replies(result, 'basis'), [second, first], text);
      seen.add(first + '/' + second);
    }
    assert.equal(seen.size, 3);
  });
}
