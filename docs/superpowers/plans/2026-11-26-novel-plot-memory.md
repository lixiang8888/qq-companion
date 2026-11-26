# 读书记忆：剧情聊得下去（novel plot memory）

**Status:** 已实现（2026-11-26）。全量测试通过；真机回填/抽查待做（`docs/TODO.md` 第七节）。

## 问题（用户 2026-11-26 报）

「小说，看完之后，聊天的时候只拿得到小说总结，不能深入聊剧情。」

查过之后不是她没认真读，是架构里没有剧情：

- `novel.json` 只存 `thought`（≤80 字感想）、`label`、`anchor`、进度。正文按旧设计**读完就丢**
  （`docs/superpowers/specs/2026-11-18-novel-feeling-design.md` 写明「正文不进历史、不进记忆卡」）。
- 记忆卡里有 58 条「看《…》看到「…」+ 感想」（5663 字，占存活记忆 15713 字的 36%），
  但那是零散的情绪锚点，拼不出人物和剧情线，还挤占他说的话。
- 聊天能用的 `[书:目录]` / `[书:第12章]` 只限当前书、要准确章号、要读书后端在线；她不知道章号就用不上。

## 用户拍板（2026-11-26）

1. 读书档案：**每本只留最近 100 章**，「读过之后的印象需要有情节」。
2. 聊天：**按关键词自动翻**（提到人物/情节/书名时注入 1~2 段真原文 + 最近一章笔记）。
3. 旧章节：**回填当前这本最近 40 章**。
4. 记忆卡：**保持现状**（读书的强感触仍按原规则进记忆）。

## 方案

- 新模块 `src/novel-archive.js`：每本一个文件 `<dataDir>/novel/<sha16(bookUrl)>.json`；
  章节条目 `{index, num, title, at, digest, text}`；`CHAPTER_KEEP = 100`，`appendChapter` 按 index 覆盖、按章号排序、超 100 删最旧。
- 读一章时（`readNovelIfBored`）：模型除了感想，再单独一行写 `[本章:…]`（≤120 字，只写事实）；
  `parseChapterNote` 剥出来存进 `novel.json.lastNote`，真正文 + 笔记一起进档案。一次调用完成，不加钱。
- `novelLine` 注入带上「这一章：…」——默认上下文就有最近一章的剧情。
- 聊天召回（`contextBlock` 的 `novelrecall` 块）：命中证据 = 书名出现 / 聊书的词 / 他说的词在章节标题或笔记里出现过；
  命中才 `searchBooks` 搜 1~2 段，`formatRecall` 输出【你读过的书里真写了的】（笔记 + 原文摘录，≤700 字）。
  闲聊不触发；没有档案/没命中不写空块。
- 主动翻：`parseBookLookup` 新增 `找/查/搜 关键词` → `{kind:'search'}`；`lookBookSpec` 先查本机档案，
  找不到就说记不清/没找到。`[书:目录]` / `[书:第N章]` 不变。
- 回填：`host.novel.fill(n)` + 面板 `?novelfill=40`：拉当前这本最近 N 章正文，让模型补 `[本章:…]` 笔记，
  追加档案（已有章跳过），当前读的那章只补缺的 `lastNote`，不动阅读进度。
- 记忆卡不动。

## 任务（已执行）

- [x] `src/novel-archive.js`：存取/100 章上限/关键词搜索/跨书/格式化召回
- [x] `src/novel.js`：`parseChapterNote`、`chapterNotePrompt`、`noteRead` 存 `lastNote`、`novelLine` 带剧情、`parseBookLookup` 支持 `找`
- [x] `src/host.js`：读书时写档案；`novelrecall` 召回块；`[书:找]`；`novelFill` + 面板入口 + API
- [x] `src/panel.js`：回填入口
- [x] 测试：`test/novel-archive.test.mjs`（7）、`test/novel-plot.test.mjs`（6）、`test/novel-plot-host.test.mjs`（4）
- [x] 文档：README 功能/数据/回填说明；`docs/design/02-状态与时间.md` 新节；`docs/TODO.md` 第七节

## 验收（真机）

1. 重启 DSH，面板点「回填读书档案」（或 `?novelfill=40`）；日志里看到「读书档案回填：新增 N 章…」。
2. 和她聊书里的人物（例如「你还记得罗兰吗」），她说的内容能在档案原文里核对；聊无关话题时不突然引小说。
3. `[书:找 关键词]` 能翻到原文；找不到时她说记不清，不编。
4. `data/novel/<hash>.json` 每本不超过 100 章；`novel.json.lastNote` 是最近一章的剧情笔记。
5. 一周观察：检索有没有误触发（闲聊突然引小说）、笔记有没有编、召回片段是否够聊。

## 风险

- 剧情笔记是模型从真正文抽的，可能漏/串；原文摘录兜底，提示词要求记不清就说记不清。
- 关键词召回是字面匹配（2~3 字片段），同义改写可能翻不到；命中率看真机一周。
- 每本 100 章封顶：更早的剧情她没有就是没有（不许编）；要更长可改 `CHAPTER_KEEP`。
- 回填会调模型写 40 次小笔记（便宜但慢），失败章只存正文、不存笔记。

## 二次升级（2026-11-26 晚，用户追问后）

用户问「笔记有没有三要素（事件/人物性格/情节）和她自己的感触」以及「看完后记忆怎么删」，定下：

1. **大事件 / 小事件两层**：每章报告 `[大事件:名称]` + `[本章:小事件]`；同一大事件沿用名字，换新事件写 `[大事件:新|名称]`，
   host 自动把上一段收进 `lore.arcs`、开始新的一段。读之前把「当前大事件 + 进展 + 人物表 + 最近读过」喂给她，由她判断是否换事件。
2. **每读完一章自动生成**：同一次调用多一行 `[事件进展:…]`，读完就覆盖更新当前大事件的进展——不用等 10 章、不额外调用。
3. **人物表**：每章 `[人物:名字|身份|性格/特征|关系或本章变化]`，host 合并（最多 30 人，字段不提供就保留旧值）。
4. **她的感触**：同一次调用的 `[读:标签 强度 去留]` + 感想作为 `feel` 和这一章存在一起（不再是分开的两个字段）。
5. **看完/弃书**：先生成整书回顾（主线/人物结局/伏笔/感受；弃书写原因），存 `lore.finished`/`lore.dropped`，
   然后清空原始章节正文（回顾写不出来就不清，下次心跳再试）。
6. **召回**：正文 + `lore`（大事件/人物表/回顾）都搜；正文删了靠回顾和人物表聊。
7. 实现：`src/novel-archive.js` 升到 v2（chapters + lore 同文件）、新增 `recordChapter/loadLore/lorePromptBlock/searchLore/formatLoreRecall/finishBook/dropBook`；
   `src/novel.js` 新增 `parseReadReport`、结构化提示词；host 读书/弃书/回填/召回/`[书:找]` 全部接上。
8. 测试：`test/novel-read-report.test.mjs`（4）、`test/novel-lore.test.mjs`（7）、`test/novel-plot-host.test.mjs` 增集成（读一章→
   结构化档案→读完→回顾→删正文）；全量 908 项全过。
