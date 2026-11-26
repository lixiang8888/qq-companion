# qq-companion

DSH 插件：**只服务一个人的 QQ 私聊陪伴体**。

> **关于这个仓库**
> 2026-11-03 17:52，工作区目录在一次 DSH 重启中被清空，源码连同原有的 git 历史一起丢失。
> 现在的这份代码是**从 DSH 的会话日志里逐条重放 `write` / `edit` 恢复出来的**（87 个文件），
> 又手工修掉了重放对不齐造成的重复代码块。因此：
>
> - 提交历史从 2026-11-04 开始，之前那 22 个提交无法恢复；
> - 恢复后有 4 个测试（原 290 → 现 286）因为当时是直接用 PowerShell 改的、没有进日志，暂时缺失；
> - 那之后补回来的测试见 `## 测试` 一节（现在 454 项）。

- 有自己的情绪（效价/唤醒/强度），会按半衰期回落
- 有会变的人格（五特质，月更、限幅、可回滚）
- 有关系（信任/亲密/戒备/亏欠，惰性结算）
- 有一张**会遗忘的记忆卡**：四档清晰度、每天最多降一档、停机按天补跑；
  初次相遇、置顶、主人重要记忆永不遗忘；想起旧事时会带出**当时的感受**（「那会儿我挺难受」）；
  **遗忘是可逆的**——软删除保留 90 天，面板上点一下就找回来
- 会话历史自己管，**36 小时内一句原文都不压**（按时间不按条数，压缩失败不丢历史）
- 上下文里每一句「现在 / 最近 / 此刻」都绑着它会过期的时刻；没绑的进不来（`src/fresh.js` 直接抛）
- 有她自己的一天：此刻在干什么、昨天写了什么日记、刚才关机的那几个小时她「不在」
- 有钱：账户余额查真的，她自己的 token 自己数（不编单价）
- **看得懂你发的东西**：图、表情包、动图（抽 8 帧看动作，20MB 的大表情也能读）；引用能查到原句；看不到就直说，不编
- **发得出表情**：同步账号收藏，用视觉给每张起个名字（`desc` 是空的），她说 `[表情:无语]` 就发那张；挑不到就不发
- **查得了东西**：她说 `[查:杭州明天天气]`，去搜，把 2~3 条**带来源的材料**拿回来再答一遍——不是替她压成一句结论
- **知道你此刻在电脑上干什么**：只读前台应用名和窗口标题，不截屏；密码管理器整条不给，聊天软件只说在哪个应用
- **她自己的 QQ 空间**：有值得说的事才发，能读评论、能回、能删
- **她自己的游戏**：不是嘴上说在玩——无头浏览器里真跑开源小游戏（植物大战僵尸复刻 / 2048 / 推箱子 / 点灯）。
  她自己挑一款、真读棋盘或画面、真落子；局后感想必须引到这一局真发生过的事。没有结构化接口的（点灯）
  走看屏兜底：她只报「玩了多久、动了几下、她当时看到什么」——引不出来就不许编
- **她自己的 B 站**：真浏览器、真播放——她自己刷首页推荐（偶尔搜索）、挑一个视频、静音真播、每 20 秒截一帧
  拼成一张图看画面，读弹幕和热评；看完想说就说一句，允许发弹幕/评论（每天有额度、每条留记录、失败不假装）。
  账号用专用浏览器目录扫码登录一次，之后不用再登

**人格与记忆的完整架构（四层时间尺度、记忆卡判定链、每轮注入顺序、被否决的方案）：
[docs/architecture.md](docs/architecture.md)**

## 安装

DSH 侧栏 **Plugins → Add plugin**，填这个目录的绝对路径：

```
D:\大烧货\工作区\qq-companion
```

装完重启 DSH；设置/插件页里应出现「QQ 陪伴体」。

- 生产版 Desktop 走 `file:` 复制安装：**改代码后要重新安装**才生效。
- 开发版 Desktop / Source Web 可以用 `link:<绝对路径>`，改完重启即可。
- 不要手改 profile 的 `package.json` / `cordis.patch.yml`，也不要自己在 profile 里跑 pnpm——
  官方 `cordis-plugin-development` skill 明确禁止，且每次手写都要单独授权。

## 配置

