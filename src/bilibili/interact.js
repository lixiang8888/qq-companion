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

// 评论区是懒加载 + 嵌套 shadow DOM（bili-comments > bili-comment-box > .brt-editor）：
// 不先滚到评论区、不递归进 shadowRoot，就永远「找不到输入框」（2026-11-28 真机探针实测）。
// 先滚过去、等它渲染，再在 shadow 树里递归找。
const SCROLL_COMMENTS = `(() => {
  const host = document.querySelector('bili-comments');
  if (!host) return false;
  host.scrollIntoView({ block: 'start' });
  return true;
})()`;

const FIND_INPUT = `(() => {
  const walk = (root, depth) => {
    if (!root || depth > 6) return null;
    const el = root.querySelector('[contenteditable="true"], textarea, input[type="text"]');
    if (el) {
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height };
    }
    for (const n of root.querySelectorAll('*')) {
      if (!n.shadowRoot) continue;
      const hit = walk(n.shadowRoot, depth + 1);
      if (hit) return hit;
    }
    return null;
  };
  const host = document.querySelector('bili-comments');
  return host && host.shadowRoot ? walk(host.shadowRoot, 1) : null;
})()`;

const FIND_BUTTON = `(() => {
  const walk = (root, depth) => {
    if (!root || depth > 6) return null;
    const btn = Array.from(root.querySelectorAll('button, [role="button"], [class*="publish"], [class*="send"]'))
      .find((x) => /发布|发送/.test(String(x.textContent || '').trim()));
    if (btn) {
      const r = btn.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height };
    }
    for (const n of root.querySelectorAll('*')) {
      if (!n.shadowRoot) continue;
      const hit = walk(n.shadowRoot, depth + 1);
      if (hit) return hit;
    }
    return null;
  };
  const host = document.querySelector('bili-comments');
  return host && host.shadowRoot ? walk(host.shadowRoot, 1) : null;
})()`;

/**
 * 发一条评论：滚到评论区 → 等组件渲染 → 点输入框 → 打字 → 点发布 → 重新拉最新评论确认自己的话在。
 * 页面结构是懒加载 + 嵌套 shadow DOM；任何一步没走通都返回失败，不假装。
 */
export async function sendComment({
  browser, text = '', aid = 0, sleep = sleepDefault, readRepliesImpl = readReplies,
} = {}) {
  const msg = String(text || '');
  if (!msg) return { ok: false, reason: 'empty' };
  let input = null;
  try { await browser.evaluate(SCROLL_COMMENTS); } catch { /* 没有评论区组件 */ }
  // 评论组件懒加载，实测要好几秒（`bili-comments` 先出现、里面的编辑框后渲染）；
  // 给它 5 次机会、每次隔 1.2 秒，总共约 6 秒，别一次找不到就放弃。
  await sleep(1500);
  for (let i = 0; i < 5; i += 1) {
    try { input = await browser.evaluate(FIND_INPUT); } catch { input = null; }
    if (input && Number.isFinite(input.x)) break;
    input = null;
    if (i < 4) await sleep(1200);
  }
  if (!input) return { ok: false, reason: 'no-input' };
  try {
    await browser.click(input.x, input.y);
    await browser.insertText(msg);
    await sleep(500);
    // 发布按钮在没输入内容前是 0×0（看不见），打完字才出现：也是三次机会。
    let btn = null;
    for (let i = 0; i < 3; i += 1) {
      let got = null;
      try { got = await browser.evaluate(FIND_BUTTON); } catch { got = null; }
      const visible = got && Number.isFinite(got.x) && !(got.x === 0 && got.y === 0);
      if (visible) { btn = got; break; }
      await sleep(500);
    }
    if (!btn) return { ok: false, reason: 'no-button' };
    await browser.click(btn.x, btn.y);
    await sleep(1500);
    const got = await readRepliesImpl(browser, { aid, limit: 20, sort: 0 });
    const hit = (got?.top || []).some((r) => String(r.text || '').includes(msg));
    return hit ? { ok: true } : { ok: false, reason: 'not-verified' };
  } catch (e) {
    return { ok: false, reason: String(e?.message || e) };
  }
}
