import { test } from 'node:test';
import assert from 'node:assert/strict';
import { standardEight } from '../core/board.mjs';
import { combine } from '../core/ensemble.mjs';
import { readTable } from '../core/evidence.mjs';
import { forecastVotes } from '../core/forecast.mjs';
import { interpretEstimates, observations } from '../core/understanding.mjs';
import { scoreSpeech } from '../evaluation/speech.mjs';

const limits = { sequenceVote: .95, relationVote: .8, relationReport: .8 };
const hit = (kind, start, target = 5, width = 1) =>
  ({ kind, score: .96, target, anchor: [start, start + width] });
const make = (text, lastWord = false) => ({ type: 'speech', day: 1, round: 1, seat: 1, text, lastWord });
const classifier = (hits, version = 'seat-ensemble-v2') =>
  speech => combine(hits, [], speech, limits, version);
const both = text => [{ ...hit('reported', text.indexOf('5')), owners: [[2, 5]] },
  hit('vote', text.lastIndexOf('5'))];

test('两个位置分别支持转述和本人票向，保留归属和依据，预测仍只是倾向', () => {
  const row = make('2号说他投5号。我投5号。');
  const view = { events: [row], day: 1, round: 1, selfSeat: 6, counts: standardEight, alive: [1, 2, 5, 6] };
  const old = classifier(both(row.text), 'seat-ensemble-v1');
  assert.deepEqual(readTable(view, old).tentative, {});
  for (const hits of [both(row.text), both(row.text).reverse()]) {
    const classify = classifier(hits);
    const table = readTable(view, classify);
    const report = table.statements.find(s => s.mode === 'reported');
    const intent = table.statements.find(s => s.tentative);
    assert.equal(report.actor, 2);
    assert.deepEqual(report.estimate.owners, [2]);
    assert.equal(intent.actor, 1);
    assert.equal(row.text.slice(...intent.estimate.speakerSpan), '我投5号');
    assert.deepEqual(table.announced, {});
    assert.deepEqual(table.tentative, { 1: 5 });
    assert.deepEqual(table.ballots, []);
    const ballot = forecastVotes(view, table, view.alive);
    assert.deepEqual(ballot.predictions, { 1: 5 });
    assert.equal(ballot.reasons[1].source, 'tentative');
    const actual = scoreSpeech([{ ...row, annotated: ['reported', 'vote'],
      labels: { reported: [5], vote: [5] }, owners: [[2, 5]] }], 8, classify);
    for (const k of ['owner', 'reported', 'vote']) assert.equal(actual.metrics[k].tp, 1);
  }
});

test('有第二处席号也须核对本人直接表态、引语、撤回和当前有效的改票', () => {
  for (const text of [
    '2号说他投5号。3号说我投5号。', '2号说他投5号。引用：“我投5号。”',
    '2号说他投5号。我不投5号。', '2号说他投5号。如果他不解释，我投5号。',
    '2号说他投5号。我投5号？', '2号说他投5号。我投了5号。', '2号说他投5号。我倾向投5号。',
    '2号说他投5号。我投5号。我撤票。', '2号说他投5号。我投5号。我改投6号。',
    '2号说我投5号。我投5号。', '2号说他投5号。5号看起来可疑。', '2号说他投5号。我投15号。',
  ]) {
    const result = interpretEstimates([make(text)], classifier(both(text)), 8);
    assert.ok(!result.statements.some(s => s.tentative), text);
  }
});

test('同一原文区间、错位、条件、否认、撤回、多目标、低支持和遗言继续排除', () => {
  const row = make('2号说他投5号。我投5号。');
  const [r, v] = both(row.text);
  const other = hit('vote', 0, 2);
  for (const hits of [
    [v, { ...r, anchor: v.anchor }], [r, v, { ...r, anchor: v.anchor }],
    [v, { ...r, anchor: [0, 1] }], [v, { ...r, anchor: [0, row.text.length] }],
    [v, r, other], [v, r, { ...other, kind: 'lean' }], [r, { ...v, score: .1 }],
    [r, { ...v, kind: 'lean' }], ...['conditional', 'denied', 'withdraw'].map(kind => [v, r, { ...v, kind }]),
  ]) {
    const actual = interpretEstimates([row], classifier(hits), 8);
    assert.ok(!actual.statements.some(s => s.tentative));
  }
  assert.equal(interpretEstimates([{ ...row, lastWord: true }], classifier([r, v]), 8).statements.length, 0);
});

