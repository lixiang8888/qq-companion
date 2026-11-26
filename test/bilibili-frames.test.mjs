// 抽帧拼图：直接复用了 src/video.js 的变化分/挑帧/拼图（思路来自 dsh-see-now）。
import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { chooseShots, framesNote, sheetPrompt } from '../src/bilibili/frames.js';

async function jpegOf(color) {
  return sharp({ create: { width: 8, height: 8, channels: 3, background: color } }).jpeg().toBuffer();
}

test('拼图：首尾帧都保留，输出是 JPEG', async () => {
  const colors = ['#ff0000', '#00ff00', '#0000ff'];
  const shots = [];
  for (let i = 0; i < colors.length; i += 1) {
    const jpeg = await jpegOf(colors[i]);
    shots.push({ at: i * 10, dataUrl: `data:image/jpeg;base64,${jpeg.toString('base64')}` });
  }
  const out = await chooseShots(shots, { keep: 9 });
  assert.equal(out.sampled, 3);
  assert.deepEqual(out.picked.map((p) => p.at), [0, 10, 20]);
  assert.ok(Buffer.isBuffer(out.sheet));
  assert.equal(out.sheet[0], 0xFF);
  assert.equal(out.sheet[1], 0xD8);
});

test('拼图：空帧报错，缺 dataUrl 的帧跳过', async () => {
  await assert.rejects(() => chooseShots([], { keep: 9 }), /没有帧/);
  const jpeg = await jpegOf('#123456');
  const out = await chooseShots([
    { at: 0, dataUrl: `data:image/jpeg;base64,${jpeg.toString('base64')}` },
    { at: 5 },
  ]);
  assert.equal(out.sampled, 1);
});

test('提示词：听不到声音、按时间顺序、别编台词', () => {
  const text = sheetPrompt({ title: '某视频', up: '某 UP' });
  assert.match(text, /时间顺序/);
  assert.match(text, /听不到声音/);
  assert.match(text, /别编/);
  assert.match(text, /某视频/);
});

test('帧数说明：写明抽了几帧、覆盖到第几分钟', () => {
  const note = framesNote([{ at: 0 }, { at: 120 }, { at: 240 }]);
  assert.match(note, /3 帧/);
  assert.match(note, /0/);
  assert.match(note, /4 分/);
});
