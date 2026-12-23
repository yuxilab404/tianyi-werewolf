import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { eightSeats } from '../../core/board.mjs';
import { createPairWeight } from '../../core/pair-weight.mjs';
import { createPairDecider } from '../../core/pair-decision.mjs';
import { createEnsemble, formats } from '../../core/ensemble.mjs';
import { createClassifier } from '../../core/cnn.mjs';
import { createDecider, decide, versions } from '../../core/engine.mjs';

export const rules = Object.freeze({ versions, decide });

// 配置来自受信任的启动环境，任务正文没有选择模型的权限。
export function readVerified(file, expected, limit, decode, message) {
  let fd;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size <= 0 || stat.size > limit) throw new Error();
    const bytes = Buffer.alloc(stat.size);
    for (let offset = 0; offset < bytes.length;) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (!count) throw new Error();
      offset += count;
    }
    if (createHash('sha256').update(bytes).digest('hex') !== expected) throw new Error();
    const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    return decode(data, stat.size);
  } catch {
    // 路径、JSON 片段和权重不写入接入日志。
    throw new Error(message);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

// 同一段发言在后续回合还会用到。只按内容摘要保留最近的估计，不留原文，换局后自然淘汰。
export function remember(classify, limit = 128) {
  const recent = new Map();
  return Object.assign(speech => {
    const { seat, text, lastWord } = speech;
    const key = createHash('sha256').update(JSON.stringify([seat, text, !!lastWord])).digest('base64');
    const result = recent.get(key) ?? classify(speech);
    recent.delete(key);
    recent.set(key, result);
    if (recent.size > limit) recent.delete(recent.keys().next().value);
    return structuredClone(result);
  }, { boardSize: classify.boardSize });
}

export function loadClassifier(env, size) {
  const { TIANYI_SEMANTIC_FILE: file, TIANYI_SEMANTIC_SHA256: sha } = env;
  if (file === undefined && sha === undefined) return null;
  if (typeof file !== 'string' || !isAbsolute(file) || typeof sha !== 'string' || !/^[0-9a-f]{64}$/.test(sha)) {
    throw new Error('SEMANTIC_CONFIG');
  }
  return readVerified(file, sha, 16 * 1024 * 1024, (data, length) => {
    if (data?.boardSize !== size) throw new Error();
    const ensemble = formats.includes(data.format);
    if (!ensemble && length > 8 * 1024 * 1024) throw new Error();
    const classify = ensemble ? createEnsemble(data) : createClassifier(data);
    return { classify: remember(classify), semanticVersion: data.format + ':' + sha };
  }, 'INVALID_SEMANTIC_MODEL');
}

export function loadPlayer(env) {
  const model = loadClassifier(env, eightSeats.length);
  const { TIANYI_PAIR_FILE: file, TIANYI_PAIR_SHA256: sha } = env;
  if (file !== undefined || sha !== undefined) {
    if (!model || typeof file !== 'string' || !isAbsolute(file) ||
        typeof sha !== 'string' || !/^[0-9a-f]{64}$/.test(sha)) throw new Error('PAIR_CONFIG');
    return readVerified(file, sha, 256 * 1024, data => {
      if (data?.semanticVersion !== model.semanticVersion) throw new Error();
      const estimate = createPairWeight(data);
      const selected = Object.freeze({ ...versions, semanticVersion: model.semanticVersion,
        pairVersion: data.version + ':' + sha });
      return Object.freeze({ versions: selected, decide: createPairDecider(selected, model.classify, estimate) });
    }, 'INVALID_PAIR_MODEL');
  }
  if (!model) return rules;
  const { classify, semanticVersion } = model;
  const selected = Object.freeze({ ...versions, semanticVersion });
  return Object.freeze({ versions: selected, decide: createDecider({ ...selected, classify }) });
}
