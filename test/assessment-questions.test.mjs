import assert from 'node:assert/strict';
import test from 'node:test';
import { standardEight, standardTwelve } from '../core/board.mjs';
import { readTable } from '../core/evidence.mjs';
import { questionsFor } from '../core/questions.mjs';

function ask(text, counts = standardEight, selfSeat = 3) {
  const events = [{ type: 'speech', day: 2, seat: 2, text }];
  const view = { day: 2, phase: 'day', round: 1, counts, selfSeat, events };
  return questionsFor(view, readTable(view));
}

test('评价问题区分提问者、听众、被评价席和报验目标，保留原文位置', () => {
  for (const counts of [standardEight, standardTwelve]) {
    for (const [prompt, mode] of [
      ['3号，你怎么看5号？', 'direct'], ['请问三号，你对５号的发言怎么看？', 'direct'],
      ['３号请评价五号的发言。', 'imperative'], ['3号，点评一下5号', 'imperative'],
    ]) {
      const text = '发言结束。' + prompt;
      const [q] = ask(text, counts);
      assert.equal(q.actor, 2);
      assert.deepEqual(q.addressees, [3]);
      assert.equal(q.mode, mode);
      assert.deepEqual(q.topics, ['assessment']);
      assert.equal(q.topic, 'assessment');
      assert.deepEqual(q.about, [5]);
      assert.equal(q.relation, undefined);
      assert.equal(text.slice(q.span.start, q.span.end), prompt);
      assert.deepEqual(ask(text, counts, 5), []);
    }
    for (const [word, kind] of [['查杀', 'checkWolf'], ['金水', 'checkGood']]) {
      const text = '3号你怎么看5号报7号' + word + '？为什么？';
      const [q] = ask(text, counts);
      assert.deepEqual(q.topics, ['assessment', 'basis']);
      assert.deepEqual(q.about, [5]);
      assert.deepEqual(q.relation, { actor: 5, target: 7, kind });
      assert.equal(text.slice(q.span.start, q.span.end), text);
    }
  }
});

test('十二人多位席号按整席匹配，八人不能截取尾数', () => {
  const text = '🎯。十二号、３号，你们怎么看１０号报十一号金水？';
  for (const seat of [3, 12]) {
    const [q] = ask(text, standardTwelve, seat);
    assert.deepEqual(q.addressees, [12, 3]);
    assert.deepEqual(q.about, [10]);
    assert.deepEqual(q.relation, { actor: 10, target: 11, kind: 'checkGood' });
    assert.equal(text.slice(q.span.start, q.span.end), text.slice(3));
  }
  assert.deepEqual(ask(text), []);
  assert.deepEqual(ask('3号，你怎么看10号报11号查杀？'), []);
});

test('换对象、换报验和换问题独立记账，为什么只继承当前对象', () => {
  const spans = ['3号，你怎么看5号？为什么？', '你怎么看6号报7号金水？', '再评价6号报8号查杀，理由呢？', '你为什么怀疑4号？'];
  const text = spans.join('');
  const rows = ask(text);
  assert.deepEqual(rows.map(q => text.slice(q.span.start, q.span.end)), spans);
  assert.equal(new Set(rows.map(q => q.id)).size, rows.length);
  assert.deepEqual(rows.map(q => q.about), [[5], [6], [6], [4]]);
  assert.deepEqual(rows.map(q => q.relation?.target), [undefined, 7, 8, undefined]);
  assert.deepEqual(rows.map(q => q.topics), [['assessment', 'basis'], ['assessment'],
    ['assessment', 'basis'], ['suspicion', 'basis']]);
  assert.deepEqual(ask('3号你怎么看5号？你怎么看6号？我收回刚才的问题。').map(q => q.about), [[5]]);
  assert.deepEqual(ask('3号你为什么怀疑5号？为什么怀疑7号？').map(q => q.about), [[5], [7]]);
  assert.deepEqual(ask('3号你怎么看5号？那你怎么看6号？我撤回。').map(q => q.about), [[5]]);
  assert.deepEqual(ask('3号你怎么看5号？我来问4号，你怎么看6号？').map(q => q.about), [[5]]);
  assert.deepEqual(ask('3号你怎么看5号？查验呢？').map(q => q.topics), [['assessment']]);
  assert.deepEqual(ask('3号你怎么看5号？你验了谁？').map(q => q.topics), [['assessment'], ['checks']]);
  const changedListener = '3号，你怎么看5号，6号，请评价7号。';
  assert.deepEqual(ask(changedListener).map(q => q.about), [[5]]);
  assert.deepEqual(ask(changedListener, standardEight, 6).map(q => q.about), [[7]]);
});

