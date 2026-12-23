#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { loadClassifier } from '../adapters/dsh/local-model.mjs';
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

function canonical(item) {
  return item.text.normalize('NFKC').replace(/[\p{White_Space}\u001c-\u001f]/gu, '');
}

try {
  const [sizeText, path, ...more] = process.argv.slice(2);
  const size = Number(sizeText);
  if (!['8', '12'].includes(sizeText) || !path || more.length % 2) throw new Error();
  const model = loadClassifier(process.env, size);
  const seen = new Set();
  const texts = new Set();
  const games = corpus(path, size, seen);
  for (let i = 0; i < more.length; i += 2) {
    if (more[i] !== '--exclude') throw new Error();
    const previous = corpus(more[i + 1], size, seen);
    if (previous.at(-1).time >= games[0].time) throw new Error();
    for (const game of previous) for (const item of game.items) texts.add(canonical(item));
  }
  const items = [];
  let duplicates = 0;
  for (const game of games) {
    for (const item of game.items) {
      const key = canonical(item);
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
  console.log(JSON.stringify(report, null, 2));
} catch {
  console.error('INVALID_SPEECH_EVALUATION');
  process.exitCode = 1;
}
