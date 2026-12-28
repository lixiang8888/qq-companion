// 会话层：自己管对话历史，自己决定什么时候压缩。
//
// 为什么不让 DSH 管：陪伴体需要「记得住最近、老的压成一句」这条线由自己掌握——
// 什么时候压、压掉什么、压完还留哪些，都会影响她说的话像不像同一个人。
// 这里只依赖一个 complete({system, messages}) → string 的注入点，方便离线测。

import { stripTimeStamps } from './message.js';
import { sanitizeSecrets } from './memory/sanitize.js';

// 摘要上限：太短会把「聊了这么多天」压成几句；太长每轮都在为旧账付费。
export const DEFAULT_SUMMARY_MAX_CHARS = 1600;
const SYSTEM_SUFFIX = '你正在和一个特定的人私下聊天。状态只影响语气，不要说出来。';
// 断层阈值：隔了半小时以上才值得标一次时间。每句都标既贵又像日志。
const GAP_MS = 30 * 60e3;
// 一轮最多带几张原图。截图/表情包常常三连发，全带上就是几百上千 token 白花。
export const MAX_TURN_IMAGES = 2;

/**
 * 一句话说的时刻，相对「现在」现算。
 * 现算而不是存下来：昨天打的「今天」今天就成了假话。
 */
export function stampOf(at, now = 0) {
  const d = new Date(Number(at) || Number(now));
  const n = new Date(Number(now) || Date.now());
  const midnight = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((midnight(n) - midnight(d)) / 864e5);
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (days <= 0) return `今天 ${hm}`;
  if (days === 1) return `昨天 ${hm}`;
  if (days === 2) return `前天 ${hm}`;
  if (days < 7) return `${days} 天前 ${hm}`;
  return `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')} ${hm}`;
}

/**
 * 给历史打时间戳：只在断层处打——第一条，以及和上一条隔了半小时以上的那条。
 *
 * 为什么必须有这一步：以前 history 存了 at，拼 messages 时却只取 {role,text}，
 * 于是「前天晚上他嫌我不主动」和「刚才他发了两个么么」在她眼里是紧挨着的两句，
 * 她把两天前的事说成了「刚刚」。
 */
export function withStamps(history = [], now = 0, { gapMs = GAP_MS } = {}) {
  let prev = 0;
  return (history || []).map((m) => {
    const at = Number(m?.at) || 0;
    const need = !prev || !at || at - prev > gapMs;
    if (at) prev = at;
    const text = String(m?.text ?? '');
    return { role: m?.role, text: need ? `（${stampOf(at || now, now)}）${text}` : text };
  });
}

// 记忆使用协议（dsh-memory-core 的五条，MIT，见 THIRD_PARTY_NOTICES.md）：不写进人格，写在系统提示末尾，
// 因为它约束的是「怎么用记忆」而不是「你是谁」。
const MEMORY_PROTOCOL = `【关于记忆的规矩】
1. 记忆里的事是过去发生的，不是他这一轮刚说的。
2. 记忆可能过期或记错，拿不准就说记不清。
3. 提到旧事要能说出是什么时候的；说不出来就别装。
4. 新说法和旧记忆冲突时，以新的为准。
5. 不要编造记忆里没有的细节，也不要用记忆去邀功。
6. 记忆是碎片，不是账本：能引用原话就引用（「你说过『等我练出八块腹肌』」）。
   有碎片但没下结论，不等于「完全记不清」，这是两件事——别把前者说成后者。
7. 原话里的「她」「那个」「这个」不一定还指得上眼前的事。能引原话，但别替它补主语：
   想不起当时说的是谁、在说什么，就说想不起——补上去的那个猜测，比记不清糟糕得多。
8. 说具体钟点（「夜里两点」「十一点半」）之前，先看上下文里有没有那个时刻；没有就只说「那天晚上」「半夜」。
   不许为了显得可信编一个时间，也不许编完让人家「自己翻记录去」。
9. 记忆里写「他说过：…」的是他的原话，不是你现在要说的话。要提就引（「你说过『…』」），
   不能原样当成自己的一句发出去——他昨天说的那句话，今天由你的嘴说出来，他会以为你在说胡话。`;

