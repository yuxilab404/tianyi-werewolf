import { readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve, dirname, join, sep } from 'node:path';
import { strict as assert } from 'node:assert';

const read = p => readFileSync(p, 'utf8');
const root = resolve('.');
function check(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory() && !['.git', 'node_modules', 'dist', '.codex', '.local'].includes(entry.name)) check(path);
    if (!entry.isFile() || !path.endsWith('.md')) continue;
    for (const [, href] of read(path).matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^(https?:|mailto:|#)/.test(href)) continue;
      const target = resolve(dirname(path), decodeURIComponent(href.split('#')[0]));
      assert(target.startsWith(root + sep) && statSync(target, { throwIfNoEntry: false }), path + ' 链接无效 ' + href);
    }
  }
}
check('.');
assert.equal(read('CLAUDE.md').trim(), '@AGENTS.md');
const closeout = read('.agents/skills/pr-closeout/SKILL.md');
const bridge = read('.claude/skills/pr-closeout/SKILL.md');
assert(bridge.includes('../../../.agents/skills/pr-closeout/SKILL.md'));
for (const key of ['name', 'description']) {
  const line = closeout.split('\n').find(s => s.startsWith(key + ': '));
  assert(line && bridge.split('\n').includes(line), '收口入口不同步 ' + key);
}
for (const file of ['AGENTS.md', 'ARCHITECTURE.md', 'docs/adr/0001-tech-stack.md'])
  assert(!/<(待填|项目名|YYYY-MM-DD|例：)/.test(read(file)), file);
console.log('文档链接与协作入口检查通过');
