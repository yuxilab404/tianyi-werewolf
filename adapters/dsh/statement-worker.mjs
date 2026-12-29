// 每次只读取本机固定摘要的网络和整数序列。进程退出后不保留输入、词元或会话。
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { verifiedBytes } from './verified.mjs';

async function infer({ runtime, file, digest, batch }) {
  const ort = createRequire(import.meta.url)(join(runtime, 'node_modules', 'onnxruntime-node'));
  if (ort.env.versions.node !== '1.31.1') throw new Error();
  const bytes = verifiedBytes(file, digest, 224 * 1024 * 1024, 'INVALID_STATEMENT_MODEL');
  const session = await ort.InferenceSession.create(bytes, {
    executionProviders: ['cpu'], intraOpNumThreads: 2, interOpNumThreads: 1,
    graphOptimizationLevel: 'basic', enableCpuMemArena: false,
  });
  try {
    const scores = [];
    for (const { ids, slots } of batch) {
      const width = Math.ceil(ids.length / 8) * 8;
      if (!width || width > 320 || ids.length !== slots.length) throw new Error();
      function tensor(values) {
        const data = new BigInt64Array(width);
        data.set(BigInt64Array.from(values, BigInt));
        return new ort.Tensor('int64', data, [1, width]);
      }
      const { logits } = await session.run({ input_ids: tensor(ids), slot_ids: tensor(slots) });
      // 守卫、平民、按席号汇总的报验狼。没有候选提及的席位必须被网络屏蔽。
      const row = Array.from(logits.data);
      if (logits.dims.length !== 2 || logits.dims[0] !== 1 || logits.dims[1] !== 14 ||
          row.length !== 14 || !row.every(Number.isFinite) ||
          row.slice(2).some((z, i) => !slots.includes(i + 1) && z !== -40)) throw new Error();
      scores.push(row);
    }
    return scores;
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
