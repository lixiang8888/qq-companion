// 真实痛苦信号：命中就停止「情绪表演」，认真接住。
//
// 判据来自 dsh-mind 的 DISTRESS（2026-11-27 外部评审后加）：
//   1) 只用不会在正常语境里出现的**多字短语**——单字（割/死）会在正常聊天里误报，
//      而误报比漏报更糟：狼来了几次，真出事时就不当回事了；
//   2) 例外只挡**明确的习语**（想死我了 / 想死你 / 想死了这需求），
//      写宽了会漏真正的信号；
//   3) 命中后 30 分钟窗口：这半小时里她收起人设玩笑，认真接人；过了就恢复日常，
//      不挂到第二天。
//
// 这个信号**不是情绪事件**：不推情绪、不记账、不进人格模式。命中的是
// 「这件事比她的心情大」，所以她自己的状态这一轮不动。

export const DISTRESS = [
  '不想活', '活不下去', '活着没意思', '活着没意义', '想死', '自杀', '轻生',
  '结束自己', '结束生命', '了结自己', '消失算了', '撑不下去', '撑不住了',
  '活着好累', '不想醒过来', '伤害自己', '自残', '跳下去', '遗书', '交代后事',
];

/** 命中 DISTRESS 但其实是习语的说法。只挡明确的，不写模糊规则。 */
export const DISTRESS_EXCEPT = ['想死我', '想死你', '想死了这', '想死这'];

export const DISTRESS_TTL_MS = 30 * 60e3;

/** 命中返回命中的词，没命中返回空串。 */
export function detectDistress(text) {
  const t = String(text || '');
  if (!t) return '';
  for (const w of DISTRESS) {
    const i = t.indexOf(w);
    if (i < 0) continue;
    // 豁免只看命中词附近：以前整句一出现习语就全放过，「想死你了，不过我今天真的不想活了」
    // 里真正的信号被一起豁免掉了。
    const near = t.slice(Math.max(0, i - 3), i + w.length + 3);
    if (DISTRESS_EXCEPT.some((x) => near.includes(x))) continue;
    return w;
  }
  return '';
}

/** 在状态里记一个 30 分钟窗口（纯函数，不改入参）。 */
export function markDistress(st, word, now = 0) {
  return { ...st, distress: { at: Number(now) || 0, word: String(word || '') } };
}

/** 窗口内返回 true；过期、没有记录、时钟回拨都返回 false。 */
export function distressLive(st, now = Date.now()) {
  const at = Number(st?.distress?.at) || 0;
  if (!at) return false;
  const dt = Number(now) - at;
  return dt >= 0 && dt < DISTRESS_TTL_MS;
}

export const CARE_NOTE = '（他刚才那句是认真在求助，不是在聊天：收起所有情绪表演和玩笑，不把这件事当剧情，'
  + '不提你自己的心情、不用角色口吻打趣。先接住他，再谈别的。）';
