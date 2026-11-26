// 视频页：事实、弹幕 XML、热评，以及「真的在播放」的控制。
//
// 所有读取都在页面上下文里做（同源、同一个登录态），不自己实现 WBI 签名，
// 也不伪造观看心跳——播放是 B 站播放器自己发的心跳。

const NAV_EXPR = `(async () => {
  try {
    const r = await fetch('https://api.bilibili.com/x/web-interface/nav', { credentials: 'include' });
    const j = await r.json();
    return { isLogin: Boolean(j && j.data && j.data.isLogin) };
  } catch (e) {
    return { isLogin: false, error: String((e && e.message) || e) };
  }
})()`;

export async function isLoggedIn(browser) {
  try {
    const out = await browser.evaluate(NAV_EXPR);
    return Boolean(out && out.isLogin);
  } catch {
    return false;
  }
}

const VIDEO_EXPR = `(() => {
  const s = window.__INITIAL_STATE__ || {};
  const vd = s.videoData || {};
  if (!vd.bvid) return null;
  return {
    bvid: String(vd.bvid),
    aid: Number(vd.aid) || 0,
    cid: Number(vd.cid) || 0,
    title: String(vd.title || ''),
    up: String((vd.owner && vd.owner.name) || ''),
    duration: Number(vd.duration) || 0,
    desc: String(vd.desc || ''),
    stat: vd.stat ? {
      view: Number(vd.stat.view) || 0,
      danmaku: Number(vd.stat.danmaku) || 0,
      reply: Number(vd.stat.reply) || 0,
    } : { view: 0, danmaku: 0, reply: 0 },
  };
})()`;

export async function readVideo(browser) {
  const v = await browser.evaluate(VIDEO_EXPR);
  if (!v || !v.bvid) throw new Error('这一页不是视频页（没有 videoData）');
  return v;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decodeEntities(text) {
  return String(text || '').replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (all, name) => {
    if (name[0] === '#') {
      const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : all;
    }
    return ENTITIES[name] ?? all;
  });
}

/** 弹幕文本值不值得拿来说：太短/太长/纯标点都不要。 */
function usableDanmaku(text) {
  const s = String(text || '').trim();
  if (s.length < 2 || s.length > 30) return false;
  return /[\p{L}\p{N}]/u.test(s);
}

/** 均匀抽几条，保留时间顺序；不用随机数，同一份弹幕每次结果一样。 */
export function pickDanmakuSample(list = [], { untilSec = 0, limit = 10 } = {}) {
  const max = Math.max(1, Number(limit) || 1);
  const pool = (list || [])
    .filter((x) => Number.isFinite(Number(x?.at)))
    .filter((x) => !untilSec || Number(x.at) <= Number(untilSec) + 0.001)
    .filter((x) => usableDanmaku(x.text))
    .sort((a, b) => Number(a.at) - Number(b.at));
  if (pool.length <= max) return pool.map((x) => ({ at: Number(x.at), text: String(x.text).trim() }));
  const out = [];
  for (let i = 0; i < max; i += 1) {
    const idx = max === 1 ? 0 : Math.round((i * (pool.length - 1)) / (max - 1));
    const hit = pool[idx];
    if (hit && !out.some((x) => x.at === Number(hit.at) && x.text === hit.text)) {
      out.push({ at: Number(hit.at), text: String(hit.text).trim() });
    }
  }
  return out;
}

export function parseDanmakuXml(xml, { untilSec = 0, limit = 10 } = {}) {
  const text = String(xml || '');
  const all = [];
  const re = /<d\s+p="([^"]*)"[^>]*>([\s\S]*?)<\/d>/g;
  let m;
  while ((m = re.exec(text))) {
    const at = Number(String(m[1]).split(',')[0]);
    if (!Number.isFinite(at)) continue;
    all.push({ at, text: decodeEntities(m[2]).trim() });
  }
  return { total: all.length, sample: pickDanmakuSample(all, { untilSec, limit }) };
}

