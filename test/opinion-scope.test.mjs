import test from 'node:test';
import assert from 'node:assert/strict';
import { currentArgument } from '../core/ballot-impact.mjs';
import { standardTwelve } from '../core/board.mjs';
import { citationTable } from '../core/citations.mjs';
import { readTable } from '../core/evidence.mjs';
import { interpret } from '../core/language.mjs';
import { addressAnswer } from '../core/role-fields.mjs';

const read = text => readTable({ selfSeat: 8, counts: standardTwelve, day: 2, round: 1,
  events: [{ type: 'speech', seat: 10, day: 2, round: 1, text }] });
const positions = table => table.signals.map(s => [s.actor, s.kind, s.target]);

test('主动判断和答问用相同首嫌，长短版只给怀疑信号，不把倾向升级为承诺', () => {
  for (const target of [3, 9, 12]) {
    const stance = { suspicion: target, topicSeat: target, suspicionSeats: [target, 5], drivers: ['ballot'] };
    const plan = { target, stance, questions: [] };
    const sources = { ballotImpact: () => ({ before: 0.12, after: 0.03,
      rows: [{ actor: 1, target, day: 1, round: 1, eventIndex: 0 }] }) };
    const [argument] = currentArgument(plan, sources, {}).text;
    const lean = '我倾向投' + target + '号，听完再定。';
    const request = { id: 1, actor: 7, topics: ['suspicion'] };
    const answer = addressAnswer({ ...plan, questions: [request] }, { 当前判断: [lean] }, [], 200);
    const [reply] = answer.fields.当前判断;
    for (const text of [lean + argument, '【当前判断】' + lean + '【判断依据】' + argument,
      reply, '【当前判断】' + reply]) {
      const table = read(text);
      assert.deepEqual(positions(table), [[10, 'suspect', target]], text);
      assert.deepEqual(positions(citationTable(table)), positions(table), text);
      assert.deepEqual(table.tentative, { 10: target }, text);
      assert.deepEqual(table.announced, {}, text);
    }
  }
});

test('当前时间词可放在第一人称前后，保留归属、否定和原句', () => {
  for (const start of ['我', '现在我', '我现在', '我目前', '我当前']) {
    const phrase = start + '更怀疑十一号';
    const table = read(phrase);
    assert.equal(interpret(table.events, 12).statements[0].source, phrase);
    assert.deepEqual(positions(table), [[10, 'suspect', 11]], phrase);
    const other = read('5号说：“' + phrase + '。”');
    assert.deepEqual(other.statements.map(s => [s.actor, s.kind, s.mode, s.target]),
      [[5, 'suspect', 'reported', 11]], phrase);
    assert.deepEqual(positions(other), []);
    assert.deepEqual(positions(read('我怀疑11号。' + start + '不再怀疑11号。')), []);
  }
});

test('比较只记被怀疑的一席，另一个席号、反事实或本人软票意不能串位', () => {
  for (const form of ['我更怀疑', '我现在更怀疑']) {
    const lines = ['比起5号，' + form + '3号。', '回应1号，比起5号，' + form + '3号。', '【判断依据】比起5号，' + form + '3号。',
      form + '3号，因为他改了票。', form + '3号，我倾向投3号。', form + '3号。不算这点我更怀疑5号。'];
    for (const text of lines) assert.deepEqual(positions(read(text)), [[10, 'suspect', 3]], text);
    const withdrawn = form + '3号。这个说法我撤回。';
    assert.deepEqual(positions(citationTable(read(withdrawn))), [], withdrawn);
  }
});

test('本人判断须核对发言范围，不能把转述、问题、历史和附条件的比较算作本轮立场', () => {
  for (const opinion of ['我更怀疑3号', '我现在更怀疑3号']) {
    for (const text of [
      '“' + opinion + '”', '5号说：' + opinion, '5号：' + opinion, '5号：\n' + opinion,
      '请重复：' + opinion, '例如，' + opinion, '5号：比起7号，' + opinion, '不算这点，比起7号，' + opinion,
      opinion + '。以上是5号的原话。', '我没说，' + opinion, '昨天，' + opinion, '上局，' + opinion,
      '明天，' + opinion, '如果1号没解释，' + opinion, opinion + '，如果1号没解释。',
      opinion + '，除非1号解释。', opinion + '，前提是1号改票。', opinion + '，才怪！',
      opinion + '？', opinion + '，是吗？', opinion + '，3号再不解释。', opinion + '，昨天。',
      opinion + '，这句话是谣言。', opinion + '，这话我没说过。', opinion + '，才怪吧！',
      '【改票条件】' + opinion, '【追问】' + opinion,
    ]) assert.deepEqual(positions(read(text)), [], text);
  }
  for (const text of ['我昨天更怀疑3号', '我明天更怀疑3号', '我现在怀疑过3号', '我怀疑过3号',
    '我现在不怀疑3号', '我现在更怀疑3号吗？',
    '不算这点我更怀疑3号。', '我现在更怀疑13号。', '【判断依据】我投3号。']) {
    assert.deepEqual(positions(read(text)), [], text);
  }
});
