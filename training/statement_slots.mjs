// 本人自称与逐席报验分别标注。原文、语境族和监督范围不能当作额外模型特征。
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { speechKey, speechTokens } from '../core/seat-text.mjs';

export function project(row) {
  const { text, size, speaker, guard, civilian, targets, scope = null } = row;
  const legal = n => Number.isInteger(n) && n >= 1 && n <= size;
  const other = n => legal(n) && n !== speaker;
  const validSet = xs => Array.isArray(xs) && xs.every(other) && new Set(xs).size === xs.length;
  if (![8, 12].includes(size) || !legal(speaker) || !text?.trim() ||
      ![guard, civilian].every(v => [0, 1, null].includes(v)) ||
      (targets !== null && !validSet(targets)) ||
      (scope !== null && (!validSet(scope) || targets?.some(n => !scope.includes(n))))) {
    throw new Error('发言、席号或标注无效');
  }

  const tokens = speechTokens(text, size);
  const words = tokens.map(t => t.target ? String(t.target) : t.c.toLowerCase());
  const slots = tokens.map(t => t.target === speaker ? 0 : t.target);
  const labels = [guard ?? -1, civilian ?? -1];
  for (let n = 1; n <= 12; n++) {
    const known = targets !== null && slots.includes(n) && (scope === null || scope.includes(n));
    labels.push(known ? Number(targets.includes(n)) : -1);
  }
  // 未定位到的阳性仍要计漏判。十号单题只能评价十号，不能据此判全段名单。
  return { words, slots, labels, truth: scope === null ? targets : null };
}

export function prepare({ train, validation }) {
  const families = new Set();
  const keys = new Set();
  const result = {};
  for (const [split, rows] of Object.entries({ train, validation })) {
    const local = new Set();
    result[split] = rows.map(row => {
      if (!row.family || families.has(row.family)) throw new Error('语境族跨组或缺失');
      local.add(row.family);
      const key = speechKey(row.text, row.size);
      if (keys.has(key)) throw new Error('发言重复');
      keys.add(key);
      return project(row);
    });
    for (const family of local) families.add(family);
  }
  return result;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.stdout.write(JSON.stringify(prepare(JSON.parse(readFileSync(0, 'utf8')))));
}
