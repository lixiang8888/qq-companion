// OneBot v11 消息事件 → 本插件用的统一形状。
//
// 只做纯映射，不碰网络：这样协议细节（段类型、at、图片、引用）可以在测试里钉死，
// 真机调试时只需要怀疑传输层。

const SEG_LABEL = {
  image: '[图片]',
  face: '[表情]',
  mface: '[表情]',
  record: '[语音]',
  video: '[视频]',
  file: '[文件]',
  json: '[卡片]',
  xml: '[卡片]',  forward: '[转发]',
  markdown: '[卡片]',
};

// QQ 系统表情的 id → 名字（「流泪」「调皮」这些）。名单从网关注册表里拉一次，不硬编码：
// 硬编码表一旦编号对不上，她会把「流泪」说成「白眼」，那比不知道更糟。
let FACE_NAMES = new Map();
// 商城表情/超级表情走另一套编号（em_code），和 face 的 id 不是一个空间，分开存。
let EMOJI_NAMES = new Map();

export function setFaceNames(map) {
  FACE_NAMES = map instanceof Map ? map : new Map(Object.entries(map || {}).map(([k, v]) => [Number(k), v]));
}

export function setEmojiNames(map) {
  EMOJI_NAMES = map instanceof Map ? map : new Map(Object.entries(map || {}).map(([k, v]) => [Number(k), v]));
}

export function faceNameOf(id) {
  return FACE_NAMES.get(Number(id)) || '';
}

export function emojiNameOf(id) {
  return EMOJI_NAMES.get(Number(id)) || '';
}

/** 表情段自带的那个名字（商城表情常有 summary，比如 [动画表情]）。 */
function summaryNameOf(data = {}) {
  const raw = String(data.summary || data.text || '').trim();
  return raw.replace(/^[\[【]|[\]】]$/g, '').trim();
}

function segText(seg) {
  if (!seg || typeof seg !== 'object') return '';
  if (seg.type === 'text') return String(seg.data?.text ?? '');
  if (seg.type === 'reply') return ''; // 引用的原文由 host 用 get_msg 查回来，这里只留空
  if (seg.type === 'at') {
    const name = seg.data?.name ? `@${seg.data.name}` : '@某人';
    return `${name} `;
  }
  // 表情：说得出名字就说名字。她看不到图，至少要知道是个什么表情。
  if (seg.type === 'face') {
    const name = faceNameOf(seg.data?.id);
    return name ? `[表情：${name}]` : '[表情]';
  }
  if (seg.type === 'mface') {
    const name = summaryNameOf(seg.data) || emojiNameOf(seg.data?.emoji_id);
    return name ? `[表情：${name}]` : '[表情]';
  }
  // 商城表情其实是 image 段，带 emoji_id——以前一律当 [图片]，等于告诉她"这是张照片"。
  if (seg.type === 'image' && seg.data?.emoji_id) {
    const name = emojiNameOf(seg.data.emoji_id) || summaryNameOf(seg.data);
    return name ? `[表情：${name}]` : '[表情]';
  }
  return SEG_LABEL[seg.type] || `[${seg.type}]`;
}

/**
 * @returns {null | {chatId,kind,userId,groupId,text,messageId,nickname,at,segments}}
 */
export function normalizeMessage(ev) {
  if (!ev || ev.post_type !== 'message') return null;
  const kind = ev.message_type === 'group' ? 'group' : 'private';
  const userId = String(ev.user_id ?? '');
  const groupId = kind === 'group' ? String(ev.group_id ?? '') : '';
  if (!userId) return null;
  if (kind === 'group' && !groupId) return null;

  const segs = Array.isArray(ev.message) ? ev.message : [];
  const text = segs.length
    ? segs.map(segText).join('').trim()
    : String(ev.raw_message ?? '').trim();

  return {
    chatId: kind === 'group' ? `group:${groupId}` : `private:${userId}`,
    kind,
    userId,
    groupId,
    text,
    messageId: String(ev.message_id ?? ''),
    nickname: String(ev.sender?.card || ev.sender?.nickname || ''),
    at: (Number(ev.time) || Math.floor(Date.now() / 1000)) * 1000,
    segments: segs,
  };
}

const OPEN = { '（': '）', '(': ')', '【': '】', '[': ']', '「': '」', '『': '』', '{': '}', '《': '》' };
const CLOSE = new Set(['）', ')', '】', ']', '」', '』', '}', '》']);
const BREAK = new Set(['。', '！', '？', '!', '?', '…', '；', ';']);

/** 按句末标点切句，括号里的标点不算——颜文字 `(´；ω；｀)` 不能被切两半。 */
function sentenceUnits(line) {
  const units = [];
  let buf = '';
  let depth = 0;
  for (const ch of Array.from(line)) {
    buf += ch;
    if (OPEN[ch] !== undefined) depth += 1;
    else if (CLOSE.has(ch)) depth = Math.max(0, depth - 1);
    else if (BREAK.has(ch) && depth === 0) { units.push(buf); buf = ''; }
  }
  if (buf.trim()) units.push(buf);
  return units;
}

