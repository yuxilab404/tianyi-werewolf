import { createHash } from 'node:crypto';
import { standardEight, standardTwelve } from '../../core/board.mjs';

// 只取加载完成的模型版本。算法随发行切换，不同路径上的同一套权重应得到同一结果。
export function loadoutDigest(player) {
  const rows = [standardEight, standardTwelve].map(counts => {
    const v = player.forBoard(counts).versions;
    return [v.semanticVersion, v.semanticScope, v.tableVersion, v.evidenceVersion, v.claimVersion,
      v.coordinationVersion, v.pairVersion];
  });
  return createHash('sha256').update(JSON.stringify(rows)).digest('hex');
}

export function checkLoadout(player, expected) {
  if (expected === undefined) return player;
  const actual = loadoutDigest(player);
  if (expected !== actual) throw new Error('LOADOUT_MISMATCH');
  process.stderr.write('tianyi:loadout ' + actual + '\n');
  return player;
}
