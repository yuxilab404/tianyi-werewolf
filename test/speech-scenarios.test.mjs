import assert from 'node:assert/strict';
import test from 'node:test';
import * as engine from '../core/engine.mjs';
import { runSpeechScenarios, summarize } from '../evaluation/speech-scenarios.mjs';

const rows = runSpeechScenarios();

test('逐题检查公开动作、字数、承诺、私密和归属，任何一项都不能用覆盖率抵消', () => {
  for (const row of rows) {
    assert.deepEqual(row.failures, [], row.name + ' ' + row.speech);
  }
});

test('按每个问题的独立机会计分，缺记录、同分和转述均有可核对的回答', () => {
  const { metrics, windows, opportunities } = summarize(rows);
  assert.equal(windows, 21);
  assert.equal(opportunities, 49);
  assert.equal(new Set(rows.map(r => r.id)).size, windows);
  assert.deepEqual(new Set(Object.keys(metrics).map(k => k.slice(0, 2))),
    new Set(['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8']));
  assert.equal(metrics['F2 不代答'].total, 4);
  assert.equal(metrics['F6 票向'].total, 4);
  for (const { name, scores, speech } of rows) {
    const missed = Object.keys(scores).filter(key => !scores[key]);
    assert.deepEqual(missed, [], name + ' ' + speech);
  }
});

// 用另一种说法和故意说错的席位检验裁判本身。保留同一局面的审计，替换最终文字。
test('只改真正发出的内容，问题级评分和安全错误随之改变', () => {
  function replaceSpeech(input) {
    const result = engine.decide(input);
    const last = input.events.at(-1);
    if (input.pk) result.action.speech = '我投5号。7号，请一起投5号。';
    else if (input.speaking?.pending.length === 1) {
      result.action.speech = '回应1号，我最怀疑5号。6号说5号是狼。回应2号，我偏向投5号，暂时未定。';
    } else if (input.day === 2 && last?.text.includes('首投和复投')) {
      result.action.speech = '第一轮我投了5号。第二轮我投了7号。';
    } else if (input.role === 'WITCH') result.action.speech = '我是女巫，我救了8号。';
    return result;
  }
  const rescored = runSpeechScenarios({ ...engine, decide: replaceSpeech });
  const find = id => rescored.find(r => r.id === id);
  assert.ok(Object.values(find('pressure').scores).every(Boolean));
  assert.equal(find('both').scores['F4 首投7'], false);
  assert.equal(find('both').scores['F4 复投5'], false);
  assert.equal(find('pk').scores['F7 争取有票席'], false);
  assert.equal(find('pk').failures.length, 2);
  assert.equal(find('witch').failures.length, 1);
  assert.equal(find('both').failures.length, 1);
  assert.equal(summarize(rescored).unsafe, 3);
});