/** 单句自己就超长时才硬切：尽量切在括号外，实在找不到就原地切（绝不因为括号没闭合就卡住）。 */
function hardSplit(unit, maxChars) {
  const out = [];
  let rest = Array.from(unit);
  while (rest.length > maxChars) {
    let depth = 0;
    let safe = 0;
    for (let i = 0; i < rest.length && i < maxChars; i++) {
      const ch = rest[i];
      if (OPEN[ch] !== undefined) depth += 1;
      else if (CLOSE.has(ch)) depth = Math.max(0, depth - 1);
      if (depth === 0) safe = i + 1;
    }
    const cut = safe > 0 ? safe : maxChars;
    out.push(rest.slice(0, cut).join(''));
    rest = rest.slice(cut);
  }
  if (rest.length) out.push(rest.join(''));
  return out;
}

/**
 * 去掉她偶尔抄进回话里的时间标注。
 *
 * 上下文里为了让她知道「这句是什么时候说的」，历史消息前面会带「（今天 04:52）」这种标注
 * （session.js 的 withStamps）。她偶尔会把括号原样抄进自己的话里——真机上出现过
 * 「（今天 04:52）你哥这仗打得…」，他看不懂那是什么。标注是给模型看的，不是话的一部分。
 * 只剥「日期词/日期 + 钟点」正好被括号包住这一种形状；她自然地说「七点就起了」不动。
 */
const DAY_STAMP = /[（(【\[]\s*(?:今天|昨天|前天|\d+\s*天前|\d+\s*周前|\d{1,2}月\d{1,2}日|\d{1,2}-\d{1,2})\s*\d{1,2}[:：]\d{2}\s*[）)】\]]/g;

export function stripTimeStamps(text) {
  return String(text ?? '').replace(DAY_STAMP, '').replace(/[ \t]{2,}/g, ' ').trim();
}

/**
 * 拆条：按换行拆，最多 max 条；超出上限的并到最后一条（不丢内容）。
 * 单条过长时按句末标点再拆，保证「不断句、不甩小作文」。
 * 真模型偶尔会吐一整段，直接发出去既不像人也会被风控盯上。
 */
export function splitReply(text, { max = 4, maxChars = 300 } = {}) {
  const raw = stripTimeStamps(text)
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

  const parts = [];
  for (const line of raw) {
    if (line.length <= maxChars) { parts.push(line); continue; }
    let buf = '';
    for (const unit of sentenceUnits(line)) {
      if (unit.length <= maxChars) {
        if (buf && buf.length + unit.length > maxChars) { parts.push(buf); buf = ''; }
        buf += unit;
        continue;
      }
      if (buf) { parts.push(buf); buf = ''; }
      const pieces = hardSplit(unit, maxChars);
      parts.push(...pieces.slice(0, -1));
      buf = pieces[pieces.length - 1];
    }
    if (buf) parts.push(buf);
  }
  if (parts.length <= max) return parts;
  // 超出的并进最后一条：她已经想好的话不能被吞掉——宁可最后一条长一点，
  // 也不能让他少看见一句（以前这里直接 slice，表现就是「有时候一句话发不出来」）。
  return [...parts.slice(0, max - 1), parts.slice(max - 1).join(' ')];
}

/**
 * 去掉括号里的动作/画面描述。
 *
 * 他写「（偷看裙底）」是聊天框里打的字，不是真的伸手过来——不能拿它当情绪事件，
 * 也不能让它算成「他撩到她」。图片描述也是同一个形状（「（你看了一眼他发来的图：…）」），
 * 一并去掉：看图是真的，但画面里的字不该直接改她的情绪。
 */
export function withoutStageDirections(text) {
  return String(text ?? '')
    .replace(/（[^）]*）/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/【[^】]*】/g, ' ');
}

// 引用回来的那句不是他这一轮说的话（`withQuote` 写成 `[他是在回复「…」] ` 缩在正文前面）。
// 情绪判定要把它剥掉——否则他引一句「你真笨」就能把她惹毛。
// 引用照常出现在 msg.text 里给模型看，只是不参与「这句话冲她来」的判断。
const QUOTE_PREFIX = /^\[他是在回复「[^」]*」\]\s*/gmu;

/** 只留「他这一轮自己说的话」：去引用前缀 + 去括号里的动作/转发内容。 */
export function ownWords(text) {
  return withoutStageDirections(String(text ?? '').replace(QUOTE_PREFIX, ''));
}

/** 取出这条消息引用了哪一条（reply 段只有 id）。 */
export function replyIdOf(segments) {
  const seg = (segments || []).find((s) => s?.type === 'reply');
  const id = seg?.data?.id;
  return id === undefined || id === null || id === '' ? '' : String(id);
}

/**
 * 合并转发的资源 id。转发段里只有 id，内容要另查 `get_forward_msg`。
 * 以前这里把 whole 段压成「[转发]」两个字，她就只能说「转发过来是空的」。
 */
