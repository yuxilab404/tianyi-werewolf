import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { eightSeats } from '../../core/board.mjs';
import { createEnsemble } from '../../core/ensemble.mjs';
import { createClassifier } from '../../core/cnn.mjs';
import { createDecider, decide, versions } from '../../core/engine.mjs';

export const rules = Object.freeze({ versions, decide });

// 配置来自受信任的启动环境，任务正文没有选择模型的权限。
function readModel(file, expected, size) {
  let fd;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size <= 0 || stat.size > 16 * 1024 * 1024) throw new Error();
    const bytes = Buffer.alloc(stat.size);
    for (let offset = 0; offset < bytes.length;) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (!count) throw new Error();
      offset += count;
    }
    if (createHash('sha256').update(bytes).digest('hex') !== expected) throw new Error();
    const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (data?.boardSize !== size) throw new Error();
    const ensemble = data.format === 'seat-ensemble-v1';
    if (!ensemble && stat.size > 8 * 1024 * 1024) throw new Error();
    const classify = ensemble ? createEnsemble(data) : createClassifier(data);
    return { classify, semanticVersion: data.format + ':' + expected };
  } catch {
    // 路径、JSON 片段和权重不写入接入日志。
    throw new Error('INVALID_SEMANTIC_MODEL');
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function loadClassifier(env, size) {
  const { TIANYI_SEMANTIC_FILE: file, TIANYI_SEMANTIC_SHA256: sha } = env;
  if (file === undefined && sha === undefined) return null;
  if (typeof file !== 'string' || !isAbsolute(file) || typeof sha !== 'string' || !/^[0-9a-f]{64}$/.test(sha)) {
    throw new Error('SEMANTIC_CONFIG');
  }
  return readModel(file, sha, size);
}

export function loadPlayer(env) {
  const model = loadClassifier(env, eightSeats.length);
  if (!model) return rules;
  const { classify, semanticVersion } = model;
  const selected = Object.freeze({ ...versions, semanticVersion });
  return Object.freeze({ versions: selected, decide: createDecider({ ...selected, classify }) });
}
