// 回复代谢：说话会累。
//
// 来源：BioCore 的 homeostasis.metabolize_reply（2026-11-27 外部评审后加）。
// 它补的是「她不是永动机」：以前只有心情低才会慢，现在连着说十句也会慢下来。
// 累影响的是**节奏**（回得多快、几条），不是内容——注入里不许出现「我累了」。
//
// 数值全是设计选择（[工程]）：成本 = 0.015 + 0.0004×字数（按 120 字封顶），
// 安静一小时回 0.1。改这两个数等于改她的耐力，和改词表一样要有测试跟着。

export const BODY_DEFAULTS = { energy: 0.7, fatigue: 0.2 };
/** 回血封顶：留一点余量，不到满。 */
export const ENERGY_TOP = 0.9;
export const RECOVER_PER_HOUR = 0.1;
export const FATIGUE_RECOVER_PER_HOUR = 0.12;
export const COST_BASE = 0.015;
export const COST_PER_CHAR = 0.0004;
export const COST_MAX = 0.06;
const METABOLIC_GAIN = 0.6;

const clamp = (x, lo, hi) => (Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : lo);
const num = (x, d) => (Number.isFinite(Number(x)) ? Number(x) : d);

export function initBody(now = 0) {
  return { energy: BODY_DEFAULTS.energy, fatigue: BODY_DEFAULTS.fatigue, at: Number(now) || 0 };
}

/** 读身体状态；老存档没有 body 就地补默认（和 emotion.d 的补法一样，不写迁移）。 */
export function bodyOf(st) {
  const b = st?.body;
  if (!b || !Number.isFinite(Number(b.energy))) return initBody(st?.emotion?.at);
  return {
    energy: clamp(num(b.energy, BODY_DEFAULTS.energy), 0, 1),
    fatigue: clamp(num(b.fatigue, BODY_DEFAULTS.fatigue), 0, 1),
    at: num(b.at, 0),
  };
}

/** 安静就回血：按时间差一次性结算（惰性，不靠每轮 tick 写盘）。 */
export function settleBody(body, now = 0) {
  const b = bodyOf({ body });
  const dt = Math.max(0, Number(now) - b.at);
  const h = dt / 3600e3;
  return {
    energy: clamp(b.energy + RECOVER_PER_HOUR * h, 0, ENERGY_TOP),
    fatigue: clamp(b.fatigue - FATIGUE_RECOVER_PER_HOUR * h, 0, 1),
    at: Number(now) || b.at,
  };
}

/** 一条回复的成本：再长的话也不线性更累，120 字封顶。 */
export function replyCost(text) {
  const chars = Math.min(120, String(text || '').length);
  return clamp(COST_BASE + COST_PER_CHAR * chars, COST_BASE, COST_MAX);
}

/** 说出口之后扣体力。 */
export function metabolizeBody(body, text, now = 0) {
  const b = bodyOf({ body });
  const cost = replyCost(text);
  return {
    energy: clamp(b.energy - METABOLIC_GAIN * cost, 0, 1),
    fatigue: clamp(b.fatigue + METABOLIC_GAIN * cost, 0, 1),
    at: Number(now) || b.at,
  };
}
