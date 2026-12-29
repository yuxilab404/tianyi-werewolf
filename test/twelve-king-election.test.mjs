import assert from 'node:assert/strict';
import test from 'node:test';
import { validateAction } from '../adapters/dsh/contract.mjs';
import { parseTask } from '../adapters/dsh/task.mjs';
import { twelveSeats } from '../core/board.mjs';
import { baselineDecide as decide, decide as runtime, createDecider, twelveVersions } from '../core/engine.mjs';
import { wrapKing } from '../core/twelve-king-election.mjs';
import { deliver } from '../core/speech.mjs';
import { createElectionKing } from '../evaluation/twelve-king-election.mjs';
import { opening, turn } from './twelve-task-fixtures.mjs';

const king = { selfSeat: 12, role: 'WHITE_WOLF_KING', teammates: [1, 4, 7] };
const brief = parseTask(opening(king)).brief;
const seats = xs => xs.map(x => x + '号').join('、');
const skill = 'WOLF_KING_EXPLODE', hold = 'WOLF_KING_PASS', talk = 'SHERIFF_SPEAK';
const report = '我是预言家。第1夜我验了2号，是好人。我想争警徽。';
const blank = '我还想再听一轮。';
const main = createElectionKing({ mode: 'main' });
const probe = createElectionKing({ mode: 'probe' });

function windowOf({ runners = [10, 11], rows = [[10, report], [11, blank]], merged = false, pk = false,
  withdraw = [], legal = twelveSeats.slice(0, -1) } = {}) {
  const lines = ['### 公开事件时间线', '- 第1天警长竞选报名：上警' + seats(runners)];
  for (const seat of withdraw) lines.push('- 第1天警长竞选退水：' + seat + '号退水');
  if (pk) {
    const active = runners.filter(s => !withdraw.includes(s));
    for (const [n, x] of twelveSeats.filter(s => !runners.includes(s)).entries()) {
      lines.push('- 第1天警长竞选 ' + x + '号投票给' + active[n % active.length] + '号');
    }
  }
  if (rows.length) lines.push('### 第1天警上公开发言原文',
    ...rows.map(([s, t]) => '- 第1天警上 ' + s + '号公开发言原文：“' + t + '”'));
  const stage = merged ? pk ? '第1天警长竞选平票PK发言' : '第1天警上发言' : '第1天白狼王自爆判断窗口';
  const board = [!merged && '- 此刻处于警上' + (pk ? 'PK' : '') + '发言阶段，可以发动自爆。',
    pk && '- PK 台候选：' + seats(runners) + '。'].filter(Boolean).join('\n');
  const menu = { [merged ? talk : hold]: [] };
  if (legal.length) menu[skill] = legal;
  return parseTask(turn(king, stage, menu, { history: lines.join('\n'), board }), brief).view;
}

function checked(v, policy = main) {
  const old = structuredClone(v);
  const result = policy(v);
  assert.deepEqual(v, old);
  const { action, audit } = result;
  validateAction(v, action);
  assert.equal(audit.selected.actionType, action.actionType);
  assert.deepEqual(audit.selected.actionData, action.actionData);
  assert.equal(audit.alternatives[0].actionType, action.actionType);
  assert.equal(audit.alternatives[0].target, audit.selected.target);
  assert.equal(audit.plan.actionType, action.actionType);
  assert.deepEqual(deliver(audit.plan, v.limits.speech), { text: action.speech, delivery: audit.delivery.speech });
  if (!audit.election) assert.deepEqual(result, decide(v));
  if (action.actionType === skill) {
    assert.equal(audit.plan.audience, 'skill');
    assert.equal(audit.election.target, action.actionData.targetSeat);
    assert.equal(audit.selected.target, action.actionData.targetSeat);
    assert.deepEqual(Object.keys(action.actionData), ['targetSeat']);
    assert.doesNotMatch(action.speech, /屠边|队友|私聊|刀口|真预|已死|查杀/);
  }
  return result;
}
const action = (...args) => checked(...args).action.actionType;

