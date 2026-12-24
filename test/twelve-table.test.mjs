import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { playTask } from '../adapters/dsh/player.mjs';
import { parseTask } from '../adapters/dsh/task.mjs';
import { replayPoints, scorePoints } from '../evaluation/scoring.mjs';
import { twelveTable } from '../evaluation/twelve-table.mjs';

const confirmation = { actionType: 'CONFIRM_GAME_BRIEF',
  actionData: { selfSeat: 12, ruleCode: 'WEREWOLF_12P_STANDARD' } };
const guard = targetSeat => targetSeat
  ? { actionType: 'GUARD_ACT', actionData: { targetSeat }, speech: '仅作夜间核对。' }
  : { actionType: 'GUARD_PASS', actionData: {}, speech: '这一晚我先空守。' };

test('十二人裁判串起持久化、重投去重、实际票型、赛后和逐步重算', t => {
  const directory = mkdtempSync(join(tmpdir(), 'ty-twelve-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const now = () => 100000;
  const match = twelveTable(now);
  const answers = [];
  let step = match.next();
  while (!step.done) {
    const { type, prompt, deadlineMs, kind } = step.value;
    assert.equal(type, 'task');
    if (deadlineMs !== null) assert.ok(prompt.includes('- deadlineEpochMs：' + deadlineMs));
    if (kind !== 'POSTGAME_REVIEW_SPEAK') assert.doesNotMatch(prompt, /上帝视角|胜方阵营|白狼王 \| 狼人阵营/);
    const args = { directory, text: prompt, sessionId: 'table-12', agentId: '90001', now };
    const reply = playTask(args);
    assert.equal(playTask({ ...args, text: prompt.replaceAll('\n', '\r\n') }), null);
    answers.push(reply);
    step = match.next(reply);
  }
  const { summary, result } = step.value;
  assert.deepEqual(answers[0], confirmation);
  assert.equal(summary.accepted, answers.length);
  assert.equal(summary.accepted, 17);
  assert.equal(summary.days, 4);
  assert.equal(summary.reviews, 2);
  assert.equal(summary.winner, 'GOOD');
  assert.equal(summary.seats, 12);
  assert.equal(summary.maxPlayers, 12);
  assert.equal(summary.role, 'GUARD');
  assert.deepEqual(summary.moves, answers.slice(1, -2).map(a => a.actionType));
  assert.equal(result.sheriff, 9);
  assert.equal(result.guards.length, 4);
  assert.equal(result.votes.filter(v => v.seat === 12).length, 4);
  assert.deepEqual(result.votes.filter(v => v.seat === 12).map(v => v.target),
    answers.filter(a => a.actionType.startsWith('DAY_VOTE')).map(a => a.actionData.targetSeat ?? null));
  const db = new DatabaseSync(join(directory, 'decisions.sqlite'), { readOnly: true });
  const records = db.prepare('SELECT kind, data FROM decisions ORDER BY id').all()
    .map(r => ({ kind: r.kind, ...JSON.parse(r.data) }));
  db.close();
  assert.equal(records.length, answers.length);
  assert.deepEqual(records.at(-1).audit.roles, result.roles);
  assert.deepEqual(records.at(-1).audit.votes, result.votes);
  const points = replayPoints(records);
  assert.equal(points.length, summary.moves.length);
  for (const point of points) assert.deepEqual(point.replay, point.original);
  const scores = scorePoints(points, result);
  assert.ok(scores.roles.verified > 0 && scores.votes.verified > 0);

  // 同一组真实引擎回复再通过 Linux 回环使用的命令行入口，验证任务数和计票一致。
  const cli = fileURLToPath(new URL('../scripts/table.mjs', import.meta.url));
  const output = spawnSync(process.execPath, [cli, '--twelve'], {
    input: answers.map(a => JSON.stringify(a)).join('\n') + '\n', encoding: 'utf8',
  });
  assert.equal(output.status, 0, output.stderr);
  const messages = output.stdout.trim().split('\n').map(row => JSON.parse(row));
  assert.equal(messages.length, answers.length + 1);
  assert.equal(messages[0].kind, 'CONFIRM_GAME_BRIEF');
  assert.deepEqual(messages.at(-1), { type: 'result', summary });
  const relay = JSON.parse(messages.at(-2).prompt.split('## 此前复盘发言\n~~~json\n')[1].split('\n')[0]);
  assert.equal(relay[1].actorSeat, answers.at(-2).actionData.nextSpeakerSeat);
  assert.equal(relay.at(-1).nextSpeakerSeat, 12);
  for (const [index, change] of [[-2, { mvpTargetSeat: 8 }], [-2, { nextSpeakerSeat: 12 }], [-1, { nextSpeakerSeat: 1 }]]) {
    const repeat = twelveTable(now);
    repeat.next();
    for (const answer of answers.slice(0, index)) repeat.next(answer);
    const original = answers.at(index);
    assert.throws(() => repeat.next({ ...original, actionData: { ...original.actionData, ...change } }), /赛后/);
  }
});

test('改为上警退水、首夜同守同救、次夜守中和放逐弃票，后续任务随提交变化', () => {
  const match = twelveTable();
  const opening = match.next().value;
  const { brief } = parseTask(opening.prompt);
  let previous;
  const submit = action => {
    const { kind, prompt } = match.next(action).value;
    previous = parseTask(prompt, brief, previous).view;
    return { kind, prompt, view: previous };
  };
  submit(confirmation);
  const signup = submit(guard(1));
  assert.equal(signup.view.alive.length, 12);
  const candidate = submit({ actionType: 'SHERIFF_JOIN', actionData: {} });
  assert.equal(candidate.kind, 'SHERIFF_SPEAK');
  const first = submit({ actionType: 'SHERIFF_SPEAK', actionData: { withdraw: true }, speech: '我退水。' });
  assert.ok(!first.view.alive.includes(1));
  assert.equal(first.view.sheriffSeat, 9);
  assert.equal(first.view.events.filter(e => e.type === 'sheriffVote').length, 9);
  assert.ok(first.view.events.some(e => e.type === 'sheriffWithdraw' && e.seat === 12));
  assert.doesNotMatch(first.prompt, /仅作夜间核对/);
  const ballot = submit({ actionType: 'DAY_SPEAK', actionData: {}, speech: '我想再听听。' });
  assert.match(ballot.prompt, /我想再听听/);
  const next = submit({ actionType: 'DAY_VOTE_ABSTAIN', actionData: {}, voteReason: '保留意见。' });
  assert.equal(next.kind, 'GUARD_ACT');
  assert.ok(next.view.events.some(e => e.type === 'vote' && e.seat === 12 && e.target === null));
  const second = submit(guard(2));
  assert.ok(second.view.alive.includes(2));
  assert.deepEqual(second.view.privateInfo.guards, [{ day: 1, seat: 1 }, { day: 2, seat: 2 }]);
});

test('裁判拒绝错误板型、非法窗口、越界目标、超长发言、过期和重复开局', () => {
  const start = () => {
    const match = twelveTable();
    match.next();
    return match;
  };
  assert.throws(() => start().next({ ...confirmation, actionData: { selfSeat: 12, ruleCode: 'WEREWOLF_8P_STANDARD' } }),
    /开局确认/);
  for (const invalid of [confirmation, guard(13), guard('1'), { ...guard(), extra: true },
    { ...guard(), speech: '字'.repeat(211) }, { ...guard(), actionData: { targetSeat: 1 } }]) {
    const match = start();
    match.next(confirmation);
    assert.throws(() => match.next(invalid), /裁判拒绝/);
  }
  let time = 10;
  const match = twelveTable(() => time);
  match.next();
  time = match.next(confirmation).value.deadlineMs;
  assert.throws(() => match.next(guard()), /过期/);
});

test('警下弃票保留空目标，守卫上一夜的存活目标从次夜枚举移除', () => {
  const match = twelveTable();
  match.next();
  match.next(confirmation);
  match.next(guard(9));
  match.next({ actionType: 'SHERIFF_DECLINE', actionData: {} });
  const day = match.next({ actionType: 'SHERIFF_VOTE', actionData: {}, voteReason: '暂不选择。' });
  assert.match(day.value.prompt, /警长竞选 12号弃票/);
  match.next({ actionType: 'DAY_SPEAK', actionData: {}, speech: '请核对今天的票。' });
  const next = match.next({ actionType: 'DAY_VOTE', actionData: { targetSeat: 12 }, voteReason: '合成自票。' });
  assert.match(next.value.prompt, /12号->12号/);
  assert.throws(() => match.next(guard(9)), /裁判拒绝动作参数/);
});
