import { isDeepStrictEqual } from 'node:util';
import { check } from './contract.mjs';
import { parseTask, restoredIdentity } from './task.mjs';

// 拒绝通知只允许重答紧邻的原窗口。正文中的示例、玩家引文和普通重投没有这个权限。
export function readCorrection(text) {
  const confirm = text.match(/^你的确认格式不正确（[^\n]+）。只输出一个 JSON：\n(\{[^\n]+\})\n不要输出[^\n]+$/);
  if (confirm) return { type: 'confirmation', action: JSON.parse(confirm[1]) };
  if (/^上次输出未通过校验：[^\n]+只输出一个合法 JSON[^\n]*字段见上一条任务。$/.test(text)) {
    return { type: 'reference' };
  }
  if (!text.startsWith('【纠错重试】')) return null;
  const header = text.match(/^【纠错重试】[^\n]+没有被系统接受，原因：[^\n]+\n(?:[^#\n][^\n]*\n)*\n/);
  check(header, 'RETRY_HEADER');
  let current = text.slice(header[0].length).trim();
  const marker = '## 【本局规则/策略/身份（恢复）】\n';
  let restored;
  if (current.startsWith(marker)) current = current.slice(marker.length).trim();
  if (current.startsWith('# 狼人杀 8P · 本局规则')) {
    const split = current.indexOf('\n# 狼人杀 8P · 第');
    check(split > 0, 'RETRY_HEADER');
    const body = current.slice(0, split).trim();
    const divider = '\n## 【当前回合】';
    restored = restoredIdentity((body.endsWith(divider) ? body.slice(0, -divider.length) : body).trim());
    current = current.slice(split + 1).trim();
  }
  check(current.startsWith('# 狼人杀 8P · 第'), 'RETRY_TASK');
  return { type: 'turn', current, restored };
}

export function retryTask(correction, last, brief, previousFingerprint, previousView) {
  check(last && brief && (!last.supersedes || correction.type === 'reference'), 'RETRY_WINDOW');
  if (correction.type === 'confirmation') {
    check(last.type === 'brief' && isDeepStrictEqual(correction.action, last.action), 'RETRY_CONFIRM');
    return { type: 'brief', brief, action: last.action };
  }
  check(last.type === 'turn', 'RETRY_WINDOW');
  if (correction.type === 'reference') {
    check(['turn', 'reference'].includes(last.correction) && last.fingerprint === previousFingerprint, 'RETRY_CONTEXT');
    return { type: 'turn', view: last.view, deadlineMs: last.deadlineMs };
  }
  check(!correction.restored || isDeepStrictEqual(correction.restored, brief), 'RETRY_IDENTITY');
  const task = parseTask(correction.current, brief, previousView);
  check(task.type === 'turn' && isDeepStrictEqual(task.view, last.view), 'RETRY_CHANGED');
  if (last.deadlineMs != null) task.deadlineMs = Math.min(task.deadlineMs ?? Infinity, last.deadlineMs);
  return task;
}
