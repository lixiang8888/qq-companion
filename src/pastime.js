// 她空闲时做什么：看书、玩游戏，还是刷 B 站。
//
// 以前没有「选择」：读书和打游戏是两条独立的定时任务，同一次心跳里会一起跑——
// 结果是她可能一边看小说一边玩游戏。这不叫人，也不叫选择。
//
// 判据只用真事，不掷骰子：
//   1. 换口味：三件里最久没做的那件优先（时间并列就交给下面的偏好）；
//   2. 上一局游戏输赢（通关了想换换；没过会不服气想再打）；
//   3. 这本小说她读到什么态度（P2 的账本：喜欢就接着看，腻了就换）；
//   4. 平手看书——那是她原来的习惯。
//
// 「能不能刷 B 站」由 host 算好再传进来（心情/安静/今天次数/登录态），这里只看时间账。

export const PASTIMES = ['read', 'game', 'watch'];

/**
 * @param {{canRead?:boolean, canPlay?:boolean, canWatch?:boolean, bookAttitude?:number,
 *   lastReadAt?:number, lastGameAt?:number, lastWatchAt?:number,
 *   lastGame?:{at?:number,victory?:boolean}|null, now?:number}} input
 * @returns {'read'|'game'|'watch'|'none'}
 */
export function choosePastime({
  canRead = false, canPlay = false, canWatch = false, bookAttitude = 0,
  lastReadAt = 0, lastGameAt = 0, lastWatchAt = 0, lastGame = null, now = 0,
} = {}) {
  const avail = [];
  if (canRead) avail.push('read');
  if (canPlay) avail.push('game');
  if (canWatch) avail.push('watch');
  if (!avail.length) return 'none';
  if (avail.length === 1) return avail[0];

  const lastAt = { read: Number(lastReadAt) || 0, game: Number(lastGameAt) || 0, watch: Number(lastWatchAt) || 0 };
  const score = { read: 0, game: 0, watch: 0 };

  // 换口味：最久没做的 +2，第二久 +1，最近做的 0；时间相同的一起算 +2（并列交给偏好）。
  const times = [...new Set(avail.map((k) => lastAt[k]))].sort((a, b) => a - b);
  for (const k of avail) {
    const rank = times.indexOf(lastAt[k]);
    score[k] += rank === 0 ? 2 : rank === 1 ? 1 : 0;
  }

  // 上一局的输赢最占心思：刚通关就换换口味；刚输了会不服气，还想再来一局（一天内才算数）。
  if (lastGame && Number(lastGame.at) > 0 && now - Number(lastGame.at) < 24 * 3600e3) {
    if (lastGame.victory) score.read += 2;
    else if (canPlay) score.game += 2;
  }

  // 这本读到哪儿了：P2 的态度账本，是她自己的真感觉。
  const attitude = Number(bookAttitude) || 0;
  if (attitude >= 0.4 && canRead) score.read += 1;
  else if (attitude <= -0.2 && canPlay) score.game += 1;

  // 平手按 读书 > 游戏 > 刷B站：看书是她原来的习惯。
  let best = avail[0];
  for (const k of avail) if (score[k] > score[best]) best = k;
  return best;
}
