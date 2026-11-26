// 从候选里挑一个视频；或者她自己搜一个关键词。只给规则，语气由 host 注入。

/**
 * @param {{cards?: Array, moodWord?: string, recentTitles?: string[]}} input
 * @returns {{instructions: string, user: string, maxTokens: number}}
 */
export function pickPrompt({ cards = [], moodWord = '', recentTitles = [] } = {}) {
  const list = (cards || []).map((c, i) => {
    const bits = [`${i + 1}. ${String(c.title || '').slice(0, 60)}`];
    if (c.up) bits.push(`UP：${String(c.up).slice(0, 20)}`);
    if (c.durText) bits.push(String(c.durText));
    return bits.join('　');
  }).join('\n');
  const recent = (recentTitles || []).length
    ? `\n你上次刷到过：${recentTitles.slice(0, 5).map((x) => String(x).slice(0, 30)).join('、')}`
    : '';
  const instructions = [
    '你一个人在自己刷 B 站。下面是首页推荐里的视频。',
    '挑一个你现在最想看的，只回编号（例如 2）。',
    '如果都不想看，可以回「搜:关键词」自己搜（关键词不超过 10 个字）。',
    '只回一行，不要解释。',
  ].join('\n');
  const user = [
    moodWord ? `你现在${moodWord}。` : '',
    `候选：\n${list}${recent}`,
    '你想看哪个？只回编号，或者回「搜:关键词」。',
  ].filter(Boolean).join('\n');
  return { instructions, user, maxTokens: 40 };
}

/** 解析她的回复：编号 / 搜:关键词 / 看不懂（null）。 */
export function parsePick(reply, cards = []) {
  const text = String(reply || '').trim();
  if (!text || !Array.isArray(cards) || !cards.length) return null;
  const search = text.match(/搜\s*[:：]\s*(.{1,30})/);
  if (search) {
    const keyword = search[1].replace(/[「」『』"'“”]/g, '').trim();
    if (keyword) return { search: keyword };
  }
  const num = text.match(/(?:^|[^\d])(\d{1,2})(?:[^\d]|$)/);
  if (num) {
    const idx = Number(num[1]) - 1;
    if (idx >= 0 && idx < cards.length) return { card: cards[idx] };
  }
  return null;
}

/** 问一次；看不懂再问一次；还不行返回 null，由会话退回首张候选。 */
export async function chooseCard({ cards = [], ask, moodWord = '', recentTitles = [] } = {}) {
  if (!Array.isArray(cards) || !cards.length || typeof ask !== 'function') return null;
  const prompt = pickPrompt({ cards, moodWord, recentTitles });
  for (let tries = 0; tries < 2; tries += 1) {
    try {
      const reply = String(await ask(prompt) || '').trim();
      const hit = parsePick(reply, cards);
      if (hit) return hit;
    } catch { /* 再问一次 */ }
  }
  return null;
}
