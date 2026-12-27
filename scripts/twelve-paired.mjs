#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { standardTwelve } from '../core/board.mjs';
import { twelveVersions } from '../core/engine.mjs';
import { loadPlayer } from '../adapters/dsh/local-model.mjs';
import { pairedTwelve } from '../evaluation/twelve-paired.mjs';

const { values } = parseArgs({ options: {
  deals: { type: 'string', default: '1' }, start: { type: 'string', default: '1' },
  whole: { type: 'boolean' }, verify: { type: 'boolean' },
  table: { type: 'string' }, sha256: { type: 'string' },
} });

// 只把显式指定的十二人整桌模型交给本地加载器。环境里的其他板型、权重与凭据均不读取。
const local = values.table !== undefined || values.sha256 !== undefined;
const player = local ? loadPlayer({
  TIANYI_TWELVE_TABLE_FILE: values.table,
  TIANYI_TWELVE_TABLE_SHA256: values.sha256,
}).forBoard(standardTwelve) : null;
const report = pairedTwelve({ deals: Number(values.deals), start: Number(values.start),
  firstOnly: !values.whole, verify: !!values.verify, candidate: player?.decide });
console.log(JSON.stringify({ node: process.version, baseline: twelveVersions,
  candidate: player ? 'seat-table-v1' : 'without-forecast', ...report }, null, 2));