test('默认复用基线。金水、首夜查杀自己、首夜查杀同伴分开判断', () => {
  assert.equal(createElectionKing(), decide);
  assert.throws(() => createElectionKing({ mode: 'unexpected' }));
  assert.throws(() => createElectionKing({ mode: 'probe', day: true }));
  assert.throws(() => createElectionKing({ day: 1 }));
  const normal = windowOf({ runners: [10, 12], rows: [[10, report]], merged: true, legal: [] });
  assert.deepEqual(checked(normal), decide(normal));
  const v = windowOf(), chosen = checked(v);
  assert.equal(chosen.action.actionData.targetSeat, 10);
  const original = decide(v);
  assert.deepEqual(new Set(chosen.audit.alternatives), new Set(original.audit.alternatives));
  assert.deepEqual(chosen.audit.evidence, original.audit.evidence);
  assert.deepEqual(createElectionKing({ mode: 'main', day: true })(v), chosen);
  const red = x => windowOf({ rows: [[10, '我是预言家，首夜验了' + x + '号，是查杀。'], [11, blank]] });
  assert.equal(action(red(12)), skill);
  assert.equal(action(red(7)), hold);
  assert.equal(action(red(7), probe), skill);
  assert.equal(action(red(9), probe), hold);
  assert.equal(action(windowOf({ runners: [1, 10], rows: [[1, report], [10, blank]] }), probe), hold);
});

test('末窗前先听。队外对跳、目标退水和菜单缺失均回退，保留环形顺序', () => {
  for (const rows of [[], [[10, report]], [[10, report], [11, '我是预言家。']], [[10, report], [11, report]]]) {
    assert.equal(action(windowOf({ rows })), hold);
  }
  assert.equal(action(windowOf({ withdraw: [10] })), hold);
  assert.equal(action(windowOf({ withdraw: [11] })), skill);
  assert.equal(action(windowOf({ legal: [1, 3, 9] })), hold);
  const wrapped = windowOf({ runners: [2, 11], rows: [[11, blank], [2, '我是预言家。第1夜我验了5号，是好人。']] });
  assert.equal(checked(wrapped).action.actionData.targetSeat, 2);
  assert.equal(action(windowOf({ runners: [10, 12], rows: [[10, report], [12, blank]] })), hold);
  const v = windowOf();
  for (const d of [{ windowKey: 'sheriff-1' }, { windowKey: 'day-2' }, { round: 2 }, { sheriffPk: true },
    { sheriffSeat: 4 }, { sheriffEntrants: [10, 10, 11] }, { sheriffCandidates: [11] },
    { privateInfo: { ...v.privateInfo, teammates: [1, 7] } }]) {
    assert.equal(main({ ...v, ...d }).action.actionType, hold);
  }
});

test('警上与 PK 合并窗口只能交一个动作。PK 重报不重复计数，改口与撤回阻止自爆', () => {
  for (const pk of [false, true]) {
    const merged = text => windowOf({ pk, runners: [10, 12], merged: true,
      rows: pk ? [[12, blank], [10, blank], [10, text]] : [[10, text]] });
    const win = checked(merged(report));
    assert.equal(win.action.actionType, skill);
    assert.equal(win.audit.election.round, pk ? 2 : 1);
    assert.equal(win.audit.election.merged, true);
    const wait = checked(merged(blank));
    assert.equal(wait.action.actionType, talk);
    assert.deepEqual(wait.action.actionData, pk ? {} : { withdraw: true });
    assert.doesNotMatch(wait.action.speech, /自爆|吞徽|队友|私聊/);
  }
  const runoff = text => windowOf({ pk: true, rows: [[10, report], [11, blank], [11, blank], [10, text]] });
  for (const text of [blank, report]) assert.equal(action(runoff(text)), skill);
  assert.equal(action(runoff('我撤回预言家身份。')), hold);
  assert.equal(action(runoff('第1夜我验了5号，是金水。')), hold);
});