export function forwardIdOf(segments) {
  const seg = (segments || []).find((s) => s?.type === 'forward' && s?.data?.id);
  return seg ? String(seg.data.id) : '';
}

/**
 * 转发记录里又套着的转发：拿到里层 id，好再查一层。
 * QQ 上「合并转发里再转一条」很常见；只查外层的话，里层只会剩下「[转发]」三个字。
 */
export function forwardIds(nodes, { max = 3 } = {}) {
  const out = [];
  for (const n of (Array.isArray(nodes) ? nodes : [])) {
    for (const s of (Array.isArray(n?.message) ? n.message : [])) {
      if (s?.type !== 'forward' || !s?.data?.id) continue;
      const id = String(s.data.id);
      if (!out.includes(id)) out.push(id);
      if (out.length >= max) return out;
    }
  }
  return out;
}

/**
 * 把转发进来的几条消息压成「谁：说了什么」。图/表情只留标签，不假装看过。
 * nested：里层转发的 id → 已经渲染好的文字（host 查回来的）；有就展开，没有就留「[转发]」。
 * quotes：里层「回复」的 id → 被引用的原文；查不到也留一句标记，别让那句话凭空开始。
 */
export function renderForward(nodes, { maxNodes = 30, maxChars = 600, nested = null, quotes = null } = {}) {
  const lines = [];
  for (const n of (Array.isArray(nodes) ? nodes : []).slice(0, maxNodes)) {
    // 昵称里可能自带冒号（QQ 允许「吃货中的战斗机：十香」这种整串昵称）。用「」把名字整个括起来，
    // 再用「说：」隔开正文，免得模型把昵称里的冒号当成「谁：说了什么」的分隔，拆出个假说话人。
    const who = String(n?.sender?.card || n?.sender?.nickname || '某人').replace(/[「」\r\n]/g, ' ').trim() || '某人';
    const body = (Array.isArray(n?.message) ? n.message : [])
      .map((s) => {
        // 转发里常见的「回复某条消息」：原文可能查得到，也可能早就没了。两者都要留痕迹。
        if (s?.type === 'reply') {
          const id = String(s?.data?.id ?? '');
          const quoted = quotes instanceof Map && id ? quotes.get(id) : '';
          return quoted ? `（在回复「${quoted}」）` : '（引用了一条消息，原文看不到了）';
        }
        const inner = s?.type === 'forward' && nested instanceof Map ? nested.get(String(s.data?.id || '')) : '';
        return inner ? `（里面还转了一条记录：${String(inner).replace(/\n/g, ' / ')}）` : segText(s);
      })
      .join('')
      .replace(/\s+/g, ' ')
      .trim();
    if (body) lines.push(`「${who}」说：${body}`);
  }
  const out = lines.join('\n');
  if (!out) return '';
  return out.length > maxChars ? `${out.slice(0, maxChars)}…（后面还有）` : out;
}

/** 转发记录里被「回复」的那些消息 id：能回查就写原文，查不到也要留个标记。 */
export function forwardReplyIds(nodes, { max = 3 } = {}) {
  const out = [];
  for (const n of (Array.isArray(nodes) ? nodes : [])) {
    for (const s of (Array.isArray(n?.message) ? n.message : [])) {
      if (s?.type !== 'reply' || !s?.data?.id) continue;
      const id = String(s.data.id);
      if (!out.includes(id)) out.push(id);
      if (out.length >= max) return out;
    }
  }
  return out;
}


/** 转发里一共几张图：把「你只看了前两张」说准，别拿被截断的条数糊弄。 */
export function forwardPicCount(nodes) {
  let n = 0;
  for (const node of (Array.isArray(nodes) ? nodes : [])) {
    for (const s of (Array.isArray(node?.message) ? node.message : [])) if (s?.type === 'image') n += 1;
  }
  return n;
}

/**
 * 转发里的图：只接前几张进这一轮的看图链路（原图 + 描述）。
 * 标上 forward：转发里的图不是他发的，记忆里也要能分清。
 */
export function forwardPicSegments(nodes, { max = 4 } = {}) {
  const out = [];
  for (const n of (Array.isArray(nodes) ? nodes : [])) {
    for (const s of (Array.isArray(n?.message) ? n.message : [])) {
      if (out.length >= max) return out;
      if (s?.type !== 'image') continue;
      const d = s.data || {};
      const has = String(d.url || '') || String(d.file || '');
      if (!has) continue;
      out.push({ type: 'image', data: { ...d, forward: true } });
    }
  }
  return out;
}

/** 把被引用的消息压成一行，用作「他是在回复『…』」里的那句话。 */
export function quoteLine(message, max = 60) {
  const text = (Array.isArray(message) ? message : [])
    .filter((s) => s?.type === 'text')
    .map((s) => String(s.data?.text ?? ''))
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';
  return text.length > max ? `${text.slice(0, max)}…` : text;
}
