import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// 只验证插件和子进程的交接。原生推理的签名与数值另由 evidence_loopback.py 验证。
function installRuntime(directory, delay = 0) {
  const runtime = join(directory, 'node_modules', 'onnxruntime-node');
  if (existsSync(join(runtime, 'index.js'))) return;
  mkdirSync(runtime, { recursive: true });
  writeFileSync(join(runtime, 'index.js'), `
    module.exports = {
      env: { versions: { node: '1.31.1' } },
      Tensor: class { constructor(type, data, dims) { this.data = data; this.dims = dims; } },
      InferenceSession: { async create() {
        return {
          async run({ input_ids, slot_ids }) {
            if (slot_ids) {
              const seats = Array.from({ length: 12 }, (_, i) => i === 1 && slot_ids.data.includes(2n) ? 1 : -40);
              return { logits: { dims: [1, 14], data: [2, 1, ...seats] } };
            }
            if (input_ids.dims[1] > 4 && ${delay}) await new Promise(resolve => setTimeout(resolve, ${delay}));
            return { logit: { data: [.25] } };
          },
          async release() {},
        };
      } },
    };
  `);
}

const vocab = '[PAD]\n[UNK]\n[CLS]\n[SEP]\n[MASK]\n测\n试\n我\n说\nn\n。\n2\n11\n12\n号\n';
function save(folder, name, value) {
  writeFileSync(join(folder, name), value);
  return createHash('sha256').update(value).digest('hex');
}

export function statementFixture(directory, sizes) {
  installRuntime(directory);
  const env = { TIANYI_ONNX_ROOT: directory };
  for (const boardSize of sizes) {
    const folder = join(directory, 'statement-' + boardSize);
    mkdirSync(folder);
    const files = { 'vocab.txt': save(folder, 'vocab.txt', vocab), 'model.onnx': save(folder, 'model.onnx', 'example') };
    const manifest = JSON.stringify({ format: 'statement-v2', boardSize, files });
    const key = boardSize === 8 ? 'TIANYI_EIGHT_STATEMENT' : 'TIANYI_TWELVE_STATEMENT';
    env[key + '_FILE'] = join(folder, 'manifest.json');
    env[key + '_SHA256'] = save(folder, 'manifest.json', manifest);
  }
  return env;
}

export function evidenceFixture(directory, sizes, delay = 0) {
  installRuntime(directory, delay);
  const folder = join(directory, 'example');
  mkdirSync(folder);
  const files = { 'vocab.txt': { sha256: save(folder, 'vocab.txt', vocab) },
    'model.onnx': { sha256: save(folder, 'model.onnx', 'example') } };
  const env = { TIANYI_ONNX_ROOT: directory, TIANYI_EVIDENCE_DIR: directory };
  for (const size of sizes) {
    const calib = { a: 1, b: 0, prior: .5 };
    if (size === 12) calib.claims = 'twelve-villager-v1';
    const manifest = JSON.stringify({ version: 'example', seats: [size], maxlen: 128, calib, files });
    const name = 'manifest-' + size + '.json';
    const key = size === 8 ? 'TIANYI_EIGHT_EVIDENCE' : 'TIANYI_TWELVE_EVIDENCE';
    env[key + '_FILE'] = join(folder, name);
    env[key + '_SHA256'] = save(folder, name, manifest);
  }
  return env;
}
