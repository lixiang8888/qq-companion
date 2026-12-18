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
export const DIGEST_MAX_CHARS = 160; // 她记的「本章小事件」
export const SNIPPET_CHARS = 320;    // 注入的原文摘录长度
export const RECALL_MAX_CHARS = 700; // 一次注入的整块上限
export const LORE_CHAR_KEEP = 30;    // 人物表最多留 30 个（按最近出现）
export const LORE_ARC_KEEP = 30;     // 大事件历史最多留 30 段
export const LORE_EVENT_KEEP = 60;   // 单段大事件里最多记 60 个小事件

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

const empty = (bookUrl) => ({
  version: 2,
  bookUrl: String(bookUrl),
  name: '',
  chapters: [],
  lore: { characters: {}, currentArc: null, arcs: [], finished: null, dropped: null },
});

function normalizeLore(raw) {
  const l = raw && typeof raw === 'object' ? raw : {};
  return {
    characters: l.characters && typeof l.characters === 'object' ? l.characters : {},
    currentArc: l.currentArc && typeof l.currentArc === 'object' ? l.currentArc : null,
    arcs: Array.isArray(l.arcs) ? l.arcs : [],
    finished: l.finished && typeof l.finished === 'object' ? l.finished : null,
    dropped: l.dropped && typeof l.dropped === 'object' ? l.dropped : null,
  };
}

export function loadArchive(dataDir, bookUrl, { read = readFileSync, exists = existsSync } = {}) {
  const file = bookFile(dataDir, bookUrl);
  if (!exists(file)) return empty(bookUrl);
  try {
    const raw = JSON.parse(read(file, 'utf8'));
    return {
      version: 2,
      bookUrl: String(bookUrl),
      name: String(raw?.name || ''),
      chapters: Array.isArray(raw?.chapters) ? raw.chapters : [],
      lore: normalizeLore(raw?.lore),
    };
  } catch {
    return empty(bookUrl);
  }
}

export function loadLore(dataDir, bookUrl) {
  return loadArchive(dataDir, bookUrl).lore;
}

function saveArchive(dataDir, state, { write = writeFileSync, rename = renameSync, mkdir = mkdirSync } = {}) {
  mkdir(archiveDir(dataDir), { recursive: true });
  const file = bookFile(dataDir, state.bookUrl);
  const tmp = `${file}.tmp`;
  write(tmp, JSON.stringify(state));
  rename(tmp, file);
}

function chapterOf(entry = {}) {
  const characters = Array.isArray(entry.characters)
    ? entry.characters.map((c) => ({
      name: one(c?.name, 20), identity: one(c?.identity, 40), traits: one(c?.traits, 60), relation: one(c?.relation, 60),
    })).filter((c) => c.name).slice(0, 12)
    : [];
  const feel = entry.feel && typeof entry.feel === 'object'
    ? { label: one(entry.feel.label, 8), intensity: Number(entry.feel.intensity) || 0, thought: one(entry.feel.thought, 120), anchor: one(entry.feel.anchor, 40) }
    : null;
  return {
    index: Math.max(0, Math.round(Number(entry.index) || 0)),
    num: Number.isFinite(Number(entry.num)) ? Number(entry.num) : null,
    title: one(entry.title, 80),
    at: Number(entry.at) || 0,
    digest: one(entry.digest ?? entry.note, DIGEST_MAX_CHARS),
    text: String(entry.text || '').slice(0, TEXT_MAX_CHARS),
    event: one(entry.event?.name, 40),
    plot: one(entry.plot, 160),
    arcSummary: one(entry.arcSummary, 160),
    characters,
    feel,
  };
}

function addChapter(state, entry, keep) {
  if (entry.name) state.name = String(entry.name);
  const chapter = chapterOf(entry);
  const rest = state.chapters.filter((c) => Number(c.index) !== chapter.index);
  rest.push({ ...chapter, chars: chapter.text.length });
  rest.sort((a, b) => Number(a.index) - Number(b.index));
  state.chapters = rest.slice(-Math.max(1, Number(keep) || CHAPTER_KEEP));
  return chapter;
}

/** 存一章（同 index 覆盖）。每本最多留 keep 章，旧的丢掉。只存正文，不更新大事件/人物表。 */
export function appendChapter(dataDir, entry = {}, { keep = CHAPTER_KEEP, ...io } = {}) {
  const bookUrl = String(entry.bookUrl || '');
  if (!bookUrl) throw new Error('appendChapter 缺 bookUrl');
  const state = loadArchive(dataDir, bookUrl, io);
  const chapter = addChapter(state, entry, keep);
  saveArchive(dataDir, state, io);
  return chapter;
}