test('多位席号必须完整，原文位置按 UTF-16 记录，关系模型可带号字', () => {
  const row = make('🐾10号说投１２号。\n【行动计划】我投十二号。');
  const i = row.text.indexOf('十二'), j = row.text.indexOf('１２');
  const v = hit('vote', i, 12, 2), r = { ...hit('reported', j, 12, 3), owners: [[10, 12]] };
  const predict = (vote, report) => combine([vote], [report], row, limits, 'seat-ensemble-v2');
  const parsed = interpretEstimates([row], () => predict(v, r), 12);
  const intent = parsed.statements.find(s => s.tentative);
  assert.equal(row.text.slice(...intent.estimate.speakerSpan), '我投十二号');
  assert.equal(parsed.statements.find(s => s.mode === 'reported').actor, 10);
  for (const hits of [predict(hit('vote', i, 12), r), predict(v, hit('reported', j, 12))]) {
    assert.ok(observations(hits, row, 12).find(m => m.kind === 'vote').conflict);
  }
});

test('引导语没有结束，或本人随后限定和改票，不能只凭局部明示恢复旧候选', () => {
  for (const text of [
    '2号说他投5号。3号原话：我投5号。', '2号说他投5号。3号原话：\n【行动计划】我投5号。',
    '2号说他投5号。如果他不解释，\n我投5号。', '2号说他投5号。如果他不解释\r\n我投5号。',
    '2号说他投5号。我投5号。只有他不解释，我才投5号。', '2号说他投5号。我投5号。我改投6号了。',
    '2号说他投5号。我投5号。我可能改投6号。', '2号说他投5号。我投5号。我弃票。',
  ]) {
    const row = make(text);
    const first = text.indexOf('5');
    const sequence = [hit('reported', first), hit('vote', text.indexOf('5', first + 1))];
    const parsed = interpretEstimates([row], classifier(sequence), 8);
    assert.ok(!parsed.statements.some(s => s.tentative), text);
  }
});

test('本人倾向只在当轮有效，投后记录真实票型，不能把模型估计写进承诺', () => {
  const row = make('2号说他投5号。我投5号。');
  const actual = { type: 'vote', day: 1, round: 1, seat: 1, target: 2 };
  const alive = [1, 2, 5, 6];
  const first = { day: 1, round: 1, selfSeat: 6, counts: standardEight, alive, events: [row],
    options: [{ actionType: 'DAY_VOTE', targets: alive }] };
  const classify = classifier(both(row.text));
  const before = readTable(first, classify);
  const mixed = [row, row, { ...row, private: true }, { ...row, afterVote: true }, actual,
    { ...row, day: 2 }, { ...row, round: 2 }];
  assert.deepEqual(readTable({ ...first, events: mixed }, classify), before);
  assert.deepEqual(before.tentative, { 1: 5 });
  const second = { ...first, round: 2, pk: true, events: [row, actual] };
  const after = readTable(second, classify);
  assert.deepEqual(after.tentative, {});
  assert.equal(after.ballots[0].target, 2);
  assert.equal(after.ballots[0].promised, null);
  const revote = forecastVotes(second, after, [2, 5]);
  assert.deepEqual(revote.predictions, { 1: 2 });
  assert.equal(revote.reasons[1].source, 'previous-ballot');
  const tomorrow = { ...first, day: 2, events: [row, actual] };
  assert.deepEqual(forecastVotes(tomorrow, readTable(tomorrow, classify), alive).predictions, {});
});
