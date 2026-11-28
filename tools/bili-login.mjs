#!/usr/bin/env node
// 一次性登录：开一个可见的 Edge（她专用的浏览器目录），你扫码登录 B 站；
// 登录成功脚本自动关掉浏览器。之后她刷 B 站就一直复用这个目录，不用再登。
//
// 用法：在仓库目录里跑 `node tools/bili-login.mjs`
// 账号密码不用交给脚本，也不用写进配置——你自己在窗口里登。
//
// 2026-11-28 加了「关窗后自检」：浏览器只有正常退出才把 cookie 写回磁盘，
// 以前用强杀，扫码成功后登录态直接丢了。现在关掉之后会重开一个无头浏览器验证一次。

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
let ok = false;

try {
  await browser.openUrl('https://passport.bilibili.com/login', { ready: 'document.readyState === "complete"' });
  console.log('浏览器开好了。用手机扫码或输入账号登录；登录成功会自动关窗口。');
  console.log(`她专用的浏览器目录：${profile}`);
  const deadline = Date.now() + 10 * 60e3;
  while (Date.now() < deadline) {
    await sleep(3000);
    if (await isLoggedIn(browser)) { ok = true; break; }
  }
  if (ok) console.log('登录成功：等两秒让 cookie 落盘，然后关窗口。');
  else console.error('十分钟内没检测到登录。你可以在这个窗口里登完，再跑一次本脚本确认。');
  if (ok) await sleep(2000);
} catch (e) {
  console.error(`登录脚本出错：${e.message}`);
  process.exitCode = 1;
} finally {
  try { await browser.close(); } catch { /* 关不掉也不影响登录态 */ }
}

// 自检：重新用专用目录开一次（无头），确认登录态真的写进磁盘了。
if (ok) {
  const check = createBrowser({ bin, headless: true, profileDir: profile, log: { warn() {} } });
  try {
    await check.openUrl('https://www.bilibili.com/', { ready: 'document.readyState === "complete"' });
    await sleep(2000);
    const persisted = await isLoggedIn(check);
    if (persisted) console.log('自检通过：登录态已落盘，她下次刷 B 站可以直接用。');
    else {
      console.error('自检失败：登录态没落盘（cookie 没写回专用目录）。再跑一次本脚本扫一次码。');
      process.exitCode = 1;
    }
  } catch (e) {
    console.error(`自检出错：${e.message}`);
    process.exitCode = 1;
  } finally {
    try { await check.close(); } catch { /* ignore */ }
  }
}
