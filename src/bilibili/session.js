// 一场「刷 B 站」：她自己挑一个视频，真播放、抽帧、读弹幕/热评，想说就发一条。
//
// 这一层不碰 host 状态、不写文件：浏览器、模型、看图都是注入的，能离线测。
// 所有失败都降级——读不到就少写一句，发不出去就记失败；facts 只写真的发生的事。

import { chooseCard } from './choose.js';
import { readCards, scrollFeed, searchUrl } from './feed.js';
import { chooseShots, framesNote, sheetPrompt } from './frames.js';
import { cleanLine, canSend, sendComment, sendDanmaku } from './interact.js';
import { createBiliRecords } from './records.js';
import {
  isLoggedIn, playbackState, readDanmaku, readReplies, readVideo,
  startPlayback, stopPlayback,
} from './video.js';

const sleepDefault = (ms) => new Promise((r) => setTimeout(r, ms));

export const BILI_DEFAULTS = {
  maxPerDay: 3,
  maxMinutes: 60,
  videosPerSession: 10,
  maxWatchSeconds: 480,
  frameEverySec: 20,
  maxFrames: 9,
  danmakuPerDay: 10,
  commentPerDay: 5,
};

const SEND_INSTRUCTIONS = [
  '你刚看完一个视频。如果心里有句话想说，就写出来；不想说就只回「不说」。',
  '最多写一条弹幕（[弹幕:不超过 20 字]）和一条评论（[评论:不超过 60 字]），各占一行，也可以只写一条。',
  '只说和这个视频有关的人话；不 @ 人、不带链接、不吵架。',
].join('\n');

/** 只认 [弹幕:…] / [评论:…]；清洗后为空就丢。 */
export function parseSend(reply = '') {
  const text = String(reply || '');
  const out = [];
  const dm = text.match(/\[弹幕\s*[:：]\s*([^\]]{1,120})\]/);
  if (dm) {
    const line = cleanLine(dm[1], { max: 30 });
    if (line) out.push({ kind: 'danmaku', text: line });
  }
  const cm = text.match(/\[评论\s*[:：]\s*([^\]]{1,220})\]/);
  if (cm) {
    const line = cleanLine(cm[1], { max: 80 });
    if (line) out.push({ kind: 'comment', text: line });
  }
  return out;
}

