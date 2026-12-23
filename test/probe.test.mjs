import test from 'node:test';
import assert from 'node:assert/strict';
import { probeReply } from '../adapters/dsh/probe.mjs';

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
