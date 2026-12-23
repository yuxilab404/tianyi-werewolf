import { createDecider } from './engine.mjs';
import { eightSeats } from './board.mjs';
import { observations } from './understanding.mjs';
import { projectDay } from './public-ballot.mjs';

// 外层决定这个窗口能否使用双狼权重。底层估计只拿到公开日视图和去重后的语义结果。
// 分类缓存仅在一次决策内生效，身份估计和原有的证据审计共用一次分类。
export function createPairDecider(versions, classify, estimate) {
  if (typeof estimate !== 'function' || typeof classify !== 'function' ||
      classify.boardSize !== eightSeats.length || !versions?.pairVersion || !versions.semanticVersion) {
    throw new Error('INVALID_PAIR_CONFIG');
  }
  const baseline = createDecider({ ...versions, classify });
  const { pairVersion } = versions;
  return view => {
    const { world, reasons } = projectDay(view);
    if (!world) {
      const result = baseline(view);
      result.audit.pair = { version: pairVersion, applied: false, reason: reasons.world };
      return result;
    }
    const cache = new Map();
    const read = speech => {
      const key = JSON.stringify([speech.seat, speech.text, !!speech.lastWord]);
      if (!cache.has(key)) cache.set(key, classify(speech));
      return cache.get(key);
    };
    const visible = speech => observations(read(speech), speech, eightSeats.length)
      .filter(m => !m.conflict && !m.withheld)
      .map(({ kind, target }) => ({ kind, target }));
    const { logits } = estimate(world, visible);
    const weigh = roles => ({ logWeight: logits[eightSeats.filter(seat => roles[seat] === 'WOLF').join(',')] });
    const result = createDecider({ ...versions, classify: read, weigh })(view);
    result.audit.pair = { version: pairVersion, applied: true, logits };
    return result;
  };
}
