#!/usr/bin/env node
// 检查直接的静态路径引用，分层与 ARCHITECTURE.md 同步。
import { fileURLToPath } from 'node:url';
import { readdirSync, readFileSync, lstatSync, existsSync } from 'node:fs';
import { join, relative, resolve, dirname, sep } from 'node:path';

const RULES = [
  { dir: 'core', allow: [] },
  { dir: 'adapters/dsh', allow: ['core'] },
  { dir: 'evaluation', allow: ['core'] },
];

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const EXT = /\.([mc]?[jt]sx?)$/;
const SPEC = /(?:import|export)[^'"`]*?from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|require\(\s*['"]([^'"]+)['"]\s*\)|^\s*import\s+['"]([^'"]+)['"]/gm;


const layerOf = (abs) => RULES.find((r) => (abs + sep).startsWith(join(root, r.dir) + sep));
const layerByAlias = (spec) => RULES.find((r) => r.alias && (spec === r.alias || spec.startsWith(r.alias + '/')));

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name.startsWith('.')) continue;
    const p = join(dir, name);
    if (lstatSync(p).isSymbolicLink()) continue;
    if (lstatSync(p).isDirectory()) yield* walk(p);
    else if (EXT.test(name)) yield p;
  }
}

const errors = [];
for (const rule of RULES) {
  const base = join(root, rule.dir);
  if (!existsSync(base)) { errors.push(`${rule.dir}: 目录不存在（RULES 写错了？）`); continue; }
  for (const file of walk(base)) {
    const src = readFileSync(file, 'utf8');
    for (const m of src.matchAll(SPEC)) {
      const spec = m[1] ?? m[2] ?? m[3] ?? m[4];
      const target = spec.startsWith('.') ? layerOf(resolve(dirname(file), spec)) : layerByAlias(spec);
      if (rule.dir === 'core' && spec.startsWith('@deepseek-ai/')) errors.push(`${file}: core 不得依赖宿主 ${spec}`);
      if (!target || target === rule || rule.allow.includes(target.dir)) continue;
      errors.push(`${relative(root, file)}: ${rule.dir} 不能引用 ${target.dir}（"${spec}"）`);
    }
  }
}

if (errors.length) {
  console.error('依赖方向检查失败（规则见 ARCHITECTURE.md §2）：\n  ' + errors.join('\n  '));
  process.exit(1);
}
console.log(`check-deps: ${RULES.length} 层，依赖方向正常`);
