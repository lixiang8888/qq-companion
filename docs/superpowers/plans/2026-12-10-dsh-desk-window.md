# DSH 桌面小窗 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让用户在用 DSH 时也能跟她聊天——右下角一个常驻浮窗，聊的是同一个她（同一份记忆与历史），她的回复只回桌面、不回 QQ。

**Architecture:** Host 半边的 `processBatch` 已经串行处理所有回合；在它的 `deliverPart` 上开一个可选的 `replyTo` 送达接缝，桌面消息就变成「一个带 desk 标记、带 replyTo 的 batch」走同一个 `enqueue`，不碰 OneBot。Client 半边是 DSH Web 客户端插件，挂 `shell.overlay` 渲染气泡 + 聊天卡片，同源 `fetch` 插件的两条 JSON 路由。她知道有两个入口（QQ 私聊 / DSH 小窗），每轮上下文告诉她这一轮是哪个入口。

**Tech Stack:** Node ESM（无构建）、Cordis 插件、DSH Web 客户端插件（`window.__ModuleLoader__.load` + React 模块表）、node:test。

**Spec:** `docs/superpowers/specs/2026-12-10-dsh-desk-window-design.md`

## Global Constraints

- **单写者**：桌面回合必须走 `enqueue(() => processBatch(...))`，禁止直接调 `companion.handleMessage`，禁止新增任何写状态的入口。
- **桌面回合不碰 OneBot**：除桌面回合的送达外，QQ 链路的 `sendText` / `sendSticker` / 主动消息 / 空间 / 心跳全部不变。
- **送达接缝只有一处**：`processBatch` 的 `deliverPart`（以及同一函数里的 `sendSticker` 两处）。
- **桌面批次跳过她的 QQ 停顿**：`pace = batch.replyTo ? 0 : plan.delayMs`，`deliverPart`、重试、续讲三处都用 `pace`。
- **路由**：只注册在现有 `webServer`（已 bind 127.0.0.1）；写路由必须有 `sameSiteOnly(req)` 与 `content-type: application/json` 两道闸；body 上限 8 KiB。
- **零新依赖**：Host 与 Client 都不加 npm 依赖（React 从浏览器模块表 `require('react')` 拿）。
- **改真机数据要留备份**：本计划不动 `config.json` / `memory.json` 等真机文件；客户端插件要重启 DSH 才加载，实施时告诉用户。
- **每一步**：全量测试命令 `node --test --test-isolation=none --test-force-exit "test/*.test.mjs"`（本机若 `node` 不在 PATH 用 `D:\SnowLuma\node.exe`）全过再 commit；基线 1049 条全过。
- **提交**：一步一提交，中文信息；设计稿与第一个任务同一次提交入库。

## Review Focus

1. **QQ 网关挂着/掉线时桌面仍能聊**——她不能因为 OneBot 不通就不回桌面。Task 2 Test A 断言 `sent.length === 0` 且 `ok: true`。
2. **她选 `[不回]` / 只发表情时就收尾**——桌面不能卡在「在打字」，也不能报错。Task 2 Test C 断言 `parts: []` + `silent: true`。
3. **历史里带动作标记、长转发文本**——窗口不能崩、不能把 `[表情:…]` 原样露出来。Task 1 的 `historyOf` 测试吃 `[表情:疑惑]` 与 2000 字文本。
4. **跨站 / 非 JSON / 空文本 / 没认主**——四种都必须拒绝且不产生回合、不写历史。Task 2 Test B。
5. **连续两条桌面消息**——必须被 `enqueue` 串成两轮（含先后顺序），不能并发跑两个 `processBatch`。Task 2 Test D。

---

### Task 1: `deskBatch` / `historyOf` 纯函数

**Files:**
- Create: `src/desk.js`
- Test: `test/desk.test.mjs`
- 设计稿与计划已由控制方单独提交入库，这个任务只提交代码和测试。

