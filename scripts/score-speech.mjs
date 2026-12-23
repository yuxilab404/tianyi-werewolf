#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { loadClassifier } from '../adapters/dsh/local-model.mjs';
import { scoreSpeech } from '../evaluation/speech.mjs';

try {
  const [sizeText, path, ...more] = process.argv.slice(2);
  const size = Number(sizeText);
  if (!['8', '12'].includes(sizeText) || !path || more.length) throw new Error();
  const model = loadClassifier(process.env, size);
  const games = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
  const seen = new Set();
  const items = games.flatMap(game => {
    if (typeof game.group !== 'string' || !game.group.trim() || seen.has(game.group) ||
        game.boardSize !== undefined && game.boardSize !== size ||
        !Array.isArray(game.items) || !game.items.length) throw new Error();
    seen.add(game.group);
    return game.items;
  });
  const report = { boardSize: size, groups: games.length, rules: scoreSpeech(items, size) };
  if (model) {
    report.semanticVersion = model.semanticVersion;
    report.model = scoreSpeech(items, size, model.classify);
  }
  console.log(JSON.stringify(report, null, 2));
} catch {
  console.error('INVALID_SPEECH_EVALUATION');
  process.exitCode = 1;
}
