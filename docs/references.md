# 参考项目与采纳记录

> 只看「能直接改进本项目」的部分；判断依据是源码/README 的实际做法，不是 star 数。

## surf-core（SLNE-Development）

**不是 DSH 项目。** 是 Minecraft 服务端库（[docs.slne.dev/surf-core](https://docs.slne.dev/surf-core/installation)，npm 包 `surf-core`）。与本项目无交集。

## deepseek-harness-digital-life（多数字生命）

<https://github.com/nefelibata5136-code/deepseek-harness-digital-life> · 27★ · MIT · v0.2.0

多「数字生命」的基础设施：World/Supervisor、`lifeId`、独立 worker、私有空间、耐用消息、Room/Inbox、
Schedule、委派、记忆基础设施、可选 B站 MCP。绑 DSH 0.2.0-rc.2，需要 Node + Python，Windows。

**判断：不采用。** 形态不对——我们要一个陪伴体，不要一个世界。它没有 QQ 通道，也没有情绪/关系/人格。
可参考的只有两点：`context_compact` 自管检查点（与我们 `session.js` 的压缩同向），
以及「记忆是基础设施、不是提示词」这个定位。

## SurfCore（Mieksido/surfcore）—— 同源，且是最接近的完整实现

<https://github.com/Mieksido/surfcore> · v0.6.0 · MIT（package.json）· 2026-10-26 建仓，当天仍在推

**和 dsh-qq 是同一套代码的血缘**，证据：依赖完全相同（`@deepseek-ai/dsh-host-apiproxy@0.1.1-rc.2`、`@snowluma/sdk`、`zod`），
脚本名重合（`test-qq-preset-contract`、`verify-dsh-020-adaptation`、`patch-snowluma-sdk`），
文件名重合（`bridge.js`、`role-card.js`、`preset-prompt.js`、`md-to-plain.js`、`state-acl.mjs`、`token-ledger.js`）。
它是「双进程」形态：DSH 插件（设置页/记忆卡/B站/桌宠）+ 独立桥接进程（QQ/控制台/安全闸门）。

**它已经做完的**（我们没有，而且做得比我们细）：

| 能力 | 实现 | 可借的点 |
| --- | --- | --- |
| 记忆衰减 | `memory-card.js`（90KB）：四档清晰度 vivid→clear→fuzzy→trace，每天最多降一档，停机后按天数补跑 | 「慢慢模糊」而不是到期删除 |
| 全量存档 | append-only `memory-card-full.jsonl`，不注入、只检索 | 遗忘的东西仍可查回 |
| 重要度 | 纯函数打分（主人私聊 +42、情绪浓度 +24…），不调模型 | 可解释、可回滚 |
| 锚点 | 置顶 / 初次相遇 / 主人重要记忆（≥65）永不遗忘 | 防止「把关系最早的记忆忘了」 |
| 容量 | 80/90/100% 告警，满 100% 自动压到 90%；注入上限 2200 字 | 我们缺的正是这条硬闸 |
| 隐私 | scope（qq/bili/shared/pet）+ 入库前脱敏（手机号/证件/链接/密钥） | 我们的 store 还没脱敏 |
| 摄取 | 桥接只 append 到 inbox，插件是唯一写者，10 分钟整理一次 | 避免双进程抢写 |

**它没有的**：`src/` 下没有 emotion / mood / relationship / personality 任何文件。情绪、关系数值、人格漂移是空白。

## dsh-character-presets（露娜模式）

<https://github.com/wwwangzilin/dsh-character-presets> · MIT · DSH 0.2+

十角色共用一套**确定性规则引擎**：感知 → 理解 → 状态 → 表达 → 调节 → 记忆，模型只读引擎输出的结构化文本。`emotion_sense` 工具每轮返回一屏指引。179 项纯函数测试。

| 做法 | 我们的状态 |
| --- | --- |
| 情绪判定：否定翻转、强度分档、混合情绪（气笑） | **已采纳** → `src/affect/appraise.js`（65 项测试里有 6 项专门钉它） |
| 记忆写入五道闸：逐字引用、来源分类、事实来源、谓词白名单、数字出处 | 待采纳（做记忆库时，防止模型编造） |
| 三通道召回（关键词 / 情绪效价 / 时近）+ RRF 融合 | 待采纳（比我们现在线性加权更稳） |
| 遗忘 = 抑制不删除，依赖它的推断重算 | 待采纳（和手册“印象不改写”同向） |
| 粘滞工作/闲聊状态机（进入 6 轮保持） | 参考（私聊场景可简化为「专注/闲聊」两档） |
| **口是心非**：退让词（没事/随便/算了/你忙吧…14 个）+ 整句 ≤12 字 + 不含求助词 → `hidden` | 已采纳（2026-11-28，`appraise.js` 的 `isHidden`） |
| 混合情绪 5 组整词（气笑/哭笑不得/又累又…），输出主+次 | 部分采纳（我们 2 组；补到 5 组成本很低） |

一条反面记录：它把「对方情绪 → 露娜心情」写成**概率表**（`nextMood`，`Math.random()`），
所以同一事件序列重放两次状态不一致。这个设计我们不跟——`stateHash` 重放是我们测试的根基。

## dsh-memory-core

<https://github.com/KikaiLastest/dsh-memory-core> · MIT

纯文件记忆（Markdown + JSONL，无数据库），2-gram + BM25-lite，召回预算 150ms。

| 做法 | 我们的状态 |
| --- | --- |
| **记忆使用协议**：历史参考不是本轮发言、可能过期、要能追溯、以新事实为准、不许编造 | 待采纳 → 应加进 `session.js` 的 system 尾部 |
| **导航索引**（≤600 字，只有主题和首句）常驻，而不是每轮注入全文 | 待采纳 → 比“每轮 top-k 全文”省得多 |
| 写入前脱敏（`sk-` / `ghp_` / `Bearer` / `token=` …） | 待采纳 → 加到 `store.js` 写路径 |
| 诚实的超时表述：「协作式检查 + 主动熔断」，不是硬实时 | 参考（写文档时照这个口径） |
| 后台总结：空闲 30 分钟 + 内容 hash 水位保证幂等 | 已类似 → 我们的 `session.js` 压缩也算水位，但没有文件级总结 |

## dsh-companion（人设卡）

<https://github.com/suis077/dsh-companion> · MIT

人设卡经 `systemPrompt.section` 注入（每会话可单独关），记忆 JSON：`affinity` / `mood` / `traits` / `chapters`。

| 做法 | 我们的状态 |
| --- | --- |
| **记忆上限 200 条，超出把最旧的折成一条摘要**（不是丢弃） | 待采纳（我们的压缩只压对话，不压印象） |
| **变化即备份**：`.bak` + 外部快照 + 最多 30 份时间戳 | 待采纳（我们只有临时文件 + rename） |
| 独立的「记忆守则」提示段，防止把每次读文件都记成流水账 | 待采纳 |
| 明说「好感度不是真实关系的度量」 | 已同向（我们的 guard/trust 也不对外声称） |

## 2026-11 追加的一批（主动搭话 / 天气 / 看视频 / B站）

只读 README 与设计说明，未复制代码。许可证与「借了什么」见 [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)。

### ApkStart —— 让 APK 在 Windows 上跑起来的那个壳

<https://github.com/RoutineMiku/apkstart> · **MIT** · Electron + QEMU · Windows 10/11 x64 · v0.5.0

**为什么用它**：她读书的后端必须在安卓里（见下一节 Legado）。要么自己拼 qemu / adb / AVD / 窗口嵌入，
要么找一个已经拼好的。ApkStart 就是拼好的那个：「双击 APK 即装、每个应用一个独立窗口、自持 QEMU 运行时、
空闲自动回收」。自己写这套等于重做一个模拟器前端，没有胜算——**这不是偷懒，是选型**。

**我们怎么用它**（都是配置，不改代码）：

| 项 | 我们的选择 |
|---|---|
| 形态 | **轻量便携版**（96 MiB，解压到 `D:\大烧货\apkstart\app`；运行时首次启动联网下到 `%APPDATA%\ApkStart\runtime`，约 4 GB） |
| 只有改过的东西 | 它的 `settings.json`：`autoStart:false`、`autoDeploy:false`、`prewarm:false`、`device:''`（原来指 MuMu 的 127.0.0.1:5555） |
| ApkStart 本体 | **不常驻**：它的 GUI 现在不在链路里。我们只用它的运行时目录（`runtime\platform-tools\adb.exe`、`runtime\emulator\emulator.exe`）和 AVD |
| 运行时 | 手工建的 AVD `qqreader`（Android 14），adb 端口 **5038**（避开 MuMu 的 5037），模拟器 5580，`forward tcp:1123 → tcp:1122` |
| 谁拉起它 | 我们自己的 `D:\大烧货\apkstart\启动阅读器.ps1`（7 步：DSH → SnowLuma → adb → 模拟器 → 拉起 Legado → 点开 Web 服务 → 体检）——**只做编排**，不重写 ApkStart |

**两条它教给我们的经验**（都不是它的 bug，是安卓/Electron 的坑）：

1. **必须带窗口启动**：无头模式下 Android 不出 VSYNC，应用进程活着但屏幕上永远是空的（ApkStart README 原话）。
   所以我们后来改成了可见窗口，`wm size`/`wm density` 调成 720×1280 @320。
2. **从 DSH 进程里拉 Electron 程序前要 `Remove-Item Env:ELECTRON_RUN_AS_NODE`**：变量会泄漏到子进程，
   让 Electron 退化成纯 node、什么都不做直接退 0。表现为「点了没反应」，查了很久。

许可链要单独说：**ApkStart 本体 MIT，但运行时是 QEMU（GPL-2.0）+ Google 的 Android 系统镜像（不可再分发）**。
我们只在本机运行，不把这三样放进任何仓库或分发物——细节在 [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)。

### Legado /「阅读 3.0」—— 她读书的后端，**唯一一个真装上的现成项目**

<https://github.com/gedoor/legado> · 原 GPL-3.0 · Kotlin · 约 47.2k★ · **上游已于 2026-05-27 被作者清空**

**为什么用它**：这不是「懒得自己写」。实测过「插件直接抓页面 + 启发式提正文」，24 个精选书源 **0 个能读**
（顶点小说：搜索通、352 章目录通、正文只返回 28 字）。网文站普遍 JS 渲染 / 反爬，176 条书源规则是别人几年攒的，
重写没有胜算。所以把它装进安卓模拟器，插件只跟它的本地 Web 服务说话：

```
插件(src/novel.js) --HTTP 127.0.0.1:1123--> Legado(Android, 176 条书源) --> 网文站
```

三个接口（真机验过）：`GET /getBookshelf`、`/getChapterList?url=<bookUrl>`、`/getBookContent?url=<bookUrl>&index=N`。
参数名就叫 `url`，传的是**书的地址**不是章节地址（传 bookUrl 才命中缓存）。

**判断：采用，但只当外部程序用。** 不打包、不复制、不链接、不分发；仓库里没有它的代码或 APK，
换台机器要自己装（`启动阅读器.ps1` 会拉起 App 并点开 Web 服务开关）。

**2026-11-18 核对到的现状（重要）**：

| 事实 | 证据 |
| --- | --- |
| 上游仓库已被清空，只剩一页公告 + 一张图 | GitHub API：`pushed_at` 2026-05-27；根目录只有 `README.md`（公告正文）与 `公告链接.png` |
| 公告承认侵权、承担法律责任、删除全部内容 | `raw.githubusercontent.com/gedoor/legado/main/README.md` 正文 |
| 许可证现在查不到（`license: null`），GPL-3.0 只是历史说法 | 同上，仓库里已无 LICENSE 文件 |
| 两位开发者因侵犯著作权罪被判刑（二年 / 一年九个月 + 罚金），涉侵权作品近 4000 部 | [小众软件报道](https://www.appinn.com/xxdu-app-developers-jailed-for-copyright-infringement/)，转自闵行检察 2026-03-24 |

**这意味着什么**：技术上它仍然是最好用的那个（社区分支还在更新），许可上我们也没碰它的代码；
但**风险不是版权纠纷，是刑事案例**——书源抓的是盗版站，本项目不传播、不售卖，这却改不了源的性质。
要不要继续用是使用者的选择；如果以后要发布或商用，这条必须先解决（正版源 / 自己的内容），
不能靠「只是自用」糊过去。

### dsh-see-now（让 AI 实时看见屏幕）—— **这批里影响最大的一个**

<https://github.com/SAOS-3624/dsh-see-now> · Apache-2.0 · v0.2.1

**判断：它的抓屏管线不采用，它的两条思想全部采用。**

| 它的做法 | 我们用在哪 |
| --- | --- |
| 每帧先打 0–255「变化分」（64×36 网格上的像素差），只留「换了一张」或「攒够了运动量」的 | `src/video.js` 的 `changeScore`——**但改用逐通道而不是灰度**（见下） |
| 留下来的 4~8 帧**拼进同一张图**：一张图里塞几帧价格差不多 | `packSheet` |
| 宽度对齐 **42px** patch 网格：800 会被 pad 到 812 白算一列，798 正好 19 列 | `SHEET_WIDTH = 798`、`SHEET_HEIGHT = 462` |
| 只传「变了的帧」，静止屏幕几乎不出图 | 视频只抽 90 秒、每 2 秒一帧，再挑 ≤6 帧 |

**唯一没照它做的地方**：它用 HSV 加权，我们第一版图省事用了灰度，真机一测红→绿只拿到 17 分
（「换了一整屏」被判成「没怎么变」），改成逐通道平均差后 128/127。这条记在 `docs/design/06` 里。

它另外还有悬浮窗 + `say` 通道（AI 说话并被念出来），和 `dsh-watch-together` 同一协议——
那是另一种产品形态（对桌面说话，不是对 QQ 说话），本项目没接。

### 主动性：三个 DSH 心跳插件

<https://github.com/zy666946/dsh-heartbeat-inner> · MIT　—— 期待时间 / `{send, waitMinutes}` 决策 JSON / 退避
<https://github.com/john-walks-slow/dsh-proactive> · MIT　—— 宿主级调度、静默轮次不污染上下文
<https://github.com/Kanadego/dsh-heartbeat> · MIT　—— 闸门先于模型、心事匣、节律随机化

三个都没有直接装：它们服务的是 DSH agent，本项目是自己管循环、没有工具面。
只把「什么时候该想起他」这套判断搬进了 `src/proactive.js`。

### dsh-environment-context

<https://github.com/liqiming-whu/dsh-environment-context> · MIT

时间/天气/地点/电量的环境上下文注入，天气源按 Open-Meteo → MET Norway → wttr.in 容错，
用系统提示段注入而不是产生聊天消息。我们只取了第一路（实测值）和「注入而非消息」这条。

### 刷 B站：四个都读过，一个都没装

[dsh-bili-scroll](https://github.com/c1overzz/dsh-bili-scroll)、[dsh-deepmoyu](https://github.com/pyyxzi/dsh-deepmoyu)、
[dsh-bili-eyes](https://github.com/QiuYeDx/dsh-bili-eyes)、[dsh-bili-mini](https://github.com/tuanzhanghao/dsh-bili-mini)。

**判断：不采用。** 它们是**给 DSH agent 的工具插件**（注册 `bili_*` 工具，宿主在 agent 会话里喂给模型），
而本项目的对话是一次 `ctx.llm.stream` 的裸调用，**没有工具面**——装上也不会让 QQ 里的小鲸鱼会刷 B站，
只会让 DSH 窗口里那个 agent 会。真要做，只能像天气/查真事那样自己写 HTTP 客户端。

顺带一条选型记录：`dsh-deepmoyu` 是照着「鲸鱼娘」做的，和本项目的人格（DeepSeek 小鲸鱼）**撞身份**，
就算以后要装也只能二选一。

## 2026-11-27 追加：情绪引擎专项（六个项目读源码，不只是 README）

这一批看的是「情绪怎么被识别、怎么驱动行为」，不是「有没有情绪功能」。
逐条结论与执行顺序见
[情绪驱动升级执行手册](superpowers/plans/2026-11-27-emotion-driven-handbook.md)。

### astrobot_plugin_biocore（BioCore / 拟态生物情绪核心）—— 哲学最接近我们的一个

<https://github.com/Johnhmzm/astrbot_plugin_biocore> · AGPL-3.0 · AstrBot 4.16+ / aiocqhttp（也能接 QQ）

**判断：理念全盘认同，实现只抄三处。** 它和我们同一套信仰：情绪是跑在时钟上的状态机，模型永远不许直接写状态，
注入只影响语气。差别是它把「身体/驱力/代谢」也做了出来。

| 它的做法 | 我们的状态 |
| --- | --- |
| L0~L5 分层：**L0 只存连续数值、不认识语言**；只有解释层能拼提示词/解析模型输出 | 已同向（纯函数状态 + `inject.js`） |
| LLM 只报标签+强度（`e/i/n/x`），数字由代码查表算；再经 `delta_budget`→`feedback_guard` 唯一写入口 | 已同向（读书 `[读:爽 3]` → `REACTIONS` 表）；**待补**：我们的聊天注入没有"写入口"这一层，`pushEmotion` 目前只有调用方自觉 |
| 回复代谢：每句 `cost=0.015+0.0004×字数`，扣 energy/fatigue；下一轮自然变短 | 已采纳（2026-11-28，`src/energy.js`；还没做 hydration） |
| 稳态：四驱力 vs 设定点 → L_int → 五层需求金字塔 → 6 种行动倾向（engage/rest/seek_social/explore/withdraw/comfort） | P1-5 只取「驱力→主动门槛」，不做金字塔 |
| 表达意图先行：8 类候选（memory_due/open_loop/repair/gratitude/question/self_life/share_mood/comfort）加权抽一个 | **待采纳 P1-6** |
| 参数出处四类标签 + 校准目标 T1~T7（先定现象再反推数值，附 PASS/FAIL） | **采纳 P2**：给我们的参数建表 + 写 6 条可测目标 |
| 自承复杂度的架构图（134 模块：在用 90 / 待接线 32 / 疑似废弃 12、13 对重复） | **不学**：复杂度已经过头，不搬 274 模块 |
| 放弃词表、改 LLM probe 判语义（`TEXT_INFERENCE_ENABLED=False`） | 不跟（贵、不可重放）；作为 P1 可选项，且只许"LLM 出标签、代码算数字" |

### dsh-mind（33 种心情，dsh-mood 的精简 fork）

<https://github.com/AshenSeeker/dsh-mind> · MIT

**判断：两个具体机制值得抄，词表不抄。** 它的「数值层 / 标签层分离」是把"演员感"治好的关键。

| 它的做法 | 我们的状态 |
| --- | --- |
| 标签层：最近 20 分钟谁拿到新分最多，180 分钟没被喂过回落「平静」，稀疏时自动放长窗口 | 已采纳（2026-11-28，窗口取 30 分钟，`core.js` 的 `settleLabel`） |
| 底分全 0、去掉随机扰动、不拿「字数/回合数」当情绪 | 已同向；我们本来就没有随机扰动 |
| 来源过滤 `isInjected()`：机器拼的壳子（采样标记/skill 内容）不参与心情判定 | 部分采纳（2026-11-28：我们只有 QQ 私聊，机器壳子不存在；**引用/转发**才是同风险，已在 `message.js` 的 `ownWords` 处理） |
| 真实痛苦信号 `DISTRESS`（22 个多字短语）+ 例外习语（想死我了/想死了这需求）+ 30 分钟强制收起情绪表演 | 已采纳（2026-11-28，`src/affect/distress.js`；只覆盖聊天，主动通道没接） |
| 词表 305 条但**没有否定处理**（「不开心」命中「开心」） | **不学**：这是退化；我们的否定翻转是 65 项测试钉住的 |

### dsh-memory-persona-affect（海马体/皮层/前额叶/杏仁核/心情）

<https://github.com/LINYT1416/dsh-memory-persona-affect> · MIT

**判断：情绪识别走"评价向量"路线，可参考不可移植。** 它几乎不用情绪词：语用特征→threat→
6 个评价维度（goal/coping/certainty/relevance/agencyOther/norm）→ 与 15 个情绪原型算余弦，取 top3。

| 它的做法 | 我们的状态 |
| --- | --- |
| threat 先减静息地板再算（否则中性话永远带负效价，十轮技术对话就把心情拖垮） | **参考**：写我们词表判据时检查有没有"静息偏置" |
| 情绪共存：原型相似度 top3，第 2/3 名打 85%/70% 折扣 | 参考（我们现在只有主标签+强度） |
| 归因不可解释（判成"委屈"说不出是哪句触发的） | 不学：我们要能指回原话/原文，锚点制不能丢 |

### astrobot-plugin-emotionai_pro（好感度驱动）

<https://github.com/foorgange/astrbot-plugin-emotionai_pro> · AstrBot 4.x

**判断：不采用它的识别方式（LLM 直接报 10 个 ±2 增量），只参考两处工程。**
它把「用户这句 + 她回的那句 + 当前关系数值」一起喂给辅助模型，要模型输出好感/亲密/8 维情绪增量。
不可复现、贵、且它的兜底就是 13/11/10 个词的词表——说明纯 LLM 判定也不稳。

| 它的做法 | 我们的状态 |
| --- | --- |
| 关系阶段四档（初识→深化→承诺→共生）+ 负向三档 + 滞后带过渡保护 | 参考（我们 trust 连续值；阶段名对面板/文案有用） |
| 好感驱动记忆：好感高记得多、低只记冲突 | 参考（我们的 heat/importance 是另一套，别混） |

### QingyiPersonal（QQ 伴侣平台，工程纪律最强）

<https://github.com/Theflowyears/QingyiPersonal> · MIT · OneBot v11

**判断：识别极简、纪律极严。** 它几乎不判情绪：只认「明确对她说的」证据（`addressed_to_self`
且非引用/扮演），13 个好感词/11 个责备词，四维 v/a/control/attention 各带半衰期，全部事件可重放、
参数用哈希冻结、两把锁（动力学 vs 证据口径）分开。

| 它的做法 | 我们的状态 |
| --- | --- |
| 证据门槛：引用/转述/扮演不判，机器拼接不判 | 已采纳引用/转发这条（2026-11-28，`message.js` 的 `ownWords`）；转述/扮演还没做 |
| 情感**影子模式**：默认只观测不注入，人工签字才许接管 | 参考：我们的新机制先按"只记录不生效"上线一周 |
| 参数两把锁 + 事件级重放校验 | 已同向（`stateHash` 重放）；他们的做法更彻底 |

### 另外两个只看 README 的（选型参考，不采纳）

- <https://github.com/123zxs345/dsh-plugin-companion-memory> · MIT：选择性记忆（画像→提炼→短总结→相关才入选，最多 24 条）。"记忆不是存多，是记住对"——和我们的 heat/importance 互补，暂不动。
- <https://github.com/wz20/dsh-dafeiyu-dot> · MIT：**DSH 插件直接接 QQ**（NapCat/OneBot v11）+ 记忆宫殿 + 情绪语音、语音通话。证明「QQ + DSH」这条路线有人走通；它的"情绪"是给 TTS 打标签，没有状态机，不是我们要的形态。

## 2026-12-01 追加：Hello-Agents（记忆分层参考）

[datawhalechina/hello-agents](https://github.com/datawhalechina/hello-agents) 第八章「记忆与检索」，
顺着它的四层记忆（工作 / 情景 / 语义 / 感知）和 Manager 统一调度读下来。**只借结构，不借后端**：
它用 Qdrant 向量库 + Neo4j 知识图谱 + 嵌入模型，是给多用户知识库 Agent 的；我们是单机陪聊体，
几千条以内 BM25-lite + 结构化检索就够，向量召回不可核对、要额外 API 和存储，故障面也大。

采纳（2026-12-01 落地，见 [docs/design/03](design/03-记忆.md) 第八节）：
1. **语义记忆**：存「他定下的规矩/偏好」，和记忆卡分开（发生了什么 vs 以后都算数的）；
2. **全量事件账**：append-only 时间线，补上「各活动只留最近 N 条」的截断；
3. **技能记忆**：游戏打法跨局积累，和真实输赢绑定；
4. **检索分型**：语义按 query 命中注入、技能按游戏 id 注入、时间线按时间/关键词查。

不采纳：Qdrant / Neo4j / 嵌入向量、MQE/HyDE（查询扩展要多调模型，对陪聊场景收益不明）。

## 还没读的

`ccawmiku/dsh-salon`（陪伴群聊+私聊，只看了市场简介）、`zuoyunlai/dsh-pet-plugin`（桌宠 + TTS）、
`ailreth/xiaoxiao-persona-core`、`@m-rui/dsh-mate-companion`（npm）、`dsh-self`（npm）。

2026-11-27 搜索时看到、还没读源码的：`ruiyuanyisu/dsh-seed-of-memory`（SQLite 记忆层）、
`dsh-cerebrum`（仿脑认知/四神经调质，npm）、`@nightpainters/dsh-ling`（人格可回滚，npm）、
`dsydd/dsh-speak-up`（主动搭话，npm）、`DreamDonghao/insoulforge`（C++23 OneBot + 好感度）、
`Lingximo/Lysmor`（自托管陪伴系统）、`JieRobot/wanyu-ai-android`（PAD + Live2D）。
都不影响本轮结论；要动某条具体机制时再回去读。

## 我们的差异（别为了对齐而丢）

1. 关系是**四个数值**（trust/intimacy/guard/debt）带惰性结算，不是单一好感度；
2. 人格是**五特质 + 月更 + 快照回滚**，不是字符串数组累积；
3. 对话循环和压缩**自己管**，不依赖 DSH 会话的窗口策略。
