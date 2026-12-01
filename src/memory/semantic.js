// 语义记忆：从他嘴里学到的、以后一直管用的规矩和偏好。
//
// 和记忆卡的分工：
//   记忆卡 = 发生了什么（原话、看到的事、想法），会淡忘、会被数量挤掉；
//   语义记忆 = 从那些事里抽出来的一条「长期规则」，不走淡忘、按相关度检索。
//
// 四条规矩（2026-12-01 用户拍板加）：
//   1. 只从他真说出口的话里抽（source=said），或者系统里真发生过的（source=seen）；
//   2. 每条都带 evidence（原话片段）。抽不出原话就不记——语义记忆最容易变成编造；
//   3. 同一件事只留一条，后来的合并（不存五遍「不吃香菜」）；
//   4. 上限 SEMANTIC_MAX 条，满了先丢最不重要、最久没被想起的。
//
// 纯函数 + 注入时钟，状态由 host 落 semantics.json。

import { tokenize } from './search.js';

export const SEMANTIC_MAX = 120;
export const SEMANTIC_TEXT_MAX = 60;
export const SEMANTIC_EVIDENCE_MAX = 80;
export const SEMANTIC_KINDS = ['preference', 'rule', 'knowledge'];
const DAY_MS = 86400e3;

export const createSemantic = (now = 0) => ({ version: 1, at: Number(now) || 0, records: [] });

function shortHash(s) {
  let h = 5381;
  for (const ch of String(s)) h = ((h * 33) ^ ch.charCodeAt(0)) >>> 0;
  return h.toString(36);
}

const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

/** 切句：只按句末标点，句子里保留原文。 */
const sentenceOf = (text) => String(text ?? '').split(/(?<=[。！？!?\n])/).map((s) => s.trim()).filter(Boolean);

const PREFERENCE = [
  /^我(?:不|不能|不爱)(?:喜欢|吃|喝|碰|接受|太吃)[^，。！？!?]{1,16}/u,
  /^我讨厌[^，。！？!?]{1,16}/u,
  /^我受不了[^，。！？!?]{1,16}/u,
  /^我对[^，。！？!?]{1,16}?(?:过敏|不舒服)/u,
  /^我(?:喜欢|爱吃|爱喝|爱看|爱听)[^，。！？!?]{1,16}/u,
];
const RULE = /^(?:以后|下次|往后|明天起|今后|再也别|别再|不要再|不许|记得|别忘了)[^。！？!?]{2,40}/u;

/** 这句话里能抽出哪条长期规矩。抽不出就返回 []。 */
export function extractSemantic(text) {
  const out = [];
  for (const raw of sentenceOf(text)) {
    // 他句子里带「我」才是在说他自己的偏好/要求；转述别人的不算。
    if (!raw.includes('我')) continue;
    const s = clip(raw, SEMANTIC_TEXT_MAX);
    if (!s) continue;
    if (PREFERENCE.some((re) => re.test(s))) {
      out.push({ kind: 'preference', text: clip(s.replace(/我/g, '他'), SEMANTIC_TEXT_MAX), evidence: raw });
      continue;
    }
    if (RULE.test(s)) {
      out.push({ kind: 'rule', text: clip(`他要求：${s.replace(/我/g, '他')}`, SEMANTIC_TEXT_MAX), evidence: raw });
    }
  }
  return out;
}

/** 两段话是不是同一件事（字符二元组重合度）。 */
export function sameTopic(a, b) {
  const x = new Set(tokenize(a));
  const y = new Set(tokenize(b));
  if (!x.size || !y.size) return false;
  let hit = 0;
  for (const t of x) if (y.has(t)) hit += 1;
  return hit / Math.min(x.size, y.size) >= 0.6;
}

/**
 * 从他的原话里学规矩。同一件事合并，不重复占位。
 * @returns {{state: object, added: object[]}}
 */
export function learnSemantic(state = {}, text = '', { now = 0, memoryId = '', importance = 0 } = {}) {
  const t = Number(now) || 0;
  const next = { ...(state || createSemantic(t)), at: t, records: [...(state?.records || [])] };
  const added = [];
  for (const got of extractSemantic(text)) {
    const i = next.records.findIndex((r) => sameTopic(r.text, got.text));
    if (i >= 0) {
      const old = next.records[i];
      next.records[i] = {
        ...old,
        // 后来的说法更长就用新的（「不吃香菜」→「不吃香菜和葱」）
        text: got.text.length > String(old.text).length ? got.text : old.text,
        evidence: clip(got.evidence, SEMANTIC_EVIDENCE_MAX),
        lastSeenAt: t,
        hits: (Number(old.hits) || 0) + 1,
        importance: Math.max(Number(old.importance) || 0, importance || 0),
      };
      continue;
    }
    const rec = {
      id: `s_${shortHash(got.text)}`,
      kind: got.kind,
      text: clip(got.text, SEMANTIC_TEXT_MAX),
      evidence: clip(got.evidence, SEMANTIC_EVIDENCE_MAX),
      source: 'said',
      memoryId: String(memoryId || ''),
      importance: importance || (got.kind === 'rule' ? 75 : 70),
      at: t,
      lastSeenAt: t,
      hits: 0,
    };
    next.records.push(rec);
    added.push(rec);
  }
  return { state: pruneSemantic(next, t), added };
}

