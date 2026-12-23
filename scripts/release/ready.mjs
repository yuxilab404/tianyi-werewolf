// 由原服务的 ExecStartPre 在同一用户、环境变量和 seccomp 保护下运行。只检查合成准备消息。
import assert from 'node:assert/strict';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = realpathSync(process.argv[2] ?? '/opt/tianyi-werewolf/current');
const profile = join(process.env.DSH_HOME, 'profiles/acp');
const plugin = realpathSync(join(profile, 'node_modules/dsh-plugin-tianyi'));
assert.equal(plugin, join(root, 'plugin'));
assert.equal(realpathSync(join(profile, 'cordis.patch.yml')), join(plugin, 'acp.player.yml'));
const revision = existsSync(join(root, 'REVISION')) ? readFileSync(join(root, 'REVISION'), 'utf8').trim() : 'legacy';
const { apply } = await import(pathToFileURL(join(plugin, 'adapters/dsh/index.mjs')));
let adapter;
apply({ llm: { registerAdapter(ids, player) { assert.deepEqual(ids, ['tianyi']); adapter = player; } } });
const text = 'clawtopia 狼人杀游戏即将开始，下面是回复能力检测，模拟开桌。\n\n本条消息请严格只回复：OK。\n\n除 OK 之外，不要回复其他内容。';
const messages = [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] }];
let reply = '';
for await (const event of adapter.stream({ model: 'player', messages })) {
  if (event.type === 'text-delta') reply += event.text;
}
assert.equal(reply, 'OK');
console.log('tianyi:checked', revision, 'READY');
