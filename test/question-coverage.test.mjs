import assert from 'node:assert/strict';
import test from 'node:test';
import { standardEight, standardTwelve, seatsFor } from '../core/board.mjs';
import { decide } from '../core/engine.mjs';
import { readTable } from '../core/evidence.mjs';
import { questionsFor } from '../core/questions.mjs';

for (const [board, counts, good] of [['八人', standardEight, 5], ['十二人', standardTwelve, 11]]) {
  const reports = [{ day: 1, seat: good, wolf: false }, { day: 2, seat: 7, wolf: true }];
  function input(prompts, speech, checks = reports) {
    return { counts, alive: seatsFor(counts), selfSeat: 3, day: checks.length, phase: 'day', round: 1,
      sheriffSeat: null, role: 'SEER', privateInfo: { checks }, limits: { speech },
      options: [{ actionType: 'DAY_SPEAK', targets: [] }],
      events: prompts.map((text, i) => ({ type: 'speech', day: checks.length, round: 1,
        seat: [1, 2, 4, 6][i], text: '3号，' + text })) };
  }
  const ask = prompt => {
    const view = input([prompt], 180);
    return questionsFor(view, readTable(view));
  };
  const replies = result => result.audit.delivery.speech.answers.toSorted((a, b) => a.actor - b.actor)
    .map(a => [a.actor, a.topic, a.delivered]);

  test(board + '一段话里查杀、金水和全部查验各自核对，称呼随实际回答保留', () => {
    const prompts = ['谁是你的金水？谁是你的查杀？', '你都验了谁？', '请报所有查验结果。', '你有没有金水？'];
    const seen = new Set();
    for (const limit of [11, 12, 15, 16, 17, 20, 26, 33, 45, 80, 180]) {
      const result = decide(input(prompts, limit));
      const text = result.action.speech;
      const water = text.includes(good + '号金水') || text.includes(good + '号是好人');
      assert.match(text, /7号(?:是狼|查杀)/);
      assert.deepEqual(replies(result), [[1, 'checks', water], [1, 'checks', true],
        [2, 'checks', water], [4, 'checks', water], [6, 'checks', water]], text);
      if (!water) assert.doesNotMatch(text, /回应[^。]*(?:2号|4号|6号)/);
      seen.add(water);
    }
    assert.equal(seen.size, 2);
  });

  test(board + '只问某种结果时需要同一条已交付查验满足所有条件', () => {
    const prompts = ['你昨晚有金水吗？', '首夜的金水是谁？', '昨夜的查杀是谁？', '你验了谁？'];
    for (const limit of [12, 20, 45, 180]) {
      const result = decide(input(prompts, limit));
      const text = result.action.speech;
      const dated = text.includes('第1晚');
      assert.deepEqual(replies(result), [[1, 'checks', false], [2, 'checks', dated],
        [4, 'checks', dated], [6, 'checks', true]], text);
      assert.doesNotMatch(text, /回应[^。]*1号/);
    }
    const noHit = decide(input(['你的查杀是谁？'], 180, [reports[0]]));
    assert.deepEqual(replies(noHit), [[1, 'checks', false]]);
    assert.doesNotMatch(noHit.action.speech, /回应1号|查杀/);
  });

  test(board + '逐夜和所有金水按实际保留的结果分别核销', () => {
    const three = [...reports, { day: 3, seat: 8, wolf: false }];
    const prompts = ['你每晚验了谁？', '你有哪些金水？', '请报全部查杀。', '你都查验过谁？'];
    const combinations = new Set();
    for (const limit of [12, 16, 17, 21, 22, 30, 45, 180]) {
      const result = decide(input(prompts, limit, three));
      const text = result.action.speech;
      const full = [good, 8].every(n => text.includes(n + '号金水') || text.includes(n + '号是好人'));
      const dated = text.includes('第3晚');
      assert.deepEqual(replies(result), [[1, 'checks', dated], [2, 'checks', full],
        [4, 'checks', true], [6, 'checks', full]], text);
      combinations.add([dated, full].join('/'));
    }
    assert.equal(combinations.size, 3);
  });

  test(board + '只追问另一晚时沿用所问阵营，明确改问时重置', () => {
    const prompts = ['首夜的金水是谁？昨晚呢？为什么？你昨晚验了谁？',
      '你昨晚的查杀是谁？前晚呢？', '金水和查杀分别是谁？'];
    const result = decide(input(prompts, 180));
    assert.deepEqual(replies(result), [[1, 'checks', true], [1, 'checks', false], [1, 'basis', false],
      [1, 'checks', true], [2, 'checks', true], [2, 'checks', false], [4, 'checks', true]]);
    const onlyGood = decide(input(['金水和查杀分别是谁？', '你首夜验的是金水还是查杀？'], 180, [reports[0]]));
    assert.deepEqual(replies(onlyGood), [[1, 'checks', false], [2, 'checks', true]]);
    const about = decide(input(['你首夜验了' + good + '吗？昨晚呢？你昨晚验了谁？'], 180));
    assert.deepEqual(replies(about), [[1, 'checks', true], [1, 'checks', false], [1, 'checks', true]]);
  });

  test(board + '裸号保持完整席位与夜次，不能用别夜或别人的结果回答', () => {
    for (const key of [String(good), board === '八人' ? '五' : '十一', board === '八人' ? '５' : '１１']) {
      const question = '第１夜，为什么查验了' + key + '？';
      const [q] = ask(question);
      assert.deepEqual(q.about, [good], key);
      assert.equal(q.checkDay, 1);
      assert.deepEqual(q.topics, ['checks', 'basis']);
      assert.equal(('3号，' + question).slice(q.span.start, q.span.end), '3号，' + question);
    }
    const prompts = ['你昨天晚上验了6吗？', '你昨晚验了' + good + '吗？',
      '你前晚验了' + good + '吗？', '你第2晚验的是7吗？'];
    const result = decide(input(prompts, 180));
    assert.deepEqual(replies(result), [[1, 'checks', false], [2, 'checks', false],
      [4, 'checks', true], [6, 'checks', true]]);
    assert.match(result.action.speech, /回应6号、4号/);
    assert.equal(ask('第２晚验了谁？')[0].about, undefined);
    for (const prompt of ['你验了05吗？', '你验了13吗？', '你验了5还是6？', '你验了5和6吗？', '你验了五还是六？',
      '你有没有验过5，6？', '你第2次验了谁？', '你验了2个人吗？', '你今晚想验7吗？', '你第3夜验了谁？']) {
      assert.deepEqual(ask(prompt), [], prompt);
    }
  });
}
