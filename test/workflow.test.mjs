import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

function fixture(t, script) {
  const cwd = mkdtempSync(join(tmpdir(), 'tianyi checks '));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const dir of ['core', 'adapters/dsh', 'evaluation', 'scripts'])
    mkdirSync(join(cwd, dir), { recursive: true });
  copyFileSync(script, join(cwd, script));
  const run = () => spawnSync(process.execPath, [script], { cwd, encoding: 'utf8' });
  const write = (file, content) => writeFileSync(join(cwd, file), content);
  return { run, write };
}

test('允许适配层依赖核心，拒绝反向依赖与宿主导入', t => {
  const { run, write } = fixture(t, 'scripts/check-deps.mjs');
  write('adapters/dsh/main.ts', "import { decide } from '../../core/main.js'");
  write('core/main.ts', 'export function decide() {}');
  assert.equal(run().status, 0);
  write('core/main.ts', "import '../adapters/dsh/main.js'");
  assert.match(run().stderr, /core 不能引用 adapters\/dsh/);
  write('core/main.ts', "import { LlmAdapter } from '@deepseek-ai/dsh-llm'");
  assert.match(run().stderr, /core 不得依赖宿主/);
});

test('失效的相对链接会导致检查失败', t => {
  const { run, write } = fixture(t, 'scripts/check-repo.mjs');
  write('README.md', '[入口](missing.md)');
  const result = run();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /链接无效 missing.md/);
});