**最省事的方式：面板里填。** 装好后打开 `http://127.0.0.1:12045/qq-companion/api/panel`
（端口以你的 DSH 为准；启动日志会把完整地址打出来），最下面「设置」那张表能改
`ownerQQ` / OneBot 两个地址 / token / 人格名，保存即生效：连接参数变了会自动重连。
token 那一格留空表示「不改」。

也可以直接改 `%USERPROFILE%\.dsh\plugins-data\qq-companion\config.json`（首次启动自动生成）：

```jsonc
{
  "enabled": true,
  "ownerQQ": "你的QQ号",              // 只服务这个人
  "onebot": {
    "httpUrl": "http://127.0.0.1:3001",
    "wsUrl": "ws://127.0.0.1:3001",
    "token": "SnowLuma 的 access token"
  },
  "model": { "provider": "", "model": "" },   // 留空 = 用 DSH 的第一个 provider/model
  "persona": "小鲸鱼",
  // 留多少原文：keepHours 内的一句不压（他昨晚说的，今早她还得看得见原句），
  // maxRecent 是防跑飞的条数硬上限。keepHours=0 退回「只看条数」的老行为。
  "session": { "compactAt": 60, "keepRecent": 24, "keepHours": 36, "maxRecent": 240, "summaryMaxChars": 1600, "replyDelayMs": 800 },
  // 每轮记忆块上限（字符）。调大=记得更多，调小=每轮更便宜。
  "memory": { "maxChars": 3600 },
  "budget": { "lowBalance": 5 },             // 余额低于这个数，她才会主动提钱
  "proactive": {
    "enabled": true,         // 关掉她就一次都不会先开口
    "minIdleMinutes": 180,   // 他至少这么久没说话，才轮到她惦记
    "maxPerDay": 3,
    "minGapMinutes": 120,
    "maxConsecutive": 2,     // 他还没回，最多连发几条
    "quietFrom": 23,         // 安静时段，跨零点也认
    "quietTo": 8,
    "moodFloor": 0.25        // 心情低于这个值就不主动
  },
  "urgent": {
    "enabled": false,        // 她着急时戳一戳（→ 半小时还没回就抖窗口）；抖窗口会抢焦点，默认关
    "intensity": 0.6,        // 情绪强度到这个数才算"着急"
    "valence": 0.45,         // 而且必须是负向的情绪（心情好不算急）
    "maxPerDay": 3,          // 一天最多叫几次
    "maxShakePerDay": 1      // 窗口抖动一天最多一次
  },
  "pokeReply": {
    "enabled": true,         // 你戳她一下（QQ 拍一拍）她会理：回一句短的 / 戳回去 / [沉默]
    "cooldownSeconds": 30    // 连戳只算一次
  },
  // 心里的念头 / 联想：跟着刚才聊的东西抓一个特征，想到另一件事。
  // 这些小调用不思考、只有 120 token 上限，所以可以冒得勤；想更密/更稀都在这调。
  "impulse": {
    "enabled": true,
    "minGapMinutes": 8,      // 两次念头之间至少隔这么久
    "maxPerDay": 40,         // 一天最多冒几个
    "settlePerDay": 20       // 回头看她自己那个念头的次数上限
  },
  // 她心里还没完成的事（2026-11-25）：想跟他说还没说的、答应过的、没回的那句。
  // 关掉 intents.enabled 后行为与以前完全一致；这两个开关就是整层的总闸。
  "intents": {
    "enabled": true,
    "tellTtlHours": 48,      // 「想说的事」活多久：隔一天说还算新鲜，再久就是翻旧账
    "sharePerDay": 2,        // 「有话说」的主动消息一天最多几条（总主动仍受 proactive.maxPerDay 管）
    "shareMinGapMinutes": 60,
    "shareIdleMinutes": 60,  // 他安静这么久，她才拿自己的事开口
    "dailyPlan": false       // 每天一次「今天想干点什么」：默认关（多一次模型调用），开了才跑
  },
  // 她说「我去睡了/去忙了」就真的进状态：主动通道不再开口；他发消息会把她叫醒（被吵醒也是真事）。
  "rhythm": {
    "enabled": true,
    "wakeHour": 7,           // 睡到几点自然醒
    "awayMinutes": 45        // 「等我一下/去吃饭」默认离开多久
  },
  "weather": {
    "enabled": true,         // 开着会连 Open-Meteo（免密钥）
    "place": "huzhou"        // huzhou（湖州师范大学）或 zhuji（诸暨）
  },
  "search": {
    "enabled": true,
    "key": "tvly-...",       // Tavily 的 key；留空就查不了，天气不受影响
    "maxPerDay": 5
  },
  "video": {
    "enabled": true,         // 他发视频时抽几帧看一次
    "ffmpeg": "",            // 留空就找 <数据目录>/bin/ffmpeg.exe，再找 PATH
    "maxSeconds": 90         // 只往前看这么久
  },
  // 她自己的游戏：真游戏在无头浏览器里跑（assets/games/），她只做决定。
  // stepMs 是 PvZ 的节奏（真游戏一波 30 秒，8 秒一手正好四手一波）；别的游戏用自己的节奏。
  "game": {
    "enabled": false,        // 默认关：要开浏览器、要花调用
    "edgePath": "",          // 留空自动找 Edge/Chrome
    "stepMs": 8000,
    "maxDecisions": 160,
    "maxMinutes": 30,
    "maxPerDay": 1,          // 一天最多几局（读书和游戏共用一次空闲时间，不会同时开）
    "vision": {              // 看屏兜底那款：没有结构化接口，只能截图+点
      "maxMinutes": 12,
      "maxDecisions": 40,
      "stepMs": 1500
    }
  },
  // 她自己的 B 站：真浏览器刷首页/搜索、真播放、抽帧看画面、读弹幕热评；可发弹幕/评论（有额度）。
  // 账号登录一次放在 <数据目录>/browser/bilibili-profile，删了要重新扫码。
  "bilibili": {
    "enabled": false,        // 默认关：要开浏览器、要花调用
    "edgePath": "",          // 留空自动找 Edge/Chrome
    "headless": true,        // 兜底可改 false 看头（可见窗口）
    "maxPerDay": 3,          // 一天最多刷几次
    "maxMinutes": 60,        // 一场最多多少分钟
    "videosPerSession": 10,  // 一场最多看几个视频
    "maxWatchSeconds": 480,  // 单个视频最多看多久（8 分钟）
    "frameEverySec": 20,     // 每 20 秒截一帧
    "maxFrames": 9,          // 拼图最多几帧
    "danmakuPerDay": 10,     // 一天最多发几条弹幕
    "commentPerDay": 5       // 一天最多发几条评论
  }
}
```