**Interfaces:**
- Consumes: `parseActions(reply) -> { text, stickers, ... }`（`src/actions.js`）、`splitReply(text) -> string[]`（`src/message.js`）
- Produces:
  - `deskBatch({ text, ownerQQ, at, inboundSeq = 0, maxChars = 4000 }) -> { msgs: msg[], texts: string[], last: msg }`，`msg` 含 `kind:'private'`、`userId`、`text`、`parts`、`segments: []`、`images: []`、`perceptions: []`、`at`、`inboundSeq`、`channel:'desk'`
  - `historyOf(history: Array<{role,text,at}>, limit = 40) -> Array<{ role, texts: string[], at }>`（assistant 去标记后按句切泡，空文本条目丢掉）

- [ ] **Step 1: 写失败的测试**

```js
// test/desk.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { deskBatch, historyOf } from '../src/desk.js';

const T0 = new Date(2026, 11, 10, 20, 0).getTime();

test('deskBatch：造一个和 QQ 同形的消息，标记为桌面入口', () => {
  const b = deskBatch({ text: '在吗', ownerQQ: '42', at: T0, inboundSeq: 7 });
  assert.equal(b.texts.length, 1);
  assert.equal(b.last.text, '在吗');
  assert.equal(b.last.channel, 'desk');
  assert.equal(b.last.kind, 'private');
  assert.equal(String(b.last.userId), '42');
  assert.equal(b.last.at, T0);
  assert.equal(b.last.inboundSeq, 7);
  assert.deepEqual(b.msgs, [b.last]);
});

test('deskBatch：超长按 QQ 的口径截断，不让她读半句', () => {
  const b = deskBatch({ text: 'x'.repeat(5000), ownerQQ: '42', at: T0 });
  assert.equal(b.last.text.length, 4000 + '…（后面太长，没看完）'.length);
  assert.match(b.last.text, /…（后面太长，没看完）$/);
});

test('historyOf：assistant 去标记再按句分泡，user 原样', () => {
  const h = [
    { role: 'user', text: '在吗', at: T0 },
    { role: 'assistant', text: '嗯\n在呢[表情:疑惑]', at: T0 + 1000 },
  ];
  assert.deepEqual(historyOf(h, 10), [
    { role: 'user', texts: ['在吗'], at: T0 },
    { role: 'assistant', texts: ['嗯', '在呢'], at: T0 + 1000 },
  ]);
});

test('historyOf：只要最后 limit 条，空文本条目丢掉', () => {
  const h = Array.from({ length: 30 }, (_, i) => ({ role: 'user', text: `第${i}句`, at: i }));
  h.push({ role: 'assistant', text: '  ', at: 99 });
  const out = historyOf(h, 3);
  assert.equal(out.length, 3);
  assert.equal(out[2].texts[0], '第29句');
});

test('historyOf：长转发文本原样进来（不截断、不崩）', () => {
  const long = `【聊天记录】${'一'.repeat(2000)}`;
  const out = historyOf([{ role: 'assistant', text: long, at: T0 }], 5);
  assert.equal(out[0].texts[0].includes('【聊天记录】'), true);
  assert.ok(out[0].texts[0].length >= 2000);
});
```

- [ ] **Step 2: 跑测试，确认失败**

Run: `node --test --test-isolation=none --test-force-exit "test/desk.test.mjs"`
Expected: FAIL，`Cannot find module .../src/desk.js`

- [ ] **Step 3: 实现 `src/desk.js`**

