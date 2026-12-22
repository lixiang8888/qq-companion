// 感知记忆的检索：先便宜地召回，再让模型真看图确认。
//
// 两段式是这套东西的核心：文字召回负责「别漏」，模型复核负责「别认错」。
// 只做第一段会认错图（一次都不提还更好），只做第二段会每轮都付一次看图的钱。
//
// 触发不看关键词：发完图之后聊别的，他那句里一个字都不带「图」，靠词汇表就等于永远想不起来。
// （「他到底是不是在说一张图」这层判断在 host 的 recallPerception 里，用的是「提没提图」，
//  不是分数门槛——BM25 的绝对分随库里条数涨，拿它当门槛在旧代码里从没真正生效过。）

import { search } from '../memory/search.js';
import { slotsText } from './slots.js';

/** 召回门槛（只是挡「一个词都没撞上」的噪声）。感知记录带 importance 100 / clarity vivid，
 *  真命中通常在 2~7 分之间，所以这里不能当「相关不相关」的分界线用。 */
export const MIN_SCORE = 0.15;

/** 超过这个分，就不只是"提一句"，而是把图贴回去让她重看一遍。 */
export const REOPEN_SCORE = 0.4;

export const RECHECK_MAX_PER_HOUR = 5;
const HOUR = 3600e3;

/**
 * 文字召回候选。给记录补一个 text（标题+描述+槽），喂给记忆那套 2-gram BM25。
 * @returns {object[]} 原记录，按分排序；门槛不过返回空数组
 */
export function candidates(records = [], query = '', { now = 0, limit = 5, minScore = MIN_SCORE } = {}) {
  const withText = records.map((rec) => ({ ...rec, text: slotsText(rec) }));
  const hits = search(withText, query, { now, limit });
  if (!hits.length || hits[0].score < minScore) return [];
  // 带上分数：调用方要按「够不够高」决定是提一句还是把图贴回去重看。
  return hits.map((h) => ({ rec: records.find((r) => r.id === h.rec.id) || h.rec, score: h.score }));
}

/**
 * 复核：一次把候选图交给模型，只许回一个数字。
 * 必须把他这句话一起给它——不然它不知道在核对什么，只会瞎选第 1 张。
 */
export function recheckPrompt(text = '') {
  const q = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  return `他刚才说：「${q}」\n这几张图里，哪一张是他说的那件事？只回一个数字，第几张就从 1 开始数；都不是就回 0。`
    + '\n注意：只是碰巧出现同一个词（时间、称呼、常用词）不算，图的内容要真的和这句话相关。不要解释。';
}

// 纯寒暄不翻旧图：一句「晚上好呀」只因图注里写着「晚上10:46」就被当成在说那张图。
const SMALL_TALK = /^(?:(?:晚上好|早上好|上午好|中午好|下午好|早安|午安|晚安|你好|您好|哈喽|嗨|hello|hi|在吗|在不在|在干嘛|干嘛呢|想你了|我回来了|回来了|吃了吗|睡了吗|早|好)+[呀啊哇哦嘛呢啦哟~～!！。.，,?？\s]*)$/i;

/** 整句都是招呼/寒暄（去掉语气词和标点后不剩别的内容）。 */
export function isSmallTalk(text = '') {
  const s = String(text || '').trim();
  return Boolean(s) && SMALL_TALK.test(s);
}

/** 读它的结论：1..n 是选中的第几张，0 或读不懂都算「都没选中」。 */
export function parsePick(text, n = 1) {
  const s = String(text || '');
  const m = s.match(/\{\s*"pick"\s*:\s*(\d+)/) || s.match(/-?\d+/);
  const k = m ? Number(m[1] ?? m[0]) : 0;
  return Number.isInteger(k) && k >= 1 && k <= n ? k : 0;
}

/** 限流：每小时最多 5 次复核，超了就只做第一段。 */
export function canRecheck(state = {}, now = 0) {
  const list = (state?.at || []).filter((t) => Number(now) - Number(t) < HOUR);
  return list.length < RECHECK_MAX_PER_HOUR;
}

export function noteRecheck(state = {}, now = 0) {
  const list = (state?.at || []).filter((t) => Number(now) - Number(t) < HOUR);
  return { at: [...list, Number(now) || 0] };
}

const pad2 = (n) => String(n).padStart(2, '0');

// 近窗口：这段时间里他发的图不算"回忆"，它们还是当前话题的一部分。
// 24 小时太长：昨天发的图今天每轮都挂在她眼前，她会一直把旧图当现在的聊。2 小时够一次连续对话。
export const RECENT_MS = 2 * 3600e3;
export const RECENT_MAX = 3;

/**
 * 近窗口里的图：只看时间，不检索。刚聊过的东西不需要「找」。
 * `history` 参数留着是为了老调用方，不再按轮次放宽窗口（那会让旧图挂一整天）。
 */
export function recentShots(records = [], { now = 0, max = RECENT_MAX } = {}) {
  const since = Number(now) - RECENT_MS;
  return (records || [])
    .filter((r) => (Number(r.at) || 0) >= since)
    .sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0))
    .slice(0, max);
}

const hhmm = (ms) => {
  const d = new Date(Number(ms) || 0);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};

/** 图的来源说清楚：转发进来的不是他拍的，别让她当成他的图。 */
const sourceWord = (rec = {}) => (rec.source === 'hers' ? '你自己看到的' : rec.source === 'forward' ? '他转发来的' : '他发的');

/** 近窗口那一行：用完整描述，不是标题——当下聊的就是它。 */
export function recentLine(rec = {}, now = 0) {
  const desc = String(rec.desc || rec.title || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  return `- ${hhmm(rec.at || now)} ${sourceWord(rec)}：${desc || '一张没起名的图'}`;
}

/**
 * 注入的那一行。≤60 字，带日期时刻和来源。
 */
export function perceptionLine(rec = {}, now = 0) {
  const at = Number(rec.at) || Number(now) || 0;
  const d = new Date(at);
  const when = `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  const title = String(rec.title || '').trim() || String(rec.desc || '').trim().slice(0, 30) || '一张没起名的图';
  return `- ${when} ${sourceWord(rec)}：${title}`;
}