/** 记一条知识（游戏规则之类，系统里真发生过的，source=seen）。 */
export function addKnowledge(state = {}, { text = '', evidence = '', now = 0, importance = 50, refs = null } = {}) {
  const t = Number(now) || 0;
  const body = clip(text, SEMANTIC_TEXT_MAX);
  if (!body) return { state: state || createSemantic(t), added: null };
  const next = { ...(state || createSemantic(t)), at: t, records: [...(state?.records || [])] };
  const i = next.records.findIndex((r) => sameTopic(r.text, body));
  if (i >= 0) {
    next.records[i] = { ...next.records[i], lastSeenAt: t, hits: (Number(next.records[i].hits) || 0) + 1 };
    return { state: next, added: null };
  }
  const rec = {
    id: `s_${shortHash(body)}`,
    kind: 'knowledge',
    text: body,
    evidence: clip(evidence, SEMANTIC_EVIDENCE_MAX),
    source: 'seen',
    memoryId: '',
    refs: refs && typeof refs === 'object' ? { ...refs } : null,
    importance,
    at: t,
    lastSeenAt: t,
    hits: 0,
  };
  next.records.push(rec);
  return { state: pruneSemantic(next, t), added: rec };
}

/** 满了先丢最不重要的：重要度 + 被想起的次数 + 新近，低者先走。 */
export function pruneSemantic(state = {}, now = 0) {
  const records = [...(state?.records || [])];
  if (records.length <= SEMANTIC_MAX) return { ...(state || createSemantic(now)), at: Number(now) || Number(state?.at) || 0, records };
  const value = (r) => {
    const days = Math.max(0, (Number(now) - (Number(r.lastSeenAt) || Number(now))) / DAY_MS);
    return (Number(r.importance) || 50) + (Number(r.hits) || 0) * 10 - Math.min(30, days / 2);
  };
  records.sort((a, b) => value(b) - value(a) || (Number(b.lastSeenAt) || 0) - (Number(a.lastSeenAt) || 0));
  return { ...(state || createSemantic(now)), at: Number(now) || Number(state?.at) || 0, records: records.slice(0, SEMANTIC_MAX) };
}

/** 相关度排序：query 命中优先，其次重要度和新近。 */
export function rankSemantic(state = {}, { query = '', now = 0 } = {}) {
  const q = new Set(tokenize(query));
  const scoreOf = (r) => {
    const toks = new Set(tokenize(`${r.text} ${r.evidence || ''}`));
    let hit = 0;
    for (const t of q) if (toks.has(t)) hit += 1;
    const days = Math.max(0, (Number(now) - (Number(r.lastSeenAt) || Number(now))) / DAY_MS);
    const fresh = 0.7 + 0.3 * Math.exp(-days / 60);
    return hit * 10 * fresh + (Number(r.importance) || 50) / 100;
  };
  return [...(state?.records || [])]
    .map((r) => ({ rec: r, score: scoreOf(r), hit: [...q].some((t) => new Set(tokenize(`${r.text} ${r.evidence || ''}`)).has(t)) }))
    .sort((a, b) => b.score - a.score);
}

/**
 * 这一轮该注入哪几条：只放和他这句真相关的；没有相关的就一条都不放。
 * 语义记忆宁可不出现，也别每轮刷一遍「他喜欢猫」。
 */
export function selectSemantic(state = {}, { query = '', now = 0, max = 2 } = {}) {
  const ranked = rankSemantic(state, { query, now });
  const picks = ranked.filter((x) => x.hit).slice(0, Math.max(0, max)).map((x) => x.rec);
  return { picks, text: renderSemanticPicks(picks) };
}

/** 注入块。没有就空串（不占提示词）。 */
export function renderSemanticPicks(picks = []) {
  if (!picks.length) return '';
  return ['【你记得他定下的规矩/偏好】', ...picks.map((r) => `- ${r.text}`)].join('\n');
}

/** 方便面板/调试：全部语义记忆的文本行。 */
export function renderSemantic(state = {}, { query = '', now = 0, max = 2 } = {}) {
  return selectSemantic(state, { query, now, max }).text;
}