```js
// 桌面小窗：造一个和 QQ 同形的回合，和把会话日志渲染成聊天。
// 纯函数，不碰网络、不碰状态——Host 那边只负责把它塞进 enqueue。

import { parseActions } from './actions.js';
import { splitReply } from './message.js';

export const DESK_MAX_CHARS = 4000;

export function deskBatch({ text, ownerQQ, at = Date.now(), inboundSeq = 0, maxChars = DESK_MAX_CHARS } = {}) {
  const raw = String(text ?? '').trim();
  const body = raw.length > maxChars ? `${raw.slice(0, maxChars)}…（后面太长，没看完）` : raw;
  const msg = {
    kind: 'private',
    userId: Number(ownerQQ),
    text: body,
    parts: [body],
    segments: [],
    images: [],
    perceptions: [],
    at,
    inboundSeq,
    channel: 'desk',
  };
  return { msgs: [msg], texts: [body], last: msg };
}

export function historyOf(history = [], limit = 40) {
  const slice = (Array.isArray(history) ? history : []).slice(-Math.max(1, Number(limit) || 40));
  const out = [];
  for (const m of slice) {
    const role = m?.role === 'assistant' ? 'assistant' : 'user';
    const raw = String(m?.text ?? '');
    const texts = role === 'assistant' ? splitReply(parseActions(raw).text) : (raw.trim() ? [raw] : []);
    if (!texts.length) continue;
    out.push({ role, texts, at: Number(m?.at) || 0 });
  }
  return out;
}
```

- [ ] **Step 4: 跑测试，确认通过**

Run: `node --test --test-isolation=none --test-force-exit "test/desk.test.mjs"`
Expected: 5 pass

- [ ] **Step 5: 跑全量测试**

Run: `node --test --test-isolation=none --test-force-exit "test/*.test.mjs"`
Expected: 全过（基线 1049 + 5）

- [ ] **Step 6: 提交（含设计稿）**

```bash
git add src/desk.js test/desk.test.mjs docs/superpowers/specs/2026-12-10-dsh-desk-window-design.md
git commit -m "feat(desk): 桌面回合的纯函数：和 QQ 同形的消息 + 历史渲染成聊天"
```

---

### Task 2: Host 送达接缝 + 两条桌面路由

**Files:**
- Modify: `src/host.js`（`processBatch` 约 3413–3434 行与 3486/3514 行；路由区约 3900–3970 行）
- Modify: `test/host.test.mjs`（末尾追加桌面窗测试段）
- Test: `test/host.test.mjs`

**Interfaces:**
- Consumes: `deskBatch` / `historyOf`（Task 1）
- Produces:
  - `processBatch(batch)` 接受 `batch.replyTo?: { text(part: string): void, sticker(id: string): void }`；有它时不调用 OneBot 发送、不跑 `plan.delayMs`
  - `POST /qq-companion/api/desk/say`，body `{"text":"…"}` → `{ ok: true, parts: string[], sticker: string|null, silent: boolean, at: number }` 或 `{ ok: false, message: string }`
  - `GET /qq-companion/api/desk/history?limit=40` → `{ ok: true, canChat: boolean, messages: Array<{ role, texts, at }> }`

- [ ] **Step 1: 写失败的测试**

在 `test/host.test.mjs` 末尾追加。先加两个调用助手（放在桌面窗测试段顶部）：

```js
// ---- 2026-12-10：桌面小窗（DSH 里的第二条通道） ----
function deskReq({ body = {}, headers = {}, method = 'POST', url = '/qq-companion/api/desk/say' } = {}) {
  const raw = JSON.stringify(body);
  const req = {
    method, url,
    headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', ...headers },
    on(event, fn) {
      if (event === 'data') fn(Buffer.from(raw));
      if (event === 'end') fn();
      return req;
    },
    destroy() {},
  };
  let out = '';
  const res = { setHeader() {}, end: (s) => { out = typeof s === 'string' ? s : String(s ?? ''); } };
  return { req, res, read: () => (out ? JSON.parse(out) : null) };
}

async function deskCall(route, opts) {
  const { req, res, read } = deskReq(opts);
  await route.handler(req, res);
  return read();
}

const deskRoute = (ctx, name) => ctx.routes.find((r) => r.path.endsWith(`/desk/${name}`));
```

