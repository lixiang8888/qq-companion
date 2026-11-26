#!/usr/bin/env node
// 一次性登录：开一个可见的 Edge（她专用的浏览器目录），你扫码登录 B 站；
// 登录成功脚本自动关掉浏览器。之后她刷 B 站就一直复用这个目录，不用再登。
//
// 用法：在仓库目录里跑 `node tools/bili-login.mjs`
// 账号密码不用交给脚本，也不用写进配置——你自己在窗口里登。

import { homedir } from 'node:os';
import { join } from 'node:path';
import { biliProfileDir } from '../src/bilibili/profile.js';
import { createBrowser, findBrowser } from '../src/games/browser.js';
import { isLoggedIn } from '../src/bilibili/video.js';

const dataDir = process.env.DSH_HOME
  ? join(process.env.DSH_HOME, 'plugins-data', 'qq-companion')
  : join(homedir(), '.dsh', 'plugins-data', 'qq-companion');
const profile = biliProfileDir(dataDir);
const bin = findBrowser();

if (!bin) {
  console.error('没找到 Edge 或 Chrome。装了再来。');
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = createBrowser({ bin, headless: false, profileDir: profile, log: console });

try {
  await browser.openUrl('https://passport.bilibili.com/login', { ready: 'document.readyState === "complete"' });
  console.log('浏览器开好了。用手机扫码或输入账号登录；登录成功会自动关窗口。');
  console.log(`她专用的浏览器目录：${profile}`);
  const deadline = Date.now() + 10 * 60e3;
  let ok = false;
  while (Date.now() < deadline) {
    await sleep(3000);
    if (await isLoggedIn(browser)) { ok = true; break; }
  }
  if (ok) console.log('登录成功：Cookie 已经存在专用目录里，这个窗口要关掉了。');
  else console.error('十分钟内没检测到登录。你可以在这个窗口里登完，再跑一次本脚本确认。');
} catch (e) {
  console.error(`登录脚本出错：${e.message}`);
  process.exitCode = 1;
} finally {
  try { await browser.close(); } catch { /* 关不掉也不影响登录态 */ }
}
