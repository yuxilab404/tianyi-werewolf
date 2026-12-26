import { Buffer } from 'node:buffer';

// 三种本地网络共用小端 Float32 读取和范围检查，格式错误由调用方按各自协议报告。
export function modelFloats(encoded, count, check) {
  check(typeof encoded === 'string' && encoded.length === Math.ceil(4 * count / 3) * 4);
  const bytes = Buffer.from(encoded, 'base64');
  check(bytes.length === count * 4 && bytes.toString('base64') === encoded);
  const values = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const n = bytes.readFloatLE(i * 4);
    check(Number.isFinite(n) && Math.abs(n) <= 64);
    values[i] = n;
  }
  return values;
}
