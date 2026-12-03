// 技能记忆：她玩出来、能带到下一局的打法。只用在游戏上（2026-12-01 用户拍板）。
//
// 和语义记忆的区别：语义记忆是「他定的规矩」（事实），技能是「怎么把这件事做好」（策略）。
// 策略没有外部证据，所以学的时候必须和这一局的真实结果绑在一起：
//   [学到:…] 是局后感想那次调用里顺手写的一行，结果（输赢/步数）由系统记，她编不了。
//
// 五条规矩：
//   1. 没写 [学到:] 就不学——不替她编「她学会了」；
//   2. 同一款游戏最多 SKILL_MAX_PER_GAME 条，先丢输了且过期的；
//   3. 赢的排前面；下一局只注入最近两条，多了提示词变啰嗦；
//   4. 只在玩这款游戏时注入，不进聊天上下文；
//   5. 只认游戏（暂时）——别的技能还没有能当裁判的结果。

import { tokenize } from './search.js';

export const SKILL_MAX_PER_GAME = 6;
export const SKILL_LOSE_KEEP_MS = 14 * 86400e3;
export const SKILL_INJECT_MAX = 2;
export const SKILL_TEXT_MAX = 60;
const DAY_MS = 86400e3;

export const createSkills = (now = 0) => ({ version: 1, at: Number(now) || 0, games: {} });

const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

function shortHash(s) {
  let h = 5381;
  for (const ch of String(s)) h = ((h * 33) ^ ch.charCodeAt(0)) >>> 0;
  return h.toString(36);
}

/** 从局后感想里剥出 `[学到:…]`；没有就返回原文本、skill 空串。 */
export function parseSkill(reply) {
  const raw = String(reply ?? '');
  const hit = /\[学到\s*[:：]\s*([^\]\n]{1,80})\]/.exec(raw);
  const rest = raw
    .replace(/\[学到\s*[:：]\s*[^\]\n]{1,80}\]/g, '')
    .replace(/\[学到[^\]\n]*$/g, '')   // 被 token 切断的残片
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
  const skill = hit ? clip(hit[1], SKILL_TEXT_MAX) : '';
  if (!skill || /^(没有|无|算了|没学到)[。.！!…]?$/.test(skill)) return { text: rest, skill: '' };
  return { text: rest, skill };
}

/** 两段打法是不是同一招（字符二元组重合度）。 */
function sameTrick(a, b) {
  const x = new Set(tokenize(a));
  const y = new Set(tokenize(b));
  if (!x.size || !y.size) return false;
  let hit = 0;
  for (const t of x) if (y.has(t)) hit += 1;
  return hit / Math.min(x.size, y.size) >= 0.6;
}

/** 输了很久的打法先清掉：她自己的经验也会过时。 */
export function pruneSkills(state = {}, now = 0) {
  const t = Number(now) || 0;
  const games = {};
  for (const [id, g] of Object.entries(state?.games || {})) {
    const lessons = (Array.isArray(g?.lessons) ? g.lessons : [])
      .filter((l) => l && l.text)
      // 按「最近一次用到」而不是「学会的时刻」淘汰：老招这几天还在用，就不该因为创建得早被清掉。
      .filter((l) => l.result?.victory || t - (Number(l.lastAt) || Number(l.at) || 0) < SKILL_LOSE_KEEP_MS);
    if (!lessons.length) continue;
    games[id] = { title: String(g?.title || ''), at: Number(g?.at) || 0, lessons };
  }
  return { ...(state || createSkills(t)), at: t, games };
}

/**
 * 学一条。结果由系统给（她说不算），同一招合并、赢的覆盖输的。
 * @returns {{state: object, added: object|null}}
 */
