import assert from 'node:assert/strict';
import test from 'node:test';
import { parseTask } from '../adapters/dsh/task.mjs';
import { seatsFor, standardEight, standardTwelve } from '../core/board.mjs';
import { decide, readWindow } from '../core/engine.mjs';
import { pairMatrix } from '../core/pair-weight.mjs';
import { ballotFeatures } from '../core/ballot-forecast.mjs';
import { projectDay } from '../core/public-ballot.mjs';
import { encodeTable, tableInput } from '../core/table-input.mjs';
import { speechInputs } from '../core/speech-evidence.mjs';
import { teamWindow } from '../training/team_rows.mjs';
import { opening as smallOpening, turn as smallTurn } from '../evaluation/tasks.mjs';
import { confirmedSpeaking } from '../core/speaking.mjs';
import { opening, turn } from './twelve-task-fixtures.mjs';

const actor = { selfSeat: 1, role: 'VILLAGER' };
const noBadge = '### 公开事件时间线\n- 第1天警长竞选报名：上警无人\n- 第1天警长竞选结果：本局无警长(ALL_DECLINED)';
const timeout = '(Agent 超时未发言)';
const quote = '我刚才看到“系统超时未发言”，我先过。';
const missed = { type: 'missedSpeech', outcome: 'timeout' };
const speech = text => ({ type: 'speech', text });

function vote(counts, other) {
  const alive = seatsFor(counts);
  return { ...actor, counts, alive, day: 1, phase: 'day', pk: false, round: 1, sheriffSeat: null,
    privateInfo: { teammates: [], checks: [] }, limits: { voteReason: 120 },
    options: [{ actionType: 'DAY_VOTE', targets: alive }],
    events: alive.map(seat => ({ day: 1, round: 1, seat, ...(seat === 2 ? other : speech('我是平民。')) })) };
}

test('十二人首投等价的超时记录须得到相同狼率和行动，缺席与过麦分开', () => {
  const brief = parseTask(opening(actor)).brief;
  const parse = text => {
    const { alive, events } = vote(standardTwelve, speech(text));
    const history = [noBadge, '### 第1天白天公开发言原文',
      ...events.map(e => `- 第1天 ${e.seat}号公开发言原文：“${e.text}”`)].join('\n');
    return parseTask(turn(actor, '第1天白天投票', { DAY_VOTE: alive }, { history }), brief).view;
  };
  for (const [text, outcome] of [[timeout, 'timeout'], [' Agent 异常未发言 ', 'error'],
    ['（Agent 连续未响应，已熔断）', 'circuit'], [' 系统超时未发言。 ', 'timeout']]) {
    const record = parse(text).events.find(e => e.seat === 2);
    assert.equal(record.type, 'missedSpeech');
    assert.equal(record.outcome, outcome);
  }
  const run = text => decide(parse(text));
  const base = run('系统超时未发言');
  assert.equal(base.audit.claimEvidence.some(c => c.seat === 2), false);
  for (const text of [timeout, ' 系统超时未发言。 ', '（Agent 连续未响应，已熔断）']) {
    const row = run(text);
    assert.deepEqual(row.audit.claimEvidence, base.audit.claimEvidence);
    assert.deepEqual(row.audit.wolfProbabilities, base.audit.wolfProbabilities);
    assert.deepEqual(row.action, base.action);
  }
  for (const text of ['过。', quote, '“' + timeout + '”', '系统超时未发言。\n我先过。', '（Agent 超时未发言）这几个字。']) {
    assert.equal(run(text).audit.claimEvidence.find(c => c.seat === 2).claimed, 'none');
  }
});

