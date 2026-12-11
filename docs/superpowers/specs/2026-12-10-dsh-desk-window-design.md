# DSH 里的桌面窗：让她不止在 QQ 里（设计）

日期：2026-12-10 · 状态：待你确认 · 项目：qq-companion

## 一、这是什么，为什么做

她现在只活在 QQ 里。你在电脑上用 DSH 干活，想跟她说句话得切到 QQ。

要做的是：**DSH Web 界面右下角一个常驻小窗**，点开就聊，关掉不打扰。聊的是同一个她——
同一份记忆、情绪、关系、人格，同一条对话历史。不是再养一个「电脑版的她」。

## 二、目标 / 非目标

**目标**

1. DSH 里常驻一个可开合的浮窗（`shell.overlay`），点开即聊。
2. 和 QQ **共享同一条历史与同一套状态**：桌面说过的，QQ 那边她记得；反之亦然。
3. 桌面回复只回桌面，QQ 回复照旧只回 QQ（通道只决定送达，不决定内容）。
4. 打开窗口能看到最近 N 条（含 QQ 里的），接着聊不突兀。
5. 不改她的说话流程：同一套人格 / 上下文 / 标记，只是多一条送达通道。

**非目标**

- 不做主动消息上桌面：她先找你，这一版仍然只发 QQ。
- 不做图片 / 语音 / 表情包 / 引用 / 转发在桌面收发（第一版只文本；表情包回复显示一行占位）。
- 不做跨设备、多窗口同步、手机端。
- 不给她加工具循环 / agent 化（10e 不动）。
- 不替换现有 `/qq-companion/api/panel` 面板。

**反面目标（做到这些算失败）**

- 两套历史 / 两套记忆 → 分裂成两个她。
- 一条桌面消息触发两次模型（QQ 与桌面各答一次）。
- 出现第二个写状态的人 → 丢数据。
- 窗口出错带崩 DSH 界面。

## 三、约束（查过代码与运行中的 GUI）

- 她是 `qq-companion` Host 半边的一个闭包状态机，单写者已经成立：所有回合都过 `enqueue` 串行。
- 现在的链路：OneBot WS → mailbox（3 秒合并）→ `enqueue(processBatch)` → `companion.handleMessage` →
  `parseActions` → `splitReply` → `sendText(onebot, msg, part)` 发回 QQ。
- 最小接缝在 `processBatch` 的 `deliverPart`：它现在硬连 `sendText`；给批次一个可选的送达 sink 就能分流。
- 桌面消息**不该走** QQ 的 3 秒合并（UI 一次一条）。直接构造一个 batch 走同一个 `enqueue`，
  天然和 QQ 批次串行，不会并发跑两轮。
- DSH 客户端插件：`package.json` 加 `dsh.client` 与 `./client` 导出；`client.js` 是
  `window.__ModuleLoader__.load({ id, factory })`，React 从浏览器模块表拿（不重复安装），
  `ctx.slots.inject('shell.overlay', () => ctx.slots.register({ name: 'shell.overlay', id: 'qq-desk' }, Component))`。
  `shell.overlay` 是整页浮层、默认点击穿透，条目自己开 `pointer-events`。这是官方给「整页浮层」留的座位。
- Host 侧路由已经用 `webServer.register({ kind: 'exact', path })` 注册；现有 `/qq-companion/api/state`
  在本机实测返回 200、不需要登录。客户端插件同源 `fetch('/qq-companion/api/desk/...')` 在 Web 模式可用
  （加客户端插件后要重启 DSH 才会加载）。
- 安全：写路由沿用现有的 `sameSiteOnly`（`sec-fetch-site` 只允许 none / same-origin），
  再要求 `content-type: application/json`；webServer 本身只 bind 127.0.0.1。
- 历史在 `session.snapshot().history` 里（`{ role, text, at }`），和 QQ 共用。

## 四、Host 半边怎么接

1. `processBatch(batch)` 增加可选 `batch.replyTo`：`{ text(part), sticker(id) }`。
   有它就代替 `sendText` / `sendSticker` 送达，不碰 OneBot；`sent` 计数与 `deliveryNote`
   语义不变（sink 抛错才算发送失败）。
