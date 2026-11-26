// 她的 B 站专用浏览器目录：固定在数据目录下，登录态跟着目录走。
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { biliProfileDir } from '../src/bilibili/profile.js';

test('专用 profile 固定在数据目录的 browser/bilibili-profile 下', () => {
  assert.equal(biliProfileDir('C:\\data\\qqc'), join('C:\\data\\qqc', 'browser', 'bilibili-profile'));
});
