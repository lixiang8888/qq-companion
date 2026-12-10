// 桌面小窗：造一个和 QQ 同形的回合，和把会话日志渲染成聊天。
// 纯函数，不碰网络、不碰状态——Host 那边只负责把它塞进 enqueue。

import { parseActions } from './actions.js';
import { splitReply } from './message.js';

export const DESK_MAX_CHARS = 4000;

export function deskBatch({ text, ownerQQ, at = Date.now(), inboundSeq = 0, maxChars = DESK_MAX_CHARS } = {}) {
  const raw = String(text ?? '').trim();
  const body = raw.length > maxChars ? `${raw.slice(0, maxChars)}…（后面太长，没看完）` : raw;
  const msg = {
    kind: 'private',
    userId: Number(ownerQQ),
    text: body,
    parts: [body],
    segments: [],
    images: [],
    perceptions: [],
    at,
    inboundSeq,
    channel: 'desk',
  };
  return { msgs: [msg], texts: [body], last: msg };
}

export function historyOf(history = [], limit = 40) {
  const max = Math.max(1, Number(limit) || 40);
  const out = [];
  for (const m of (Array.isArray(history) ? history : [])) {
    const role = m?.role === 'assistant' ? 'assistant' : 'user';
    const raw = String(m?.text ?? '');
    // 历史是拿来看的，不是拿去发的：splitReply 默认按 QQ 的 300 字/4 条口径切，
    // 套到历史会把一条长转发拆得看不出原样（窗口里应当照原样显示）。
    const texts = role === 'assistant'
      ? splitReply(parseActions(raw).text, { max: Infinity, maxChars: Infinity })
      : (raw.trim() ? [raw] : []);
    if (!texts.length) continue;
    out.push({ role, texts, at: Number(m?.at) || 0 });
  }
  // 先丢空条目再取最后 limit 条：窗口要的是「最后 40 条看得见的」，不是「最后 40 条里挑看得见的」。
  return out.slice(-max);
}