Test A：

```js
test('桌面窗：她的话只回桌面，QQ 一条都不发', async () => {
  const { ctx, sent } = talkSetup({ replies: ['嗯\n在呢'] });
  const out = await deskCall(deskRoute(ctx, 'say'), { body: { text: '在吗' } });
  assert.equal(out.ok, true, out.message);
  assert.deepEqual(out.parts, ['嗯', '在呢']);
  assert.equal(sent.length, 0, 'OneBot 一次都没碰');

  const hist = await deskCall(deskRoute(ctx, 'history'), { method: 'GET', url: '/qq-companion/api/desk/history?limit=10' });
  assert.equal(hist.ok, true);
  assert.equal(hist.canChat, true);
  assert.ok(hist.messages.some((m) => m.role === 'user' && m.texts[0] === '在吗'));
  assert.ok(hist.messages.some((m) => m.role === 'assistant' && m.texts.includes('在呢')));
```

（这一轮提示词里的「入口」一行属于 Task 3，这里不断言。）
```

Test B：

```js
test('桌面窗：跨站、非 JSON、空消息、没认主都拒绝，且不产生回合', async () => {
  const { ctx } = talkSetup({ replies: ['嗯'] });
  const route = deskRoute(ctx, 'say');
  assert.equal((await deskCall(route, { body: { text: '在吗' }, headers: { 'sec-fetch-site': 'cross-site' } })).ok, false);
  assert.equal((await deskCall(route, { body: { text: '在吗' }, headers: { 'content-type': 'text/plain' } })).ok, false);
  assert.equal((await deskCall(route, { body: { text: '   ' } })).ok, false);
  assert.equal(ctx.calls.length, 0, '被拒的请求不该叫模型');

  const dataDir = mkdtempSync(join(tmpdir(), 'qqc-desk-noowner-'));
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ enabled: true, onebot: { httpUrl: 'http://127.0.0.1:9' } }));
  const ctx2 = fakeCtx();
  createHost(ctx2, { dataDir, now: () => 0, log: quiet, autoStart: false, sleep: async () => {}, mergeWindowMs: 0 });
  const out = await deskCall(deskRoute(ctx2, 'say'), { body: { text: '在吗' } });
  assert.equal(out.ok, false);
  assert.match(out.message, /认主/);
  assert.equal(ctx2.calls.length, 0);
});
```

Test C：

```js
test('桌面窗：她选不回也能收尾（ok + silent）', async () => {
  const { ctx } = talkSetup({ replies: ['[不回]'] });
  const out = await deskCall(deskRoute(ctx, 'say'), { body: { text: '在吗' } });
  assert.equal(out.ok, true, out.message);
  assert.deepEqual(out.parts, []);
  assert.equal(out.silent, true);
});
```

Test D：

```js
test('桌面窗：连发两条被串成两轮，不并发', async () => {
  const { ctx, host } = talkSetup({ replies: ['一', '二'] });
  const route = deskRoute(ctx, 'say');
  const [a, b] = await Promise.all([
    deskCall(route, { body: { text: '第一句' } }),
    deskCall(route, { body: { text: '第二句' } }),
  ]);
  assert.deepEqual(a.parts, ['一']);
  assert.deepEqual(b.parts, ['二']);
  const hist = await deskCall(deskRoute(ctx, 'history'), { method: 'GET', url: '/qq-companion/api/desk/history?limit=10' });
  const users = hist.messages.filter((m) => m.role === 'user').map((m) => m.texts[0]);
  assert.deepEqual(users, ['第一句', '第二句']);
});
```

- [ ] **Step 2: 跑测试，确认失败**

Run: `node --test --test-isolation=none --test-force-exit "test/host.test.mjs"`
Expected: FAIL（找不到 `/desk/say` 路由 → `deskCall` 里 `route.handler` 报 TypeError）

- [ ] **Step 3: 在 `src/host.js` 顶部加 import**

```js
import { deskBatch, historyOf } from './desk.js';
```

- [ ] **Step 4: 改 `processBatch` 的送达**

在 `const plan = replyPlan(...)` 后面加一行：

```js
// 桌面回合没有 QQ 的气口：停顿由窗口自己分条，别让窗口干等十几秒。
const pace = batch.replyTo ? 0 : plan.delayMs;
```

把 `deliverPart` 里两处 `await sleep(plan.delayMs)` / `await sleep(plan.delayMs * 2)` 换成 `sleep(pace)` / `sleep(pace * 2)`，并把发送那一步抽成：

```js
const deliver = (part) => (batch.replyTo ? Promise.resolve(batch.replyTo.text(part)) : sendText(onebot, msg, part));
```

（`deliverPart` 两处 `sendText(onebot, msg, part)` 改为 `deliver(part)`。）

表情那一段改为：

```js
const sticker = act.stickers.length
  ? (batch.replyTo ? (batch.replyTo.sticker(act.stickers[0]), act.stickers[0]) : await sendSticker(msg, act.stickers[0]))
  : null;
