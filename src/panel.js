// 只读面板：情绪/关系/人格/记忆/她的房间一眼看完。
//
// 刻意不写前端插槽：这是自检页，服务端渲染就够（不自动刷新——表单里要粘 token，
// 一刷新输入就没了），不用浏览器也能用测试断言它「显示了什么」。
// 所有动态文本都转义——记忆和日记里可以有任意字符，包括标签。

import { CLARITY_LABEL, isLive, stats as memoryStats } from './memory/card.js';
import { TRAITS, TRAIT_BASE } from './affect/core.js';
import { moodLabel, stateLine } from './affect/inject.js';
import { clockOf, gapText, HOME } from './life.js';
import { balanceLine, spendLine } from './budget.js';
import { renderInsights } from './insights.js';
import { driftLine } from './affect/personality.js';
import { screenLine } from './screen.js';
import { weatherLine } from './weather.js';
import { driveLine, isOpen } from './intent.js';
import { libraryLines } from './games/records.js';
import { biliLine } from './bilibili/records.js';

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const bar = (value, max = 1, cls = '') => {
  const pct = Math.max(0, Math.min(100, Math.round((Number(value) / max) * 100)));
  return `<div class="bar ${cls}"><i style="width:${pct}%"></i></div>`;
};

const TRAIT_LABEL = {
  sensitivity: '敏感', aggression: '好斗', resilience: '恢复', openness: '开放', attachment: '依恋',
};

function section(title, body) {
  return `<section><h2>${escapeHtml(title)}</h2>${body}</section>`;
}

/**
 * @param {{state: object, memory: object, gateway: string, session: object, persona: string, config: object, now: number}} o
 */
