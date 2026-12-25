import test from 'node:test';
import assert from 'node:assert/strict';
import { standardEight, standardTwelve, seatsFor } from '../core/board.mjs';
import { decide } from '../core/engine.mjs';
import { readTable } from '../core/evidence.mjs';
import { questionsFor } from '../core/questions.mjs';

for (const [name, counts, selfSeat, other] of [
  ['八人', standardEight, 3, 7], ['十二人', standardTwelve, 12, 10],
]) {
  const vote = (day, round, target) => ({ type: 'vote', seat: selfSeat, day, round, target });
  const records = [vote(1, 1, 6), vote(1, 2, 4), vote(2, 1, 6)];
  const ask = (body, rows = records) => {
    const text = selfSeat + '号，' + body;
    const view = { counts, selfSeat, day: 3, phase: 'day', round: 1,
      events: [...rows, { type: 'speech', day: 3, round: 1, seat: 2, text }] };
    return questionsFor(view, readTable(view));
  };

  test(name + '问句的宾语与本席公开实投分别绑定，席号、人称、弃票和开放问法互不替代', () => {
    for (const [action, target] of [
      ['票给了' + other + '号', other], ['把票投给' + other, other],
      ['投票给了' + (other === 10 ? '十' : '七') + '号', other],
      ['投自己', selfSeat], ['投给你自己', selfSeat], ['投我', 2], ['弃票', null],
    ]) {
      const [q] = ask('昨天首投为什么' + action + '？');
      assert.deepEqual(q.topics, ['ballot', 'history', 'basis'], action);
      assert.equal(q.timeRef.target, target, action);
      assert.ok(!q.timeRef.ambiguous, action);
      assert.equal(q.ballot.target, 6, action);
    }
    for (const action of ['投了谁', '票给了谁', '投给哪位', '投给谁了']) {
      const [q] = ask('昨天' + action + '？为什么？');
      assert.deepEqual(q.topics, ['ballot', 'history', 'basis'], action);
      assert.ok(!Object.hasOwn(q.timeRef, 'target') && !q.timeRef.ambiguous, action);
    }
  });

  test(name + '否定、并列、无法独立定位和非法席号不能当成开放提问', () => {
    for (const action of ['不弃票', '没有把票给6号', '并未投自己', '没投给我', '投了那个人',
      '投给他', '投6号或7号', '投6号，7号', '弃票而不投6号', '投04号', '投13号', '票给了5号和6号']) {
      const [q] = ask('昨天为什么' + action + '？');
      assert.ok(q?.timeRef.ambiguous && !Object.hasOwn(q.timeRef, 'target'), action);
    }
  });

  test(name + '即使本席只有一种合法投法，错误前提和未知指代也不能获得这条理由', () => {
    const view = { counts, selfSeat, alive: seatsFor(counts), day: 1, phase: 'day', round: 1,
      role: 'VILLAGER', sheriffSeat: null, privateInfo: {}, events: [], limits: { voteReason: 100 },
      options: [{ actionType: 'DAY_VOTE', targets: [6] }] };
    const prior = [{ day: 1, round: 1, ...decide(view) }];
    assert.equal(prior[0].action.actionData.targetSeat, 6);
    for (const action of ['票给了' + other + '号', '投自己', '不弃票', '投他', '投6号']) {
      const text = selfSeat + '号，昨天为什么' + action + '？';
      const events = [vote(1, 1, 6), { type: 'speech', day: 2, round: 1, seat: 2, text }];
      const result = decide({ ...view, day: 2, events, prior, limits: { speech: 200 },
        options: [{ actionType: 'DAY_SPEAK', targets: [] }] });
      const answer = result.audit.delivery.speech.answers.find(a => a.topic === 'basis');
      assert.equal(answer.delivered, action === '投6号', text);
      assert.match(result.action.speech, /首投我投了6号/);
      assert.equal(result.action.speech.includes('只有这一种合法投法'), answer.delivered);
    }
  });

  test(name + '转述、撤回、否定回应和未来安排不借用旧票，当前计划仍可独立提问', () => {
    for (const text of ['你别说你今天准备投谁。', '你不用解释昨天为什么投6号。', '明天再答为什么昨天投4号。',
      '后天投了谁？', '第4天首投投谁？', '下一轮再说昨天为什么投6号。', '昨天打算投谁？',
      '有人问“昨天你为什么投6号？”', '你昨天说过要投谁？', '你昨天说为什么投6号？',
      '昨天投了谁？我撤回刚才的问题。', '昨天投了谁？不用再回答了。',
      '那天你投了谁？', '昨天第三轮投给谁？', '昨天和前天投给谁？']) {
      assert.deepEqual(ask(text), [], text);
    }
    assert.deepEqual(ask('昨天投给谁？今天你准备投谁？').map(q => q.topics),
      [['ballot', 'history'], ['plan']]);
    assert.deepEqual(ask('昨天投6号，今天投谁？').map(q => q.topics), [['plan']]);
    assert.deepEqual(ask('昨天投6号，首夜验了谁？').map(q => q.topics), [['checks']]);
  });

  test(name + '同日改投继承日期，独立的相对时间不合并、不回填，首复投泛问仍能合答', () => {
    const [first, change] = ask('第一天首投为什么投6号，又为什么改投4号？');
    assert.deepEqual([first.timeRef.day, first.timeRef.round, first.timeRef.target], [1, 1, 6]);
    assert.deepEqual([change.timeRef.day, change.timeRef.changed, change.timeRef.target], [1, true, 4]);
    assert.notEqual(change.id, first.id);
    for (const days of [['第一天', '上轮'], ['上轮', '第一天']]) {
      const qs = ask(days.map(day => day + '投给谁').join('，') + '？');
      assert.deepEqual(qs.map(q => [q.timeRef.day, q.timeRef.previous]),
        days.map(day => day === '上轮' ? [null, true] : [1, false]));
      assert.equal(qs.find(q => q.timeRef.previous).ballot.day, 2);
    }
    const [both] = ask('第一天首投投了谁？复投呢？');
    assert.deepEqual([both.timeRef.day, both.timeRef.both], [1, true]);
    const [follow] = ask('第一天首投投6号，复投为什么改投4号？');
    assert.deepEqual([follow.timeRef.day, follow.timeRef.round, follow.timeRef.target], [1, 2, 4]);
    for (const date of ['第一天首投，', '第一天，首投，']) {
      const [q] = ask(date + '为什么投了6号？');
      assert.deepEqual([q.timeRef.day, q.timeRef.round, q.timeRef.target], [1, 1, 6]);
    }
  });

  if (counts === standardTwelve) test('十二人同日两张票优先用明示票种，省略票种时保留歧义', () => {
    const rows = [{ ...vote(1, 1, 10), type: 'sheriffVote' }, vote(1, 1, 6)];
    const [election, exile] = ask('第一天警选首投投谁，第一天放逐首投投谁？', rows);
    assert.deepEqual([election.timeRef.ballot, election.ballot.target], ['sheriff', 10]);
    assert.deepEqual([exile.timeRef.ballot, exile.ballot.target], ['exile', 6]);
    const [open] = ask('第一天首投投谁？', rows);
    assert.equal(open.timeRef.ballot, undefined);
    assert.equal(open.ballot, undefined);
  });
}
