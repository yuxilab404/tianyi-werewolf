import assert from 'node:assert/strict';
import test from 'node:test';
import { standardEight, standardTwelve, seatsFor } from '../core/board.mjs';
import { citationTable } from '../core/citations.mjs';
import { readTable } from '../core/evidence.mjs';
import { forecastVotes } from '../core/forecast.mjs';
import { interpret } from '../core/language.mjs';

for (const counts of [standardEight, standardTwelve]) {
  const alive = seatsFor(counts);
  const size = alive.length, seat = size - 2, a = size - 1, b = size;
  const name = size + ' 人';
  const say = (text, extra) => ({ type: 'speech', day: 2, round: 1, seat, text, ...extra });
  const cast = { type: 'vote', seat, day: 2, round: 1, target: b };
  const state = (events, round = 1) => ({ counts, alive, day: 2, round, pk: round === 2, selfSeat: 1, events });
  function check(text, target, round = 1) {
    const events = [say(text, { round })];
    const expected = target == null ? {} : { [seat]: target };
    const table = readTable(state(events, round));
    assert.deepEqual(interpret(events, size).intents, expected, text);
    assert.deepEqual(table.announced, expected, text);
    assert.deepEqual(table.ballots, [], text);
    if (target) assert.equal(table.statements.findLast(s => s.kind === 'vote' && s.mode === 'direct' &&
      s.actor === seat && !s.ballot)?.target, target, text);
  }
  test(name + '明确时点绑定发言当天和票轮，含组合状语、逗号和票种切换', () => {
    for (const prefix of ['本局这轮', '今天放逐首投', '第２天首轮', '第二天', 'D2', '这局白天首投时', '本轮放逐']) {
      check(prefix + '我投' + a + '号。', a);
    }
    check('警徽票我投3号，放逐首投我投' + a + '号。', a);
    check('我投' + a + '号。明天，我投' + b + '号。', a);
    check('今天，我投' + a + '号。警徽票，我投' + b + '号。', a);
    check('今天我投' + a + '号。复投时，我投' + b + '号。', a);
    check('昨天我投2号，但今天我投' + a + '号。', a);
    check('我投' + b + '号，说的是明天。', null);
    check('我投' + b + '号，说的是复投。', null);
    check('首投我投' + b + '号。', null, 2);
    check('放逐PK我投' + a + '号。', a, 2);
  });

  test(name + '时间标题和后置说明只限定同一段票意，不能用时间词抹去报验', () => {
    for (const intro of ['警上', '警长复投', '明天', '上一局', '第一天', '第3天', '下一轮', '复投', 'PK时']) {
      check(intro + '，我投' + a + '号。', null);
      check(intro + '，我投' + b + '号。回到本局，今天我投' + a + '号。', a);
    }
    const t = readTable(state([say('第1夜我验3号查杀。复投，我撤回这票。今天我投' + a + '号。')]));
    assert.equal(t.signals.find(s => s.kind === 'checkWolf')?.night, 1);
    assert.equal(t.announced[seat], a);
  });

  test(name + '分清引述、演示、条件和本人的最终表态', () => {
    for (const prefix of ['昨天要是重来，', '我只是在演示：', '我举例：', '如果他不能交代，', '我转述3号的原话：']) {
      check(prefix + '我投' + a + '号。', null);
    }
    for (const tail of ['，但前提是他不解释。', '，不过除非他拿出证明。', '。这句是举例。', '，这是3号的原话。']) {
      check('我投' + a + '号' + tail, null);
    }
    check('如果3号不交代，我投' + b + '号。现在我决定投' + a + '号。', a);
    check('我投' + a + '号。如果3号补充解释，我考虑改投' + b + '号。', a);
    check('我投' + a + '号。我不改投' + b + '号。', a);
    check('我投' + a + '号。我考虑改投' + b + '号。', a);
    check('3号说：“4号问‘我投' + b + '号？’。”今天首投我投' + a + '号。', a);
    check('我投' + a + '号。' + ('3号说：“我改投' + b + '号。”').repeat(30) + '我更正，改投' + b + '号。', b);
  });

  test(name + '有指向的撤回只撤本人当前票，明确改口按顺序生效', () => {
    const first = say('我投' + a + '号。');
    const others = say('我投' + b + '号。', { seat: 3 });
    for (const tail of ['我撤回投' + a + '号的承诺。', '我撤回对' + a + '号的票向。', '我撤回这票。']) {
      const table = readTable(state([first, others, say(tail)]));
      assert.deepEqual(table.announced, { 3: b }, tail);
      assert.deepEqual(table.signals.map(s => s.actor), [3], tail);
    }
    for (const tail of ['我撤回投3号的承诺。', '明天，我撤票。', '首轮我不改投' + a + '号。', '警上，我撤票。']) {
      const table = readTable(state([first, others, say(tail)]));
      assert.deepEqual(table.announced, { 3: b, [seat]: a }, tail);
      assert.equal(citationTable(table).announced[seat], a, tail);
    }
    check('我投' + a + '号。口误，现在我改投' + b + '号。', b);
  });

  test(name + '实投与超时结束本轮，口述投过不能填平台缺失票，后续发言不改历史', () => {
    const first = say('我投' + a + '号。');
    const past = readTable(state([say('我已经投给' + b + '号。')]));
    assert.equal(past.statements[0].kind, 'pastVote');
    assert.deepEqual([past.ballots, past.announced, past.cast], [[], {}, {}]);
    const recap = say('我投' + b + '号。', { afterVote: true });
    assert.deepEqual(readTable(state([recap])).announced, {});
    assert.deepEqual(interpret([recap], size).intents, {});
    const done = [first, cast, say('我改投3号。')];
    const t = readTable(state(done));
    assert.deepEqual(t.announced, {});
    assert.deepEqual(t.cast, { [seat]: b });
    assert.deepEqual(t.ballots, [{ day: 2, round: 1, actor: seat, target: b, eventIndex: 1,
      promised: a, promiseEventIndex: 0 }]);
    assert.deepEqual(interpret(done, size).intents, {});
    const missed = { ...cast, type: 'missedVote', target: undefined, sheriff: false, outcome: 'timeout' };
    const timeout = readTable(state([first, missed]));
    assert.deepEqual([timeout.announced, timeout.ballots, timeout.cast], [{}, [], {}]);
    const campaign = readTable(state([first, { ...missed, sheriff: true }]));
    assert.deepEqual(campaign.announced, { [seat]: a });
  });

  test(name + '省略轮次的普通发言不带入 PK，同席复投换方向不回填首轮', () => {
    const first = say('我投' + a + '号。', { round: undefined });
    const run = events => readTable(state(events, 2));
    assert.deepEqual(run([first]).announced, {});
    const again = say('复投我投' + a + '号。', { round: 2 });
    const events = [first, cast, again, say('我投' + b + '号。', { seat: 3, round: 2 })];
    const t = run(events);
    assert.deepEqual(t.announced, { [seat]: a, 3: b });
    assert.deepEqual(t.ballots.map(v => [v.promised, v.target, v.promiseEventIndex]), [[a, b, 0]]);
    const withdrawn = run([...events, say('我撤回票向。', { round: 2 })]);
    assert.deepEqual(withdrawn.announced, { 3: b });
    assert.deepEqual(withdrawn.ballots, t.ballots);
    assert.deepEqual(forecastVotes(state(events, 2), withdrawn, [a, b]).predictions, { 3: b });
  });

  test(name + '分开的日期和轮次不能互相覆盖，显式限定词也不能改变另一条声明', () => {
    for (const prefix of ['明天，首投', '昨天，放逐首轮', '第1天，首投', '复投，今天']) {
      check(prefix + '我投' + a + '号。', null);
    }
    for (const prefix of ['今天，首投，', '第二天，放逐首轮，']) {
      const table = readTable(state([say(prefix + '我投' + a + '号。')]));
      assert.equal(citationTable(table).announced[seat], a, prefix);
    }
    check('我投' + a + '号。正式更正为投' + b + '号。', b);
    check('我投' + a + '号。我撤回这张票。', null);
    check('我投' + a + '号。这句话是明天的预案。', null);
    check('我投' + a + '号。条件是2号不交代，我才会投他。', null);
    for (const prefix of ['他这样说：', '我要是改主意，', '3号帮我写的是：']) {
      check(prefix + '我投' + a + '号。', null);
    }
  });

  test(name + '本人和转述同一目标时，预测依据按发言日核对；口述已投不作模型新方向', () => {
    const text = '3号说他投' + a + '号。第二天我投' + a + '号。';
    const model = input => {
      assert.deepEqual(Object.keys(input).sort(), ['lastWord', 'seat', 'text']);
      const at = input.text.lastIndexOf(String(a));
      const vote = { kind: 'vote', target: a, anchor: [at, at + String(a).length], score: .98,
        source: 'sequence', checkSpeaker: true };
      if (input.text !== text) return [vote];
      const from = text.indexOf(String(a));
      return [vote, { kind: 'reported', target: a, anchor: [from, from + String(a).length], score: .97,
        source: 'sequence', owner: 3 }];
    };
    const now = readTable(state([say(text)]), model);
    assert.deepEqual(now.tentative, { [seat]: a });
    assert.deepEqual(now.confirmed.announced, { [seat]: a });
    for (const past of ['我投了', '我已投', '我投给了']) {
      const table = readTable(state([say(past + a + '号。')]), model);
      assert.deepEqual([table.tentative, table.confirmed.announced, table.ballots], [{}, {}, []]);
    }
  });

  test(name + '候选锚点不能跨日、跨票种补成定票，规则来源模式同口径', () => {
    const classify = ({ text }) => [...text.matchAll(/(\d+)号/gu)].map(m => ({
      kind: 'vote', score: 1, target: +m[1], anchor: [m.index, m.index + m[1].length],
    }));
    for (const intro of ['警长复投', '明日', '第一天', '复投时']) {
      const x = state([say('今天首投我投' + a + '号。' + intro + '，我投' + b + '号。')]);
      const t = readTable(x, classify);
      assert.deepEqual(t.tentative, { [seat]: a }, intro);
      assert.deepEqual(t.confirmed.announced, { [seat]: a }, intro);
      if (size === 12) {
        const rules = readTable(x, Object.assign(() => [], { boardSize: size, voteSource: 'rules' }));
        assert.deepEqual(rules.announced, t.confirmed.announced);
      }
    }
  });
}
