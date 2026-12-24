import { execFileSync } from 'node:child_process';
import { test } from 'node:test';

test('新手场双板型入座、满员、召唤及转房', { skip: process.platform !== 'linux' }, () => {
  execFileSync('python3', ['-B', 'test/twelve_lobby.py'], { stdio: 'inherit' });
});

test('十二人本地裁判完整对局及开局重投', { skip: process.platform !== 'linux' }, () => {
  execFileSync('python3', ['-B', 'test/twelve_lobby_probe.py'], { stdio: 'inherit' });
});