export function renderPanel({ state, memory, recalls = [], gateway = 'unknown', session = {}, history = [], checks = [], persona = '', config = {}, life = null, diaries = [], budget = null, alive = null, insights = null, impulses = null, qzone = null, proactive = null, weather = null, facts = null, screen = null, stickers = null, behavior = null, perception = null, novel = null, game = null, bilibili = null, intents = null, rhythm = null, drives = null, semantic = null, skills = null, timeline = [], now = Date.now() } = {}) {
  const cfg = config || {};
  const conn = cfg.onebot || {};
  const screenText = !cfg.screen?.enabled
    ? '屏幕感知关着（设置里可以打开）'
    // 过期和「读不到」是两件事：读到过但要等下一轮才更新，别把它说成没读到。
    : (screenLine(screen, now) || (screen?.app ? `上次看到 ${screen.app}，这会儿没刷新` : '开着，但还没读到'));
  const stickerText = !stickers?.total
    ? '还没同步过（重启后自动拉一次收藏）'
    : `${stickers.total} 张，${stickers.named} 张有名字${stickers.named < stickers.total ? '（没名字的挑不到，发不出去）' : ''}`;
  // 图库：她挑图靠名字，名字错了她就会说「无语」发一张笑脸。所以图和名字要能一眼对上。
  const stickerItems = stickers?.items || [];
  // 图片记忆：她看到过的图。原图会被清理，记录不会——所以两个数分开说。
  const shotText = !perception?.total
    ? ''
    : ` · 图 ${perception.total} 张（原图 ${perception.pixels} 张，占 ${(Number(perception.bytes) / 1024 / 1024).toFixed(1)} MB）`;
  // 她自己在看的书：写到「第几章」、对这本书的态度、上一句感想。没读过就直说，别空着。
  const bookRec = novel?.books?.[novel.bookUrl];
  const attitude = Number(bookRec?.attitude) || 0;
  const attitudeText = Math.abs(attitude) < 0.2 ? ''
    : ` · 对这本：${attitude >= 0.5 ? '挺喜欢' : attitude >= 0.2 ? '看得顺' : attitude <= -0.5 ? '快看不下去了' : '有点腻'}`;
  const novelText = novel?.bookName
    ? ` · 在读《${novel.bookName}》第 ${Number(novel.index) + 1} 章${attitudeText}${novel.label ? ` · 上次：${novel.label}` : ''}${novel.thought ? `（「${String(novel.thought).slice(0, 24)}」）` : ''}${novel.readsToday ? `，今天读了 ${novel.readsToday} 章` : ''}`
    : '';
  // 她自己的游戏：最近玩哪款、每款各自的进度。没玩过就不说。
  const gl = game?.last;
  const gameLib = libraryLines(game).filter((x) => x.text).map((x) => `${x.title}（${x.text}）`).join('、');
  const gameText = gl?.game
    ? ` · 最近玩《${gl.title || gl.game}》${gl.facts ? `：${gl.facts}` : ''}${gameLib ? ` · 玩过：${gameLib}` : ''}`
    : (gameLib ? ` · 玩过：${gameLib}` : '');
  // 她最近在 B 站刷到什么：跟游戏一样，是「她自己的生活」那一栏里的一行。
  const bl = biliLine(bilibili, now);
  const biliText = bl?.text ? ` · ${bl.text}` : '';
  const stickerGrid = stickerItems.length
    ? `<div class="stickers">${stickerItems.map((s) => `<div class="sticker">
      <img src="${escapeHtml(s.url)}" alt="" loading="lazy">
      <form method="get" action="">
        <input type="hidden" name="ren" value="${escapeHtml(s.md5)}">
        <input name="as" value="${escapeHtml(s.name || '')}" placeholder="没名字" maxlength="8">
        <button type="submit">存</button>
      </form>
      <a href="?sendst=${encodeURIComponent(s.md5)}">发我看看</a>
    </div>`).join('')}</div>`
    : '<p class="dim">还没拉到收藏表情</p>';
  const traits = TRAITS.map((k) => {
    const v = state.self[k];
    const dev = v - TRAIT_BASE[k];
    const tag = Math.abs(dev) < 0.05 ? '' : dev > 0 ? ' ↑' : ' ↓';
    return `<div class="row"><span>${TRAIT_LABEL[k]}</span>${bar(v)}<b>${v.toFixed(2)}${tag}</b></div>`;
  }).join('');

  const patterns = Object.entries(state.self.patterns || {});
  const patternText = patterns.length
    ? `<ul>${patterns.map(([k, p]) => `<li>${escapeHtml(k)}：${p.hits} 次 / ${Math.round((p.lastAt - p.firstAt) / 86400e3)} 天</li>`).join('')}</ul>`
    : '<p class="dim">还没有累积中的模式</p>';

  const mem = memory ? memoryStats(memory) : { total: 0, forgotten: 0, archived: 0 };
  // forgottenAt 可能是 0（测试里时钟从 0 开始），所以只能用 !== undefined 判断。
  const live = (memory?.records || []).filter((r) => r.forgottenAt === undefined);
  const recent = live.slice(-10).reverse();
  // 复习的两个来源分开显示：被再说一遍（他重提）和被她自己想起来（注入时算的）。
  const reviewNote = (r) => {
    const said = Number(r.recallCount) || 0;
    const recalled = Number(r.promptedCount) || 0;
    if (!said && !recalled) return '';
    const bits = [];
    if (recalled) bits.push(`想起 ${recalled} 次`);
    if (said) bits.push(`被再说 ${said} 次`);
    return ` <span class="dim">（${bits.join(' · ')}）</span>`;
  };
  const memoryList = recent.length
    ? `<ul>${recent.map((r) => `<li><span class="tag">${CLARITY_LABEL[r.clarity] || r.clarity}</span> ${escapeHtml(r.text)}${reviewNote(r)} <a href="?pin=${encodeURIComponent(r.id)}">${r.pinned ? '取消置顶' : '置顶'}</a> <a href="?forget=${encodeURIComponent(r.id)}">忘记</a></li>`).join('')}</ul>`
    : '<p class="dim">记忆卡还是空的</p>';

  // 遗忘是可逆的：软删除的还在，90 天内点一下就回来。
  const gone = (memory?.records || []).filter((r) => r.forgottenAt !== undefined).slice(-5).reverse();
  const goneText = gone.length
    ? `<p class="dim">已遗忘 ${mem.archived} 条（保留 90 天，可找回）：</p><ul>${gone.map((r) => `<li>${escapeHtml(r.text)} <a href="?restore=${encodeURIComponent(r.id)}">找回</a></li>`).join('')}</ul>`
    : '';

  // 失效也是可逆的：旧说法被新说法取代，但可能判错，所以要给撤销入口。
  const stale = (memory?.records || []).filter((r) => r.supersededAt !== undefined).slice(-5).reverse();
  const staleText = stale.length
    ? `<p class="dim">已失效 ${mem.superseded || 0} 条（旧说法被新说法取代，可撤销）：</p><ul>${stale.map((r) => `<li>${escapeHtml(r.text)} <a href="?unsupersede=${encodeURIComponent(r.id)}">撤销</a></li>`).join('')}</ul>`
    : '';

  const snaps = (state.self.snapshots || []).map((s) => `<li><a href="?rollback=${encodeURIComponent(s.at)}">回滚到 ${escapeHtml(new Date(s.at).toLocaleDateString())}</a></li>`).join('');

  // 她的房间：此刻在干什么、最近三天她给自己写的日记。
  const doing = life?.doing
    ? `<p class="big">${escapeHtml(life.doing)}${life.until > now ? ` <span class="dim">（大概到 ${escapeHtml(clockOf(life.until))}）</span>` : ''}</p>`
    : '<p class="dim">这会儿没在做什么（到点她会自己定）</p>';
  // 房间是固定的：他问过「你房间什么样」，以前每次答的都不一样——因为根本没有房间。
  const roomText = `<p class="dim">她的房间：${escapeHtml(HOME)}</p>`;
  // 情绪上来的念头：冒过什么、后来还是不是那个想法。两句都是她当时真想的。
  const impLines = (impulses?.lines || []).slice(-5).reverse();
  const today = new Date(now).toDateString();
  const impToday = (impulses?.lines || []).filter((l) => new Date(l.at).toDateString() === today).length;
  const impulseText = impLines.length
    ? `<p class="dim">这一阵心里嘀咕过的（今天 ${impToday} 个）：</p><ul>${impLines.map((l) => {
      const after = l.settled?.text
        ? ` <span class="dim">→ 后来觉得「${escapeHtml(l.settled.text)}」</span>`
        : l.settled ? ' <span class="dim">（后来觉得没变）</span>' : '';
      return `<li><span class="tag">${escapeHtml(clockOf(l.at))}</span>「${escapeHtml(l.text)}」${after}</li>`;
    }).join('')}</ul>`
    : '<p class="dim">还没冒过念头（刚聊过就会跟着冒，孤零零的时候要情绪上来才有）</p>';
  // 表情：最后想发的那一张为什么没发出去，比「一张都没发过」有用。
  const stLast = stickers?.last;
  const stickerLastText = stLast
    ? `<p class="dim">上次想发的表情：${escapeHtml(clockOf(stLast.at))}「${escapeHtml(stLast.hint || '')}」→ ${stLast.ok ? `已发出「${escapeHtml(stLast.name || stLast.hint)}」` : `没发出去（${escapeHtml(stLast.reason || '')}）`}</p>`
    : '<p class="dim">她还没想发过表情</p>';
  // 关机时长是她唯一「亲身」经历过的虚空：机器关了，那段时间没有她。
  // 每周一次的自述：日有日记、月有人格漂移，中间这一层就是它。
  const insightText = insights?.at
    ? `<p class="dim">${escapeHtml(new Date(insights.at).toLocaleDateString())} 写的：</p><p>${escapeHtml(renderInsights(insights))}</p>`
    : '<p class="dim">还没写过自述</p>';
  const awakeText = alive?.before
    ? `<p class="dim">上次醒着：${escapeHtml(new Date(alive.before).toLocaleString())}（这次开机前空了 ${escapeHtml(gapText(alive.offMs))}）</p>`
    : '<p class="dim">还没有上一次的记录</p>';
  const diaryText = (diaries || []).length
    ? diaries.map((d) => `<p><span class="tag">${escapeHtml(d.date)}</span></p><p class="diary">${escapeHtml(d.text)}</p>`).join('')
    : '<p class="dim">还没写过日记</p>';

  // 她心里还没完成的事（2026-11-25）：想说没说的、想做没做的、答应过的、没回的那句。
  // 面板只显示「有没有」和最近几条——它们是给她自己用的，不是给他看的任务清单。
  const KIND_WORD = { tell: '想说', do: '想做', promise: '答应过', ask: '想知道', reply: '没回' };
  const loopRows = (intents?.loops || []).filter((l) => isOpen(l, now)).slice(-8).reverse();
  const loopText = loopRows.length
    ? `<ul>${loopRows.map((l) => {
      const after = l.spokenAt ? ' <span class="dim">已说</span>' : l.doneAt ? ' <span class="dim">已做</span>' : '';
      return `<li><span class="tag">${escapeHtml(KIND_WORD[l.kind] || l.kind)}</span>${escapeHtml(String(l.text || '').slice(0, 40))}${l.label ? ` <span class="dim">（${escapeHtml(l.label)}）</span>` : ''}${after}</li>`;
    }).join('')}</ul>`
    : '<p class="dim">她手里没有还没完成的事</p>';
  const missedRows = (intents?.loops || []).filter((l) => l.kind === 'promise' && l.missedAt).slice(-2).reverse();
  const missedText = missedRows.length
    ? `<p class="dim">答应过但没做到：${missedRows.map((l) => `「${escapeHtml(String(l.text || '').slice(0, 30))}」`).join('、')}</p>`
    : '';
  const rhythmText = rhythm?.state && rhythm.state !== 'awake'
    ? `<p class="big">现在${rhythm.state === 'asleep' ? '睡着' : '不在'}（${escapeHtml(clockOf(rhythm.since))} 起 · ${escapeHtml(rhythm.reason || '')}）</p>`
    : '<p class="dim">她现在是醒着的</p>';
  const drive = driveLine(drives || {});
  const driveText = drive ? `<p class="dim">现在最冲的劲儿：${escapeHtml(drive)}</p>` : '';
  const decRows = (proactive?.decisions || []).slice(-3).reverse();
  const decText = decRows.length
    ? `<p class="dim">最近几次开口判定：</p><ul>${decRows.map((d) => `<li>${escapeHtml(clockOf(d.at))} ${d.action === 'speak' ? '开口了' : '没说'}${d.reason ? `（${escapeHtml(d.reason)}）` : ''}${d.loopText ? ` · ${escapeHtml(d.loopText)}` : ''}</li>`).join('')}</ul>`
    : '';

  // 钱包：她自己的 token 和账户余额分开写——两个数来源不同，混在一起就是骗人。
  const bal = budget?.balance;
  const moneyText = budget
    ? [
      spendLine(budget) || '今天还没说过话',
      bal?.ok ? `${balanceLine(bal)}（${escapeHtml(clockOf(bal.at))} 查的）` : `余额查不到（${escapeHtml(bal?.reason || '还没查过')}）`,
    ].join('<br>')
    : '<p class="dim">还没有账</p>';

  // 最近的对话：她说不像人话时，先看这一段，比翻 session.json 快。
  const chat = (history || []).slice(-8);
  const chatText = chat.length
    ? `<ul>${chat.map((m) => {
      const who = m.role === 'user' ? '他' : '她';
      const when = m.at ? escapeHtml(new Date(m.at).toLocaleTimeString()) : '';
      const text = String(m.text || '');
      return `<li><span class="tag">${who}${when ? ` · ${when}` : ''}</span>${escapeHtml(text.length > 120 ? `${text.slice(0, 120)}…` : text)}</li>`;
    }).join('')}</ul>`
    : '<p class="dim">还没有对话</p>';

  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>QQ 陪伴体 · 自检</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 14px/1.6 system-ui, "Segoe UI", sans-serif; max-width: 720px; margin: 24px auto; padding: 0 16px; }
  h1 { font-size: 18px; margin: 0 0 4px; }
  h2 { font-size: 14px; margin: 0 0 8px; opacity: .7; font-weight: 600; }
  section { border: 1px solid rgba(127,127,127,.3); border-radius: 10px; padding: 12px 14px; margin: 12px 0; }
  .row { display: flex; align-items: center; gap: 8px; margin: 4px 0; }
  .row span { width: 44px; opacity: .75; }
  .bar { flex: 1; height: 6px; background: rgba(127,127,127,.25); border-radius: 3px; overflow: hidden; }
  .bar i { display: block; height: 100%; background: #4d6bfe; }
  .row b { width: 64px; text-align: right; font-weight: 500; }
  ul { margin: 6px 0 0; padding-left: 18px; }
  li { margin: 2px 0; }
  .dim { opacity: .55; margin: 4px 0 0; }
  .tag { font-size: 11px; padding: 1px 5px; border-radius: 4px; background: rgba(127,127,127,.18); margin-right: 4px; }
  .big { font-size: 15px; }
  .diary { white-space: pre-wrap; }
  form label { display: block; margin: 6px 0; }
  form input { width: 100%; box-sizing: border-box; padding: 5px 7px; margin-top: 2px;
    border: 1px solid rgba(127,127,127,.4); border-radius: 6px; background: transparent; color: inherit; font: inherit; }
  form button { margin-top: 10px; padding: 6px 16px; border-radius: 6px; border: 0; background: #4d6bfe; color: #fff; font: inherit; }
  .stickers { display: grid; grid-template-columns: repeat(auto-fill, minmax(104px, 1fr)); gap: 10px; margin-top: 8px; }
  .sticker { text-align: center; }
  .sticker img { width: 72px; height: 72px; object-fit: contain; display: block; margin: 0 auto 4px; }
  .sticker form { display: flex; gap: 4px; }
  .sticker form input { width: auto; flex: 1; min-width: 0; padding: 3px 5px; margin: 0; font-size: 12px; }
  .sticker form button { margin: 0; padding: 3px 8px; font-size: 12px; }
  .sticker a { font-size: 12px; }
</style></head>
<body>
<h1>QQ 陪伴体</h1>
<p class="dim">自检页 · ${escapeHtml(new Date(now).toLocaleString())} · <a href="?">刷新</a></p>

${section('体检', checks.length
    ? `<ul>${checks.map((c) => `<li>${c.ok ? '✅' : '❌'} ${escapeHtml(c.label)} — ${escapeHtml(c.detail)}</li>`).join('')}</ul>`
    : '<p class="dim">没有可检查的项</p>')}
${section('此刻', `<p class="big">${escapeHtml(stateLine(state))}</p><p class="dim">心情「${escapeHtml(moodLabel(state.mood.v))}」· 情绪强度 ${state.emotion.intensity.toFixed(2)}</p>`)}
${section('她的房间', `${doing}${roomText}${impulseText}${awakeText}${insightText}${diaryText}`)}
${section('她心里挂着的事', `${rhythmText}${loopText}${missedText}${driveText}${decText}`)}
${section('空间', (() => {
  const last = qzone?.lastDecision;
  const why = last
    ? `<p class="dim">上次判定：${escapeHtml(last.reason)}（${escapeHtml(new Date(last.at).toLocaleTimeString())}）</p>`
    : '';
  if (!qzone?.lastText) {
    return `<p class="dim">还没发过说说</p>${why}<p class="dim"><a href="?qztest=1">测一下：现在让她写一条</a></p>`;
  }
  const when = qzone.lastPostAt ? new Date(qzone.lastPostAt).toLocaleString() : '';
  return `<p class="dim">${escapeHtml(when)} 发的（${escapeHtml(qzone.lastKind || '')}）</p><p>${escapeHtml(qzone.lastText)}</p>`
    + `${why}<p class="dim">tid=${escapeHtml(qzone.lastTid || '')} · <a href="?qzcheck=1">立刻查评论</a> · <a href="?qzdelete=1">删掉这条</a></p>`;
})())}
${section('她会不会来找你', (() => {
  const p = proactive || {};
  const gate = p.gate;
  const w = p.waiting || {};
  const next = gate?.expectAt ? new Date(gate.expectAt).toLocaleString() : '还没算';
  const why = gate?.why ? `<span class="dim">（${escapeHtml(gate.why)}）</span>` : '';
  const verdict = gate?.ok
    ? '<p class="big">现在可以找他</p>'
    : `<p class="dim">现在不发：${escapeHtml(gate?.reason || '未开启')}</p>`;
  // 她在等回话：几句、等多久——都从她的历史现算，面板不再显示一个会跟事实漂的计数器。
  const mins = Math.round((Number(w.waitedMs) || 0) / 60e3);
  const waitedText = !w.unanswered
    ? '<p class="dim">没有在等回话</p>'
    : w.stage === 'dropped'
      ? `<p class="dim">说过 ${w.unanswered} 句，一直没人接——她已经把那句收掉了（不再提）</p>`
      : `<p>她最后一句还在等：「${escapeHtml(String(w.lastText || '').slice(0, 40))}」· 已经 ${mins} 分钟</p>`;
  const thought = p.lastThought?.text
    ? `<p class="dim">上次想的是（${escapeHtml(new Date(p.lastThought.at).toLocaleString())}）：「${escapeHtml(p.lastThought.text.slice(0, 80))}」</p>`
    : '';
  const out = weather ? `<p class="dim">${escapeHtml(weatherLine(weather))}（${escapeHtml(new Date(weather.at).toLocaleTimeString())} 查的）</p>` : '';
  const f = facts?.items?.[0];
  const factText = f
    ? `<p class="dim">查过（${escapeHtml(new Date(f.at).toLocaleString())}）：「${escapeHtml(f.query)}」→ ${escapeHtml(String(f.answer).slice(0, 100))}</p>`
    : '';
  const n = p.nudge || {};
  const nudgeText = n.n
    ? `叫她 ${n.n} 次（上次 ${new Date(n.lastAt).toLocaleTimeString()} ${n.kind === 'shake' ? '窗口抖动' : '戳一戳'}）`
    : '还没叫过你';
  return `<p>期待时间：${escapeHtml(next)}${why}</p>${verdict}${waitedText}`
    + `<p class="dim">今天主动 ${p.count || 0} 次 · 想过 ${p.ticks?.n || 0} 次${p.lastEvents ? `（上次外面真有 ${p.lastEvents} 件事）` : ''} · ${nudgeText}</p>${thought}${out}${factText}`;
})())}
${section('人格', `${traits}<p class="dim">${escapeHtml(driftLine(state.self, now) || '最近没变过')}</p><p class="dim">待结算的模式：</p>${patternText}<p class="dim">快照 ${(state.self.snapshots || []).length} 版</p>${snaps ? `<ul>${snaps}</ul>` : ''}`)}
${behavior?.turns ? section('这周她的说话习惯', `<p>${behavior.turns} 轮 · 平均 ${behavior.avgParts} 条 / ${behavior.avgChars} 字 · 六个字以内 ${behavior.short} 次 · 打转 ${behavior.stuck} 次 · 疑似拒绝 ${behavior.refused} 次</p>${behavior.topOpen ? `<p class="dim">最常开头：「${escapeHtml(behavior.topOpen.text)}」${behavior.topOpen.n} 次</p>` : ''}<p class="dim">只记她怎么说的，一个字都不记你说了什么。</p>`) : ''}
${section('记忆', `<p>共 ${mem.total} 条（清晰 ${mem.vivid || 0} / 清楚 ${mem.clear || 0} / 模糊 ${mem.fuzzy || 0} / 只剩印象 ${mem.trace || 0}），已遗忘 ${mem.forgotten || 0}</p>${memoryList}${staleText}${goneText}`)}
${section('最近想起', recalls.length    ? `<ul>${recalls.map((r) => `<li><span class="tag">${escapeHtml(new Date(r.at).toLocaleTimeString())}</span>「${escapeHtml(r.query)}」→ ${r.picks.length ? r.picks.map((t) => escapeHtml(t)).join('、') : '<span class="dim">没想起什么</span>'}</li>`).join('')}</ul>`
    : '<p class="dim">还没有聊过</p>')}
${section('最近对话', chatText)}
${section('运行', `<p>网关：${escapeHtml(gateway)} · 会话 ${session.size ?? 0} 条（最近 ${session.keepHours ?? 0} 小时内的原话一句不压）· 已压缩 ${session.compactions ?? 0} 次 · 人格 ${escapeHtml(persona || '未设置')}</p><p class="dim">他那边：${escapeHtml(screenText)} · 表情：${escapeHtml(stickerText)}${escapeHtml(shotText)}${escapeHtml(novelText)}${escapeHtml(gameText)}${escapeHtml(biliText)}${novel?.bookName ? ' · <a href="?novelfill=40">回填读书档案</a>' : ''} · <a href="?gametest=lightsout">试玩点灯</a> · <a href="?gametest=pvz">试玩 PvZ</a> · <a href="?bilitest=1">让她刷 B 站</a></p>${session.lastError ? `<p class="dim">${session.lastError.resolvedAt ? `上次压缩失败（已恢复，${escapeHtml(new Date(session.lastError.resolvedAt).toLocaleTimeString())} 压成功过一次）` : '上次压缩失败'}：${escapeHtml(session.lastError.message)}</p>` : ''}`)}
${section('她学到的', (() => {
  const rules = (semantic?.records || []).slice(-6);
  const played = (skills?.games || []).filter((g) => g.lessons);
  const events = (timeline || []).slice(-6).map((e) => `${new Date(e.at).toLocaleTimeString()} ${e.text}`);
  const rulesText = rules.length
    ? rules.map((r) => `${escapeHtml(r.text)} <a href="?sforget=${encodeURIComponent(r.id)}">删掉</a>`).join('、')
    : '<span class="dim">还没有</span>';
  const skillText = played.length ? played.map((g) => `${escapeHtml(g.title || g.id)} ${g.lessons} 条`).join('、') : '<span class="dim">还没有</span>';
  return `<p>语义记忆（他定的规矩/偏好，共 ${(semantic?.records || []).length} 条）：${rulesText}</p>`
    + `<p>技能记忆（游戏打法，共 ${skills?.total ?? 0} 条）：${skillText}</p>`
    + `<p class="dim">全量事件账（最新）：${events.length ? events.map((t) => escapeHtml(t)).join(' · ') : '还没有'}</p>`;
})())}
${section('表情', `${stickerGrid}${stickerLastText}${stickers?.note ? `<p class="dim">${escapeHtml(stickers.note)}</p>` : ''}<p class="dim">名字是随便起的，不对就直接改——她只会照着名字挑。</p>`)}
${section('钱包', moneyText)}
${section('设置', `<form method="post" action="config">
  <label>ownerQQ（只回这个人的私聊；不填她谁都不回）<input name="ownerQQ" value="${escapeHtml(cfg.ownerQQ || '')}"></label>
  <label>OneBot WS 地址<input name="wsUrl" value="${escapeHtml(conn.wsUrl || '')}" placeholder="ws://127.0.0.1:3001"></label>
  <label>OneBot HTTP 地址<input name="httpUrl" value="${escapeHtml(conn.httpUrl || '')}" placeholder="http://127.0.0.1:3000"></label>
  <label>OneBot token（HTTP 用；留空表示不改）<input name="token" type="password" placeholder="${conn.token ? '已设置，留空不改' : '没开鉴权就留空'}"></label>
  <label>WS 单独的 token（SnowLuma 的 HTTP/WS 常不一样；一样就留空）<input name="wsToken" type="password" placeholder="${conn.wsToken ? '已设置，留空不改' : '和 HTTP 相同就留空'}"></label>
  <label>人格名<input name="persona" value="${escapeHtml(cfg.persona || '')}" placeholder="小鲸鱼"></label>
  <label>让她知道你电脑上在干什么（只读前台应用名和窗口标题，不截屏、不传画面）
    <select name="screen">
      <option value="">不改</option>
      <option value="1"${cfg.screen?.enabled ? ' selected' : ''}>开</option>
      <option value="0"${cfg.screen?.enabled ? '' : ' selected'}>关</option>
    </select>
  </label>
  <button type="submit">保存</button>
</form>`)}
</body></html>`;
}