const fmtDur = (sec) => {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** 这一场的真实材料：她回头引用/写感想都从这里来。 */
export function factsOf({ videos = [], minutes = 0, sends = [] } = {}) {
  const list = Array.isArray(videos) ? videos : [];
  if (!list.length) return '';
  const lines = [`刷了 ${Math.max(1, Math.round(Number(minutes) || 0))} 分钟，看了 ${list.length} 个视频：`];
  for (const v of list) {
    const watch = v.ended ? '看完了' : `看了 ${fmtDur(v.watchedSec)}`;
    const frames = Number(v.frames) > 0 ? `，抽了 ${Number(v.frames)} 帧` : '';
    lines.push(`《${String(v.title || '').slice(0, 40)}》${v.up ? `（${String(v.up).slice(0, 20)}）` : ''}（${fmtDur(v.duration)}，${watch}${frames}）`);
  }
  const dmTexts = list.flatMap((v) => (v.dm?.sample || []).map((x) => String(x.text || '').trim())).filter(Boolean).slice(0, 3);
  if (dmTexts.length) lines.push(`弹幕里在刷${dmTexts.map((t) => `「${t}」`).join('')}`);
  const reply = list.map((v) => v.replies?.top?.[0]).find((x) => x && x.text);
  if (reply) lines.push(`热评第一：「${String(reply.text).slice(0, 60)}」`);
  const okSends = (Array.isArray(sends) ? sends : []).filter((s) => s.ok);
  if (okSends.length) {
    lines.push(`发了${okSends.map((s) => (s.kind === 'danmaku' ? `一条弹幕：「${s.text}」` : `一条评论：「${s.text}」`)).join('、')}`);
  }
  if ((Array.isArray(sends) ? sends : []).some((s) => !s.ok)) lines.push('有一条想发的没发出去');
  return lines.join('\n');
}

/** 把本场已发/已失败的也算进额度：一天的上限跨场次生效。 */
function allowed(state, sends, { kind, day, cfg }) {
  const local = (Array.isArray(sends) ? sends : []).map((s) => ({ day, kind: s.kind, ok: Boolean(s.ok) }));
  const virtual = { ...(state || createBiliRecords()), sends: [...local, ...(state?.sends || [])] };
  return canSend(virtual, { kind, day, cfg });
}

/**
 * 跑一场。
 * @param {{browser: object, ask: Function, see: Function, state?: object, day?: string,
 *   cfg?: object, moodWord?: string, recentTitles?: string[], now?: Function, sleep?: Function, log?: object,
 *   onProgress?: Function}} deps
 */
export async function runBilibiliSession({
  browser,
  ask,
  see,
  state = null,
  day = '',
  cfg = {},
  moodWord = '',
  recentTitles = [],
  now = Date.now,
  sleep = sleepDefault,
  log = null,
} = {}) {
  const c = { ...BILI_DEFAULTS, ...(cfg || {}) };
  const maxVideos = Math.max(1, Math.min(20, Number(c.videosPerSession) || 10));
  const maxWatch = Math.max(10, Number(c.maxWatchSeconds) || 480);
  const frameEvery = Math.max(5, Number(c.frameEverySec) || 20);
  const maxFrames = Math.max(1, Math.min(16, Number(c.maxFrames) || 9));
  const deadline = now() + Math.max(1, Number(c.maxMinutes) || 60) * 60e3;

  const t0 = now();
  const videos = [];
  const sends = [];
  const observations = [];
  const tried = new Set();
  let cards = [];
  let reason = 'done';

  const finish = () => ({
    facts: factsOf({ videos, minutes: (now() - t0) / 60e3, sends }),
    at: now(),
    minutes: Math.max(0, (now() - t0) / 60e3),
    videos,
    sends,
    observations,
    quit: false,
    reason,
    frames: videos.reduce((n, v) => n + (Number(v.frames) || 0), 0),
  });

  const loadCards = async () => {
    await browser.navigate('https://www.bilibili.com/');
    await sleep(1500);
    cards = await readCards(browser);
    if (cards.length < 5) {
      await scrollFeed(browser, { sleep, rounds: 1 });
      cards = await readCards(browser);
    }
    return cards;
  };

  try {
    await browser.openUrl('https://www.bilibili.com/');
    if (!(await isLoggedIn(browser))) {
      reason = 'not-logged-in';
      log?.warn?.('B 站没登录：这一场不刷，等重新登录');
      return finish();
    }
    await loadCards();
    let attempts = 0;
    while (videos.length < maxVideos && now() < deadline && attempts < maxVideos * 3 + 2) {
      attempts += 1;
      const fresh = cards.filter((x) => x && x.bvid && !tried.has(x.bvid));
      if (!fresh.length) {
        await loadCards();
        if (!cards.filter((x) => x && x.bvid && !tried.has(x.bvid)).length) break;
        continue;
      }
      let picked = await chooseCard({ cards: fresh, ask, moodWord, recentTitles });
      if (picked?.search) {
        await browser.navigate(searchUrl(picked.search));
        await sleep(2000);
        const found = await readCards(browser);
        if (found.length) {
          const second = await chooseCard({ cards: found, ask, moodWord, recentTitles });
          picked = { card: second?.card || found[0] };
        } else {
          picked = null;
        }
      }
      const card = picked?.card || fresh[0];
      if (!card?.bvid) break;
      tried.add(card.bvid);

      await browser.navigate(card.href || `https://www.bilibili.com/video/${card.bvid}`);
      await sleep(2000);
      let info = null;
      try { info = await readVideo(browser); } catch (e) {
        log?.warn?.(`《${card.title}》打不开：${e.message}`);
        continue;
      }

      const dm = await readDanmaku(browser, { cid: info.cid, limit: 8 });
      const replies = await readReplies(browser, { aid: info.aid, limit: 5 });

      const shots = [];
      let watchedSec = 0;
      let ended = false;
      const started = await startPlayback(browser);
      if (started.ok) {
        const duration = Number(info.duration) || Number(started.duration) || 0;
        const remaining = Math.max(0, (deadline - now()) / 1000);
        const target = Math.min(duration || maxWatch, maxWatch, remaining);
        while (now() < deadline) {
          const st = await playbackState(browser);
          if (!st) break;
          watchedSec = Math.max(watchedSec, Number(st.currentTime) || 0);
          if (shots.length < maxFrames && watchedSec >= shots.length * frameEvery) {
            try {
              const shot = await browser.screenshot({ quality: 60 });
              shots.push({ at: watchedSec, dataUrl: shot.dataUrl });
            } catch { /* 截不到就少看一帧 */ }
          }
          if (st.ended || (target > 0 && st.currentTime >= target)) { ended = Boolean(st.ended); break; }
          if (target > 0 && st.currentTime >= target) break;
          await sleep(5000);
        }
        await stopPlayback(browser);
      }

      let frames = 0;
      let look = '';
      if (shots.length) {
        try {
          const packed = await chooseShots(shots, { keep: maxFrames });
          frames = packed.picked.length;
          if (typeof see === 'function') {
            const text = String(await see({
              dataUrl: `data:image/jpeg;base64,${packed.sheet.toString('base64')}`,
              prompt: sheetPrompt({ title: info.title, up: info.up }),
            }) || '').trim();
            if (text) { look = text.slice(0, 300); observations.push(look); }
          }
        } catch (e) {
          log?.warn?.(`《${info.title}》抽帧没拼成：${e.message}`);
        }
      }

      const video = {
        bvid: info.bvid, title: info.title, up: info.up, duration: Number(info.duration) || 0,
        watchedSec: Math.round(watchedSec), ended, frames, dm, replies,
      };
      videos.push(video);

      // 想说就说：一条弹幕和/或一条评论；额度按当天真账算，失败照记。
      if (typeof ask === 'function' && now() < deadline) {
        try {
          const material = [
            `《${info.title}》${info.up ? `（${info.up}）` : ''}，时长 ${fmtDur(info.duration)}，你${ended ? '看完了' : `看了 ${fmtDur(watchedSec)}`}。`,
            look ? `你看到的画面：${look}` : '',
            dm.sample?.length ? `弹幕里有人刷：${dm.sample.slice(0, 3).map((x) => `「${x.text}」`).join('')}` : '',
            replies.top?.[0] ? `热评第一：「${replies.top[0].text}」` : '',
          ].filter(Boolean).join('\n');
          const reply = String(await ask({ instructions: SEND_INSTRUCTIONS, user: material, maxTokens: 160 }) || '');
          for (const action of parseSend(reply)) {
            if (!allowed(state, sends, { kind: action.kind, day, cfg: c })) continue;
            if (sends.filter((s) => s.kind === action.kind && s.bvid === info.bvid).length) continue;
            let out = { ok: false, reason: 'not-sent' };
            try {
              out = action.kind === 'danmaku'
                ? await sendDanmaku({ browser, bvid: info.bvid, cid: info.cid, text: action.text, progressSec: watchedSec })
                : await sendComment({ browser, text: action.text, aid: info.aid, sleep });
            } catch (e) {
              out = { ok: false, reason: String(e?.message || e) };
            }
            const item = {
              at: now(), day, kind: action.kind, bvid: info.bvid, title: info.title,
              text: action.text, ok: Boolean(out.ok),
              code: out.code === undefined ? null : out.code,
              reason: String(out.reason || out.message || ''),
            };
            sends.push(item);
            if (!item.ok) log?.warn?.(`B 站${action.kind === 'danmaku' ? '弹幕' : '评论'}没发出去：${item.reason || item.code}`);
          }
        } catch (e) {
          log?.warn?.(`看完《${info.title}》没想出说什么：${e.message}`);
        }
      }

      if (!ended && watchedSec <= 0) {
        // 播放没起来：这一支不占「看视频」的名额，但也不假装看了。
        videos.pop();
      }
      await sleep(500);
    }
  } catch (e) {
    reason = 'error';
    log?.warn?.(`刷 B 站出错：${e.message}`);
  }

  if (reason === 'done' && !videos.length) reason = 'done';
  return finish();
}
