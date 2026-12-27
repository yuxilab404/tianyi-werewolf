import { readFileSync } from 'node:fs';
import { encodeTable, contextShape } from '../core/table-input.mjs';

// 只有输入，没有标签。训练端按相同顺序将选票投影到列下标。
const { size, tables } = JSON.parse(readFileSync(0, 'utf8'));
const rows = tables.map(table => encodeTable(table, size));
process.stdout.write(JSON.stringify({ shape: contextShape, rows }));
