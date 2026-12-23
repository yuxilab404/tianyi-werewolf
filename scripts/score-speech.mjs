#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createSequence } from '../core/sequence.mjs';
import { loadClassifier, readVerified } from '../adapters/dsh/local-model.mjs';
import { speechKey } from '../core/seat-text.mjs';
import { scoreSpeech } from '../evaluation/speech.mjs';

function corpus(file, size, seen) {
  const games = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  if (!Array.isArray(games) || !games.length) throw new Error();
  return games.map(({ group, boardSize, items, at }) => {
    const time = Date.parse(at);
    if (typeof group !== 'string' || !group || group !== group.trim() || seen.has(group) ||
        boardSize !== undefined && boardSize !== size || !Array.isArray(items) || !items.length ||
        !Number.isFinite(time) || !/(Z|[+-]\d\d:\d\d)$/.test(at)) throw new Error();
    seen.add(group);
    return { time, items };
  }).sort((a, b) => a.time - b.time);
}

// 仅供离线试验，序列权重不能通过平台任务或运行配置启用。
function readSequence(file, sha, size) {
  if (!file || !/^[0-9a-f]{64}$/.test(sha)) throw new Error();
  return readVerified(resolve(file), sha, 16 * 1024 * 1024, data => {
    if (data?.boardSize !== size) throw new Error();
    return { version: data.format + ':' + sha, classify: createSequence(data) };
  }, 'INVALID_SPEECH_EVALUATION');
}

try {
  const [sizeText, path, ...more] = process.argv.slice(2);
  const size = Number(sizeText);
  if (!['8', '12'].includes(sizeText) || !path) throw new Error();
  const model = loadClassifier(process.env, size);
  const seen = new Set();
  const texts = new Set();
  const games = corpus(path, size, seen);
  let sequence;
  for (let i = 0; i < more.length;) {
    const flag = more[i++];
    if (flag === '--sequence' && !sequence) {
      sequence = readSequence(more[i], more[i + 1], size);
      i += 2;
      continue;
    }
    if (flag !== '--exclude' || !more[i]) throw new Error();
    const previous = corpus(more[i++], size, seen);
    if (previous.at(-1).time >= games[0].time) throw new Error();
    for (const game of previous) for (const item of game.items) texts.add(speechKey(item.text, size));
  }
  const items = [];
  let duplicates = 0;
  for (const game of games) {
    for (const item of game.items) {
      const key = speechKey(item.text, size);
      if (texts.has(key)) duplicates++;
      else items.push(item);
      texts.add(key);
    }
  }
  const report = { boardSize: size, groups: games.length, duplicates, rules: scoreSpeech(items, size) };
  if (model) {
    report.semanticVersion = model.semanticVersion;
    report.model = scoreSpeech(items, size, model.classify);
  }
  if (sequence) {
    report.sequenceVersion = sequence.version;
    report.sequence = scoreSpeech(items, size, sequence.classify);
    if (model?.semanticVersion.startsWith('seat-cnn-v2:') && sequence.version.startsWith('seat-bilstm-v2:')) {
      // 十二席验证局选定的分工。每个类别只用一路结果，冲突交给与单模型相同的观察层。
      report.splitClaims = scoreSpeech(items, size, row => [
        ...model.classify(row).filter(m => m.kind === 'VILLAGER'),
        ...sequence.classify(row).filter(m => m.kind !== 'VILLAGER'),
      ]);
    }
  }
  console.log(JSON.stringify(report, null, 2));
} catch {
  console.error('INVALID_SPEECH_EVALUATION');
  process.exitCode = 1;
}
