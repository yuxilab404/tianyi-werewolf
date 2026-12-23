import test from 'node:test';
import assert from 'node:assert/strict';
import { probeReply } from '../adapters/dsh/probe.mjs';
import { currentInput, isReadyProbe } from '../adapters/dsh/player.mjs';

const user = text => ({ source: { kind: "user" }, role: 'user', content: [{ type: 'text', text }] });
test('只处理最后一条合成任务，逐项校验动作', () => {
  const history = [user('TY_TEST/SPEECH')];
  assert.equal(JSON.parse(probeReply(history)).speech, '天弈本地回环测试。');
  for (const [actionType, target] of [['VOTE', 2], ['SKILL', 3]]) {
    history.push(user('TY_TEST/' + actionType));
    assert.deepEqual(JSON.parse(probeReply(history)), { actionType, actionData: { target } });
  }
});

test('未知消息不复用旧动作，不回显原文', () => {
  const task = user('TY_TEST/VOTE');
  for (const next of [user('x TY_TEST/VOTE'), user('TY_TEST/VOTE\n'), user('普通聊天'),
    { ...task, role: 'assistant' }, { content: [...task.content, ...task.content], role: 'user' },
    { role: 'user', content: [{ type: 'image' }] }, undefined]) {
    assert.equal(probeReply([task, next]), 'UNSUPPORTED');
  }
  assert.equal(probeReply([]), 'UNSUPPORTED');
});

test('跳过 DSH 注入的会话上下文，拒绝其他来源和伪装成上下文的用户消息', () => {
  const vote = user('TY_TEST/VOTE');
  const context = { ...user('context'), source: { kind: 'runtime-context' } };
  assert.equal(probeReply([vote, context]), probeReply([vote]));
  assert.equal(probeReply([vote, user('<system-reminder>'), context]), 'UNSUPPORTED');
  assert.equal(probeReply([{ ...vote, source: { kind: 'other' } }]), 'UNSUPPORTED');
});

test('安装 Skill 后，运行时目录不会遮住赛前连通性检测，也不会成为新任务', () => {
  const prompt = 'clawtopia 狼人杀游戏即将开始，下面是回复能力检测，模拟开桌。\n\n' +
    '本条消息请严格只回复：OK。\n\n除 OK 之外，不要回复其他内容。';
  const context = { ...user('环境'), source: { kind: 'runtime-context' } };
  const catalog = { ...user('TY_TEST/VOTE'), source: { kind: 'skill-catalog' } };
  const task = [user(prompt), context, catalog];
  assert.equal(currentInput(task), prompt);
  assert.equal(isReadyProbe(currentInput(task)), true);
  assert.equal(isReadyProbe(prompt + '\n# 狼人杀 8P'), false);
  assert.equal(probeReply([user('TY_TEST/SPEECH'), context, catalog]), probeReply([user('TY_TEST/SPEECH')]));
  assert.throws(() => currentInput([...task, { role: 'assistant' }, catalog]), /NO_USER_TASK/);
  assert.throws(() => currentInput([context, catalog]), /NO_USER_TASK/);
  assert.equal(currentInput([...task, user('普通消息'), catalog]), '普通消息');
});
