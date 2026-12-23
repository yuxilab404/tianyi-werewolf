import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreSpeech } from '../evaluation/speech.mjs';

const line = { seat: 10, text: '十一号说要投十二号。', annotated: ['vote', 'lean', 'reported', 'conditional'],
  labels: { reported: [12] }, owners: [[11, 12]] };

test('同一条目标只计一次，转述来源与说话人分开计分', () => {
  const rules = scoreSpeech([line], 12);
  assert.equal(rules.metrics.owner.tp, 1);
  assert.equal(rules.metrics.reported.tp, 1);
  assert.equal(rules.metrics.vote.fp, 0);
  assert.equal(rules.metrics.vote.precision, null);
  const m = scoreSpeech([{ ...line, labels: { ...line.labels, conditional: [12] } }], 12, input => {
    assert.deepEqual(input, { seat: 10, text: line.text, lastWord: false });
    return [{ kind: 'vote', target: 12 }, { kind: 'vote', target: 12 }, { kind: 'trust', target: 12 }];
  });
  assert.deepEqual(m.falseFirm, { reported: 1, conditional: 1, combined: 1, total: 1 });
  assert.equal(m.metrics.trust.fp, 0);
  assert.equal(m.metrics.owner.fn, 1);
  assert.equal(m.metrics.micro.fp, 1);
  assert.equal(m.metrics.micro.fn, 2);
});

test('旧标签的票意不作本人定票，遗言和缺标不补为负例', () => {
  const old = { seat: 2, text: '我倾向投4号。', labels: { vote: [4] } };
  const stats = scoreSpeech([old, { ...old, lastWord: true }], 8);
  assert.equal(stats.metrics.either.tp, 1);
  assert.equal(stats.metrics.vote.fn, 0);
  assert.equal(stats.metrics.lean.fp, 0);
  assert.equal(stats.metrics.micro.tp, 0);
  assert.throws(() => scoreSpeech([line], 8), /INVALID_SPEECH_EVALUATION/);
  assert.throws(() => scoreSpeech([old], 8, Object.assign(() => [], { boardSize: 12 })), /INVALID_SPEECH_EVALUATION/);
});
