import { createDayKing, trialKing } from './twelve-king-day.mjs';

// 保留原试验分组。运行默认组合另由核心决策器选择。
export function createElectionKing({ mode = 'off', day = false } = {}) {
  if (!['off', 'main', 'probe'].includes(mode) || day && mode === 'probe') throw new Error('未知的警选自爆策略组合');
  if (typeof day !== 'boolean') throw new Error('普通白天自爆实验开关需为布尔值');
  if (mode === 'off') return createDayKing({ enabled: day });
  return trialKing(day ? 'main-day' : mode);
}
