// 首页推荐 / 搜索结果里的视频卡片：只读页面 DOM，不自己调接口、不实现签名。
//
// 选择器是 2026-11 真机对着 B 站改版核过的；读不到就返回空，由会话跳过这一场。

export const FEED_LIMIT = 20;

const sleepDefault = (ms) => new Promise((r) => setTimeout(r, ms));

/** 页面里读卡片：优先新卡片结构，找不到退回裸链接（搜索结果页）。 */
function cardsExpr(limit) {
  return `(() => {
    const LIMIT = ${Number(limit) || FEED_LIMIT};
    const picked = new Map();
    const grab = (root) => {
      if (!root || !root.querySelector) return;
      const a = root.querySelector('a[href*="/video/BV"]');
      if (!a) return;
      const m = String(a.href || '').match(/\\/video\\/(BV[0-9A-Za-z]+)/);
      if (!m) return;
      const titleEl = root.querySelector('.bili-video-card__info--tit, [class*="title"]');
      const upEl = root.querySelector('.bili-video-card__info--author, [class*="author"]');
      const durEl = root.querySelector('.bili-video-card__stats__duration, [class*="duration"]');
      const playsEl = root.querySelector('.bili-video-card__stats--item, [class*="play"]');
      const title = String((titleEl && (titleEl.getAttribute('title') || titleEl.textContent)) || a.getAttribute('title') || (a.textContent || '')).replace(/\\s+/g, ' ').trim();
      picked.set(m[1], {
        bvid: m[1],
        title,
        up: String((upEl && upEl.textContent) || '').replace(/\\s+/g, ' ').trim(),
        durText: String((durEl && durEl.textContent) || '').trim(),
        playsText: String((playsEl && playsEl.textContent) || '').replace(/\\s+/g, ' ').trim(),
        href: String(a.href || ''),
      });
    };
    for (const card of document.querySelectorAll('.bili-video-card, .video-list-item')) grab(card);
    if (!picked.size) {
      for (const a of document.querySelectorAll('a[href*="/video/BV"]')) {
        grab((a.closest && a.closest('.bili-video-card, .video-list-item')) || a.parentElement || a);
      }
    }
    return Array.from(picked.values()).slice(0, LIMIT);
  })()`;
}

/** 读当前页面上的候选；空标题/没有 bvid 的丢掉，按 bvid 去重。 */
export async function readCards(browser, { limit = FEED_LIMIT } = {}) {
  const raw = await browser.evaluate(cardsExpr(limit));
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const bvid = String(item?.bvid || '');
    const title = String(item?.title || '').trim();
    if (!bvid || !title || seen.has(bvid)) continue;
    seen.add(bvid);
    out.push({
      bvid,
      title,
      up: String(item?.up || '').trim(),
      durText: String(item?.durText || '').trim(),
      playsText: String(item?.playsText || '').trim(),
      href: String(item?.href || ''),
    });
    if (out.length >= Math.max(1, Number(limit) || FEED_LIMIT)) break;
  }
  return out;
}

/** 像人一样往下滚一段：只影响推荐流加载，不点击任何东西。 */
export async function scrollFeed(browser, { sleep = sleepDefault, rounds = 1 } = {}) {
  const n = Math.max(0, Number(rounds) || 0);
  for (let i = 0; i < n; i += 1) {
    await browser.evaluate('window.scrollBy(0, Math.round(window.innerHeight * 0.9)); document.body.scrollHeight');
    await sleep(1200);
  }
}

export function searchUrl(keyword = '') {
  return `https://search.bilibili.com/all?keyword=${encodeURIComponent(String(keyword || '').trim())}`;
}