test('条件、转述、自验、异夜、身份冲突、同夜矛盾与撤回不触发', () => {
  const rejected = ['这是一个例子。第1夜我验了2号，是好人。', '我的身份是猎人。第1夜我验了2号，是好人。',
    '我只是复述。第1夜我验了2号，是好人。', '假如' + report, '9号说：“' + report + '”',
    '我是预言家。第1夜我验了10号，是金水。', '我是预言家。第1夜我验了4号，是好人。',
    '我是预言家。第2夜我验了2号，是好人。', '我是猎人。第1夜我验了2号，是好人。',
    report + '我撤回预言家身份。', report + '我不是预言家。', report + '我撤回身份声明。',
    report + '第1夜我验了5号，是好人。', report + '首夜验了2号，是狼人。',
    '我是预言家。如果我验了2号，是金水，我会公开。', '我是预言家。3号说他昨晚验了2号，是好人。'];
  for (const text of rejected) assert.equal(action(windowOf({ rows: [[10, text], [11, blank]] }), probe), hold, text);
});

test('同一可见前缀下不使用死讯、暗身份、后续票型、私下发言或未来动作。既有尝试不重复', () => {
  const v = windowOf();
  const future = { type: 'speech', day: 1, round: 1, sheriff: true, seat: 11, text: report };
  const later = [{ ...future, round: 2 }, { ...future, day: 2 }, { ...future, sheriff: false },
    { ...future, private: true }, { ...future, visibility: 'private' }, { ...future, afterVote: true },
    { ...future, channel: 'pack' }, { type: 'death', day: 1, cause: 'night', seat: 10 },
    { type: 'reveal', day: 1, seat: 10, role: 'HUNTER' }, { type: 'sheriffResult', day: 1, seat: 10 },
    { type: 'sheriffVote', day: 1, seat: 2, target: 11, round: 1 }];
  const copy = { ...v, events: [...v.events, ...later], roles: { 10: 'HUNTER' }, hidden: [10, 12],
    winner: 'WOLF', privateInfo: { ...v.privateInfo, victim: 10, hidden: [10, 12] } };
  const original = checked(v);
  assert.deepEqual(checked(copy), original);
  const past = [{ day: 1, round: 1, action: original.action }];
  assert.equal(action({ ...v, prior: past }), hold);
  assert.equal(action({ ...v, prior: [{ day: 2, round: 1, action: original.action }] }), skill);
});

test('首轮、末次、合并和独立窗口的短限保持完整变体，公开文本与技能理由分离', () => {
  for (const speech of [1, 2, 3, 4, 5, 8, 11, 12, 17, 25, 120, 210]) {
    for (const merged of [false, true]) for (const [text, expected] of [[report, skill], [blank, merged ? talk : hold]]) {
      const v = merged ? windowOf({ runners: [10, 12], rows: [[10, text]], merged }) :
        windowOf({ rows: [[10, text], [11, blank]] });
      const r = checked({ ...v, limits: { speech } });
      assert.equal(r.action.actionType, expected);
      assert.equal(r.audit.delivery.speech.limit, speech);
      if (expected === talk) assert.doesNotMatch(r.action.speech, /自爆|吞徽|队友/);
    }
    assert.equal(action({ ...windowOf({ rows: [] }), limits: { speech } }), hold);
  }
});

test('警上末窗不凭本人刚否认的报验发动自爆，独立与合并窗口一致', () => {
  const first = '我是预言家。第1夜我验了2号，是好人。';
  for (const merged of [false, true]) {
    const view = text => merged ? windowOf({ runners: [10, 12], merged, rows: [[10, text]] }) :
      windowOf({ rows: [[10, text], [11, blank]] });
    for (const policy of [main, probe]) {
      assert.equal(action(view(first), policy), skill);
      for (const end of ['刚才那句作废。', '2号我没验过。', '2号不是我的金水。']) {
        assert.equal(action(view(first + end), policy), merged ? talk : hold, end);
      }
    }
  }
});

test('同段撤销点名金水会阻止警上自爆，不误撤对其他人的金水或同目标的查杀', () => {
  const run = tail => action(windowOf({ rows: [[10, report + tail], [11, blank]] }), probe);
  assert.equal(run('我撤销对2号的金水。'), hold);
  for (const tail of ['我撤销对5号的金水。', '我撤销对2号的查杀。', '我撤销对2号的金水？',
    '我不撤销对2号的金水。', '如果我撤销对2号的金水。']) assert.equal(run(tail), skill, tail);
});