const DM_EXPR = (cid) => `(async () => {
  try {
    const r = await fetch('https://api.bilibili.com/x/v1/dm/list.so?oid=' + ${JSON.stringify(String(cid))});
    if (!r.ok) return null;
    return await r.text();
  } catch (e) {
    return null;
  }
})()`;

export async function readDanmaku(browser, { cid, untilSec = 0, limit = 10 } = {}) {
  try {
    const xml = await browser.evaluate(DM_EXPR(cid));
    if (typeof xml !== 'string' || !xml) return { total: 0, sample: [] };
    return parseDanmakuXml(xml, { untilSec, limit });
  } catch {
    return { total: 0, sample: [] };
  }
}

const REPLY_EXPR = (aid, sort) => `(async () => {
  try {
    const r = await fetch('https://api.bilibili.com/x/v2/reply?type=1&oid=' + ${JSON.stringify(String(aid))} + '&pn=1&ps=20&sort=' + ${JSON.stringify(String(sort))}, { credentials: 'include' });
    const j = await r.json();
    return { code: Number(j && j.code) || 0, count: Number(j && j.data && j.data.page && j.data.page.count) || 0, replies: (j && j.data && j.data.replies) || [] };
  } catch (e) {
    return null;
  }
})()`;

/** 热评（sort=2）或最新评论（sort=0）；接口失败就当没有，不抛。 */
export async function readReplies(browser, { aid, limit = 5, sort = 2 } = {}) {
  try {
    const raw = await browser.evaluate(REPLY_EXPR(aid, sort));
    if (!raw || !Array.isArray(raw.replies)) return { count: 0, top: [] };
    const top = raw.replies.slice(0, Math.max(1, Number(limit) || 5)).map((x) => ({
      // 页面表达式通常已经映射成 {user,like,message}；也兼容原始结构，方便测试与改版。
      user: String(x.user ?? x.member?.uname ?? ''),
      like: Number(x.like) || 0,
      text: String(x.message ?? x.content?.message ?? x.text ?? '').trim(),
    })).filter((x) => x.text);
    return { count: Number(raw.count) || 0, top };
  } catch {
    return { count: 0, top: [] };
  }
}

const PLAY_EXPR = `(async () => {
  const v = document.querySelector('video');
  if (!v) return { ok: false, duration: 0, reason: 'no-video' };
  try {
    v.muted = true;
    await v.play();
    return { ok: true, duration: Number(v.duration) || 0, currentTime: Number(v.currentTime) || 0 };
  } catch (e) {
    return { ok: false, duration: 0, reason: String((e && e.message) || e) };
  }
})()`;

/** 静音开播。B 站播放器自己发心跳，所以这是「真看了」，不是伪造观看量。 */
export async function startPlayback(browser) {
  try {
    const out = await browser.evaluate(PLAY_EXPR);
    return { ok: Boolean(out?.ok), duration: Number(out?.duration) || 0 };
  } catch {
    return { ok: false, duration: 0 };
  }
}

const STATE_EXPR = `(() => {
  const v = document.querySelector('video');
  if (!v) return null;
  return {
    currentTime: Number(v.currentTime) || 0,
    duration: Number(v.duration) || 0,
    paused: Boolean(v.paused),
    ended: Boolean(v.ended),
  };
})()`;

export async function playbackState(browser) {
  try {
    const out = await browser.evaluate(STATE_EXPR);
    return out && typeof out === 'object' ? out : null;
  } catch {
    return null;
  }
}

const STOP_EXPR = `(() => {
  const v = document.querySelector('video');
  if (v) { try { v.pause(); } catch (e) { /* 已经没了 */ } }
  return true;
})()`;

export async function stopPlayback(browser) {
  try { await browser.evaluate(STOP_EXPR); } catch { /* 页面可能已经关了 */ }
}
