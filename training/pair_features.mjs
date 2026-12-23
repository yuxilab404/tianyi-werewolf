// 训练进程只传已屏蔽本席的公开日视图。输出表头和按行编码的小端 Float64 矩阵。
import { createInterface } from 'node:readline';
import { loadClassifier } from '../adapters/dsh/local-model.mjs';
import { observations } from '../core/understanding.mjs';
import { pairKeys, pairFeatures, pairMatrix } from '../core/pair-weight.mjs';

async function run() {
  const [, , file, sha] = process.argv;
  const { classify, semanticVersion } = loadClassifier({
    TIANYI_SEMANTIC_FILE: file, TIANYI_SEMANTIC_SHA256: sha,
  }, 8);
  process.stdout.write(JSON.stringify({ pairKeys, pairFeatures, semanticVersion }) + '\n');
  const cache = new Map();
  function visible(speech) {
    const key = JSON.stringify([speech.seat, speech.text]);
    if (!cache.has(key)) {
      const cues = observations(classify(speech), speech, 8)
        .filter(m => !m.conflict && !m.withheld)
        .map(({ kind, target }) => ({ kind, target }));
      cache.set(key, cues);
    }
    return cache.get(key);
  }
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    const matrix = pairMatrix(JSON.parse(line), visible);
    const bytes = Buffer.alloc(matrix.byteLength);
    matrix.forEach((value, i) => bytes.writeDoubleLE(value, i * 8));
    process.stdout.write(bytes);
    // 同一局的多个平民视角可以共用公开发言的分类结果。
    if (cache.size > 4096) cache.clear();
  }
}

run().catch(() => {
  process.stderr.write('无法加载八人语义模型或生成特征\n');
  process.exit(1);
});
