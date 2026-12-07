// 纯逻辑：连击彩蛋与“来回切换”彩蛋的状态机。
// 不依赖 React / DOM，可独立单测；client.js 引用这里的规则。

/** 连击判定的时间窗：上一次点赞到这一次不足此值算连击，否则算取消。
 *  实测用户的快速连点约 330–430ms 一次；600ms 对中途稍慢的点击过于苛刻，
 *  放宽到 1.5s，让连点 10 次不必一直保持极快节奏。 */
export const COMBO_WINDOW_MS = 1500;
/** 连击多少次后触发超级赞 */
export const SUPER_AT = 10;
/** 连击过程中大拇指的尺寸范围（px）：第 1 次到第 SUPER_AT 次 */
export const COMBO_SIZE_MIN = 30;
export const COMBO_SIZE_MAX = 180;
/** 来回切换多少次后触发“生气”锁定 */
export const FLIP_LIMIT = 6;
/** 生气锁定时长 */
export const ANGRY_LOCK_MS = 3000;
/** 连击停止后，大拇指先停留多久再淡出。
 *  必须大于 COMBO_WINDOW_MS，否则连击中途（间隔在窗口内）大拇指就会消失。 */
export const COMBO_LINGER_MS = 1700;
/** 淡出动画时长 */
export const COMBO_FADE_MS = 400;

/**
 * 计算下一次点击点赞后的连击状态。
 * @param {{rating: string|null, combo: number, lastUpAt: number, superShown: boolean}} s 当前状态
 * @param {number} now 本次点击的时间戳
 * @returns {{action: "rate"|"combo"|"super"|"cancel", combo: number, lastUpAt: number, size: number, superFx: boolean}}
 *   - rate:   当前不是点赞 → 给出普通赞（连击从 1 开始）
 *   - combo:  已点赞且在时间窗内 → 连击 +1，尺寸变大
 *   - super:  连击达到 SUPER_AT → 进入超级赞。superFx 仅在“首次”进入时为 true，
 *             之后继续点仍保持超级赞并继续变大/弹跳，但不再重复光环特效
 *   - cancel: 已点赞但超出时间窗 → 取消
 */
export function nextUpClick(s, now) {
  const isUp = s.rating === "up" || s.rating === "strong-up" || s.rating === "super-up";
  if (!isUp) {
    // 当前不是点赞（无评价 / 点踩）→ 给出普通赞，重新开始计连击
    return { action: "rate", combo: 1, lastUpAt: now, size: comboSize(1), superFx: false };
  }
  const within = s.lastUpAt > 0 && now - s.lastUpAt <= COMBO_WINDOW_MS;
  if (!within) {
    // 超出时间窗 → 取消（与普通“再点取消”一致）
    return { action: "cancel", combo: 0, lastUpAt: 0, size: COMBO_SIZE_MIN, superFx: false };
  }
  const combo = (s.combo ?? 1) + 1;
  if (combo >= SUPER_AT) {
    const alreadySuper = s.rating === "super-up" || s.superShown;
    return { action: "super", combo, lastUpAt: now, size: COMBO_SIZE_MAX, superFx: !alreadySuper };
  }
  return { action: "combo", combo, lastUpAt: now, size: comboSize(combo), superFx: false };
}

/** 第 n 次连击时大拇指的尺寸：第 1 次为最小值，第 SUPER_AT 次达到最大值，之后不再变大 */
export function comboSize(n) {
  const steps = SUPER_AT - 1; // 从第 1 次到第 SUPER_AT 次共有多少步增长
  const t = Math.min(Math.max(n - 1, 0), steps) / steps;
  return Math.round(COMBO_SIZE_MIN + (COMBO_SIZE_MAX - COMBO_SIZE_MIN) * t);
}

/**
 * 计算一次“切换方向”（从赞变踩或从踩变赞）后的翻页状态。
 * @param {{flips: number, lockedUntil: number}} s
 * @param {number} now
 * @returns {{flips: number, lockedUntil: number, angry: boolean}}
 *   angry 为 true 表示本次切换触发了生气锁定
 */
export function nextFlip(s, now) {
  // 锁定期间不应调用本函数（调用方负责拦截）
  const flips = (s.flips ?? 0) + 1;
  if (flips >= FLIP_LIMIT) {
    // 触发生气：清零计数，锁定一段时间
    return { flips: 0, lockedUntil: now + ANGRY_LOCK_MS, angry: true };
  }
  return { flips, lockedUntil: s.lockedUntil ?? 0, angry: false };
}

/** 是否处于锁定状态 */
export function isLocked(s, now) {
  return (s.lockedUntil ?? 0) > now;
}
