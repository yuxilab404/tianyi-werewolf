import { test } from 'node:test';
import { execFileSync } from 'node:child_process';

test('Linux 单席自动入座、跨时段与官方召唤的离线回归', { skip: process.platform !== 'linux' }, () => {
  execFileSync('python3', ['-B', 'test/test_auto_start.py'], { stdio: 'inherit' });
});