test('不把转述、撤回、条件、越界、歧义、他人报验当成点名或本席披露请求', () => {
  for (const text of [
    '有人问“3号你怎么看5号报7号查杀？”', '4号问：3号，你怎么看5号？', '如果有人反对，3号请评价5号。',
    '3号，你怎么看5号？这次提问我收回。', '3号，不用评价5号。', '3号，你怎么看13号？为什么？',
    '3号，你怎么看5号报13号查杀？', '3号，你怎么看05号？', '3号，你怎么看5号报5号金水？',
    '3号，你怎么看5号和6号？', '3号，你怎么看5号报7号查杀、6号报8号金水？',
    '3号，你怎么看5号报7号查杀，6号报8号金水？', '3号，你怎么看5号，6号？',
    '3号：我是预言家，我验了7号，你怎么看5号？', '4号：3号你怎么看5号？',
    '3号，你怎么看5号：我验了7号，查杀？', '3号，你怎么看查杀7号的人？',
    '3号，你知道5号验了谁？', '3号，你觉得5号是什么身份？', '3号，你怎么看他报的查验？',
    '3号，谁验了7号？', '3号，查杀7号的是谁？', '3号，你觉得谁是预言家？', '3号，金水是谁报的？',
    '3号，你怎么看5号没报7号查杀？', '3号你怎么看5号报7号查杀还是金水？',
  ]) {
    for (const counts of [standardEight, standardTwelve]) assert.deepEqual(ask(text, counts), [], text);
  }
  assert.deepEqual(ask('3号，你怎么看5号，6号报查杀？', standardEight, 6), []);
});

test('质疑别人的身份或报验时保留怀疑对象，不向听众索取身份和查验', () => {
  for (const [text, about] of [['3号，你为什么怀疑5号报7号查杀？', [5, 7]], ['3号，为什么怀疑5号的身份？', [5]]]) {
    const [q] = ask(text);
    assert.deepEqual(q.topics, ['suspicion', 'basis']);
    assert.deepEqual(q.about, about);
  }
});

for (const [counts, listener, subject, other] of [[standardEight, 3, 5, 6], [standardTwelve, 12, 10, 11]]) {
  const name = listener + '号';
  const rows = text => ask(name + '，' + text, counts, listener);

  test(name + '被点名时区分询问对象、动作执行者和讨论身份', () => {
    for (const [text, topic] of [
      ['谁是你的金水？', 'checks'], ['哪位是你的查杀？', 'checks'], ['谁是你验过的金水？', 'checks'],
      ['你觉得谁最像狼人？', 'suspicion'], ['你认为谁更像狼？', 'suspicion'],
      ['我就问一句，你准备投谁？', 'plan'], ['我想问一下，你是什么身份？', 'identity'],
      ['我就想问你一句，你准备投谁？', 'plan'],
    ]) assert.deepEqual(rows(text).map(q => q.topics), [[topic]], text);
    assert.deepEqual(rows('请说你最怀疑谁和今天投谁？')[0].topics, ['suspicion', 'plan']);
    const joined = rows('请说你最怀疑谁和今天投不投' + subject + '号？');
    assert.deepEqual(joined[0].topics, ['suspicion', 'plan']);
    assert.equal(joined[0].about, undefined);
    assert.deepEqual(rows('你怀疑' + subject + '号昨天投了你吗？')[0].topics, ['suspicion']);
    for (const text of ['谁验了你？为什么？', '谁怀疑你？', '谁昨天投了你？', '你觉得谁是猎人？',
      '你怀疑谁是预言家？', '你怀疑' + subject + '号是猎人吗？', '你怀疑' + subject + '号是守卫吗？']) {
      assert.deepEqual(rows(text), [], text);
    }
    for (const lead of ['表示：', '在问，', '昨天曾追问：', '刚才说，', '刚刚表示：']) {
      const text = name + lead + '你怎么看' + subject + '号？';
      assert.deepEqual(ask(text, counts, listener), [], text);
    }
  });

  test(name + '被连续提问时，只有追问理由才沿用上一问的对象', () => {
    const seat = subject + '号';
    assert.deepEqual(rows('你怎么看' + seat + '？你觉得谁是猎人？为什么？').map(q => q.topics), [['assessment']]);
    for (const [first, second, a, b] of [
      ['你怎么看' + seat + '？', '验了谁？', 'assessment', 'checks'],
      ['你怀疑' + seat + '吗？', '你最怀疑谁？', 'suspicion', 'suspicion'],
      ['你验过' + seat + '吗？', '你最怀疑谁？', 'checks', 'suspicion'],
      ['你验了' + seat + '吗？', '谁是你的金水？', 'checks', 'checks'],
    ]) {
      const text = name + '，' + first + second;
      const questions = ask(text, counts, listener).sort((x, y) => x.span.start - y.span.start);
      assert.deepEqual(questions.map(q => [q.topics, q.about, text.slice(q.span.start, q.span.end)]),
        [[[a], [subject], name + '，' + first], [[b], undefined, second]]);
    }
    assert.deepEqual(rows('你最怀疑谁？你怀疑' + seat + '吗？').map(q => q.about), [undefined, [subject]]);
    assert.deepEqual(rows('你怀疑' + seat + '吗？你验了' + seat + '吗？').map(q => q.topics),
      [['suspicion'], ['checks']]);
    const switchText = name + '，你怎么看' + seat + '，' + other + '号，昨天投了谁？';
    assert.deepEqual(ask(switchText, counts, listener).map(q => q.about), [[subject]]);
    const [vote] = ask(switchText, counts, other);
    assert.deepEqual(vote.topics, ['ballot', 'history']);
    assert.equal(vote.timeRef.day, 1);
    assert.equal(vote.about, undefined);
    assert.equal(switchText.slice(vote.span.start, vote.span.end), other + '号，昨天投了谁？');
  });
}

