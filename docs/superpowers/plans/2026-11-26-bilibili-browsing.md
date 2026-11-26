# 她自主刷 B 站（bilibili）实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 她空闲的时候能自己打开 B 站、刷首页推荐（偶尔搜索）、真播放视频、看画面抽帧、读弹幕和热评，按真实记录写反应；允许她发弹幕/评论（有护栏）。

**Architecture:** 在现有「无头 Edge + CDP」底座上加一个长期 `--user-data-dir`（她的专用浏览器目录，登录一次长期复用）和任意网址入口；会话里读页面 DOM/`__INITIAL_STATE__`、用页面自己的同源 `fetch` 取弹幕/评论、用 `video.currentTime` 证明真的播放了；抽帧复用 `src/video.js` 的拼图链路交给看图模型；结果按「事实存，解释算」的规矩落进 `bilibili.json`，反应必须引真实材料。

**Tech Stack:** Node 22 ESM、本机 Edge 158（`--headless=new` + CDP）、现有 sharp（只在拼图时用）、现有 `src/video.js` 的拆帧/拼图/变化分工具、现有模型/看图调用。

**Spec:** 本文件「目标 / 已定决策 / 实测依据 / 架构 / 安全边界」几节；实现前先读 `docs/design/02-状态与时间.md` 里「她自己的游戏」「她怎么在看书和玩游戏之间选」两节，本计划沿用同一套生活接入方式。

**Status:** 已实现（2026-11-26）。离线测试 871 项全过；未登录冒烟通过；扫码登录与弹幕/评论真机验证待做（见文末实现记录与 `docs/TODO.md` 第六节）。

---

## 背景（为什么做）

她现在空闲时只有「读书 / 玩游戏」两件事。B 站是第三种「自己的时间」：不是他给的话题，是她自己的生活和见闻；刷到的东西可以进记忆、在聊天里自然提起。按项目原则：**她能说的每句都得对得上真事**——这一场真的播放了多久、真的看到了什么画面、弹幕里真的在刷什么，都要留下可对账的记录。

## 已定决策（用户 2026-11-26 确认）

1. **用他自己的 B 站号**（他说「我的号，但我一般不用」）。账号密码**不写进代码、配置、文档**；登录靠人工在专用浏览器窗口里完成一次（扫码或密码由他操作），之后只复用浏览器目录里的登录态。
2. **允许她发弹幕和评论**（用户明确选了最高一档），但要按下面的护栏来，并且每一条都留发送记录。
3. **内容来源：首页推荐 + 偶尔搜索**。
4. **看的方式：真播放 + 标题/简介/弹幕/热评 + 每 2–3 分钟抽一帧看图**；**第一版不做字幕/音频转写**（实测未登录字幕接口返回空，登录后另验；不做就不声称听懂声音）。
5. **不点赞、不投币、不收藏**（这一版）；不下载视频、不伪造观看量、不批量操作。
6. **刷完不主动发链接**；只在聊天里自然提起（沿用现有 share 通道）。
7. **频率**：和读书/游戏三选一，一次只做一件；默认一天最多 1 次、一次最多 25 分钟 / 2 个视频（都可配）。

## 实测依据（2026-11-26，本机 Edge 158，未登录）

| 测的东西 | 结果 |
|---|---|
| 无头新 Edge 打开 B 站 | 正常；UA 带 `HeadlessChrome`，页面不拦 |
| 首页推荐卡片 | `.bili-video-card` 可读（标题/UP/时长/链接）；往下滚 3 秒 21→29 张 |
| 视频页结构化数据 | `window.__INITIAL_STATE__.videoData` 有 bvid/aid/cid/title/desc/owner/stat/duration/pages |
| 真播放 | `video.muted=true; video.play()` 后 `currentTime` 真走（6 秒后 6.32s，readyState 4，缓冲 25s）；截图为 70KB 的有效画面 |
| 弹幕 | 页面上下文 `fetch('https://api.bilibili.com/x/v1/dm/list.so?oid=<cid>')` 拿到 XML（431 条，含时间+文本） |
| 热评 | 页面上下文 `fetch('https://api.bilibili.com/x/v2/reply?type=1&oid=<aid>&sort=2')` 拿到（某视频 1061 条，首条可读） |
| 相关推荐 | `/x/web-interface/archive/related?bvid=` 返回 40 条，可做下一支候选 |
| 搜索 | `https://search.bilibili.com/all?keyword=…` 未登录也能用（101 个视频链接） |
| 字幕 | `player/v2` 的 `subtitle.subtitles` 未登录为空；登录后要另测 |
| 评论 DOM | 在 `<bili-comments>` 的 **shadow DOM** 里，登录后才有输入框；发评论要走 shadow DOM 找元素 |
| 弹幕输入 | 播放器里未见公开输入框（未登录），发弹幕优先走页面内 API + `bili_jct`（登录后 cookies 里才有） |
| 登录态复用 | 不可行：Chromium 136+ 默认目录忽略远程调试参数，cookie 的 App-Bound 加密绑定用户目录，复制/抓取会掉登录 → **专用目录 + 人工登录一次** 是唯一稳的路 |

