// 浏览器底座的新能力：长期 profile / 有头模式 / 任意网址。游戏旧行为不能变。
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLaunchArgs } from '../src/games/browser.js';

const EDGE = 'C:\\Edge\\msedge.exe';

test('有 profileDir 时用固定目录，可以开有头模式', () => {
  const args = buildLaunchArgs({
    exe: EDGE,
    port: 9333,
    profileDir: 'C:\\data\\bili-profile',
    headless: false,
    extraFlags: ['--autoplay-policy=no-user-gesture-required'],
  });
  assert.deepEqual(args.filter((a) => a.startsWith('--user-data-dir=')), ['--user-data-dir=C:\\data\\bili-profile']);
  assert.ok(!args.includes('--headless=new'));
  assert.ok(args.includes('--autoplay-policy=no-user-gesture-required'));
  assert.ok(args.includes('--remote-debugging-port=9333'));
});

test('没有 profileDir 时保持游戏旧行为：临时目录、无头', () => {
  const args = buildLaunchArgs({ exe: EDGE, port: 9301, profileDir: '', headless: true });
  assert.ok(args.includes('--headless=new'));
  assert.ok(!args.some((a) => a.startsWith('--user-data-dir=')));
  assert.ok(args.includes('--mute-audio'));
});