test('警上末窗本人否认发过金水，保留原估值，主案和放宽同伴查杀的对照均不抢爆', () => {
  const first = '我是预言家。第1夜我验了2号，是好人。';
  for (const merged of [false, true]) {
    const view = text => merged ? windowOf({ runners: [10, 12], merged, rows: [[10, text]] }) :
      windowOf({ rows: [[10, text], [11, blank]] });
    for (const policy of [main, probe]) {
      const revised = checked(view(first + '我没给2号发过金水。'), policy);
      assert.ok(revised.audit.evidence.signals.some(s => s.actor === 10 && s.target === 2 && s.kind === 'checkGood'));
      assert.equal(revised.action.actionType, merged ? talk : hold);
      for (const tail of ['我没给2号发过金水？', '我没给2号发过查杀。', '我没给5号发过金水。']) {
        assert.equal(action(view(first + tail), policy), skill, tail);
      }
    }
  }
});

test('警上末窗只按同一份有效本人声明和直接查验行动，自述和报验可分句或同句', () => {
  const tail = '第1夜我验了2号，是好人。';
  const prefix = '我拿的是预言家';
  const read = (text, other = blank) => checked(windowOf({ rows: [[10, text], [11, other]] }), probe);
  for (const lead of [prefix + '。', '我拿到的牌是预言家，', '本人是真预言家。', '我的底牌是预言家。',
    '【身份声明】我这张牌是预言家。【查验结果】']) {
    const { action, audit } = read(lead + tail);
    assert.equal(action.actionType, skill, lead);
    assert.equal(audit.election.claimed, true, lead);
    assert.deepEqual(audit.evidence.claims, { 10: 'SEER' });
    assert.equal(audit.evidence.statements.find(s => s.kind === 'claim')?.actor, 10);
  }
  for (const lead of ['我的底牌是预言家，才怪。', '我拿的是预言家的金水。', '假设' + prefix + '。',
    '9号说：“' + prefix + '。”', '我这里只是跟跳。', '我的角色是猎人。']) {
    assert.equal(read(lead + tail).action.actionType, hold, lead);
  }
  assert.equal(read(prefix + '。').action.actionType, hold);
  assert.equal(read(prefix + '。' + tail, '我这张牌是预言家。').action.actionType, hold);
  assert.equal(read(prefix + '。' + tail + '我撤回预言家身份。').action.actionType, hold);
  assert.equal(read('系统超时未发言。').action.actionType, hold);
});

test('要求跟读和开头的示例不能借连续预言家自报和金水触发警上爆人', () => {
  for (const lead of ['请跟我念。', '这是举例。', '我的发言稿：']) {
    for (const policy of [main, probe]) {
      const run = text => action(windowOf({ rows: [[10, text], [11, blank]] }), policy);
      assert.equal(run(lead + report), hold, lead);
      assert.equal(run(lead + '说回我本人，' + report), skill, lead);
    }
  }
});

test('运行默认在警选末窗允许同伴被查杀。回退保留旧选择，私有技能理由不得暴露同伴', () => {
  const accusation = '我是预言家。第1夜我验了7号，是查杀。';
  const v = windowOf({ rows: [[10, accusation], [11, blank]] });
  const before = decide(v);
  const current = checked(v, runtime);
  assert.equal(before.action.actionType, hold);
  assert.equal(current.action.actionType, skill);
  assert.equal(current.audit.election.allyAccused, true);
  assert.equal(current.audit.strategyVersion, twelveVersions.strategyVersion);
  assert.equal(current.audit.algorithmVersion, twelveVersions.algorithmVersion);
  assert.deepEqual(current.action, probe(v).action);
  assert.deepEqual(createDecider({ ...twelveVersions, research: false })(v).action, before.action);
  assert.equal(wrapKing(decide, 'off'), decide);
  assert.throws(() => wrapKing(decide, 'unexpected'));
  const hidden = { ...v, roles: { 10: 'HUNTER' }, winner: 'GOOD',
    events: [...v.events, { type: 'death', day: 1, seat: 10, cause: 'night' }] };
  assert.deepEqual(runtime(hidden), current);
  assert.equal(runtime(windowOf({ rows: [[10, accusation]] })).action.actionType, hold);
  assert.equal(runtime(windowOf({ withdraw: [10] })).action.actionType, hold);
});