function mergeCharacters(lore, characters, index) {
  for (const c of characters || []) {
    const cur = lore.characters[c.name]
      || { name: c.name, identity: '', traits: '', relation: '', firstIndex: index, lastIndex: index };
    if (c.identity) cur.identity = c.identity;
    if (c.traits) cur.traits = c.traits;
    if (c.relation) cur.relation = c.relation;
    cur.lastIndex = index;
    lore.characters[c.name] = cur;
  }
  const names = Object.keys(lore.characters);
  if (names.length > LORE_CHAR_KEEP) {
    const drop = names
      .sort((a, b) => Number(lore.characters[a].lastIndex) - Number(lore.characters[b].lastIndex))
      .slice(0, names.length - LORE_CHAR_KEEP);
    for (const n of drop) delete lore.characters[n];
  }
}

function closeCurrentArc(lore, at) {
  if (!lore.currentArc) return;
  lore.arcs.push({ ...lore.currentArc, closedAt: Number(at) || 0 });
  if (lore.arcs.length > LORE_ARC_KEEP) lore.arcs = lore.arcs.slice(-LORE_ARC_KEEP);
  lore.currentArc = null;
}

function applyLore(lore, entry = {}) {
  const index = Math.max(0, Math.round(Number(entry.index) || 0));
  const at = Number(entry.at) || 0;
  const characters = Array.isArray(entry.characters) ? entry.characters.filter((c) => c?.name) : [];
  mergeCharacters(lore, characters, index);
  const eventName = one(entry.event?.name, 40);
  if (eventName && (!lore.currentArc || entry.event?.isNew || lore.currentArc.name !== eventName)) {
    closeCurrentArc(lore, at);
    lore.currentArc = {
      name: eventName,
      startIndex: index,
      endIndex: index,
      summary: one(entry.arcSummary || entry.note || entry.digest, 160),
      keyPlot: one(entry.plot, 160),
      events: [],
      characters: [],
      closedAt: 0,
    };
  }
  if (lore.currentArc) {
    lore.currentArc.endIndex = index;
    if (entry.arcSummary) lore.currentArc.summary = one(entry.arcSummary, 160);
    if (entry.plot) lore.currentArc.keyPlot = one(entry.plot, 160);
    const note = one(entry.note ?? entry.digest, 200);
    if (note) {
      lore.currentArc.events.push({ index, title: one(entry.title, 60), note, plot: one(entry.plot, 160), at });
      if (lore.currentArc.events.length > LORE_EVENT_KEEP) lore.currentArc.events = lore.currentArc.events.slice(-LORE_EVENT_KEEP);
    }
    for (const c of characters) if (!lore.currentArc.characters.includes(c.name)) lore.currentArc.characters.push(c.name);
  }
}

/** 记一章：正文进档案，同时自动更新大事件线/人物表（读完一章就做，不需要额外调用）。 */
export function recordChapter(dataDir, entry = {}, { keep = CHAPTER_KEEP, ...io } = {}) {
  const bookUrl = String(entry.bookUrl || '');
  if (!bookUrl) throw new Error('recordChapter 缺 bookUrl');
  const state = loadArchive(dataDir, bookUrl, io);
  const chapter = addChapter(state, entry, keep);
  applyLore(state.lore, entry);
  saveArchive(dataDir, state, io);
  return { chapter, lore: state.lore };
}

/** 读完一本：存整书回顾，清空原始章节档案；大事件/人物/回顾留在 lore 里。 */
export function finishBook(dataDir, bookUrl, { at = 0, review = null } = {}, io = {}) {
  const state = loadArchive(dataDir, bookUrl, io);
  closeCurrentArc(state.lore, at);
  state.lore.finished = { at: Number(at) || 0, review: review && typeof review === 'object' ? review : null };
  state.chapters = [];
  saveArchive(dataDir, state, io);
  return state.lore;
}

/** 弃书：存一段短回顾（有的话），默认也清空原始章节；没回顾就先把正文留着，避免白丢。 */
export function dropBook(dataDir, bookUrl, { at = 0, reason = '', review = null, keepChapters = false } = {}, io = {}) {
  const state = loadArchive(dataDir, bookUrl, io);
  closeCurrentArc(state.lore, at);
  state.lore.dropped = { at: Number(at) || 0, reason: String(reason || ''), review: review && typeof review === 'object' ? review : null };
  if (review && !keepChapters) state.chapters = [];
  saveArchive(dataDir, state, io);
  return state.lore;
}

