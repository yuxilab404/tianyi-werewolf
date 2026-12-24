import { readFileSync } from 'node:fs';
import { verifySoak } from '../evaluation/verify-soak.mjs';

try {
  const [filename, minimum, ...extra] = process.argv.slice(2);
  if (!filename || extra.length || minimum !== undefined && !minimum.trim()) throw new Error();
  const rows = readFileSync(filename, 'utf8').replace(/^\uFEFF/, '').trim().split(/\r?\n/).map(line => JSON.parse(line));
  const report = verifySoak(rows, { minimumSeconds: Number(minimum ?? 0) });
  console.log(JSON.stringify(report));
} catch (error) {
  const message = error.code === 'ERR_ASSERTION' ? error.message.split('\n')[0] : '请核对文件和每行 JSON';
  console.error('长测核验失败，' + message);
  process.exitCode = 1;
}