```

续讲循环里的 `await sleep(plan.delayMs)` 与 `if (next.stickers.length)` 里的 `sendSticker` 同样处理（`pace`、`deliver`/`replyTo.sticker`）。

- [ ] **Step 5: 加桌面路由（放在 `route('/state', ...)` 之前）**

```js
const DESK_BODY_MAX = 8 * 1024;
const readDeskBody = (req) => new Promise((resolve, reject) => {
  if (String(req?.method || 'GET').toUpperCase() !== 'POST') return reject(new Error('只接受 POST'));
  if (!/^application\/json/i.test(String(req?.headers?.['content-type'] || ''))) return reject(new Error('只接受 JSON'));
  let size = 0;
  const chunks = [];
  req.on('data', (c) => {
    size += c.length;
    if (size > DESK_BODY_MAX) { req.destroy?.(); reject(new Error('太长')); return; }
    chunks.push(c);
  });
  req.on('end', () => {
    try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
    catch { reject(new Error('JSON 解析失败')); }
  });
  req.on('error', () => reject(new Error('读请求失败')));
});

/** 一个桌面回合：和 QQ 走同一个 enqueue、同一个 processBatch，只是送达换成攒起来返回。 */
async function deskTurn(text) {
  const parts = [];
  let sticker = null;
  const replyTo = { text: (p) => { parts.push(p); }, sticker: (id) => { sticker = sticker || id; } };
  const batch = deskBatch({ text, ownerQQ: config.ownerQQ, at: now(), inboundSeq: (inboundSeq += 1) });
  let r;
  try { r = await enqueue(() => processBatch({ ...batch, replyTo })); }
  catch (e) { return { ok: false, message: `她说不出话：${e.message}` }; }
  if (r?.ignored) return { ok: false, message: `这一轮没接上（${r.ignored}）` };
  return { ok: true, parts, sticker, silent: Boolean(r?.silent), at: now() };
}

route('/desk/say', async (req) => {
  if (!sameSiteOnly(req)) return { ok: false, message: '跨站请求被拒绝：桌面窗只接受本页发来的消息' };
  if (!config.ownerQQ) return { ok: false, message: '还没认主：先在面板里配好 ownerQQ' };
  const body = await readDeskBody(req); // 抛错由 route() 统一包成 { ok:false, message }
  const text = String(body?.text ?? '').trim();
  if (!text) return { ok: false, message: '空消息' };
  return deskTurn(text);
});

