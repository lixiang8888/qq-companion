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
    // 他看到的应该是他自己打的那句话：图注、引用回查的前缀是给模型看的内部标注，不属于聊天内容。
    const raw = role === 'assistant' ? String(m?.text ?? '') : visibleUserText(m?.text);
    // 和在线发了什么保持一致：在线用 splitReply 默认口径拆成几条气泡，重开历史也必须拆成同样几条，
    // 否则长消息一关一开气泡数就变了。
    const texts = role === 'assistant'
      ? splitReply(parseActions(raw).text)
      : (raw.trim() ? [raw] : []);
    if (!texts.length) continue;
    out.push({ role, texts, at: Number(m?.at) || 0 });
  }
  // 先丢空条目再取最后 limit 条：窗口要的是「最后 40 条看得见的」，不是「最后 40 条里挑看得见的」。
  return out.slice(-max);
}

/** 聊天窗里显示的他那句话：剥掉 withImageText/withVideoText 注和「他在回复…」前缀。 */
export function visibleUserText(text) {
  return String(text ?? '')
    .replace(/^\[他是在回复「[^」]*」\]\s*/gmu, '')
    .replace(/（你看了一眼他(?:刚发来的|转发来的第 \d+ 张)图：[\s\S]*?知道就行，别复述）/g, '')
    .replace(/（他发的表情叫「[^」]*」，[^）]*）/g, '')
    .replace(/（他发了一张图，[^）]*）/g, '')
    .replace(/（这一共 \d+ 张图，你一张都没看到——别猜）/g, '')
    .replace(/（这一轮一共 \d+ 张图，你只看了前 \d+ 张，剩下 \d+ 张没看——别当成全看过了）/g, '')
    .replace(/（他发来一段(?:视频|视频[^）]*)…?[^）]*）/g, '')
    .trim();
}
