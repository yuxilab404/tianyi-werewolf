import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';

// 配置来自受信任的启动环境，任务正文没有选择模型的权限。
export function verifiedBytes(file, expected, limit, message) {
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
    return bytes;
  } catch {
    // 路径、JSON 片段和权重不写入接入日志。
    throw new Error(message);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function readVerified(file, expected, limit, decode, message) {
  const bytes = verifiedBytes(file, expected, limit, message);
  try {
    return decode(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)), bytes.length);
  } catch {
    throw new Error(message);
  }
}
