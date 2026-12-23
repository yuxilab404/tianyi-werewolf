// Only exact synthetic messages are supported. Never treat a game prompt as a probe.
const replies = new Map([
  ['TY_TEST/SPEECH', { actionType: 'SPEECH', actionData: {}, speech: '天弈本地回环测试。' }],
  ['TY_TEST/VOTE', { actionType: 'VOTE', actionData: { target: 2 } }],
  ['TY_TEST/SKILL', { actionType: 'SKILL', actionData: { target: 3 } }],
]);

export function probeReply(messages) {
  const last = messages?.findLast(m => m?.source?.kind !== 'runtime-context');
  const block = last?.content?.[0];
  if (last?.source?.kind !== 'user' || last?.role !== 'user' || last.content?.length !== 1 || block?.type !== 'text') return 'UNSUPPORTED';
  const reply = replies.get(block.text);
  return reply ? JSON.stringify(reply) : 'UNSUPPORTED';
}