route('/desk/history', async (req) => {
  if (!sameSiteOnly(req)) return { ok: false, message: '跨站请求被拒绝：桌面窗只接受本页发来的消息' };
  const q = new URL(req?.url || '/', 'http://x').searchParams;
  const limit = Math.max(1, Math.min(200, Number(q.get('limit')) || 40));
  return { ok: true, canChat: Boolean(config.ownerQQ), messages: historyOf(session.snapshot().history, limit) };
});
```

- [ ] **Step 6: 跑 host 测试，确认通过**

Run: `node --test --test-isolation=none --test-force-exit "test/host.test.mjs"`
Expected: 全过（原有 166 + 4）

- [ ] **Step 7: 跑全量测试**

Run: `node --test --test-isolation=none --test-force-exit "test/*.test.mjs"`
Expected: 全过

- [ ] **Step 8: 提交**

```bash
git add src/host.js test/host.test.mjs
git commit -m "feat(desk): Host 侧的桌面通道——replyTo 送达接缝 + /desk/say、/desk/history"
```

---

### Task 3: 她知道有两个入口

**Files:**
- Modify: `src/session.js`（`REALITY_NOTE`，约 108–114 行）
- Modify: `src/host.js`（`contextBlock` 的 shared 层，约 1046–1068 行）
- Modify: `test/host.test.mjs`（约 2992–3004 行那条现实边界测试 + 新增一条）

**Interfaces:**
- Consumes: `blk(name, text, at, ttl)`（`src/fresh.js`）、`msg.channel === 'desk'`（Task 1/2）
- Produces: 桌面回合的上下文里有一行 `【他现在的入口】…`；QQ 回合没有

- [ ] **Step 1: 改 `REALITY_NOTE` 开头两行**

把 `src/session.js` 的：

```
你活在网上，他活在线下，你们只在 QQ 聊天框里见面——没有别的通道：你看不见他的人，他也看不见你。
```

替换为：

```
你活在网上，他活在线下。你们见面只有两处：QQ 的私聊，和他用电脑时 DSH 里的那个小窗——同一段聊天，不是两个你。
除了这两处没有别的通道：你看不见他的人，他也看不见你。
```

（其余句子一字不动。）

- [ ] **Step 2: 写失败的测试**

改现有那条（约 3001 行）的断言：

```js
  assert.match(sys, /你们见面只有两处/, '现实边界要每轮都在');
  assert.match(sys, /DSH 里的那个小窗/, '她现在知道桌面窗这个入口');
  assert.match(sys, /除了这两处没有别的通道/, '别的地方还是不许编');
```

再在文件末尾追加：

```js
test('桌面窗：这一轮告诉她是从小窗来的；QQ 来的不说', async () => {
  const { ctx, say } = talkSetup({ replies: ['嗯', '嗯'] });
  await say('QQ 一句');
  assert.doesNotMatch(JSON.stringify(ctx.calls[0]), /桌面小窗/, 'QQ 回合不提小窗');

  ctx.calls.length = 0;
  await deskCall(deskRoute(ctx, 'say'), { body: { text: '桌面一句' } });
  assert.match(JSON.stringify(ctx.calls[0]), /电脑上 DSH 的桌面小窗/, '桌面回合告诉她入口');
});
```

（`deskRoute` / `deskCall` 来自 Task 2 的测试段，定义在文件末尾，测试条目的书写顺序不影响执行。）

- [ ] **Step 3: 跑测试，确认失败**

Run: `node --test --test-isolation=none --test-force-exit "test/host.test.mjs"`
Expected: FAIL（`/你们见面只有两处/` 不匹配；桌面回合的提示词里没有入口行）

- [ ] **Step 4: 在 `contextBlock` 的 shared 层加入口行**

在 `assemble([...])` 里 `blk('delivery', ...)` 之后插入：

```js
// 她这一轮从哪来：桌面回合要说出「电脑上的小窗」，QQ 回合默认不提。
blk('channel', msg?.channel === 'desk' ? '【他现在的入口】他这会儿是从电脑上 DSH 的桌面小窗里跟你说话，不是在 QQ 里。' : '', t, 5 * MINUTE),
```

- [ ] **Step 5: 跑测试，确认通过**

Run: `node --test --test-isolation=none --test-force-exit "test/host.test.mjs"`
Expected: 全过

- [ ] **Step 6: 跑全量测试**

Run: `node --test --test-isolation=none --test-force-exit "test/*.test.mjs"`
Expected: 全过

- [ ] **Step 7: 提交**

```bash
git add src/session.js src/host.js test/host.test.mjs
git commit -m "feat(desk): 她知道有两个入口，桌面回合告诉她这一轮从哪来"
```

---

### Task 4: 客户端浮窗（DSH 里的小窗）

**Files:**
- Modify: `package.json`（exports / files / dsh.client）
- Create: `client.js`
- Test: 无自动化（`node --check` + 真机手动验收；DSH 重启前加载不到）

**Interfaces:**
- Consumes: `POST /qq-companion/api/desk/say`、`GET /qq-companion/api/desk/history?limit=40`（Task 2）
- Produces: `shell.overlay` 里 id 为 `qq-desk` 的条目；气泡点击开合卡片；发送/历史/打字/错误/禁用输入

- [ ] **Step 1: 改 `package.json`**

在 `exports` 加 `"./client": "./client.js"`；`files` 数组加 `"client.js"`；在 `dsh` 对象里加：

```json
    "client": {
      "platform": "web",
      "immediately": true
    }