`replyDelayMs` 是**基础**思考延迟：心情好会更快（最低约 0.6 倍），心情差或戒备高会更慢（最高 2.6 倍，且不超过 15 秒）。
心情只影响语气和节奏，**不会删掉她说的话**：她写了几句就发几句（超过 4 条并进最后一条），
某一句发送失败会重试一次，不会连着吞掉后面几句。

人格卡：`plugins-data/qq-companion/personas/<名字>.md`，默认写入一份「小鲸鱼」私聊版。
改完下一轮生效，不用重启。

### 让她刷 B 站（一次性登录）

她的 B 站登录态放在自己的浏览器目录里（`<数据目录>/browser/bilibili-profile`），不碰你日常用的 Edge：

1. 在仓库目录里跑 `node tools/bili-login.mjs`，会弹出一个可见的 Edge 窗口；
2. 用手机扫码（或输账号密码）登录你的 B 站号；脚本检测到登录成功会自动关窗口；
3. `config.json` 里把 `bilibili.enabled` 改成 `true`，重启 DSH；
4. 面板里点「让她刷 B 站」（`?bilitest=1`），或等她空闲（他安静 ≥30 分钟、心情够、今天没刷满）自己开。

登录过期了：日志和面板会提示，重新跑一次 `node tools/bili-login.mjs` 即可。账号密码不要写进配置。

## 装好之后先自检

```bash
node scripts/preflight.mjs             # 配置/owner/地址/人格/数据
node scripts/preflight.mjs --install   # DSH 是否真的会加载这个 bundle（四处证据）
node scripts/preflight.mjs --online    # 真连一次 OneBot（只 get_login_info，不发消息）
```

哪一项 ❌ 就修哪一项。装不上/不生效的错误语义见 [docs/troubleshooting.md](docs/troubleshooting.md)。

