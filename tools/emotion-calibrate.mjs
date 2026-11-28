#!/usr/bin/env node
// 情绪校准：先定「目标现象」，再用伪时间跑出数来（BioCore 的 PARAM-PROVENANCE 做法）。
//
// 用法：node tools/emotion-calibrate.mjs
// 只跑纯函数：不联网、不写数据、不调模型。FAIL 不代表坏了——代表参数还没按目标调，
// 调完把新数记进 docs/design/02 的「参数出处与校准目标」一节。
//
// 为什么需要它：我们的参数全是设计选择。以前只知道「拍了个数」，不知道拍得对不对；
// 这张表就是判断「对不对」的地方——目标先写死，数字才不敢随手漂。

import { applyWarmth, initState, pushEmotion, settle, stateHash } from '../src/affect/core.js';
import { appraise, isHidden } from '../src/affect/appraise.js';
import { replyPlan } from '../src/affect/behavior.js';

const T0 = Date.UTC(2026, 10, 28, 20, 0, 0);
const min = 60e3;
const hour = 3600e3;

/** ok: true = PASS，false = FAIL，null = SKIP（离线测不了） */
const rows = [];
const check = (id, target, ok, actual) => rows.push({ id, target, ok, actual });

// T1 连骂三句：标签「被凶」、只发一条；31 分钟后标签消失（标签层 30 分钟窗口）
{
  let st = initState(T0);
  for (let i = 0; i < 3; i += 1) st = pushEmotion(st, appraise('闭嘴').emotion, T0 + i * min);
  const label = st.emotion.label;
  const plan = replyPlan(st);
  const later = settle(st, T0 + 2 * min + 31 * min).emotion.label;
  check('T1', '连骂三句 → 被凶、只发 1 条、31 分钟后标签消失',
    label === '被凶' && plan.maxParts === 1 && later === '',
    `标签=${label || '(空)'} 条数=${plan.maxParts} +31min=${later || '(空)'}`);
}

// T2 一句「想哭」：24 小时内心境可见下移（偏离基线 ≥0.05）
{
  const st = pushEmotion(initState(T0), appraise('想哭').emotion, T0);
  let worst = 0;
  for (const h of [0.5, 1, 2, 4, 8, 12, 24]) {
    const s = settle(st, T0 + h * hour);
    worst = Math.max(worst, Math.abs(s.mood.v - 0.5));
  }
  check('T2', '一句「想哭」→ 24 小时内心境偏离基线 ≥0.05', worst >= 0.05, `最大偏离 ${worst.toFixed(3)}`);
}

// T3 一天连续被夸 5 次：信任日增不超过 0.05（单日加温上限）
{
  let st = initState(T0);
  for (let i = 0; i < 5; i += 1) st = applyWarmth(st, 0.01, T0 + i * 10 * min).state;
  const gain = st.relation.trust - 0.5;
  check('T3', '一天连续被夸 5 次 → 信任日增 ≤0.05', gain <= 0.05 + 1e-9, `+${gain.toFixed(3)}`);
}

// T4 口是心非：20 句普通话说错 ≤1 句；该认的（没事/你忙吧）必须认
{
  const neutral = [
    '今天下雨了', '吃了黄焖鸡', '在吗', '好的', '晚安', '我下班了', '累死了', '烦死了',
    '哈哈哈', '想你', '明天见', '我去洗澡了', '周末去哪玩', '这个好用吗', '气笑了',
    '我不开心', '有点难受', '夜深了', '我先忙', '在干嘛',
  ];
  const hits = neutral.filter((s) => isHidden(s));
  const legit = isHidden('你忙吧') && isHidden('没事');
  check('T4', '口是心非 → 20 句普通话说错 ≤1 句',
    hits.length <= 1 && legit,
    `误报 ${hits.length}/20${hits.length ? `（${hits.join('、')}）` : ''}${legit ? '' : '；该认的没认出来'}`);
}

// T5 读书推情绪一天累计 ≤1.0：限额在 host 的 READING_EMOTION_DAY_MAX，由运行时累计，离线不单独验
check('T5', '读书推情绪一天累计 ≤1.0', null, 'N/A：限额在 host 里，离线无法单独验（真机看日志）');

// T6 同一事件序列重放两次：状态哈希一致
{
  const run = () => {
    let s = initState(T0);
    s = pushEmotion(s, appraise('你真笨').emotion, T0);
    s = pushEmotion(s, appraise('抱抱').emotion, T0 + 5 * min);
    return settle(s, T0 + 20 * min);
  };
  const same = stateHash(run()) === stateHash(run());
  check('T6', '同一事件序列重放两次 → 状态哈希一致', same, same ? '一致' : '不一致');
}

const mark = (ok) => (ok === true ? 'PASS' : ok === false ? 'FAIL' : 'SKIP');
const pass = rows.filter((r) => r.ok === true).length;
const fail = rows.filter((r) => r.ok === false).length;
const skip = rows.filter((r) => r.ok === null).length;

console.log('情绪校准（伪时间，纯函数）\n');
for (const r of rows) {
  console.log(`${r.id}  ${mark(r.ok).padEnd(4)}  ${r.target}`);
  console.log(`        实测：${r.actual}`);
}
console.log(`\n合计：PASS ${pass} · FAIL ${fail} · SKIP ${skip}`);
if (fail) {
  console.log('FAIL 不是坏了：是参数还没按目标调。调完把新数写回 docs/design/02 的参数出处表。');
}
