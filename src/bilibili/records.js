// 刷 B 站的账本：她真看了什么、真发了什么、今天还剩几次。
//
// 跟游戏账本同一条规矩：只记真发生的事；没锚点的反应不进情绪，失败的动作也照记。

export const SESSION_TTL = 48 * 3600e3;
const RECENT_KEEP = 10;
const SEND_KEEP = 30;

export function createBiliRecords() {
  return { version: 1, at: 0, day: '', sessionsToday: 0, last: null, recent: [], sends: [], lastSendFailDay: '' };
}

/** 记一场刷完。videos 是这场里每个视频的真实观看记录。 */
export function noteSession(state = {}, entry = {}) {
  const at = Number(entry.at) || 0;
  const day = String(entry.day || '');
  const videos = Array.isArray(entry.videos)
    ? entry.videos.map((v) => ({
      bvid: String(v?.bvid || ''),
      title: String(v?.title || ''),
      up: String(v?.up || ''),
      duration: Number(v?.duration) || 0,
      watchedSec: Math.max(0, Math.round(Number(v?.watchedSec) || 0)),
    })).slice(0, 20)
    : [];
  const last = {
    at,
    day,
    minutes: Math.max(0, Math.round(Number(entry.minutes) || 0)),
    videos,
    frames: Math.max(0, Number(entry.frames) || 0),
    sends: Math.max(0, Number(entry.sends) || 0),
    facts: String(entry.facts || ''),
    label: String(entry.label || ''),
    intensity: Math.max(0, Math.min(3, Number(entry.intensity) || 0)),
    anchor: String(entry.anchor || ''),
    thought: String(entry.thought || ''),
    quit: Boolean(entry.quit),
  };
  const sameDay = state.day === day;
  return {
    ...state,
    at,
    day,
    sessionsToday: (sameDay ? Number(state.sessionsToday) || 0 : 0) + 1,
    last,
    recent: [last, ...(Array.isArray(state.recent) ? state.recent : [])].slice(0, RECENT_KEEP),
  };
}

/** 记一条发出去（或没发成）的弹幕/评论。同一天失败两次就封到明天。 */
export function noteSend(state = {}, entry = {}) {
  const at = Number(entry.at) || 0;
  const day = String(entry.day || '');
  const ok = Boolean(entry.ok);
  const item = {
    at,
    day,
    kind: String(entry.kind || ''),
    bvid: String(entry.bvid || ''),
    title: String(entry.title || ''),
    text: String(entry.text || ''),
    ok,
    code: entry.code === undefined || entry.code === null ? null : Number(entry.code),
    reason: String(entry.reason || ''),
  };
  let lastSendFailDay = String(state.lastSendFailDay || '');
  // 「没核实到」不算硬失败（可能其实发出去了），不能拿它封一整天。
  if (!ok && item.reason !== 'not-verified') {
    // 已存的「没核实到」也不能算进失败数：它可能其实发出去了，算进去照样封一天。
    const fails = (Array.isArray(state.sends) ? state.sends : [])
      .filter((s) => s.day === day && !s.ok && s.reason !== 'not-verified').length + 1;
    if (fails >= 2) lastSendFailDay = day;
  }
  return {
    ...state,
    sends: [item, ...(Array.isArray(state.sends) ? state.sends : [])].slice(0, SEND_KEEP),
    lastSendFailDay,
  };
}

/** 今天的次数：场次 / 弹幕 / 评论，各算各的。 */
export function todayCounts(state = {}, day = '') {
  const d = String(day || '');
  const sends = (Array.isArray(state.sends) ? state.sends : []).filter((s) => s.day === d);
  return {
    sessions: state.day === d ? Number(state.sessionsToday) || 0 : 0,
    danmaku: sends.filter((s) => s.kind === 'danmaku').length,
    comments: sends.filter((s) => s.kind === 'comment').length,
  };
}

/**
 * 现在该不该自己刷 B 站。判据全是真事：他安静多久、上次刷到什么时候、今天刷满了没有、心情。
 * 跟游戏那条 shouldPlay 同一套口径，节奏单独算。
 */
export function shouldWatch({
  now = 0, lastUserAt = 0, lastWatchAt = 0, sessionsToday = 0, mood = 0.5,
  quietMs = 30 * 60e3, maxPerDay = 1,
} = {}) {
  if (!lastUserAt) return false;
  if (Number(sessionsToday) >= Number(maxPerDay)) return false;
  if (Number(mood) < 0.3) return false;
  if (lastWatchAt && now - Number(lastWatchAt) < quietMs) return false;
  return now - Number(lastUserAt) >= quietMs;
}

/** 面板「最近在看」一行；超过 TTL 就当没发生。 */
export function biliLine(state = {}, now = 0, { ttl = SESSION_TTL } = {}) {
  const last = state?.last;
  if (!last || !Number(last.at)) return null;
  if (now - Number(last.at) > ttl) return null;
  const first = (last.videos || [])[0];
  const title = String(first?.title || '');
  const text = `最近在看${title ? `《${title}》` : 'B 站'}${last.facts ? `：${last.facts}` : ''}`;
  return { text, at: Number(last.at) };
}