2. `POST /qq-companion/api/desk/say`：
   - 校验：`ownerQQ` 已设、`sameSiteOnly`、JSON body、text 非空且不超过 `MAX_INBOUND_CHARS`。
   - 构造 `msg`（`kind: 'private'`、`userId: ownerQQ`、`segments: []`、`text`、`at`、`inboundSeq`）→
     `enqueue(() => processBatch({ msgs: [msg], texts: [text], last: msg, replyTo }))`。
   - 返回 `{ ok: true, parts: [...], at }`：`parts` 是真正送出去的那几句（标记已去掉）；
     只发了表情就带 `sticker`；她选「不回」就 `parts: []`。
   - 失败返回 `{ ok: false, message }`，不自动重试（避免她重复回答同一句）。
3. `GET /qq-companion/api/desk/history?limit=40`：只读，取最近 N 条 `{ role, text, at }`；
   assistant 消息用 `parseActions` 去掉标记，和当时真正发出去的一致。
4. 不动：mailbox、QQ 发送、主动消息、空间、心跳。桌面回合和其他批次共用 `enqueue`。

## 五、界面（Client 半边）

- 右下角 56px 圆钮常驻（`position: fixed`）；点开成 360×520 的卡片，再点收起。
- 标题：小肥鱼 + 一个在线点；消息区按角色左右对齐；输入区一行，回车发送。
- 头像（2026-12-11）：数据目录里放一张 `avatar.png`（jpg/jpeg/webp/gif 也行）就显示成圆形头像，
  右下角圆钮和卡片标题各一张；没放就退回「小肥鱼」三个字。图只放数据目录、不进公开 repo，
  换图覆盖文件再刷新页面即可。Host 侧是一个 `resource` 路由 `GET /qq-companion/api/desk/avatar`：
  同源闸（别的网页引用不到）、`no-cache`、按图片内容判断 MIME。
- 换头像不用进文件夹（2026-12-12）：卡片标题旁那颗 24px 圆头像本身就是按钮（没图时显示「小」字占位），
  点它 → 选一张图 → `POST /qq-companion/api/desk/avatar/set`（原始字节，≤16MB，按内容判是不是图）；
  Host 用 sharp 裁成 256×256 的 PNG 写进数据目录、清掉旧格式，回去后窗口换成带时间戳的 src 立刻显示。
- 打开时拉一次 history 渲染；发送后先落一条他的消息，显示「她在打字…」，
  POST 返回后按 parts 依次落地（每条间隔约 300ms）——桌面批次不跑她的 QQ 停顿，所以这里就是唯一的分条节奏；
  失败给一条可重试的系统提示（不自动重发）。
- 等她回复期间输入框禁用（一次一条）。
- 关掉再打开重新拉 history，不靠内存续命。
- 样式只用 `--dsw-alias-*` 主题 token，深浅色跟随 DSH；可读文字走 `ctx.locale`（新增 `locale/zh.json`、`locale/en.json`）。

## 六、历史与投递语义（关键决定）

- 历史共享：桌面和 QQ 是同一条会话，窗口打开就能看到 QQ 最近的对话。
- **她知道有这两个入口**（用户 2026-12-10 拍板）：QQ 的私聊，和他用电脑时 DSH 里那个小窗——
  同一段聊天，不是两个她。所以 `session.js` 的现实边界从「只在 QQ 聊天框里见面」改成
  「见面只有这两处，除了这两处没有别的通道」，她照样不会编出电话、见面、别的 App。
- **每轮告诉她这一轮是哪个入口**：桌面回合的上下文加一行「他这会儿是从电脑上的小窗里跟你说话，不是在 QQ 里」；
  QQ 回合不加（默认就是 QQ）。这样你说「我在电脑上找你」她接得住，也不会把两边弄混。
- 通道只影响送达：哪边说的就回哪边。桌面回合的句子绝不发到 QQ。
- 一条桌面消息 = 一个 batch；QQ 的 3 秒合并窗口不适用于它（UI 本来就是一句话一次）。
- **她的停顿不搬去桌面**：`deliverPart` 的 `plan.delayMs`（250ms～15s，看心情）是 QQ 的气口；
  桌面批次跳过它，改由窗口按 ~300ms 把几条依次落地——否则窗口会先干等十几秒、再好几句同时蹦出来。
  她的「她在打字…」由模型调用本身占着，够真。