```

（`dsh.bundle.patch` 不动。）

- [ ] **Step 2: 写 `client.js`**

结构固定为下面这个外壳（`id` 必须是包名 `qq-companion`）：

```js
window.__ModuleLoader__.load({
  id: 'qq-companion',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const DICT = {
      zh: { title: '她', placeholder: '说点什么…', typing: '她在打字…', empty: '还没有聊过', retry: '重发', noOwner: '还没认主，先在插件面板里配 ownerQQ', silent: '她没说话', failed: '没发出去' },
      en: { title: 'Her', placeholder: 'Say something…', typing: 'She is typing…', empty: 'No messages yet', retry: 'Resend', noOwner: 'No owner configured yet', silent: 'She said nothing', failed: 'Not delivered' },
    };

    function Desk({ t }) { /* 见下 */ }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register('qq-desk', DICT), 'qq-companion: 桌面窗词条');
        const t = ctx.locale.bind('qq-desk');
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({ name: 'shell.overlay', id: 'qq-desk' }, () => h(Desk, { t })));
      },
    };
  },
});
```

`Desk` 组件的固定行为（实现细节自己定，行为逐条照做）：

1. 状态：`open`（默认 false）、`messages`（`historyOf` 的数组）、`draft`、`pending`、`notice`。
2. 常驻气泡：56px 圆形按钮，`position:'fixed'`、右下 `24px`、`zIndex: 60`、`pointerEvents:'auto'`，显示 `t('title')`；
   外层 wrapper 是 `position:'fixed'`、`inset:0`、`pointerEvents:'none'`、`zIndex: 60`。
3. 点气泡开合 360×520 卡片（绝对定位右下、`--dsw-alias-bg-overlay` 背景、`--dsw-alias-border-l1` 边框、圆角 16px、阴影）。
4. 卡头：`t('title')` + 一个 8px 圆点（`--dsw-alias-state-success-primary`）+ 关闭按钮。
5. 打开时 `fetch('/qq-companion/api/desk/history?limit=40')`：`{ ok:false }` 或 `{ canChat:false }` 时显示 `t('noOwner')` 并禁用输入；
   `ok` 就 `setMessages(out.messages)`；空数组显示 `t('empty')`。
6. 消息渲染：`role === 'user'` 右对齐、`--dsw-alias-brand-primary` 背景白字；assistant 左对齐、`--dsw-alias-bg-layer-2` 背景；
   `texts` 每个元素一条气泡，气泡里 `whiteSpace:'pre-wrap'`；`at` 用 `new Date(at).toLocaleTimeString()` 放气泡下小字（`--dsw-alias-label-secondary`）。
7. 发送：回车或按钮 → `setPending(true)`、先 push `{role:'user',texts:[draft],at:Date.now()}`、清空输入、显示 `t('typing')` 一条。
   `fetch('/qq-companion/api/desk/say', {method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify({text})})`。
8. 返回处理：`ok` 时把 `parts` 每 300ms 一条 push 成 assistant 气泡；`sticker` 再 push 一条 `（表情：${sticker}）`；
   `silent` 时 push `t('silent')` 的系统灰条。`ok:false` 时 push `{system: out.message}` 灰条。
   `fetch` 抛错或非 JSON → push `{system: t('failed')}` 灰条，并给这条灰条一个 `t('retry')` 按钮：
   点它把**同一个 text** 再发一次（不自动重发——重复的代价由用户点那一下决定）。
9. `pending` 期间输入框与按钮 `disabled`；重发按钮只在出错的那条旁、且不处于 pending 时可点。
10. 关掉再打开重新拉 history（`open` 变 true 时触发）。

- [ ] **Step 3: 语法检查**

Run: `node --check client.js`
Expected: 无输出（退出 0）

- [ ] **Step 4: 确认 package.json 合法**

Run: `node -e "JSON.parse(require('fs').readFileSync('package.json','utf8')); console.log('ok')"`
Expected: `ok`

- [ ] **Step 5: 提交**

```bash
git add package.json client.js
git commit -m "feat(desk): DSH 右下角的桌面小窗（客户端插件 + shell.overlay）"
```

- [ ] **Step 6: 告诉用户重启 DSH**（客户端插件只在启动时加载；不重启看不到窗口），并说明改 `client.js` 也要重启。

---

### Task 5: 真机验收 + README

**Files:**
- Modify: `README.md`（特性列表加一条）
- Verify: 重启后的 DSH 页面 + QQ

**Interfaces:**
- Consumes: Task 1–4 全部
- Produces: 验收结论（通过/不通过及原因）；README 一行

- [ ] **Step 1: 用户重启 DSH 后逐条验收**

1. 右下角出现圆钮；点开是卡片。
2. 说「在吗」→ 她 1~3 条**一条条**出现（不是一起蹦）；QQ 那边**没有**收到。
3. 切回 QQ 说一句 → 她上下文接着桌面的话（不会问「你刚才说什么」）。
4. 关掉再打开 → 历史连续。
5. 终端跑 `curl -X POST -H "content-type: application/json" -H "sec-fetch-site: cross-site" -d '{"text":"x"}' http://127.0.0.1:<GUI端口>/qq-companion/api/desk/say` → 返回 `ok:false`。
6. 停掉 QQ 网关，桌面窗仍能聊。
7. 刷新页面：窗口消失后又出现、不残留报错；DSH 其它功能不受影响（浏览器控制台没有「slot entry crashed」）。
8. 在插件管理器里禁用再启用 `qq-companion`：DSH 界面不受影响（最坏只是窗口消失/回来）。

- [ ] **Step 2: README 加一行**

在「她自己的 QQ 空间」那条附近加：

```
- **DSH 里的桌面小窗**：用电脑时右下角常驻，点开就聊；和 QQ 是同一个人、同一段聊天，回复只回当前入口
```

- [ ] **Step 3: 跑全量测试**

Run: `node --test --test-isolation=none --test-force-exit "test/*.test.mjs"`
Expected: 全过

- [ ] **Step 4: 提交并推送**

```bash
git add README.md
git commit -m "docs: README 写上桌面小窗"
git -c http.proxy= push origin main
```

- [ ] **Step 5: 汇报**

把验收结果、`lastTid` 式的证据（这次是窗口截图/QQ 没收到）与遗留问题写进 `D:\dsh-workzone-2\.planning\2026-12-04-qq-companion\progress.md`。
