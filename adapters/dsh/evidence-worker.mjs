// 独立的本地推理进程。输入只含启动配置和已分词的整数序列，输出只含分数。
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { verifiedBytes } from './verified.mjs';

async function infer({ runtime, file, digest, batch }) {
  const require = createRequire(import.meta.url);
  const ort = require(join(runtime, 'node_modules', 'onnxruntime-node'));
  if (ort.env.versions.node !== '1.31.1') throw new Error();
  const bytes = verifiedBytes(file, digest, 160 * 1024 * 1024, 'INVALID_ENCODER');
  const session = await ort.InferenceSession.create(bytes, {
    executionProviders: ['cpu'], intraOpNumThreads: 1, interOpNumThreads: 1,
    graphOptimizationLevel: 'all', enableCpuMemArena: false,
  });
  try {
    const values = [];
    for (const ids of batch) {
      const tensor = data => new ort.Tensor('int64', data, [1, ids.length]);
      const out = await session.run({
        input_ids: tensor(BigInt64Array.from(ids, BigInt)),
        attention_mask: tensor(new BigInt64Array(ids.length).fill(1n)),
      });
      if (out.logit.data.length !== 1 || !Number.isFinite(out.logit.data[0])) throw new Error();
      values.push(out.logit.data[0]);
    }
    return values;
  } finally {
    await session.release();
  }
}

try {
  const scores = await infer(JSON.parse(readFileSync(0, 'utf8')));
  process.stdout.write(JSON.stringify(scores));
} catch {
  process.exitCode = 1;
}
