// DSH 会在用户消息后追加运行环境和技能目录。只按宿主标记忽略它们。
export function lastUserText(messages) {
  const last = messages?.findLast(m => !['runtime-context', 'skill-catalog'].includes(m?.source?.kind));
  const block = last?.content?.[0];
  if (last?.source?.kind === 'user' && last.role === 'user' && last.content?.length === 1 &&
    block?.type === 'text' && typeof block.text === 'string') return block.text;
}