/** 给「她要接着读下一章」的材料：当前大事件 + 进展 + 人物表 + 最近读过的。 */
export function lorePromptBlock(dataDir, bookUrl, { maxChars = 700, charLimit = 6 } = {}) {
  const state = loadArchive(dataDir, bookUrl);
  const lore = state.lore;
  const lines = [];
  if (lore.currentArc) {
    lines.push(`当前大事件：${lore.currentArc.name}（从第 ${Number(lore.currentArc.startIndex) + 1} 章起）`);
    lines.push(`进展：${lore.currentArc.summary || '还没写'}`);
  }
  const chars = Object.values(lore.characters).sort((a, b) => Number(b.lastIndex) - Number(a.lastIndex)).slice(0, charLimit);
  if (chars.length) {
    lines.push(`人物：${chars.map((c) => `${c.name}${c.identity ? `（${c.identity}）` : ''}${c.traits ? `，${c.traits}` : ''}${c.relation ? `；关系：${c.relation}` : ''}`).join('；')}`);
  }
  const recent = recentChapters(dataDir, bookUrl, 3).filter((c) => c.digest);
  if (recent.length) lines.push(`最近读过：${recent.map((c) => `第 ${Number(c.index) + 1} 章「${c.title}」：${c.digest}`).join('；')}`);
  const text = lines.join('\n');
  return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
}

/** 在「大事件 / 人物表 / 读完后记住的」里翻；正文档案删了也能用。 */
export function searchLore(dataDir, bookUrl, query, { limit = 2 } = {}) {
  const grams = queryGrams(query);
  if (!grams.length) return [];
  const state = loadArchive(dataDir, bookUrl);
  const lore = state.lore;
  const docs = [];
  const push = (kind, title, text, digest) => {
    const t = norm(text);
    if (!t) return;
    let score = 0;
    for (const g of grams) if (t.includes(g)) score += g.length - 1;
    if (score) docs.push({ kind, title: one(title, 30), digest: one(digest, DIGEST_MAX_CHARS), snippet: one(text, SNIPPET_CHARS), score });
  };
  for (const arc of [...lore.arcs, lore.currentArc].filter(Boolean)) {
    push('arc', arc.name, `${arc.name}。${arc.summary || ''}。${arc.keyPlot || ''}。${(arc.events || []).map((e) => e.note).join('；')}`,
      arc.summary || arc.keyPlot || '');
  }
  for (const c of Object.values(lore.characters)) {
    push('character', c.name, `${c.name}。身份：${c.identity}。性格：${c.traits}。关系：${c.relation}`,
      `身份：${c.identity}；性格：${c.traits}；关系：${c.relation}`);
  }
  const review = lore.finished?.review;
  if (review) {
    push('finished', '读完后的回顾', `主线：${review.main || ''}。人物：${review.people || ''}。伏笔：${review.threads || ''}。感受：${review.feel || ''}`,
      `主线：${review.main || ''}；人物：${review.people || ''}；伏笔：${review.threads || ''}；感受：${review.feel || ''}`);
  }
  // 弃书时写的回顾以前只在 finished 里找，弃掉的那本搜不到——她明明写过为什么弃，聊天里却翻不出来。
  const dropped = lore.dropped?.review;
  if (dropped) {
    push('dropped', '弃读前的回顾', `主线：${dropped.main || ''}。人物：${dropped.people || ''}。伏笔：${dropped.threads || ''}。原因：${dropped.feel || lore.dropped.reason || ''}`,
      `主线：${dropped.main || ''}；人物：${dropped.people || ''}；伏笔：${dropped.threads || ''}；原因：${dropped.feel || lore.dropped.reason || ''}`);
  }
  docs.sort((a, b) => b.score - a.score);
  return docs.slice(0, Math.max(1, Number(limit) || 2)).map((d) => ({ ...d, bookName: state.name }));
}

export function formatLoreRecall(hits = []) {
  const list = Array.isArray(hits) ? hits.filter((h) => h && h.title) : [];
  if (!list.length) return '';
  const lines = ['【你读过的书里真写了的】'];
  for (const h of list) {
    const book = h.bookName ? `《${h.bookName}》` : '书里';
    if (h.kind === 'character') lines.push(`· ${book}人物「${h.title}」：${h.digest || h.snippet}`);
    else if (h.kind === 'finished') lines.push(`· ${book}读完后你记得的：${h.digest || h.snippet}`);
    else if (h.kind === 'dropped') lines.push(`· ${book}弃读前记下的：${h.digest || h.snippet}`);
    else lines.push(`· ${book}大事件「${h.title}」：${h.digest || h.snippet}`);
  }
  const text = lines.join('\n');
  return text.length > RECALL_MAX_CHARS ? `${text.slice(0, RECALL_MAX_CHARS - 1)}…` : text;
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

/** 查询里的人名/事有没有出现在章节标题或她那章的笔记里（比全正文匹配可靠，避免闲聊乱触发）。 */
export function hasMetaMatch(dataDir, bookUrl, query) {
  const grams = queryGrams(query);
  if (!grams.length) return false;
  const state = loadArchive(dataDir, bookUrl);
  const metas = state.chapters.map((c) => `${norm(c.title)}\n${norm(c.digest)}\n${norm(c.plot)}`).join('\n');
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
