// 读书档案：她真读过的章节（正文 + 自己写的剧情笔记），本机存、按关键词翻。
//
// 为什么单独存：novel.json 只留进度和一句感想（正文读完就丢是旧设计），
// 聊天要深入聊剧情时没有可检索的事实。这里每本一个文件，只留最近 CHAPTER_KEEP 章。
// 纯文件 + 纯函数，方便测；打开和搜索都只在这台机器上。

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const CHAPTER_KEEP = 100;     // 每本只留最近 100 章（用户 2026-11-26 定）
export const TEXT_MAX_CHARS = 12000; // 单章正文存这么多；再长也够回查
export const DIGEST_MAX_CHARS = 120; // 她自己记的剧情笔记
export const SNIPPET_CHARS = 320;    // 注入的原文摘录长度
export const RECALL_MAX_CHARS = 700; // 一次注入的整块上限

const STOP = new Set([
  '什么', '怎么', '为什', '么样', '这个', '那个', '这些', '那些', '这样', '那样',
  '现在', '刚才', '最近', '上次', '之前', '之后', '后来', '然后', '还是', '因为',
  '所以', '但是', '如果', '虽然', '可是', '而且', '并且', '以及', '或者', '不过',
  '只是', '真是', '有点', '一直', '突然', '居然', '竟然', '简直', '其实', '当然',
  '可能', '应该', '必须', '需要', '自己', '我们', '他们', '你们', '他的', '她的',
  '一个', '一下', '没有', '已经', '知道', '觉得', '看到', '看见', '时候', '东西',
  '事情', '小说', '剧情', '主角', '人物', '情节', '喜欢', '讨厌', '起来', '出来',
]);

const one = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

export function archiveDir(dataDir) {
  return join(dataDir, 'novel');
}

export function bookFile(dataDir, bookUrl) {
  const hash = createHash('sha256').update(String(bookUrl)).digest('hex').slice(0, 16);
  return join(archiveDir(dataDir), `${hash}.json`);
}

const empty = (bookUrl) => ({ version: 1, bookUrl: String(bookUrl), name: '', chapters: [] });

export function loadArchive(dataDir, bookUrl, { read = readFileSync, exists = existsSync } = {}) {
  const file = bookFile(dataDir, bookUrl);
  if (!exists(file)) return empty(bookUrl);
  try {
    const raw = JSON.parse(read(file, 'utf8'));
    return {
      version: 1,
      bookUrl: String(bookUrl),
      name: String(raw?.name || ''),
      chapters: Array.isArray(raw?.chapters) ? raw.chapters : [],
    };
  } catch {
    return empty(bookUrl);
  }
}

function saveArchive(dataDir, state, { write = writeFileSync, rename = renameSync, mkdir = mkdirSync } = {}) {
  mkdir(archiveDir(dataDir), { recursive: true });
  const file = bookFile(dataDir, state.bookUrl);
  const tmp = `${file}.tmp`;
  write(tmp, JSON.stringify(state));
  rename(tmp, file);
}

/** 存一章（同 index 覆盖）。每本最多留 keep 章，旧的丢掉。 */
export function appendChapter(dataDir, entry = {}, { keep = CHAPTER_KEEP, ...io } = {}) {
  const bookUrl = String(entry.bookUrl || '');
  if (!bookUrl) throw new Error('appendChapter 缺 bookUrl');
  const state = loadArchive(dataDir, bookUrl, io);
  if (entry.name) state.name = String(entry.name);
  const chapter = {
    index: Math.max(0, Math.round(Number(entry.index) || 0)),
    num: Number.isFinite(Number(entry.num)) ? Number(entry.num) : null,
    title: one(entry.title, 80),
    at: Number(entry.at) || 0,
    digest: one(entry.digest, DIGEST_MAX_CHARS),
    text: String(entry.text || '').slice(0, TEXT_MAX_CHARS),
  };
  const rest = state.chapters.filter((c) => Number(c.index) !== chapter.index);
  rest.push({ ...chapter, chars: chapter.text.length });
  rest.sort((a, b) => Number(a.index) - Number(b.index));
  state.chapters = rest.slice(-Math.max(1, Number(keep) || CHAPTER_KEEP));
  saveArchive(dataDir, state, io);
  return chapter;
}

export function recentChapters(dataDir, bookUrl, n = 3, io = {}) {
  const list = loadArchive(dataDir, bookUrl, io).chapters;
  return list.slice(-Math.max(1, Number(n) || 1));
}