export function learnSkill(state = {}, { gameId = '', title = '', text = '', at = 0, result = {} } = {}) {
  const t = Number(at) || 0;
  const id = String(gameId || '').trim();
  const body = clip(text, SKILL_TEXT_MAX);
  if (!id || !body) return { state: state || createSkills(t), added: null };
  // 先合并、最后再清理：以前进门先 prune，于是「20 天前学会、今天又用了一次」的那招
  // 在合并之前就被当过期删了，重新学一遍再从零累计。
  const source = state || createSkills(t);
  const base = { ...source, games: { ...(source.games || {}) } };
  const out = { ...base, games: { ...(base.games || {}) } };
  const game = { title: String(title || base.games[id]?.title || ''), at: t, lessons: [...(base.games[id]?.lessons || [])] };
  const win = Boolean(result?.victory);
  const hit = game.lessons.find((l) => sameTrick(l.text, body));
  if (hit) {
    // 同一招又出现了：刷新结果；赢过就记下「这招赢过」，输了不抹掉赢过的记录。
    game.lessons = game.lessons.map((l) => (l === hit ? {
      ...l,
      lastAt: t,
      uses: (Number(l.uses) || 0) + 1,
      wins: (Number(l.wins) || 0) + (win ? 1 : 0),
      result: win ? { victory: true, reason: result?.reason || '', decisions: Number(result?.decisions) || 0 }
        : (l.wins > 0 ? l.result : { victory: false, reason: result?.reason || '', decisions: Number(result?.decisions) || 0 }),
    } : l));
    out.games[id] = game;
    return { state: pruneSkills(out, t), added: null };
  }
  const rec = {
    id: `k_${shortHash(`${id}|${body}`)}`,
    text: body,
    at: t,
    lastAt: t,
    uses: 1,
    wins: win ? 1 : 0,
    result: { victory: win, reason: String(result?.reason || ''), decisions: Number(result?.decisions) || 0 },
  };
  game.lessons.push(rec);
  // 上限：先丢输的、最旧的；再丢最旧的。
  if (game.lessons.length > SKILL_MAX_PER_GAME) {
    const rank = (l) => (Number(l.wins) || 0) > 0 ? 1 : 0;
    game.lessons = [...game.lessons]
      .sort((a, b) => rank(b) - rank(a) || (Number(b.lastAt) || 0) - (Number(a.lastAt) || 0))
      .slice(0, SKILL_MAX_PER_GAME)
      .sort((a, b) => (Number(a.at) || 0) - (Number(b.at) || 0));
  }
  out.games[id] = game;
  return { state: pruneSkills(out, t), added: rec };
}

/**
 * 这局能用哪几条：同一款游戏的，赢的优先、然后按新近。
 * @returns {object[]}
 */
export function skillLines(state = {}, gameId = '', { now = 0, max = SKILL_INJECT_MAX } = {}) {
  const g = state?.games?.[String(gameId || '')];
  if (!g) return [];
  const t = Number(now) || 0;
  return [...(g.lessons || [])]
    .filter((l) => l && l.text && (l.result?.victory || t - (Number(l.lastAt) || Number(l.at) || 0) < SKILL_LOSE_KEEP_MS))
    .sort((a, b) => (Number(b.wins) || 0) - (Number(a.wins) || 0) || (Number(b.lastAt) || 0) - (Number(a.lastAt) || 0))
    .slice(0, Math.max(0, max))
    .map((l) => String(l.text));
}

/** 下局提示词里那一段。没有就空串（不占词）。 */
export function renderSkills(state = {}, gameId = '', { now = 0, max = SKILL_INJECT_MAX } = {}) {
  const lines = skillLines(state, gameId, { now, max });
  if (!lines.length) return '';
  return ['【你以前玩这游戏记下的打法】', ...lines.map((x) => `- ${x}`), '照不照做你自己判断，不合适就按眼前的局面来。'].join('\n');
}

/** 面板/调试用：每款游戏各几条、最后更新时间。 */
export function skillStats(state = {}, now = 0) {
  const pruned = pruneSkills(state, now);
  const games = Object.entries(pruned.games).map(([id, g]) => ({
    id, title: g.title, lessons: g.lessons.length,
    won: g.lessons.filter((l) => Number(l.wins) > 0).length, at: g.at,
  }));
  return { total: games.reduce((s, g) => s + g.lessons, 0), games };
}
