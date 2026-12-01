// 全量事件账：只追加、不修改、不压缩。
//
// 为什么还要它：记忆卡会淡忘、game.recent 只留最近二三十局、novel.readTitles 只留 60 章、
// bilibili.recent 只留 10 场——那些是为了「她这阵在干什么」，不是为了「翻得出全部经历」。
// 这里按时间一条条追加，按月分文件；能按时间、类型、关键词翻。
//
// 只记事件（读到哪章、哪局输赢、哪场 B 站、学到哪条规矩/打法），聊天原文在 transcript 里，
// 两者用 at + refs 对得上，不重复存。

import { appendFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tokenize } from './search.js';

export const TIMELINE_KINDS = ['novel', 'game', 'bilibili', 'rule', 'skill', 'knowledge', 'perception'];
const FILE_RE = /^timeline-(\d{4}-\d{2})\.jsonl$/;
const TEXT_MAX = 300;

/** 这个时刻该写进哪个月的账本。 */
export function fileOf(dataDir, at = 0) {
  const d = new Date(Number(at) || Date.now());
  const m = String(d.getMonth() + 1).padStart(2, '0');
  return join(dataDir, `timeline-${d.getFullYear()}-${m}.jsonl`);
}

/**
 * 追加一条事件。seq 在本月文件里单调递增，保证同一毫秒内也有顺序。
 * 失败不抛（账本坏了不能影响她过日子），返回 null。
 */
export function appendEvent(dataDir, { at = 0, kind = 'event', text = '', refs = null } = {}) {
  const t = Number(at) || Date.now();
  const body = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, TEXT_MAX);
  if (!body) return null;
  const file = fileOf(dataDir, t);
  let seq = 1;
  try {
    if (existsSync(file)) {
      const lines = readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean);
      const last = lines.length ? JSON.parse(lines[lines.length - 1]) : null;
      seq = (Number(last?.seq) || 0) + 1;
    }
  } catch { /* 读不出来就从 1 开始，at 还能排序 */ }
  const evt = { seq, at: t, kind: String(kind || 'event').slice(0, 16), text: body };
  if (refs && typeof refs === 'object') evt.refs = { ...refs };
  try {
    appendFileSync(file, `${JSON.stringify(evt)}\n`, 'utf8');
  } catch {
    return null;
  }
  return evt;
}

/** 读出所有月份的账本（按时间升序；limit 取最后 limit 条）。 */
export function readEvents(dataDir, { from = 0, to = 0, kinds = [], limit = 50 } = {}) {
  const want = new Set((Array.isArray(kinds) ? kinds : []).filter(Boolean));
  const events = [];
  let files = [];
  try {
    files = readdirSync(dataDir).filter((n) => FILE_RE.test(n)).sort();
  } catch {
    return [];
  }
  for (const name of files) {
    let lines = [];
    try { lines = readFileSync(join(dataDir, name), 'utf8').split(/\r?\n/); } catch { continue; }
    for (const line of lines) {
      if (!line.trim()) continue;
      let evt;
      try { evt = JSON.parse(line); } catch { continue; }
      const at = Number(evt?.at) || 0;
      if (!at) continue;
      if (from && at < from) continue;
      if (to && at > to) continue;
      if (want.size && !want.has(evt.kind)) continue;
      events.push({ ...evt, at, seq: Number(evt.seq) || 0 });
    }
  }
  events.sort((a, b) => a.at - b.at || a.seq - b.seq);
  return limit > 0 ? events.slice(-limit) : events;
}

/** 按关键词在事件账里翻（二元切词命中数排序，命中的新近优先）。 */
export function searchEvents(events = [], query = '', { limit = 10, now = 0 } = {}) {
  const q = [...new Set(tokenize(query))];
  if (!q.length) return [];
  const nowAt = Number(now) || Date.now();
  return (Array.isArray(events) ? events : [])
    .map((evt) => {
      const toks = new Set(tokenize(evt.text));
      let hit = 0;
      for (const t of q) if (toks.has(t)) hit += 1;
      if (!hit) return null;
      const days = Math.max(0, (nowAt - Number(evt.at)) / 86400e3);
      return { evt, score: hit / q.length + 0.2 * Math.exp(-days / 90) };
    })
    .filter(Boolean)
    .sort((a, b) => b.score - a.score || b.evt.at - a.evt.at)
    .slice(0, limit)
    .map((x) => x.evt);
}
