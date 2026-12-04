// 上下文的三个层次：你们之间 / 你这边 / 这一轮怎么接。
//
// 为什么分：她的上下文以前是十几个块拼成的一段平文——他的原话、她读的书、她的念头、
// 她此刻在干什么，全在同一个平面上。模型分不清哪条"他也知道"，于是把他两天前的原话
// 当成自己此刻要说的话，把自己书里的人当成共同话题（真机：用户问「卡特是谁啊」，
// 她反过来说「前面讲了半天，你连人是谁都忘了」）。
//
// 之前靠每块自己加一句「只有你知道」打补丁（2026-12-04 Phase 2）。补丁的问题是：
// 加一块新的就要记得补一次，而且九句"只有你知道"比不上一句结构。分层把判断收成一处：
//   · 共享层：两个人都知道的（聊过的、一起经历的、他定的规矩）——可以直接提；
//   · 私域层：只有她这边有的（书、游戏、念头、她的房间）——要提就先一句话交代，
//     不能当成共同记忆；
//   · 决策层：这一轮该怎么接（场合、他卡住了、他还有问题没答）——先看这里再说话。
//
// 纯函数：只拼装，不读盘、不调模型。

export const LAYER_TITLES = {
  shared: '【你们之间的事】（两个人都知道的：聊过的、一起经历的、他定下的）',
  private: '【你这边的事】（只有你知道：他没读过、没看过、不在场。要提就先一句话交代，别当成共同记忆）',
  decision: '【这一轮怎么接】（先按这里判，再开口）',
};

/**
 * 把三层的文本拼成一段。空层直接省略（空标题比空内容更让模型乱编）。
 * 顺序固定：共享 → 私域 → 决策。决策放最后，因为它对"这一轮"最直接。
 * @param {{shared?:string, private?:string, decision?:string}} o
 */
export function composeLayers({ shared = '', private: priv = '', decision = '' } = {}) {
  const out = [];
  if (shared) out.push(`${LAYER_TITLES.shared}\n${shared}`);
  if (priv) out.push(`${LAYER_TITLES.private}\n${priv}`);
  if (decision) out.push(`${LAYER_TITLES.decision}\n${decision}`);
  return out.join('\n');
}

/**
 * 这一轮的接话策略：规则先定，正文再生成。只输出真能改变行为的几句，
 * 不重复场合里已经写好的长规矩。
 * @param {{situations?:string[], pending?:string[], text?:string}} o
 * @returns {string} 没有可说的就是空串
 */
export function decideTurnLine({ situations = [], pending = [], text = '' } = {}) {
  const has = (k) => (situations || []).includes(k);
  const out = [];
  if (has('confused')) out.push('他卡住了：这一轮只解释，不往下推进剧情。');
  if (has('story')) out.push('他要的是故事，讲给他听，不是念你在读的那本书。');
  if (has('soothe')) out.push('他状态低：先接住他，别讲你自己的事。');
  if ((pending || []).filter(Boolean).length) out.push('他上一轮问过的事你还没答：先答那句。');
  if (!out.length) return '';
  return `接法：${out.join('')}`;
}