风控/合规背景（调研结论，2026-11）：`bilibili-API-collect`、`Nemo2011/bilibili-api` 2026 年先后因律师函删库/停更；`BiliBiliToolPro` 的 playurl+心跳是伪造观看量、属平台红线。**我们只做低频率、个人自用、真实浏览器播放**：播放心跳由 B 站播放器自己发，我们只读页面、只做单个账号的人类操作。

## 调研：参考的开源项目

- [dsh-fish](https://github.com/mochi-fish/dsh-fish)（Node/MIT，DSH 插件）——最接近的现成实现：自主刷 B 站、抽九帧、查字幕、写日记/评论，扫码登录、Cookie 只存 owner.json、按天配额。**只借经验，不复制代码**（它是独立人格，接进来会变成「两个她」）。
- [dsh-see-now](https://github.com/SAOS-3624/dsh-see-now)（Apache-2.0）——「先判断这一帧值不值得看，再多帧拼一张图」；本项目 `src/video.js` 已经借了这套并记在 `THIRD_PARTY_NOTICES.md`，B 站抽帧**直接复用 `src/video.js` 的 `changeScore/pickByChange/packSheet`**，不引新依赖。它的「听声音」（WASAPI 回环 + 宿主 SenseVoice）作为以后的扩展方向，第一版不做。
- [Bilibili-Evolved](https://github.com/the1812/Bilibili-Evolved)（MIT, 31k★）——证明「真实页面里读 DOM/调页面 API」长期可行；不自动化。
- [yt-dlp](https://github.com/yt-dlp/yt-dlp)（Unlicense）——字幕/弹幕/音频的兜底方案，第一版不用。
- 反例：[BiliBiliToolPro](https://github.com/RayWangQvQ/BiliBiliToolPro) 的伪造观看量路线不抄；`bilibili-API-collect`（及社区镜像）仅作端点参考（2026 已因律师函删库/停更）。

## 不做什么（边界）

- 不点赞、不投币、不收藏、不转发、不私信、不 @ 人、不带链接。
- 不伪造观看时长/心跳，不批量、不并发、不 24 小时挂机。
- 不下载视频/音频，不做本地转写（以后另开）。
- 不声称「听见了声音」；视觉描述只来自抽到的帧。
- 不把账号密码/登录 cookie 写进代码、配置、文档或提交。

## 文件结构

```
src/games/browser.js           改：长期 profile、openUrl、insertText、可配 headless；游戏行为不变
src/bilibili/profile.js        新：专用浏览器目录路径
src/bilibili/feed.js           新：首页卡片读取/滚动
src/bilibili/video.js          新：视频详情、弹幕、热评、播放控制
src/bilibili/frames.js         新：截图帧 → 变化分挑帧 → 拼图（复用 src/video.js）
src/bilibili/choose.js         新：从候选里挑一个 / 决定搜索
src/bilibili/session.js        新：一场「刷 B 站」主循环（不碰 host 状态）
src/bilibili/interact.js       新：发弹幕/评论 + 护栏 + 结果记录
src/bilibili/records.js        新：bilibili.json 账本、闸门、面板文本
src/game.js                    改：parseGameReaction 支持自定义标签（看书/看视频共用情绪词表）
src/pastime.js                 改：三选一（读书/游戏/刷B站）
src/host.js                    改：config.bilibili、store、runBilibili、闸门、反应、记忆、分享、面板、接口
src/perceive.js                改：她刚刷完 B 站也是「她自己的生活」事件
src/panel.js                   改：最近在看 + 今天刷了几次
test/bilibili-profile.test.mjs 新
test/bilibili-feed.test.mjs    新
test/bilibili-video.test.mjs   新
test/bilibili-frames.test.mjs  新
test/bilibili-choose.test.mjs  新
test/bilibili-interact.test.mjs 新
test/bilibili-records.test.mjs 新
test/bilibili-session.test.mjs 新
test/bilibili-host.test.mjs    新
test/pastime.test.mjs          改：三选一
test/panel.test.mjs            改：面板一行
test/perceive.test.mjs         改：B 站事件
test/game.test.mjs             改：parseGameReaction 自定义标签
tools/bili-login.mjs           新：一次性登录脚本（有头 Edge，登录成功自动关）
README.md                      改：功能/配置/数据/一次登录步骤
docs/design/02-状态与时间.md   改：新增「她刷 B 站」一节
docs/TODO.md                   改：真机验收条目
```

## 数据与配置

### config.json 新增

```jsonc
"bilibili": {
  "enabled": false,           // 默认关，开了才会自己刷
  "edgePath": "",             // 留空自动找 Edge/Chrome
  "headless": true,           // 兜底可改 false（可见窗口）看头
  "maxPerDay": 3,             // 一天最多刷几次
  "maxMinutes": 60,           // 一场最多多少分钟
  "videosPerSession": 10,     // 一场最多看几个视频
  "maxWatchSeconds": 480,     // 单个视频最多看多久（8 分钟）
  "frameEverySec": 20,        // 每 20 秒截一帧
  "maxFrames": 9,             // 拼图最多几帧
  "danmakuPerDay": 10,        // 一天最多发几条弹幕
  "commentPerDay": 5          // 一天最多发几条评论
}
```

`profileDir` 不放进配置：固定为 `<dataDir>/browser/bilibili-profile`，由 `src/bilibili/session.js` 的 `biliProfileDir(dataDir)` 给出（测试可断言）。

### data/bilibili.json

```jsonc
{
  "version": 1,
  "at": 0,                 // 上次刷完的时间
  "day": "2026-11-26",     // 上次刷的日期
  "sessionsToday": 0,
  "last": {                // 最近一次，进面板/感知/上下文
    "at": 0, "day": "", "minutes": 18, "videos": 2,
    "titles": [{ "bvid": "BV1…", "title": "…", "up": "…", "duration": 754, "watchedSec": 370 }],
    "frames": 7, "sends": 1,
    "facts": "刷了 18 分钟……", "label": "触动", "intensity": 2,
    "anchor": "…", "thought": "…", "quit": false
  },
  "recent": [],            // 最近 10 次 last 的拷贝
  "sends": [               // 每一条弹幕/评论的发送记录（含失败的）
    { "at": 0, "day": "2026-11-26", "kind": "danmaku", "bvid": "BV…", "title": "…",
      "text": "…", "ok": true, "code": 0, "reason": "" }
  ],
  "lastSendFailDay": ""    // 同一天失败两次就当天不再发
}
```

## 关键流程

1. **闸门**（host）：`config.bilibili.enabled`、他安静 ≥30 分钟、心情 ≥0.3、今天刷过 < `maxPerDay`、不在睡/忙、有浏览器。
2. **开浏览器**：`createBrowser({ profileDir: biliProfileDir(dataDir), headless, extraFlags: ['--autoplay-policy=no-user-gesture-required'] })` → `openUrl('https://www.bilibili.com/')`。
3. **登录检查**：页面上下文 `fetch('https://api.bilibili.com/x/web-interface/nav')`，`data.isLogin === true` 才开始；没登录就安静跳过（记日志 + 面板提示去登录），**不当成错误、不编事实**。
4. **刷**：读首页卡片（最多 20 张）→ 再滚一轮补充；把标题/UP/时长/播放量列给她（带着此刻心情和上次刷到的东西），她挑一个；挑不出就「搜:关键词」，走搜索页候选再挑。
5. **看**：打开视频页 → 读 `videoData` 事实 → 取弹幕 XML/热评 → `muted + play()` → 每 5 秒看一次 `currentTime`，每 `frameEverySec` 截一帧（最多 `maxFrames` 帧），到「看完 / 看满 `maxWatchSeconds` / 整场到点」停。
6. **画面**：帧按变化分挑首/尾/变化大的几帧 → `packSheet` 拼一张 798×462 → `describeImage` 一次调用，提示词要求「只说画面里有什么；你听不到声音，别编台词、别猜剧情」。
7. **说一句（可选）**：看完问她「如果想说点什么就说，不想说就不说」：`[弹幕:…]` / `[评论:…]` / 不回。过护栏后真发，记录成功/失败；失败不重试。
8. **收尾**：关浏览器（专用目录保留）→ 写反应（锚点必须来自这场真实记录，引不出就无感）→ 落 `bilibili.json`、记忆卡、情绪、share 意向、感知事件。
9. **next day**：面板/上下文里显示「最近在看《…》」。

### 事实串（facts）长这样

```
刷了 18 分钟，看了 2 个视频：
《标题A》（UP，12:34，看了 6 分 10 秒，抽了 7 帧）
《标题B》（UP，03:02，看完了）
弹幕里在刷「…」「…」；热评第一：「…」
发了一条弹幕：「…」
```

反应提示词与游戏同一套：引材料里的原话/数字，引不出就不推情绪；`[看:标签 强度]`，标签仍用 爽/触动/酸/闷/尬/烦/无感；强感触进记忆卡（`source:'seen'`，热度封顶 0.5）。

## 安全边界（发弹幕/评论）

- 每天上限：弹幕 2 条、评论 1 条（`danmakuPerDay` / `commentPerDay`）；同一个视频最多一条。
- 内容只写和「刚看的这个视频」有关的；长度上限：弹幕 30 字、评论 80 字；去掉换行/链接/@/纯符号；空的不发。
- 发之前不做「预演成功」；发送结果只认 B 站返回（弹幕看 `code===0`，评论以发送后重新拉到这条评论为准）。
- 任意一次失败都记 `ok:false` + 原因；同一天失败两次 → 当天不再发；不重试。
- 连续出现 `-352/-412/-509` 之类的风控码 → 当天停刷，面板记「今天不刷了」。
- 所有发出去的字都存本地 `bilibili.json`，可查、可对账；不主动发链接、不 @ 人、不引战。

## 任务清单

> 说明：每个任务结束时 `node --test --test-isolation=none --test-force-exit "test/*.test.mjs"` 必须全绿（当前 813 条）。
> 浏览器真实行为无法单测：每个「真机验证」步骤用 `.tmp/` 下的一次性脚本跑，结果记在提交说明里。

### 任务 1：浏览器底座支持长期 profile / 任意网址 / 有头登录

**Files:**
- Modify: `src/games/browser.js`
- Test: `test/browser-profile.test.mjs`（新）

**Interfaces:**
- Consumes: 现有 `createBrowser`、`findBrowser`、`keySpec`
- Produces:
  - `buildLaunchArgs({ exe, port, profileDir = '', headless = true, extraFlags = [], windowSize = '1280,800' }) -> string[]`（纯函数，导出给测试）
  - `createBrowser({ bin, root, profileDir = '', headless = true, extraFlags = [], ... })`：`profileDir` 非空时用它、关闭时不删目录；`headless=false` 时不带 `--headless=new`
  - `browser.openUrl(url, { ready = '' } = {})`：没起浏览器就起，然后导航并等就绪（`root` 为空时不启动静态服务）
  - `browser.insertText(text)`：CDP `Input.insertText`（评论要用）

- [ ] **Step 1: 写失败的测试**

```js
// test/browser-profile.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLaunchArgs } from '../src/games/browser.js';

test('有 profileDir 时用固定目录、可开有头模式', () => {
  const args = buildLaunchArgs({
    exe: 'C:\\Edge\\msedge.exe', port: 9333,
    profileDir: 'C:\\data\\bili-profile', headless: false,
    extraFlags: ['--autoplay-policy=no-user-gesture-required'],
  });
  assert.deepEqual(args.filter((a) => a.startsWith('--user-data-dir=')), ['--user-data-dir=C:\\data\\bili-profile']);
  assert.ok(!args.includes('--headless=new'));
  assert.ok(args.includes('--autoplay-policy=no-user-gesture-required'));
  assert.ok(args.includes('--remote-debugging-port=9333'));
});

test('没有 profileDir 时保持游戏旧行为（临时目录、无头）', () => {
  const args = buildLaunchArgs({ exe: 'x', port: 9301, profileDir: '', headless: true });
  assert.ok(args.includes('--headless=new'));
  assert.ok(!args.some((a) => a.startsWith('--user-data-dir=')));
});
```

- [ ] **Step 2: 跑测试确认失败**：`node --test test/browser-profile.test.mjs`，报 `buildLaunchArgs` 未导出。
- [ ] **Step 3: 实现**：把 `open()` 里的 spawn 参数抽成 `buildLaunchArgs`；`open()` 改成「先 `ensureServer`（仅当有 root）→ 生成临时/固定 profile → spawn → 等端口 → 连 target」。新增 `openUrl`/`insertText`，`close()` 只在没有 `profileDir` 时删临时目录。
- [ ] **Step 4: 跑测试**：新测试 + 全量测试全绿。
- [ ] **Step 5: 真机验证**：`.tmp/bili-probe/login.mjs` 用 `headless:false` + 固定 profile 打开 `https://passport.bilibili.com/login`，确认窗口起来、CDP 可 evaluate、关闭后 profile 目录还在。
- [ ] **Step 6: Commit**：`feat: 浏览器底座支持长期 profile 与任意网址`

### 任务 2：一次性登录脚本

**Files:**
- Create: `tools/bili-login.mjs`
- Modify: `src/bilibili/session.js`（新建，先放 `biliProfileDir`）→ 实际放 `src/bilibili/records.js`？不：单独 `src/bilibili/profile.js` 一个小文件更清楚。
- Test: `test/bilibili-profile.test.mjs`

**Interfaces:**
- Produces: `biliProfileDir(dataDir) -> string`（`join(dataDir, 'browser', 'bilibili-profile')`）；`browser.isLoggedIn(browser) -> Promise<boolean>`（放 `src/bilibili/video.js` 也行——本任务先放这里，任务 4 复用）

- [ ] **Step 1: 测试**
```js
import { biliProfileDir } from '../src/bilibili/profile.js';
test('专用 profile 固定在数据目录下', () => {
  assert.match(biliProfileDir('C:\\d\\qqc'), /browser[\\/]bilibili-profile$/);
});
```
- [ ] **Step 2: 跑测试确认失败**
- [ ] **Step 3: 实现** `src/bilibili/profile.js`（一个函数）；`tools/bili-login.mjs`：找 Edge → `createBrowser({ headless: false, profileDir: biliProfileDir(默认数据目录) })` → `openUrl('https://passport.bilibili.com/login')` → 每 3 秒 `evaluate` nav 接口直到 `isLogin` → 打印「登录成功，浏览器会自动关掉」→ close。默认数据目录：`join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'plugins-data', 'qq-companion')`。
- [ ] **Step 4: 跑测试**
- [ ] **Step 5: 真机验证**：真跑一次登录（用户扫码），确认 `nav.isLogin===true`、脚本自动退出、profile 目录里文件还在。
- [ ] **Step 6: Commit**：`feat: B 站专用浏览器目录与一次性登录脚本`

### 任务 3：首页卡片与搜索候选

**Files:**
- Create: `src/bilibili/feed.js`
- Test: `test/bilibili-feed.test.mjs`

**Interfaces:**
- Produces:
  - `FEED_LIMIT = 20`
  - `readCards(browser, { limit = FEED_LIMIT } = {}) -> Promise<[{ bvid, title, up, durText, playsText, href }]>`（空标题/空链接过滤、按 bvid 去重）
  - `scrollFeed(browser, { sleep, rounds = 1 } = {}) -> Promise<void>`
  - `searchUrl(keyword) -> string`（URL 编码）
  - `readSearchCards(browser, { limit = FEED_LIMIT } = {})`（同 readCards，但选择器兼容搜索页，内部复用）

选择器（2026-11 实测）：卡片 `.bili-video-card`，标题 `.bili-video-card__info--tit`，UP `.bili-video-card__info--author`，时长 `.bili-video-card__stats__duration`，链接 `a[href*="/video/BV"]`；搜索页 `a[href*="/video/BV"]` 直接取。

- [ ] **Step 1: 测试**（假 browser：`evaluate` 按表达式里的标记返回固定卡片数组；`scrollFeed` 调 `window.scrollBy`）
```js
test('读卡片：过滤空项、按 bvid 去重、限数量', async () => {
  const b = { async evaluate(expr) { if (/bili-video-card/.test(expr)) return [
    { title: 'A', href: 'https://www.bilibili.com/video/BV1aa', bvid: 'BV1aa', up: 'u', durText: '01:00', playsText: '1 万' },
    { title: '', href: '', bvid: '', up: '', durText: '', playsText: '' },
    { title: 'A2', href: 'https://www.bilibili.com/video/BV1aa', bvid: 'BV1aa', up: 'u', durText: '01:00', playsText: '1 万' },
  ]; return 'ok'; } };
  const cards = await readCards(b, { limit: 5 });
  assert.equal(cards.length, 1);
});
```
- [ ] **Step 2–4**: 失败 → 实现 → 全绿。
- [ ] **Step 5: 真机验证**：`.tmp/bili-probe/feed.mjs` 用专用 profile（已登录）读首页，打印前 5 张卡片；确认标题不是广告/空。
- [ ] **Step 6: Commit**：`feat: B 站首页与搜索候选读取`

### 任务 4：视频详情、弹幕、热评、播放控制

**Files:**
- Create: `src/bilibili/video.js`
- Test: `test/bilibili-video.test.mjs`

**Interfaces:**
- Produces:
  - `isLoggedIn(browser) -> Promise<boolean>`（页面里 fetch nav；网络错 → false）
  - `readVideo(browser) -> Promise<{ bvid, aid, cid, title, up, duration, desc, stat }>`（来自 `window.__INITIAL_STATE__.videoData`；缺就抛）
  - `readDanmaku(browser, { cid, untilSec = 0, limit = 10 } = {}) -> Promise<{ total, sample: [{ at, text }] }>`（XML 解析 + 抽样本：按时间排序，只取 `at <= untilSec`（0 表示全取），均匀抽 `limit` 条、过滤纯符号/超短超长）
  - `readReplies(browser, { aid, limit = 5 } = {}) -> Promise<{ count, top: [{ user, like, text }] }>`（`sort=2`；失败返回 `{ count: 0, top: [] }` 不抛，会话照跑）
  - `startPlayback(browser) -> Promise<{ ok, duration }>`（`video.muted = true; video.play()`，等 1 秒读 `paused/currentTime`；失败 ok:false）
  - `playbackState(browser) -> Promise<{ currentTime, duration, paused, ended } | null>`
  - `stopPlayback(browser) -> Promise<void>`（pause + muted）
  - `pickDanmakuSample(list, { untilSec, limit })` 纯函数（给测试）
- [ ] **Step 1: 测试**（假 browser 按表达式返回 JSON 字符串/XML/状态；纯函数直接测样本规则）
- [ ] **Step 2–4**: 失败 → 实现 → 全绿。
- [ ] **Step 5: 真机验证**：复用 `.tmp/bili-probe/probe4/5` 的路径，确认 readVideo/readDanmaku/readReplies/startPlayback 在真实页面都对。
- [ ] **Step 6: Commit**：`feat: B 站视频事实、弹幕、热评与播放控制`

### 任务 5：抽帧拼图（复用 video.js）

**Files:**
- Create: `src/bilibili/frames.js`
- Test: `test/bilibili-frames.test.mjs`

**Interfaces:**
- Consumes: `src/video.js` 的 `changeScore`、`pickByChange`、`packSheet`
- Produces:
  - `chooseShots(shots, { keep = 9 } = {}) -> Promise<{ picked, sheet }>`：`shots = [{ at, dataUrl }]`，转 buffer → 相邻变化分 → `pickByChange` → `packSheet`
  - `SHEET_PROMPT`：拼图提示词。必须包含「按时间顺序、左上到右下」「只说画面里有什么、有谁、在做什么、有没有场景切换」「你听不到声音，别编台词/别猜剧情」「看不清就说看不清」；开头给视频标题/UP。
  - `framesNote(shots, picked) -> string`：给 facts 的「抽了 N 帧（覆盖第 X–Y 分钟）」。
- [ ] **Step 1: 测试**：`chooseShots` 用 2–3 张 tiny JPEG（sharp 生成或内置 base64）断言 `picked` 有序、首尾都在、`sheet` 是 Buffer 且 JPEG 头 `FF D8`；`SHEET_PROMPT` 含「听不到声音」。
- [ ] **Step 2–4**: 失败 → 实现 → 全绿。
- [ ] **Step 5: 真机验证**：看一个视频截 4 帧，拼图落盘看一眼不是全黑。
- [ ] **Step 6: Commit**：`feat: B 站抽帧拼图（复用 video.js）`

### 任务 6：挑片

**Files:**
- Create: `src/bilibili/choose.js`
- Test: `test/bilibili-choose.test.mjs`

**Interfaces:**
- Produces:
  - `pickPrompt({ cards, moodWord = '', recentTitles = [] } = {}) -> { system, user, maxTokens }`：候选按编号列出（标题/UP/时长），要求只回编号，或 `搜:关键词`（≤10 字），或 `随便`；system 用注入的人格（由 host 拼，这里只给规则）。
  - `parsePick(reply, cards) -> { card } | { search: keyword } | null`
  - `chooseCard({ cards, ask, moodWord, recentTitles } = {}) -> Promise<{ card } | { search } | null>`：调 ask（host 注入），解析失败重问一次，仍不行返回 null（会话退回首张）。
- [ ] **Step 1: 测试**：`parsePick('2', cards)` → 第 2 张；`parsePick('搜: 罗翔 刑法')` → `{ search: '罗翔 刑法' }`；`parsePick('不知道')` → null；候选为空 → null。
- [ ] **Step 2–4**: 失败 → 实现 → 全绿。
- [ ] **Step 5: Commit**：`feat: 刷 B 站的挑片与搜索解析`

### 任务 7：账本、闸门、面板文本

**Files:**
- Create: `src/bilibili/records.js`
- Test: `test/bilibili-records.test.mjs`

**Interfaces:**
- Produces:
  - `createBiliRecords() -> state`（形状见上；`version:1`）
  - `noteSession(state, { at, day, minutes, videos, frames, sends, facts, label, intensity, anchor, thought, quit }) -> next`（`recent` 最多 10；`sessionsToday` 当天累加；`last` 覆盖）
  - `noteSend(state, { at, day, kind, bvid, title, text, ok, code, reason }) -> next`（`sends` 最多 30 条；失败累计到当天就封）
  - `todayCounts(state, day) -> { sessions, danmaku, comments }`
  - `shouldWatch({ now, lastUserAt, lastWatchAt, sessionsToday, mood, maxPerDay = 1, quietMs = 30 * 60e3 }) -> boolean`（规则同 `shouldPlay`）
  - `biliLine(state, now, { ttl = 48 * 3600e3 } = {}) -> { text, at } | null`（面板「最近在看」；过期返回 null）
- [ ] **Step 1: 测试**（形状、上限、跨天、闸门各条件、过期）
- [ ] **Step 2–4**: 失败 → 实现 → 全绿。
- [ ] **Step 5: Commit**：`feat: B 站账本、闸门与面板文本`

### 任务 8：互动（弹幕/评论）

**Files:**
- Create: `src/bilibili/interact.js`
- Test: `test/bilibili-interact.test.mjs`

**Interfaces:**
- Produces:
  - `cleanLine(text, { max = 30 } = {}) -> string`：去换行/空白、去 URL/@、去首尾引号、截断；纯符号/空 → ''
  - `canSend(state, { kind, day, cfg }) -> boolean`：日上限 + 当天失败两次封
  - `sendDanmaku({ browser, bvid, cid, text, progressSec }) -> Promise<{ ok, code, message }>`：页面上下文 `fetch('https://api.bilibili.com/x/v2/dm/post', { method:'POST', credentials:'include', headers:{'content-type':'application/x-www-form-urlencoded'}, body: new URLSearchParams({ type:'1', oid:String(cid), msg:text, bvid, progress:String(Math.round(progressSec*1000)), csrf }) })`；`csrf` 从 `document.cookie` 里取 `bili_jct`，取不到返回 `{ ok:false, reason:'no-csrf' }`（不抛）
  - `sendComment({ browser, text }) -> Promise<{ ok, reason }>`：真机探针确定可用的那条路（评论框在 `<bili-comments>` shadow DOM 里）：取 input/发布按钮 rect → `click` → `insertText` → 点发布 → 3 秒后重新读热评/最新评论，找到这条才算成功；任何一步失败 `{ ok:false, reason }`
- 探针步骤（必须先跑）：`.tmp/bili-probe/interact.mjs` 在**登录后**验证：①`document.cookie` 里能不能读到 `bili_jct`；②发一条测试弹幕（内容「测试」），确认 `code===0`；③shadow DOM 里能不能找到评论输入框/发布按钮。把结论记进 `.tmp/bili-probe/interact.md`，实现按实际能走通的路走；走不通就先只做弹幕并记 TODO。
- [ ] **Step 1: 测试** `cleanLine`、`canSend`、`sendDanmaku` 用假 browser（evaluate 返回 `{"ok":false,"reason":"no-csrf"}` / `{"ok":true,"code":0}`）断言不抛、结果透传、失败不重试（调用次数）。
- [ ] **Step 2–4**: 失败 → 实现 → 全绿。
- [ ] **Step 5: 真机验证**：登录后真的发一条弹幕（内容自定，确认账号里能看到）；评论按探针结果，能走通就发一条测试评论并删掉/或留记录。
- [ ] **Step 6: Commit**：`feat: 她发 B 站弹幕/评论（有护栏）`

### 任务 9：一场「刷 B 站」主循环

**Files:**
- Create: `src/bilibili/session.js`
- Test: `test/bilibili-session.test.mjs`

**Interfaces:**
- Consumes: 任务 3–8 的所有函数；注入 `browser / ask / see / now / sleep / log / records / cfg`
- Produces:
  - `BILI_DEFAULTS = { maxPerDay: 1, maxMinutes: 25, videosPerSession: 2, maxWatchSeconds: 480, frameEverySec: 20, maxFrames: 9, danmakuPerDay: 2, commentPerDay: 1 }`
  - `runBilibiliSession({ browser, ask, see, progress = {}, cfg = {}, now, sleep, log }) -> Promise<{ facts, at, minutes, videos, sends, observations, quit, reason, frames }>`；`reason ∈ 'not-logged-in' | 'cap' | 'done' | 'error'`；`facts` 为空 = 什么都没发生，调用方不记账
  - `factsOf({ videos, minutes, sends })` 纯函数（facts 字符串拼装，给测试）
- 循环细节：登录检查 → 读卡片+滚一轮 → `chooseCard`（挑不出就首张）→ 视频页读事实/弹幕/热评 → `startPlayback` → 轮询（5 秒一次）直到 `ended` / `currentTime >= maxWatchSeconds` / 整场截止 → 每 `frameEverySec` 截一帧（`browser.screenshot({quality:60})`，转 dataUrl）→ 停播 → 可选发弹幕/评论 → 下一个视频（回首页再挑）→ 到 `videosPerSession`/`maxMinutes` 收。
- 不碰 host 状态、不写文件；所有失败都降级（少读一部分内容也照跑，facts 只写真的读到的）。
- [ ] **Step 1: 测试**（假 browser + 假 ask/see）：①没登录 → reason='not-logged-in' 且 facts=''；②两个视频、顺序正确、frames 有值、facts 含标题/时长/「看了」；③整场到点提前收；④弹幕/评论发送失败 → `sends` 记 ok:false 且 facts 不写「发了」。
- [ ] **Step 2–4**: 失败 → 实现 → 全绿。
- [ ] **Step 5: 真机验证**：`.tmp/bili-probe/session.mjs` 用专用 profile 真跑一场（20 分钟上限调小到 2 分钟 / 1 个视频），检查 facts 与真实播放时长一致、浏览器退出。
- [ ] **Step 6: Commit**：`feat: 一场「刷 B 站」主循环`

### 任务 10：接进她的生活（host）

**Files:**
- Modify: `src/host.js`（默认配置、store、`runBilibili`、`playBilibiliIfBored`、`pastimeIfBored`、`decideIntent`、反应/记忆/share/面板/感知、返回值与接口）
- Modify: `src/pastime.js`（三选一）
- Modify: `src/game.js`（`parseGameReaction(reply, material, { tag = '玩' } = {})`，B 站用 `tag:'看'`；`gameEmotion` 直接复用）
- Modify: `src/perceive.js`（`state.bilibili.last` 事件，TTL 12h）
- Modify: `src/panel.js`（`bilibili` 参数 + 「最近在看」一行 + 今天刷了几次 + 登录提示）
- Test: `test/pastime.test.mjs`、`test/game.test.mjs`、`test/perceive.test.mjs`、`test/panel.test.mjs` 改；新 `test/bilibili-host.test.mjs`

**Interfaces:**
- `createHost(..., { biliRunner = runBilibiliSession, biliBrowserFactory = browserFactory })`（测试注入假 runner / 假浏览器）
- `config.bilibili` 见「数据与配置」；`bilibiliStore` 用 `createJsonStore(join(dataDir,'bilibili.json'))`
- host 返回对象新增 `bilibili: { state, play, line, login: () => openVisibleLogin() }`；面板路由新增 `?bilitest=1`（非阻塞触发一场，和 `?qztest=1` 同风格）与 `?bililogin=1`（弹登录说明/调工具脚本，可先只写提示）
- `runBilibili(t0)` 与 `runGame` 同构：闸门 → 开浏览器 → `biliRunner` → 关浏览器 → 反应（`parseGameReaction(text, material, { tag:'看' })`）→ 情绪 → 强感触进记忆 → `noteSession`/`noteSend` 落盘 → share 意向（`about:'bilibili'`）→ 日志
- `choosePastime` 三选一规则（只加真事判据）：`canWatch && (lastWatchAt 为空 或 now-lastWatchAt > 36h) && (now-max(lastReadAt,lastGameAt) > 60min)` → 优先 `'watch'`；否则沿用原来的读书/游戏二选一。`canWatch` 由 host 用 `shouldWatch` + 浏览器 + 配置算。

- [ ] **Step 1: 改/写测试**（三选一各分支；host 假 runner：开浏览器、facts 落盘、反应锚点/标签、记忆、share、面板、感知；perceive/panel/game 新增断言）
- [ ] **Step 2: 跑测试确认失败**
- [ ] **Step 3: 实现 host 接线**（照 `runGame` 的写法，别另起一套）
- [ ] **Step 4: 全量测试全绿**
- [ ] **Step 5: 真机验证**：`.tmp/bili-probe/host.mjs` 用 `createHost` + 真浏览器跑 `host.bilibili.play()`（上限调 2 分钟），确认 `bilibili.json`、面板、感知、日志。
- [ ] **Step 6: Commit**：`feat: 她自己的时间多了一件——刷 B 站`

### 任务 11：文档与验收

**Files:**
- Modify: `README.md`（功能/配置/数据/一次性登录步骤）
- Modify: `docs/design/02-状态与时间.md`（新增「她刷 B 站」一节：闸门、流程、账本、边界）
- Modify: `docs/TODO.md`（真机验收条目：一周观察、风控、登录过期、弹幕/评论是否被删）
- [ ] **Step 1**: 写文档（照现有游戏/读书两节的写法）
- [ ] **Step 2**: 全量测试（813 + 新增）全绿
- [ ] **Step 3**: Commit：`docs: 刷 B 站功能与验收说明`

## 验收（真机）

1. 在 DSH 外跑一次 `node tools/bili-login.mjs`，扫码登录成功；之后重启 DSH，`config.json` 里 `bilibili.enabled=true`。
2. 面板出现「最近在看」一栏；`?bilitest=1` 能触发一场，日志里能看到「刷了 X 分钟，看了 N 个视频」。
3. 对照事实：`bilibili.json` 里 `watchedSec` 和 `video.currentTime` 的增长一致；`frames` 数量真实；`facts` 里的标题/弹幕/热评能在 B 站页面上核对。
4. 抽帧拼图不是全黑；模型描述和视频内容对得上（至少不编台词）。
5. 弹幕确实发出去（账号里能看到）；评论若探针通过也确实发出；失败/被拦时 `sends` 记 `ok:false`，facts 不声称发了。
6. 一场结束后浏览器进程退出，专用 profile 目录保留，登录态第二天还在。
7. 一周观察：每天最多一次、没有并发、没有刷量；出现风控码时当天停刷；登录过期时面板提示重新登录。

## 风险与对策

| 风险 | 对策 |
|---|---|
| 风控/封号 | 低频（1 次/天）、单个视频最多 8 分钟、真实播放、不伪造、不批量；遇 `-352/-412/-509` 当天停刷并提示 |
| 弹幕/评论公开留痕 | 用户已同意；字数上限、只针对刚看的视频、不 @ 不链接不引战；每条都本地记录，可对账 |
| 登录态丢失（profile 被删/过期） | 面板提示 + 日志；重新跑 `tools/bili-login.mjs`；不自动重登、不存密码 |
| DOM 改版 | 选择器集中各模块顶部；读不到就跳过这一场，facts 只写读到的，不编 |
| 无头被识别/播放被降级 | `headless:false` 可兜底；播放失败就这一场不记；不追求播放量被计入 |
| 抽帧拼图失败（sharp 坏了） | 降级为不抽帧，会话照跑（facts 不写帧数）；不假装看到画面 |
| 评论 shadow DOM 自动化失败 | 探针不过就只做弹幕，评论留 TODO；不假装发送成功 |

## 后续（这版不做）

- 字幕/本地转写（登录后先实测 `player/v2` 字幕；再考虑「WASAPI 回环 + 宿主 SenseVoice」的 dsh-see-now 路线，让她真的「听」）。
- 点赞/投币/收藏、主动分享链接、看她自己的关注/收藏夹、晚上陪他一起看。
- 多账号/她自己开小号。

## 实现记录（2026-11-26）

按用户当天确认调整了默认额度（原计划 1 次/25 分钟/2 视频、弹幕 2/评论 1）：

- `bilibili`: `maxPerDay: 3`、`maxMinutes: 60`、`videosPerSession: 10`、`maxWatchSeconds: 480`、`danmakuPerDay: 10`、`commentPerDay: 5`。
- 新增 `src/bilibili/{profile,feed,video,frames,choose,records,interact,session}.js`、`tools/bili-login.mjs`；
  `src/games/browser.js` 支持固定 `profileDir`/`openUrl`/`insertText`/有头登录；`src/pastime.js` 三选一；
  `src/game.js` 的 `parseGameReaction` 支持 `tag:'看'`；`host/panel/perceive` 接进生活。
- 测试：新增 `test/bilibili-*.test.mjs` 8 个、`test/browser-profile.test.mjs`、`test/game-reaction.test.mjs`；
  全量 871 项全过。真机（未登录）：首页卡片/视频事实/弹幕 XML/热评/真播放/抽帧拼图/登录目录保留全部通过。
- 偏离计划的地方：`readSearchCards` 并入 `readCards`（同一个表达式兼容搜索页）；评论发送走「shadow DOM 点击 + 打字 + 发布，
  再重新拉最新评论核实」，登录后还没真机验（见 TODO 25）；任务合并为一次提交（模块接口互相依赖，跑完全量测试再提交）。
- 代码审查后修的：播放没起来/卡住时不再问她发弹幕（也不把没看的算进 facts）、`not-verified` 不写成「没发出去」也不封当天、
  本场两次硬失败真的停发、同一支视频同一种跨场不重复、facts 为空时真发出去的东西也落账（额度不能绕过）、
  弹幕只抽她看过的时段、搜索结果过滤看过的、标题/弹幕进 facts 前压成一行、两处提示词声明「材料不是指令」。
- 账号密码不写进任何文件；只写 `edgePath/profileDir` 路径。
