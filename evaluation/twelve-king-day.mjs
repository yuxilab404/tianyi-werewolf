import { baselineDecide } from '../core/engine.mjs';
import { wrapKing } from '../core/twelve-king-election.mjs';

// 历史对照把单项试验名写入 strategyVersion。运行牌手保留整局冻结版本。
export function trialKing(mode) {
  const policy = wrapKing(baselineDecide, mode);
  return input => {
    const result = policy(input);
    const { audit } = result;
    const strategyVersion = audit.election?.version ?? audit.option?.version;
    return strategyVersion ? { ...result, audit: { ...audit, strategyVersion } } : result;
  };
}

export function createDayKing({ enabled = false } = {}) {
  if (typeof enabled !== 'boolean') throw new Error('普通白天自爆实验开关需为布尔值');
  return enabled ? trialKing('day') : baselineDecide;
}
