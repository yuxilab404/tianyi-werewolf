import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

// npm 只能收集包目录内的文件。在空目录重建模块相对路径，不复制依赖或运行数据。
const root = fileURLToPath(new URL('..', import.meta.url));
const output = resolve(process.argv[2] ?? 'dist');
const stage = mkdtempSync(join(tmpdir(), 'tianyi-pack-'));
try {
  mkdirSync(output, { recursive: true });
  const adapter = join(root, 'adapters/dsh');
  const pkg = JSON.parse(readFileSync(join(adapter, 'package.json'), 'utf8'));
  pkg.main = './adapters/dsh/index.mjs';
  pkg.files = ['core/*.mjs', 'adapters/dsh/*.mjs', 'acp.patch.yml', 'acp.player.yml'];
  for (const dir of ['core', 'adapters/dsh']) {
    mkdirSync(join(stage, dir), { recursive: true });
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      if (entry.isFile() && /^[a-z][a-z0-9-]*\.mjs$/.test(entry.name)) {
        copyFileSync(join(root, dir, entry.name), join(stage, dir, entry.name));
      }
    }
  }
  for (const file of ['acp.patch.yml', 'acp.player.yml']) copyFileSync(join(adapter, file), join(stage, file));
  writeFileSync(join(stage, 'package.json'), JSON.stringify(pkg, null, 2));
  const args = ['pack', '--json', '--ignore-scripts', '--offline', '--pack-destination', output];
  const cli = process.env.npm_execpath || (process.platform === 'win32'
    ? join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js') : null);
  const stdout = execFileSync(cli ? process.execPath : 'npm', cli ? [cli, ...args] : args, {
    cwd: stage, encoding: 'utf8', env: { ...process.env, npm_config_cache: join(stage, '.cache') },
  });
  const [result] = JSON.parse(stdout);
  if (!result.files.some(f => f.path === 'core/engine.mjs') ||
      !result.files.some(f => f.path === 'adapters/dsh/index.mjs')) throw new Error('插件缺少入口');
  console.log(result.filename);
} finally {
  rmSync(stage, { force: true, recursive: true });
}