- 她选 `[不回]`：桌面显示「她没回」，不是错误。
- 她选 `[晚点回:N]`：照旧记进未完成的事，到点由主动通道（QQ）兑现——主动消息这一版不上桌面。

## 七、我的判断（可以改，不用你拍板）

- **在线点 = 这台机器上的还活着 + 模型可用**，不是「QQ 已连接」；QQ 掉线时桌面反而还能聊。
  未配置（没设 ownerQQ）时窗口显示一句「还没认主」，不给输入框。
- **历史按「聊天」渲染，不按日志**：assistant 的一条日志用 `splitReply` 切成气泡；
  `[表情:]` 显示成占位行；戳一戳、转发记录这类原文照实显示（它就是真的发生过的）；
  单条超过 600 字折叠成「展开」。
- **等她回复时输入框禁用**（一次一条，和 QQ 的合并窗口区分开）；POST 失败不自动重发，
  只提示「没发出去，要不要重发」——重复的代价由你点那一下决定，不偷偷发生。
- 不做流式（SSE）：单次 POST 足够；她的分条由窗口负责节奏。

## 七、文件

- `package.json`：`exports["./client"]`、`files` 加 `client.js` 与 `locale/`、
  `dsh.client: { platform: 'web', immediately: true, inject: [<shell.overlay 的 owner client 插件>] }`。
- `client.js`（新）：浮窗组件 + 发送 + 历史渲染。
- `src/session.js`：`REALITY_NOTE` 改成「两个入口」（QQ 私聊 + DSH 小窗），其余边界不动。
- `src/host.js`：`processBatch` 的 `replyTo` 接缝、两条 desk 路由、desk batch 组装（带 `channel: 'desk'`）、
  `contextBlock` 里桌面回合的「他现在的入口」一行。
- `src/desk.js`（新，纯函数，可测）：`deskBatch({ text, ownerQQ, at })`、`historyOf(history, limit)`（去标记）。
- `locale/`：不新增文件；浮窗里的几行字在 `client.js` 里用 `ctx.locale.register('qq-desk', { zh, en })` 注册（en 是基线，必须给）。
- `test/desk.test.mjs`：纯函数（去掉标记、截断、limit 边界）。
- `test/host.test.mjs`：桌面说一句 → 假 ctx 回一句 → 返回 parts、history 有来有回、
  OneBot 一次都没被调用；桌面回合的提示词里有「电脑上的小窗」、QQ 回合没有；
  现实边界断言从「只在 QQ 聊天框里见面」改成「两个入口 + 没有别的通道」；
  `sec-fetch-site: cross-site` 被拒；空文本 / 没 owner 被拒。

## 八、验收（真机）

1. 重启 DSH → 右下角出现圆钮；点开有历史（含 QQ 最近的对话）。
2. 窗口里说「在吗」，她回 1~3 条、一条条出现；QQ 那边**没有**收到这几句。
3. 切回 QQ 接着说一句，她上下文里接着桌面的话（不会问「你刚才说什么」）。
4. 关掉再打开窗口，历史连续。
5. 带 cross-site 头的 POST 被拒。
6. 窗口报错不炸 DSH（最坏是这一格消失，界面照常）。
7. 把 QQ 网关停掉，桌面窗还能聊（她不依赖 OneBot 收发）。

## 九、风险 / 已知限制

- 客户端插件要重启 DSH 才加载；正式安装包里改 `client.js` 不会热更，也得重启。
- 如果 DSH 某些启动方式以 `file://` 载入页面，客户端同源 fetch 到 Host 路由可能不通。
  本机当前是 `dsh web`（http）。构建时先验证一次；不通就退回「浏览器单独开一个聊天页」那版（成本 1~2 小时的备选）。
- 共享历史意味着桌面窗能看到 QQ 聊的内容——这是「同一个她」的代价，截图/共享屏幕会露出来。
- 这条通道没有登录鉴权，只有 loopback + `Sec-Fetch-Site`；本机能访问端口的人本来也能直接读插件数据，不算扩大面。

## 十、留给构建时确认（不用你拍板）

- `shell.overlay` 的 owner client 插件名（模板 `dsh.client.inject` 要写它）。
- `parseActions` 对历史 assistant 文本去标记是否干净（连续回合、表情残留）。
- 长 POST 在前端 fetch 的超时表现、以及 DSH 客户端插件的打包/加载是否顺。
