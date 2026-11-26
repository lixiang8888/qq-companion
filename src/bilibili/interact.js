// 她发弹幕/评论：内容清洗、当天额度、发送、以及「发出去了」的核实。
//
// 发弹幕走页面里的真请求（B 站页面自己也这么发），不自己实现签名；
// 发评论走页面 UI（评论框在 bili-comments 的 shadow DOM 里），发出后重新拉一遍评论，
// 拉到自己写的那条才算成功——没拉到的记失败，不假装发出去了。

import { readReplies } from './video.js';
import { todayCounts } from './records.js';

const sleepDefault = (ms) => new Promise((r) => setTimeout(r, ms));

/** 一句话能发出去之前先收拾干净：去链接、去 @、去换行、去首尾引号、超长截断。 */
export function cleanLine(text, { max = 30 } = {}) {
  let s = String(text ?? '').replace(/\s+/g, ' ').trim();
  s = s.replace(/https?:\/\/\S+/gi, '').replace(/\bwww\.\S+/gi, '');
  s = s.replace(/@[A-Za-z0-9_\-\u4e00-\u9fa5]+/g, '');
  s = s.replace(/^[「『"'“”]+|[」』"'“”]+$/g, '').trim();
  if (!/[\p{L}\p{N}]/u.test(s)) return '';
  const limit = Math.max(1, Number(max) || 30);
  return s.slice(0, limit).trim();
}

/** 当天还能不能发。失败两次封到明天。 */
export function canSend(state = {}, { kind = 'danmaku', day = '', cfg = {} } = {}) {
  if (!day) return false;
  if (String(state.lastSendFailDay || '') === day) return false;
  const counts = todayCounts(state, day);
  if (kind === 'comment') return counts.comments < Math.max(0, Number(cfg.commentPerDay ?? 5));
  return counts.danmaku < Math.max(0, Number(cfg.danmakuPerDay ?? 10));
}

const DM_POST_EXPR = (body) => `(async () => {
  try {
    const m = String(document.cookie || '').match(/(?:^|;\\s*)bili_jct=([^;]+)/);
    if (!m) return { ok: false, reason: 'no-csrf' };
    const form = new URLSearchParams(${JSON.stringify(body)});
    form.set('csrf', decodeURIComponent(m[1]));
    const r = await fetch('https://api.bilibili.com/x/v2/dm/post', {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
    const j = await r.json().catch(() => ({}));
    return { ok: Number(j && j.code) === 0, code: Number(j && j.code) || 0, message: String((j && (j.message || j.msg)) || '') };
  } catch (e) {
    return { ok: false, reason: String((e && e.message) || e) };
  }
})()`;

/** 发一条弹幕。失败不重试；结果原样交回，由调用方记账。 */
export async function sendDanmaku({ browser, bvid = '', cid = 0, text = '', progressSec = 0 } = {}) {
  const msg = String(text || '');
  if (!msg) return { ok: false, reason: 'empty' };
  const body = {
    type: '1',
    oid: String(cid),
    msg,
    bvid: String(bvid),
    progress: String(Math.round(Math.max(0, Number(progressSec) || 0) * 1000)),
  };
  try {
    const out = await browser.evaluate(DM_POST_EXPR(body));
    if (!out || typeof out !== 'object') return { ok: false, reason: 'bad-reply' };
    return out;
  } catch (e) {
    return { ok: false, reason: String(e?.message || e) };
  }
}

const FIND_INPUT = `(() => {
  const host = document.querySelector('bili-comments');
  const root = host && host.shadowRoot;
  if (!root) return null;
  const el = root.querySelector('[contenteditable="true"], textarea, input[type="text"]');
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
})()`;

const FIND_BUTTON = `(() => {
  const host = document.querySelector('bili-comments');
  const root = host && host.shadowRoot;
  if (!root) return null;
  const btn = Array.from(root.querySelectorAll('button, [role="button"], [class*="publish"], [class*="send"]'))
    .find((x) => /发布|发送/.test(String(x.textContent || '').trim()));
  if (!btn) return null;
  const r = btn.getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
})()`;

/**
 * 发一条评论：点输入框 → 打字 → 点发布 → 重新拉最新评论确认自己的话在。
 * 页面结构是 shadow DOM，登录态下才存在；任何一步没走通都返回失败，不假装。
 */
export async function sendComment({
  browser, text = '', aid = 0, sleep = sleepDefault, readRepliesImpl = readReplies,
} = {}) {
  const msg = String(text || '');
  if (!msg) return { ok: false, reason: 'empty' };
  let input = null;
  try { input = await browser.evaluate(FIND_INPUT); } catch { /* 页面没有评论组件 */ }
  if (!input || typeof input.x !== 'number') return { ok: false, reason: 'no-input' };
  try {
    await browser.click(input.x, input.y);
    await browser.insertText(msg);
    await sleep(300);
    const btn = await browser.evaluate(FIND_BUTTON);
    if (!btn || typeof btn.x !== 'number') return { ok: false, reason: 'no-button' };
    await browser.click(btn.x, btn.y);
    await sleep(1500);
    const got = await readRepliesImpl(browser, { aid, limit: 20, sort: 0 });
    const hit = (got?.top || []).some((r) => String(r.text || '').includes(msg));
    return hit ? { ok: true } : { ok: false, reason: 'not-verified' };
  } catch (e) {
    return { ok: false, reason: String(e?.message || e) };
  }
}
