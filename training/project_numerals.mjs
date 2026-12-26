// 评测子进程只需要文本，不接收座次、标签或窗口标识。
import { readFileSync } from 'node:fs';
import { numeralShadow } from './numeral_shadow.mjs';

const { size, texts } = JSON.parse(readFileSync(0, 'utf8'));
const rows = texts.map(row => row.map(text => text === null ? text : numeralShadow(text, size)));
process.stdout.write(JSON.stringify(rows));
