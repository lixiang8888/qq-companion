// 抽帧拼图：截图帧按「画面变了多少」挑几帧，拼进同一张图交给看图模型。
//
// 这条链路复用 src/video.js（思路来自 dsh-see-now，Apache-2.0，见 THIRD_PARTY_NOTICES.md）：
// 变化分挑帧、多帧拼一张图；没有引入新的抓屏依赖。
// 她听不到声音，提示词必须写死这一点，不然她会替视频编台词。

import { changeScore, packSheet, pickByChange } from '../video.js';

export const SHEET_PROMPT = [
  '这几帧是你刚才看视频时按时间顺序截的图（左上到右下，不一定等间隔）。',
  '说清楚：画面里是什么、有谁、在做什么、有没有明显的场景切换。',
  '你听不到声音，也没有字幕——别编台词、别猜背景音乐、别描述「他说了什么」。',
  '看不清就直说看不清。',
].join('\n');

export function sheetPrompt({ title = '', up = '' } = {}) {
  const head = title ? `你看的视频是《${String(title).slice(0, 40)}》${up ? `（UP：${String(up).slice(0, 20)}）` : ''}。` : '';
  return `${head}${SHEET_PROMPT}`;
}

/** 截图帧（dataUrl）→ 挑帧 → 拼图。返回拼好的 JPEG 和实际留下的帧。 */
export async function chooseShots(shots = [], { keep = 9 } = {}) {
  const frames = [];
  for (const shot of shots || []) {
    const dataUrl = String(shot?.dataUrl || '');
    const comma = dataUrl.indexOf(',');
    if (comma < 0) continue;
    try {
      frames.push({ at: Number(shot.at) || 0, jpeg: Buffer.from(dataUrl.slice(comma + 1), 'base64') });
    } catch { /* 坏帧跳过 */ }
  }
  if (!frames.length) throw new Error('没有帧可以拼');
  const scores = [];
  for (let i = 0; i < frames.length; i += 1) {
    scores.push(i === 0 ? 0 : await changeScore(frames[i - 1].jpeg, frames[i].jpeg));
  }
  const picked = pickByChange(frames, scores, Math.max(1, Number(keep) || 9));
  const sheet = await packSheet(picked);
  return {
    sheet,
    picked: picked.map((f) => ({ at: Number(f.at) || 0, score: Number(f.score) || 0 })),
    sampled: frames.length,
  };
}

/** 给 facts 的一句话：抽了几帧、覆盖到视频的哪一段。 */
export function framesNote(picked = []) {
  const list = Array.isArray(picked) ? picked : [];
  if (!list.length) return '';
  const fmt = (sec) => {
    const s = Math.max(0, Math.round(Number(sec) || 0));
    return `第 ${Math.floor(s / 60)} 分 ${s % 60} 秒`;
  };
  return `抽了 ${list.length} 帧（${fmt(list[0].at)} 到 ${fmt(list[list.length - 1].at)}）`;
}