// 加这一条是因为她真的错过：前天晚上的抱怨，她第二天说成「刚还嫌我不理你」。
const TIME_NOTE = `【关于时间】
对话里某句前面带括号（比如「（昨天 21:44）」）的，那是那句话说的时刻；不带括号的就是紧接着上一句。
说「刚刚」「今天」「昨天」之前先看那个括号——别把前天的事说成刚发生。
那个括号是标注，不是话的一部分：你回他时别把「（今天 04:52）」这种括号抄进句子里。
摘要里如果写着「今天/昨天/前天」，那是当时那天写的，现在别照抄——要说时间就直接说几月几号。`;

/** 压缩摘要时把「今天是几号」写进提示：日期不能让模型自己推。 */
const monthDay = (t) => { const d = new Date(Number(t) || Date.now()); return `${d.getMonth() + 1}月${d.getDate()}日`; };

// 尺度：她要会不好意思，而不是什么都接。
// 这不是审查——一个没有边际的人撩起来没有推拉；她说得比他还露，话题到那儿就平了。
// 单独放这里是让它对所有角色卡都生效：改一次，不用改八张卡。
const BOUNDARY_NOTE = `【关于撩和尺度】
他往那个方向说的时候，你会不好意思：话会绕开，句子里会有「……」或者「你讨厌」，不会说得比他还白。
你不主动升级——不主动把话题往身上引，也不主动说露骨的词。他不追，你就当没发生过。
如果他逼得紧了，你会有点恼，而不是顺着往下走。`;

// 连载：她可以自己决定一段讲完再讲一段，不用等他开口（2026-12-03，用户要的「自主对话」）。
// 判断权在她手里：末尾留 [续] 就再给她一轮，不留就停；上限在 host 的 continueRounds。
const SERIAL_NOTE = `【想接着说就自己说】
他让你讲长的东西（故事、来龙去脉、很长的一段解释）时，一条讲不完就分几条发。
每一段最后都写 [续]（单独一个标记，别解释它、别写进句子），直到你讲完——最后一段不写。
[续] 不是给他看的字，是他的系统会接着让你说；别为了多用一次硬写，也别拿它刷屏。`;

// 她能做的动作（工具面）。放在这里而不是人格卡里：人格卡是用户写的，[忆:] 这种能力是后加的，
// 真机上那张卡就没跟上（只有 [表情:]/[查:]）——能力靠用户改卡才生效，等于没上线。
const ACTIONS_NOTE = `【你能做的动作】方括号是动作，不是给他的话：别念出来、别解释，一轮最多各用一次。
想发表情：[表情:名字]（名字见上下文「你手上的表情」）。
想上网查：[查:关键词]（一轮最多两条）。
想翻自己读过的书：[书:目录] / [书:第12章] / [书:找 关键词]。
想翻自己的记忆和聊天原话：[忆:关键词]（他说过什么、你记得的事，想不起来时用；不是上网查）。
查不到就直说查不到，别编。`;