**她不理你的时候，先看面板最上面的「体检」**：主人 QQ / QQ 网关 / 发送地址 / 模型 / 人格卡
五项逐条 ✅❌，红的那一行就是原因，不用翻日志。

## 数据

```
%USERPROFILE%\.dsh\plugins-data\qq-companion\
  config.json          配置
  affect.json          四层状态（+ .bak）
  memory.json          记忆卡（+ .bak）
  session.json         对话历史与摘要（重启接着聊）
  life.json            她此刻在做什么、到几点
  alive.json           上次醒着的时间戳
  budget.json          今天的 token 与账户余额
  diary-snapshot.json  昨天收摊时的记忆指纹（日记差分的基线）
  proactive.json       期待时间、今天主动了几次、上次想过什么
  weather.json         外面的天气（半小时一次，实测值）
  facts.json           她查过的事 + 来源（一天内算新鲜）
  game.json            她玩过哪款、每款进度、最近几局的真实战绩
  bilibili.json        她刷过什么、发过什么弹幕/评论（真实记录）
  video-debug.json     最近一次看视频的结果（几帧、失败原因）
  transcript-2026-11.jsonl  聊天原文归档（按月一个文件，只追加）
  diary/*.md           她自己写的日记
  personas/*.md        人格卡
  browser/bilibili-profile/  她专用浏览器的登录态（删了要重新扫码；别提交、别拷给别人）
```

## 面板接口

- `/qq-companion/api/panel` —— **只读自检页**（HTML，每 10 秒刷新）：此刻状态、人格与待结算模式、记忆卡分布、
  最近想起了什么、网关/会话。所有记忆文本都转义。页面上可以直接：回滚人格快照、置顶/取消置顶一条记忆、忘记一条记忆。
- `/qq-companion/api/state` —— 同一份数据的 JSON
- `/qq-companion/api/persona` —— GET 列表 / POST 保存人格
- `/qq-companion/api/config` —— GET / POST 配置

## 测试

```bash
npm test     # 454 项离线测试（无网络、无真 QQ）
```

## 状态

**已做**：私聊收发、情绪（效价/唤醒/强度 + 衰减 + 影响节奏与条数）、关系（信任/亲密/戒备/亏欠，
挨骂会掉、被认真对待会涨、忘了不等于原谅）、人格（五特质、月度结算、快照回滚、自我叙事）、
记忆卡（四档清晰度、每天一档、停机补跑、锚点不忘、BM25 召回、3600 字注入上限、遗忘可找回）、
主动搭话（期待时间 + 连发上限，扛过护栏才自己想一次发不发）、自检面板与安装体检、
**她知道自己几点、外面什么天**（Open-Meteo 实测，不是网页转述）、
**她想查点真事就能查**（Tavily，带来源，压成一句中文再记）、
**她看得懂视频**（抽帧 → 按画面变化挑 → 拼成一张图一次看完；听不到声音就说听不到）、
**她自己的生活**（当下、日记、开机后知道自己不在过多久）、**钱包**（真余额 + 自己的 token）；
**她心里有还没完成的事**（2026-11-25）：读完一章/打完一局冒出一句「想跟他说」，记成一条账；
他回来时上下文里会写「你手里还有件事没跟他说」，也可以由她主动开口（和「想他」那条通道平分每日额度）。
她说「我去睡了/回来给你讲」会真的进状态、真的落账；没做到会变成亏欠情绪，不许当没发生。

**未做**：群聊、语音、多对象、工具调用（联网搜索）。

**已验证**：bundle 能装进 DSH、插件真的加载、面板与接口在真宿主里 200、40 轮长对话会触发压缩、
以及用假 OneBot + 假模型跑通「QQ 事件 → 模型 → 回复发出」的完整链路。

**未验证**：真的 SnowLuma 与真的模型 key。装之前 `preflight --install` 会告诉你差哪一步。

逐条对照目标的验收报告（含复现命令）：[docs/acceptance.md](docs/acceptance.md)。


## 许可

本项目自己写的部分是 **MIT**，见 [LICENSE](LICENSE)。

借过谁的东西、用到什么程度、各自的许可，见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
其中 SnowLuma 是「源码可见、非商业」许可（不是 OSI 开源），所以这里**只通过它的接口通信，不含它的任何代码**。