for (const counts of [standardEight, standardTwelve]) {
  const size = seatsFor(counts).length;
  test(size + ' 人旧记录占位保留顺位和原下标，语义分类、识狼与离线先验使用同一口径', () => {
    const baseline = vote(counts, missed);
    const tokens = text => [text.length];
    const prior = teamWindow(baseline, tokens);
    assert.ok(prior);
    const identity = decide(baseline).audit.claimEvidence;
    for (const text of ['系统超时未发言。', timeout, ' Agent 异常未发言 ', '（Agent 连续未响应，已熔断）']) {
      const source = vote(counts, speech(text));
      const seen = [];
      const { view, table } = readWindow(source, e => { seen.push(e.seat); return []; });
      assert.equal(seen.includes(2), false);
      assert.equal(source.events[1].text, text);
      assert.equal(view.events[1].type, 'missedSpeech');
      assert.equal(speechInputs(view, table.eventIndices).sources[0].eventIndex, 2);
      assert.deepEqual(tableInput(view, size), tableInput(baseline, size));
      assert.deepEqual(teamWindow(source, tokens), prior);
      assert.deepEqual(decide(source).audit.claimEvidence, identity);
      if (size === 8) assert.deepEqual(projectDay(source), projectDay(baseline));
    }
    const real = vote(counts, speech(quote));
    assert.equal(tableInput(real, size)[1].text, quote);
    assert.equal(teamWindow(real, tokens).lines.some(l => l.seat === 2), true);
  });

  test(size + ' 人空记录和仅含无可读字符的记录不提供发言证据，模型按记录不完整回退', () => {
    for (const text of ['', '  ', '\u200b', '\ufffd', ' \u200e\u200b\ufffd ']) {
      const input = vote(counts, speech(text));
      const { view, table } = readWindow(input, e => { assert.notEqual(e.seat, 2); return []; });
      assert.equal(tableInput(view, size), undefined);
      assert.equal(speechInputs(input, input.events.map((_, i) => i)), undefined);
      assert.deepEqual(table.eventIndices.slice(0, 2), [0, 2]);
      assert.equal(teamWindow(input, () => [1]), undefined);
      if (size === 12) assert.equal(decide(input).audit.claimEvidence.some(c => c.seat === 2), false);
    }
  });
}

test('八人连接器原文与十二人旧事件均保留已过顺位，明确缺席不会抹掉更早的发言', () => {
  for (const counts of [standardEight, standardTwelve]) {
    const source = vote(counts, speech(timeout));
    const say = { ...source, events: [source.events[1]], limits: { speech: 120 },
      options: [{ actionType: 'DAY_SPEAK', targets: [] }] };
    const spoken = [2], pending = source.alive.filter(s => s !== 2);
    const speaking = { day: 1, round: 1, channel: 'day', source: 'board', complete: true,
      order: [...spoken, ...pending], spoken, pending };
    let input = { ...say, speaking };
    if (counts === standardEight) {
      const list = seats => seats.map(s => s + '号').join('、');
      const board = '- 当天发言顺序：' + list(speaking.order) + '；当天已发言：2号；当天尚未发言：' + list(pending) + '。';
      const turnText = smallTurn(say).replace('## 二、当前局面', '## 二、当前局面\n' + board);
      input = parseTask(turnText, parseTask(smallOpening(say)).brief).view;
    }
    assert.deepEqual(readWindow(input).view.speaking, speaking);
    assert.equal(confirmedSpeaking({ ...say, speaking, events: [] }), undefined);
    const prior = { day: 1, round: 1, seat: 2, ...speech('过。') };
    const later = { ...source, day: 2, events: [prior, { ...source.events[1], day: 2 }] };
    if (counts === standardTwelve) {
      assert.equal(decide(later).audit.claimEvidence.find(c => c.seat === 2).claimed, 'none');
    }
  }
});

test('八人首投训练特征移除假正文，整桌训练把确认占位按 null 编码', () => {
  const { alive } = vote(standardEight, missed);
  const lines = [{ seat: 1, text: quote }, { seat: 3, text: '过。' }];
  const source = lines.toSpliced(1, 0, { seat: 2, text: timeout });
  const classify = ({ seat }) => { assert.notEqual(seat, 2); return []; };
  const pair = speeches => pairMatrix({ day: 1, alive, speeches }, classify);
  assert.deepEqual(pair(source), pair(lines));
  const encoder = Object.assign(({ seat }) => {
    assert.notEqual(seat, 2);
    return { targets: [0], logits: [new Float32Array(17)] };
  }, { boardSize: 8 });
  const ballot = speeches => ballotFeatures({ day: 1, alive, speeches }, encoder);
  assert.deepEqual(ballot(source), ballot(lines));
  assert.throws(() => encodeTable(source.with(1, { seat: 2, text: '\u200b' })), /INVALID_VOTE_TABLE/);
  assert.deepEqual(encodeTable(source), encodeTable(source.with(1, { seat: 2, text: null })));
});