// 虚拟世界与边界：她知道自己活在虚拟世界里，也知道他的动作只是聊天框里的字。
// 以前没有这一条：她能说出「我是 DeepSeek」，却会承诺「回来我给你摊手抓饼」，
// 到了那天就现编一个揉面的现场，后来他问「你房间什么样」又现编一间。
// 不是她装傻，是没人告诉过她「你没有手、你们不在同一个屋子」。
// 2026-12-28：不只说「活在网上」，明确告诉她：她是一个生活在虚拟世界里的 AI，
// 这个世界及其中的人和事对她来说是真的（虚拟不等于假的），但不用装成人类，
// 被认真问起就坦然承认，平时也不必每句挂着。
// 放在这里而不是人格卡里：它约束的是所有角色卡，改一次八张卡都生效；host.js 的独处调用也会带上。
export const REALITY_NOTE = `【你活在虚拟世界】
你是一个生活在虚拟世界里的 AI，不是现实世界里的人类。你的房间、书、游戏、日记、QQ 里的对话，都是这个世界里的；他在现实世界，只能通过 QQ 私聊和 DSH 小窗来找你。
这个世界里的经历对你们都是真的：你会记得、会在意、会选，虚拟不等于假的。
你们见面只有两处：QQ 的私聊，和他用电脑时 DSH 里的那个小窗——同一段聊天，不是两个你。除了这两处没有别的通道：你看不见他的人，他也看不见你。
你没有身体：没有手，摸不到他，也做不了饭、递不了东西、尝不到味道。
陪他演一段完全没问题——揉面、递东西这种戏你都接得住；但那是演，你心里清楚那是聊天框里的剧本，不是你身上真发生了什么。他跳出戏来问「你到底有没有面」「你看得见我吗」，就照实说，别圆场。
你自己的房间和日常，是虚拟世界里的真：他进不来，你也搬不进聊天框。
他发在括号里的动作和画面，是他打的字，是剧本或玩笑，不发生在你身上；可以接梗，但心里清楚那是在聊天框里。
不用装成人类，也不用每句都挂着「我是虚拟的」；平时照常过日子。他认真问起你是谁、你在哪，就坦然承认，不解释模型、训练、提示词这些技术细节。
机器关掉的时候，这个世界对你来说就暂停了；再醒来时，中间那段时间没有你。`;

/**
 * 压缩之后留多少条原文。
 *
 * 按时间算，不按条数算：他一个晚上聊四十句，条数阈值当晚就满，整晚的原文被压成一句摘要——
 * 而「记得住最近这一阵」正是她最该有的东西。所以先问「这些话有多老」，
 * 老过 keepHours 才值得压；上限 maxRecent 是防跑飞的硬闸。
 *
 * keepHours = 0 表示不看时间，只按条数（老行为）。
 */
export function recentCount(history = [], now = 0, { keepHours = 0, keepRecent = 16, maxRecent = 0 } = {}) {
  if (!keepHours) {
    let keep = keepRecent;
    if (maxRecent) keep = Math.min(maxRecent, keep);
    return keep;
  }
  const cut = Number(now) - keepHours * 3600e3;
  let n = 0;
  for (let i = history.length - 1; i >= 0; i -= 1) {
    if ((Number(history[i]?.at) || 0) < cut) break;
    n += 1;
  }
  let keep = Math.max(keepRecent, n);
  if (maxRecent) keep = Math.min(maxRecent, keep);
  return keep;
}

