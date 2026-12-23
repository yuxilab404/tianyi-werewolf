#!/usr/bin/env node
// 合并已在验证集上选定的组件，发布前用统一加载器复查。
import { createHash } from 'node:crypto';
import { statSync, readFileSync, writeFileSync } from 'node:fs';
import { createEnsemble } from '../core/ensemble.mjs';

const limit = 16 * 1024 * 1024;

function read(path) {
  const file = statSync(path);
  if (!file.isFile() || file.size > limit) throw new Error();
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(path)));
}

try {
  const args = process.argv.slice(2);
  const separate = args.at(-1) === '--separate-reports';
  if (separate) args.pop();
  if (args.length !== 6) throw new Error();
  const [encoder, links, output, ...values] = args;
  const sequence = read(encoder);
  const relations = read(links);
  const [sequenceVote, relationVote, relationReport] = values.map(Number);
  const data = { format: separate ? 'seat-ensemble-v2' : 'seat-ensemble-v1', boardSize: sequence.boardSize,
    sequence, relations, limits: { sequenceVote, relationVote, relationReport } };
  const bytes = Buffer.from(JSON.stringify(data));
  if (bytes.length > limit) throw new Error();
  createEnsemble(data);
  writeFileSync(output, bytes, { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ boardSize: data.boardSize, bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex') }));
} catch {
  console.error('INVALID_ENSEMBLE_PACKAGE');
  process.exitCode = 1;
}
