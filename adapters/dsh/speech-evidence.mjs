import { execFile, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { eightSeats, twelveSeats } from '../../core/board.mjs';
import { villagerCalibration } from '../../core/twelve-likelihood.mjs';
import { visibleEvents } from '../../core/evidence.mjs';
import { speechInputs } from '../../core/speech-evidence.mjs';
import { wordPiece } from './wordpiece.mjs';
import { readVerified, verifiedBytes } from './verified.mjs';

const worker = fileURLToPath(new URL('./evidence-worker.mjs', import.meta.url));
const invalid = 'INVALID_EVIDENCE_MODEL';
const digest = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const absolute = s => typeof s === 'string' && isAbsolute(s);

function readScores(stdout, length, valid, failed) {
  try {
    const scores = JSON.parse(stdout);
    if (!Array.isArray(scores) || scores.length !== length || !scores.every(valid)) throw new Error();
    return scores;
  } catch {
    throw new Error(failed);
  }
}

// 两类本地网络共用超时、取消和输出校验，启动脚本与结果形状由适配器固定。
export function runScorer(worker, options, batch, { remaining = Infinity, signal, async = false } = {},
  valid = Number.isFinite, failed = 'EVIDENCE_INFERENCE_FAILED') {
  signal?.throwIfAborted();
  if (remaining <= 0) throw new Error('EXPIRED');
  const input = JSON.stringify({ ...options, batch });
  const config = { encoding: 'utf8', timeout: Math.min(12000, Math.ceil(remaining)), killSignal: 'SIGKILL',
    env: { ORT_DISABLE_TELEMETRY: '1' }, maxBuffer: 256 * 1024 };
  const timeout = remaining <= 12000 ? 'EXPIRED' : failed;
  if (!async) {
    const result = spawnSync(process.execPath, [worker], { ...config, input });
    if (result.error || result.status !== 0) throw new Error(result.error?.code === 'ETIMEDOUT' ? timeout : failed);
    return readScores(result.stdout, batch.length, valid, failed);
  }
  return new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [worker], { ...config, signal }, (error, stdout) => {
      if (signal?.aborted) return reject(signal.reason);
      if (error) return reject(new Error(error.killed && error.signal === 'SIGKILL' ? timeout : failed));
      resolve(stdout);
    });
    // 中途取消时管道可先于退出通知关闭。由退出回调统一处理错误。
    child.stdin.on('error', () => {}).end(input);
  }).then(stdout => readScores(stdout, batch.length, valid, failed));
}

// 原文和序列只存于本次调用。缓存按模型独立，键是规范化词元的摘要。
export function cachedScorer(tokenize, run, { a, b, prior }) {
  const recent = new Map();
  const offset = b - Math.log(prior / (1 - prior));
  function batch(texts, prepare) {
    const missing = new Map();
    const values = new Map();
    const keys = texts.map(text => {
      const ids = tokenize(text);
      const key = createHash('sha256').update(JSON.stringify(ids)).digest('base64');
      if (recent.has(key)) values.set(key, recent.get(key));
      else missing.set(key, ids);
      return key;
    });
    function save(scores) {
      let i = 0;
      for (const key of missing.keys()) values.set(key, scores[i++] * a + offset);
      for (const score of values.values()) {
        if (!Number.isFinite(score) || Math.abs(score) > 32) throw new Error('INVALID_SPEECH_SCORES');
      }
      for (const [key, score] of values) {
        recent.delete(key);
        recent.set(key, score);
        if (recent.size > 512) recent.delete(recent.keys().next().value);
      }
      return keys.map(k => values.get(k));
    }
    if (!missing.size) return prepare ? undefined : save([]);
    const ids = [...missing.values()];
    if (!prepare) return save(run(ids));
    return budget => {
      const result = run(ids, budget);
      return budget.async ? result.then(save) : save(result);
    };
  }
  return Object.assign(texts => batch(texts, false), { prepare: texts => batch(texts, true) });
}

export function loadEvidence(env, size) {
  const prefix = size === eightSeats.length ? 'TIANYI_EIGHT_EVIDENCE' : 'TIANYI_TWELVE_EVIDENCE';
  const file = env[prefix + '_FILE'], sha = env[prefix + '_SHA256'];
  if (file === undefined && sha === undefined) return;
  const { TIANYI_EVIDENCE_DIR: dir, TIANYI_ONNX_ROOT: runtime } = env;
  if (!absolute(file) || !digest(sha) || !absolute(dir) || !absolute(runtime)) throw new Error('EVIDENCE_CONFIG');
  return readVerified(file, sha, 64 * 1024, ({ version, files, maxlen, seats, calib }) => {
    const model = files['model.onnx']?.sha256, vocab = files['vocab.txt']?.sha256;
    const { a, b, prior, claims: claimVersion } = calib;
    if (claimVersion !== undefined && (size !== twelveSeats.length || claimVersion !== villagerCalibration)) {
      throw new Error();
    }
    if (typeof version !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(version) ||
        !Array.isArray(seats) || !seats.includes(size) || !digest(model) || !digest(vocab) ||
        ![a, b, prior].every(Number.isFinite) || a <= 0 || prior <= 0 || prior >= 1) throw new Error();
    const folder = join(dir, version);
    const bytes = verifiedBytes(join(folder, 'vocab.txt'), vocab, 2 * 1024 * 1024, invalid);
    const tokenize = wordPiece(new TextDecoder('utf-8', { fatal: true }).decode(bytes), maxlen);
    const options = { runtime, file: join(folder, 'model.onnx'), digest: model };
    const scoreSpeeches = cachedScorer(tokenize, (ids, budget) => runScorer(worker, options, ids, budget), calib);
    function prepare(view) {
      const { visible, indices } = visibleEvents(view);
      const request = speechInputs({ ...view, events: visible }, indices);
      return request && scoreSpeeches.prepare(request.inputs);
    }
    // 开局先验证实际推理，避免到首次投票才发现文件、运行库或模型签名不匹配。
    scoreSpeeches(['测试']);
    return { scoreSpeeches, prepare, evidenceVersion: 'seat-evidence-v1:' + sha, ...(claimVersion && { claimVersion }) };
  }, invalid);
}