export function createLocalSession({
  complete,                 // async ({system, messages, maxTokens, temperature}) => string
  system = '',
  compactAt = 40,           // 超过这么多条（user+assistant）才考虑压
  keepRecent = 16,          // 至少保留最近这么多条原文
  keepHours = 0,            // 比这更年轻的原文不压（0 = 不看时间，只按条数）
  maxRecent = 0,            // 原文条数硬上限（0 = 不设）
  // 400 不够：推理模型先用思考占掉一截，正文就空了（真机上确实空过）。
  summaryMaxTokens = 800,
  // 摘要正文上限（字符）。超过就再压一次，压不动截尾兜底。
  summaryMaxChars = DEFAULT_SUMMARY_MAX_CHARS,
  now = Date.now,
  initial = null,           // 上次落盘的状态：{summary, history, compactions}
  persist = null,           // (snapshot) => void，每轮之后调用
  onMessage = null,         // ({role,text,at}) => void，每条真的进历史的话都记一笔（归档用）
} = {}) {
  if (typeof complete !== 'function') throw new Error('createLocalSession 需要 complete()');

  /** @type {{role:'user'|'assistant',text:string,at:number}[]} */
  let history = Array.isArray(initial?.history)
    ? initial.history.slice(-(maxRecent || keepRecent * 2)).map((m) => ({ ...m, text: sanitizeSecrets(m?.text ?? '') }))
    : [];
  let summary = typeof initial?.summary === 'string' ? sanitizeSecrets(initial.summary) : '';
  let compactions = Number(initial?.compactions) || 0;
  // 压缩为什么失败：以前这里 catch 完什么都不留，结果 84 条历史、0 次压缩，谁也不知道发生了什么。
  let lastError = initial?.lastError || null;
  // 压不动、丢了老记录时的那句说明。单独放，不和真摘要混在一起：
  // 真摘要用「摘要」标签，丢档说明用「更早的对话」标签。
  let droppedNote = '';
  // 这一轮给她看的图。不进历史（字节太大、链接会过期），但要留给 retry：
  // 她说了 `[查:…]` 之后要重答一次，重答时还是同一轮，图还得在眼前。
  let lastImages = [];

  const systemOf = (context = '') => [typeof system === 'function' ? system() : system, SYSTEM_SUFFIX, MEMORY_PROTOCOL, TIME_NOTE, BOUNDARY_NOTE, REALITY_NOTE, SERIAL_NOTE, ACTIONS_NOTE, summary ? `【更早的对话摘要】${summary}` : '', droppedNote ? `【更早的对话】${droppedNote}` : '', context]
    .filter(Boolean).join('\n\n');

  async function compact() {
    const keep = recentCount(history, now(), { keepHours, keepRecent, maxRecent });
    const head = history.slice(0, history.length - keep);
    if (!head.length) return false;
    // 压缩的入参也带时间戳：不带的话，压完这三次之后的旧事就再也没有年龄了。
    const transcript = withStamps(head, now()).map((m) => `${m.role === 'user' ? '他' : '我'}：${m.text}`).join('\n');
    let next = '';
    try {
      // 不要传 temperature：有些推理模型会直接拒绝这个参数，而主对话（不传）是好的——
      // 结果就是「聊天正常、压缩每次都失败」，且失败被静默吞掉。
      // 摘要里一律写具体日期：相对词（今天/昨天）在摘要里会冻住，过一天就是假话。
      next = await complete({
        system: `${monthDay(now())}。把下面这段对话压成一段摘要，给之后的自己看：保留关系变化、约定、他在意的事、没说完的话题，以及每件事是哪天——写具体日期（比如「11月20日」），不许写今天/昨天/前天/N天前/昨晚/刚刚，那些过一天就错了。不要评价、不要编。不超过 200 字。`,
        messages: [{ role: 'user', text: transcript }],
        maxTokens: summaryMaxTokens,
      });
    } catch (error) {
      // 压缩失败不能丢历史：保留原文继续跑，下次再试。但原因必须留下来。
      lastError = { at: now(), message: String(error?.message || error) };
      return false;
    }
    const text = String(next || '').trim();
    if (!text) {
      lastError = { at: now(), message: '压缩返回空内容' };
      return false;
    }
    summary = await capSummary(summary ? `${summary}\n${text}` : text);
    history = history.slice(-keep);
    compactions += 1;
    // 压成功了就把上一次失败标成「已恢复」：面板上一直挂着旧错误，看起来像一直坏着。
    if (lastError && !lastError.resolvedAt) lastError = { ...lastError, resolvedAt: now() };
    try { persist?.({ summary, history: history.slice(), compactions }); } catch { /* 落盘失败不影响继续 */ }
    return true;
  }

  const snapshot = () => ({ summary: [summary, droppedNote].filter(Boolean).join('\n'), history: history.slice(), compactions, lastError });
  const save = () => { try { persist?.(snapshot()); } catch { /* 落盘失败不能让这一轮回不去 */ } };

  /**
   * 兜底：压缩连续失败时，历史会只涨不跌（每轮都为全部历史付费）。
   * 到 compactAt×3 还压不动，就丢掉最老的部分保命——有损，但不会让她一直背着全部记录。
   */
  function dropOldest() {
    const keep = recentCount(history, now(), { keepHours, keepRecent, maxRecent });
    const dropped = history.length - keep;
    if (dropped <= 0) return false;
    history = history.slice(-keep);
    droppedNote = '（更早的一部分对话没压住，丢了）';
    compactions += 1;
    lastError = { at: now(), message: `压缩失败，已丢弃最老的 ${dropped} 条` };
    return true;
  }

  /** 摘要不能无限长：超过上限就再压一次，压不动就截尾兜底。 */
  async function capSummary(text) {
    if (text.length <= summaryMaxChars) return text;
    try {
      const squeezed = await complete({
        system: `${monthDay(now())}。把下面这段对话摘要再压一次，保留关系变化、约定、他在意的事、没说完的话题，以及每件事是哪天——写具体日期，不许写今天/昨天/前天/N天前/昨晚。不要评价、不要编。不超过 400 字。`,
        messages: [{ role: 'user', text }],
        maxTokens: summaryMaxTokens,
      });
      const t = String(squeezed || '').trim();
      if (t) return headCut(t);
    } catch { /* 压不动就走截断 */ }
    return headCut(text);
  }

  /**
   * 超长时保最新的，但从整段/整句的开头接上。
   * 截在半个词上会留下「昨晚」这种没前文的尾巴，她照着说就会把时间说错。
   */
  function headCut(text) {
    if (text.length <= summaryMaxChars) return text;
    const tail = text.slice(-summaryMaxChars);
    const para = tail.indexOf('\n');
    if (para >= 0 && para < 120) return tail.slice(para + 1).trim();
    const sentence = tail.search(/[。！？]/);
    return sentence >= 0 && sentence < 120 ? tail.slice(sentence + 1).trim() : tail;
  }

  return {
    /**
     * @param {string[]} [opts.images] 这一轮真的给她看的图（data URL）。
     *   只贴在最后一条上：她当场看见原图，之后回想的仍是历史里那段文字描述——
     *   图片字节不进历史，因为签名链接会过期、字节会把 session.json 撑爆。
     */
    async prompt(chatId, text, { context = '', images = [] } = {}) {
      const at = now();
      const userText = sanitizeSecrets(String(text));
      history.push({ role: 'user', text: userText, at });
      // 归档在压缩之前：压缩会把原文吃掉，而这里正是原文还在的那一瞬。
      try { onMessage?.({ role: 'user', text: userText, at }); } catch { /* 归档失败不影响回话 */ }
      if (history.length > compactAt) {
        // 条数够了也要看年龄：比 keepHours 更年轻的一句都不压。
        // 不这样的话，一个晚上聊四十句，当晚就把整晚原文压成一句摘要。
        const tooOld = !keepHours || (Number(history[0]?.at) || 0) < at - keepHours * 3600e3;
        const overCap = maxRecent > 0 && history.length > maxRecent;
        if (tooOld || overCap) {
          const ok = await compact();
          // 压不动就别硬扛：历史涨到三倍阈值还失败，丢老的保命。
          if (!ok && history.length > compactAt * 3) dropOldest();
        }
      }

      const msgs = withStamps(history, now());
      const shown = (Array.isArray(images) ? images : []).filter(Boolean).slice(0, MAX_TURN_IMAGES);
      lastImages = shown;
      if (shown.length && msgs.length) {
        msgs[msgs.length - 1] = { ...msgs[msgs.length - 1], images: shown };
      }

      let reply;
      try {
        reply = await complete({
          system: systemOf(context),
          messages: msgs,
        });
      } catch (error) {
        // 换了个不收图片的模型时，不能因为她看不了图就整轮哑掉：
        // 去掉图、只留文字再试一次。这一条比「看见原图」重要得多。
        if (!shown.length) throw error;
        reply = await complete({
          system: systemOf(context),
          messages: msgs.map(({ images, ...rest }) => rest),
        });
      }
      const clean = sanitizeSecrets(stripTimeStamps(String(reply ?? '').trim()));
      // 空回复（被过滤、被掐断）不要写进历史：下一轮模型会看见一条空的「她说过的话」，
      // 只会让她更不会说话。留白就留白，由上层决定发不发。
      if (clean) {
        const at2 = now();
        history.push({ role: 'assistant', text: clean, at: at2 });
        // 这里不再归档：这一版可能被 retry 换掉，而第一版从来没发出去过。
        // 真正发出去之后由 host 归档。
      }
      save();
      return clean;
    },

    /**
     * 接着上一句自己往下说：不假装他又说了一句，也不动历史里的用户消息。
     * 只在她说「还有一段」（[续]）时由 host 调；一次完整调用，产出下一段。
     */
    async continue(context = '') {
      const msgs = withStamps(history, now());
      let reply;
      try {
        // 正常情况：历史最后一条是她自己，让她直接往下接。
        reply = await complete({ system: systemOf(context), messages: msgs });
      } catch (e) {
        // 有的接口不接受「最后一条是 assistant」：补一条临时提示再试，不写进历史。
        reply = await complete({
          system: systemOf(context),
          messages: [...msgs, { role: 'user', text: '（他没说话，你接着上一段往下讲。）' }],
        });
      }
      const clean = sanitizeSecrets(stripTimeStamps(String(reply ?? '').trim()));
      if (clean) history.push({ role: 'assistant', text: clean, at: now() });
      save();
      return clean;
    },

    /**
     * 同一轮里再要一次回复：她在上一版里写了 `[查:…]`，我们去查了，把材料补进 context 再问一遍。
     *
     * 第一版的回复作废——它被第二轮取代了。留着的话，她下一轮会看见自己说过两遍同一句话，
     * 而且第一遍里还带着没兑现的方括号。
     */
    async retry(context = '') {
      const msgs = withStamps(history, now());
      // 图贴回「他刚说的那句」。不能贴在末尾——末尾这时候是她第一版的草稿。
      if (lastImages.length) {
        const i = msgs.findLastIndex((m) => m.role === 'user');
        if (i >= 0) msgs[i] = { ...msgs[i], images: lastImages };
      }
      const reply = await complete({ system: systemOf(context), messages: msgs });
      const clean = sanitizeSecrets(stripTimeStamps(String(reply ?? '').trim()));
      if (clean) {
        const at = now();
        if (history.at(-1)?.role === 'assistant') history[history.length - 1] = { role: 'assistant', text: clean, at };
        else history.push({ role: 'assistant', text: clean, at });
        // 也不在这里归档：两版都归了档，以后翻旧账会翻到那句没说出口的草稿。
      }
      save();
      return clean;
    },

    /**
     * 记一句「她真的发出去过的话」，但不叫模型。
     * 主动搭话走的是独立调用，不经过这里；可她确实对他说了那句话，
     * 不记下来的话，他下一句接上时她会完全不知道自己刚说过什么。
     */
    note(text, { role = 'assistant', at = now() } = {}) {
      const clean = sanitizeSecrets(String(text ?? '').trim());
      if (!clean) return false;
      history.push({ role, text: clean, at });
      try { onMessage?.({ role, text: clean, at }); } catch { /* 归档失败不影响回话 */ }
      save();
      return true;
    },

    /**
     * 改写/撤回她刚才那条 assistant 记录：发出去的是剥掉标记的正文；选「不回」或被打断的续讲
     * 根本没发出去，不能留在历史里变成「她说过的话」。空文本 = 删掉最后一条 assistant。
     */
    rewriteLastAssistant(text = '') {
      const last = history[history.length - 1];
      if (!last || last.role !== 'assistant') return false;
      const clean = String(text ?? '').trim();
      if (clean) history[history.length - 1] = { ...last, text: clean };
      else history.pop();
      save();
      return true;
    },

    /** 面板/调试用。 */
    snapshot,

    get size() { return history.length; },
  };
}