/** 查询切成 2~3 字的片段：中文不用分词也能抓到人名/地名。 */
export function queryGrams(query = '') {
  const runs = String(query).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').split(' ').filter(Boolean);
  const set = new Set();
  for (const run of runs.slice(0, 10)) {
    for (let len = 2; len <= Math.min(3, run.length); len += 1) {
      for (let i = 0; i + len <= run.length; i += 1) {
        const g = run.slice(i, i + len);
        if (!STOP.has(g)) set.add(g);
      }
    }
  }
  return [...set].slice(0, 80);
}

const norm = (s) => String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

function snippetOf(raw = '', gram = '') {
  const text = String(raw || '');
  const pos = gram ? text.indexOf(gram) : -1;
  if (pos < 0) return one(text, SNIPPET_CHARS);
  const start = Math.max(0, pos - Math.floor((SNIPPET_CHARS - gram.length) / 2));
  const cut = text.slice(start, start + SNIPPET_CHARS);
  return `${start > 0 ? '…' : ''}${cut}${start + SNIPPET_CHARS < text.length ? '…' : ''}`;
}

/** 在一本书里按关键词找最相关的几章，带原文片段。找不到返回空数组。 */
export function searchChapters(dataDir, bookUrl, query, { limit = 2 } = {}) {
  const grams = queryGrams(query);
  if (!grams.length) return [];
  const state = loadArchive(dataDir, bookUrl);
  const hits = [];
  for (const ch of state.chapters) {
    const title = norm(ch.title);
    const digest = norm(ch.digest);
    const text = norm(ch.text);
    if (!text && !digest) continue;
    let score = 0;
    let best = '';
    for (const g of grams) {
      const inTitle = title.includes(g);
      const inDigest = digest.includes(g);
      const inText = text.includes(g);
      if (!inTitle && !inDigest && !inText) continue;
      score += (g.length - 1) * (inTitle ? 2 : 1);
      if (g.length > best.length) best = g;
    }
    if (!score) continue;
    hits.push({
      ...ch,
      score,
      snippet: snippetOf(ch.text || ch.digest || '', best || grams[0]),
    });
  }
  hits.sort((a, b) => b.score - a.score || Number(b.at) - Number(a.at) || Number(b.index) - Number(a.index));
  return hits.slice(0, Math.max(1, Number(limit) || 2));
}

/** 查询里的人名/事有没有出现在章节标题或笔记里（比全正文匹配可靠，避免闲聊乱触发）。 */
export function hasMetaMatch(dataDir, bookUrl, query) {
  const grams = queryGrams(query);
  if (!grams.length) return false;
  const state = loadArchive(dataDir, bookUrl);
  const metas = state.chapters.map((c) => `${norm(c.title)}\n${norm(c.digest)}`).join('\n');
  if (!metas) return false;
  return grams.some((g) => metas.includes(g));
}

/** 跨书搜（每本单独搜，结果带上书名）。books: [{bookUrl, name}] */
export function searchBooks(dataDir, books = [], query, { limit = 2 } = {}) {
  const hits = [];
  for (const book of books) {
    if (!book?.bookUrl) continue;
    for (const hit of searchChapters(dataDir, book.bookUrl, query, { limit })) {
      hits.push({ ...hit, bookName: String(book.name || '') });
    }
  }
  hits.sort((a, b) => b.score - a.score || Number(b.at) - Number(a.at));
  return hits.slice(0, Math.max(1, Number(limit) || 2));
}

/** 拼成注入块：原文和笔记都标明来源；找不到就空串（空块比假内容好）。 */
export function formatRecall(hits = []) {
  const list = Array.isArray(hits) ? hits.filter((h) => h && (h.snippet || h.digest)) : [];
  if (!list.length) return '';
  const lines = ['【你读过的书里真写了的】（原文摘录 / 你自己记的笔记；记不清就说记不清，别编没写过的剧情）'];
  for (const hit of list) {
    const num = Number(hit.num) || Number(hit.index) + 1;
    lines.push(`· 《${hit.bookName || ''}》第 ${num} 章${hit.title ? `「${one(hit.title, 40)}」` : ''}`);
    if (hit.digest) lines.push(`  你的笔记：${one(hit.digest, DIGEST_MAX_CHARS)}`);
    if (hit.snippet) lines.push(`  原文：${one(hit.snippet, SNIPPET_CHARS)}`);
  }
  const text = lines.join('\n');
  return text.length > RECALL_MAX_CHARS ? `${text.slice(0, RECALL_MAX_CHARS - 1)}…` : text;
}