test('定人查验只提取动词的明确宾语，避免误用其他席位的查验', () => {
  assert.deepEqual(ask('三号，你昨晚查验了５号吗？')[0].about, [5]);
  assert.deepEqual(ask('十二号，验了十号吗？', standardTwelve, 12)[0].about, [10]);
  for (const text of ['你验了10号吗？', '你验了05号吗？', '你验了十三号吗？', '你验了5号还是6号？',
    '你有没有验过5号，6号？', '你验了5号报的金水吗？', '你知道谁验了5号吗？']) {
    assert.deepEqual(ask('3号，' + text), [], text);
  }
});

for (const counts of [standardEight, standardTwelve]) {
  const twelve = counts === standardTwelve;
  const board = twelve ? '十二人' : '八人';
  const askHere = text => ask(text, counts).sort((a, b) => a.span.start - b.span.start);

  test(board + '白天的昨晚与当日同号，指定查验夜次和席位同时保留', () => {
    for (const [when, expected] of [['第2晚', 2], ['第二夜', 2], ['第２夜', 2], ['昨晚', 2], ['昨夜', 2],
      ['首夜', 1], ['第一晚', 1], ['前晚', 1], ['昨天晚上', 2], ['首夜，', 1]]) {
      const text = '3号，你' + when + '验了谁？';
      const [q] = askHere(text);
      assert.deepEqual(q.topics, ['checks'], text);
      assert.equal(q.checkDay, expected, text);
      assert.equal(q.about, undefined);
      assert.equal(q.timeRef.day, null);
      assert.equal(text.slice(q.span.start, q.span.end), text);
    }
    const seat = twelve ? 12 : 7;
    assert.equal(askHere('3号，今天请说说昨晚验了谁？')[0].checkDay, 2);
    const [q] = askHere('3号，你第2晚为什么查验了' + seat + '号？');
    assert.deepEqual(q.topics, ['checks', 'basis']);
    assert.equal(q.checkDay, 2);
    assert.deepEqual(q.about, [seat]);
    const [plain] = askHere('3号，你为什么验了7号？');
    assert.deepEqual(plain.topics, ['checks', 'basis']);
    assert.deepEqual(plain.about, [7]);
    assert.equal(Object.hasOwn(plain, 'checkDay'), false);
  });

  test(board + '按夜次和追问话题分开，理由只沿用当前问题', () => {
    for (const last of ['你第2晚验了谁？', '第二夜呢？', '第二夜，验了谁？']) {
      const parts = ['3号，首夜验了谁？为什么？', last + '为什么？'];
      const text = parts.join('');
      const rows = askHere(text);
      assert.deepEqual(rows.map(q => q.checkDay), [1, 2]);
      assert.deepEqual(rows.map(q => q.topics), [['checks', 'basis'], ['checks', 'basis']]);
      assert.deepEqual(rows.map(q => text.slice(q.span.start, q.span.end)), parts);
    }
    for (const pair of [['验了谁？为什么？', '你今天打算投谁？为什么？'],
      ['你今天打算投谁？为什么？', '验了谁？为什么？']]) {
      const text = '3号，' + pair.join('');
      const rows = askHere(text);
      assert.deepEqual(rows.map(q => q.topics), pair.map(part => [part.includes('验') ? 'checks' : 'plan', 'basis']));
      assert.deepEqual(rows.map(q => text.slice(q.span.start, q.span.end)), ['3号，' + pair[0], pair[1]]);
    }
  });

  test(board + '未来计划和夜次不明的指向问题不能当成泛问查验', () => {
    for (const body of ['你今晚为什么想验5号？', '你准备先验谁？', '你下一夜验谁？', '你第3夜验谁？', '今晚，你验谁？',
      '你第0晚验了谁？', '你那晚验了谁？', '你首夜和昨晚分别验了谁？', '你哪晚验了5号？',
      '他昨晚，验了谁？', '你第2天验了谁？']) {
      assert.deepEqual(askHere('3号，' + body + '为什么？'), [], body);
    }
    assert.deepEqual(askHere('3号，首夜验了谁？你今晚准备验谁？为什么？你准备投谁？')
      .map(q => [q.topics, q.checkDay]), [[['checks'], 1], [['plan'], undefined]]);
  });

  test(board + '狼坑泛问保留怀疑话题，歧义评价后的原因不能借给投票计划', () => {
    assert.deepEqual(askHere('3号，你怎么看场上剩余的狼坑？').map(q => q.topics), [['suspicion']]);
    const text = '3号你怎么看5号和6号？为什么？你准备投谁？';
    const rows = askHere(text);
    assert.deepEqual(rows.map(q => q.topics), [['plan']]);
    assert.equal(text.slice(rows[0].span.start, rows[0].span.end), '你准备投谁？');
  });
}
