// DSH 会在用户消息后追加运行环境和技能目录。只按宿主标记忽略它们。
export function lastUserText(messages) {
  const last = messages?.findLast(m => !['runtime-context', 'skill-catalog'].includes(m?.source?.kind));
  const block = last?.content?.[0];
  if (last?.source?.kind === 'user' && last.role === 'user' && last.content?.length === 1 &&
    block?.type === 'text' && typeof block.text === 'string') return block.text;
}

// 只有明确引用上一条任务的纠错才使用此关联。遇到非用户输入时不能向前猜测更早的任务。
export function previousUserText(messages) {
  const significant = messages.filter(m => !['runtime-context', 'skill-catalog'].includes(m?.source?.kind));
  if (significant.at(-2)?.role !== 'assistant') return;
  return lastUserText(significant.slice(-3, -2));
}
