#!/usr/bin/env node
import { loadPlayer } from '../adapters/dsh/local-model.mjs';
import { compareDatabases } from '../evaluation/compare.mjs';

function argumentsOf(args) {
  const paths = [];
  let holdout;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--holdout' && holdout === undefined && i + 1 < args.length) holdout = Number(args[++i]);
    else if (arg.startsWith('-')) throw new Error('INVALID_ARGUMENTS');
    else paths.push(arg);
  }
  return { paths, holdout };
}

const safeErrors = new Set(['INVALID_ARGUMENTS', 'INVALID_SEMANTIC_MODEL', 'SEMANTIC_CONFIG', 'INVALID_HOLDOUT', 'MISSING_DATABASE', 'MIXED_BOARDS', 'UNSUPPORTED_BOARD',
  'DATABASE_READ_FAILED', 'INVALID_RECORD', 'CONFLICTING_RECORD', 'CONFLICTING_GAME_ID', 'INVALID_CORRECTION']);

try {
  const { paths, holdout } = argumentsOf(process.argv.slice(2));
  const player = loadPlayer(process.env);
  // 同一份对照只允许一种板型，版本取自真正回放的配置。
  let selected;
  const results = compareDatabases(paths, { holdout, decideFn: view => {
    selected ??= player.forBoard(view.counts);
    return selected.decide(view);
  } });
  if (selected?.versions.semanticVersion) results.versions = selected.versions;
  console.log(JSON.stringify(results, null, 2));
} catch (error) {
  // SQLite、JSON 及算法异常可能包含私有输入或本机路径。命令行只输出固定错误码。
  console.error(JSON.stringify({ error: safeErrors.has(error?.message) ? error.message : 'COMPARE_FAILED' }));
  process.exitCode = 1;
}
