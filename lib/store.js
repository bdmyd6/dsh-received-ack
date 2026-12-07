// lib/store.js — 「收到」存储层：JSONL 追加写 + 当前状态推导 + 通知文本生成
//
// 纯 Node 模块（只依赖 fs/path），可脱离 cordis 独立单测。
// 文件锁由调用方注入（index.js 传 withFileLock；单测传直通函数）。
//
// 为什么不用会话日志：外部插件新增 session 事件类型后，DSH 重启读取会话时会
// 因不认识该类型而拒绝打开会话（见 dsh-session README「Equal-version unknown events
// require ignorable」）。插件自有数据应放在独立存储里。
//
// JSONL 行格式（append-only，永不改写已写入的行）：
//   { ts, kind:"ack",      sessionId, messageId, excerpt? }  用户确认收到某条回复
//   { ts, kind:"unack",    sessionId, messageId }            用户撤销确认
//   { ts, kind:"delivered",sessionId, messageIds:[...] }     这些确认已送达模型一次
//   { ts, kind:"rate",     sessionId, messageId, rating, excerpt? }  用户给出评价
//   { ts, kind:"unrate",   sessionId, messageId }            用户取消评价
//   { ts, kind:"rating-delivered", sessionId, messageIds:[...] }      这些评价已送达模型一次
//
// 「收到」状态推导规则：对每个 messageId 取最新一条 ack/unack；最新为 ack 且尚未
// delivered，才是「待送达」。delivered 之后再点一次会重新变为待送达——用户重新确认
// 是一个新的信号，应当再次告知模型。
//
// 评价状态（五种互斥）：super-up（超级赞）/ strong-up（强赞）/ up（赞）/ down（踩）/ strong-down（强踩）。
// 超级赞是连击彩蛋达到第十次时触发的最高级别。同一条回复同时只能处于其中一种；
// 对每个 messageId 取最新一条 rate/unrate。

/** 五种评价状态，按强度排列；互斥，一条回复至多处于其一 */
export const RATINGS = ["super-up", "strong-up", "up", "down", "strong-down"];
export const isRating = (v) => RATINGS.includes(v);
/** 是否为“强”评价（强赞/强踩） */
export const isStrong = (rating) => rating === "strong-up" || rating === "strong-down";
/** 是否为最高级别（超级赞） */
export const isSuper = (rating) => rating === "super-up";
/** 是否为正面评价（赞/强赞/超级赞） */
export const isPositive = (rating) => rating === "up" || rating === "strong-up" || rating === "super-up";

import { existsSync, mkdirSync, appendFileSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

const FILE_HEADER =
  "# dsh-received-ack acknowledgements.jsonl — append-only JSONL. " +
  "kinds: ack{sessionId,messageId,excerpt?} | unack{sessionId,messageId} | " +
  "delivered{sessionId,messageIds[]} | rate{sessionId,messageId,rating,excerpt?} | " +
  "unrate{sessionId,messageId} | rating-delivered{sessionId,messageIds[]}. " +
  "Ratings (mutually exclusive): strong-up | up | down | strong-down. " +
  "Do not edit written lines; delete the file to reset.";

/** 简单互斥队列：保证同一 store 的写操作串行执行 */
function createMutex() {
  let tail = Promise.resolve();
  return (fn) => {
    const next = tail.then(fn, fn);
    tail = next.then(() => {}, () => {});
    return next;
  };
}

const isNonEmptyString = (v) => typeof v === "string" && v.length > 0;

export class AckStore {
  /**
   * @param {{ file: string, withLock?: (file: string, fn: () => Promise<void>) => Promise<void>,
   *           logger?: { warn(msg, err?): void } }} opts
   */
  constructor({ file, withLock, logger }) {
    this.file = file;
    this.withLock = withLock ?? ((_file, fn) => fn());
    this.logger = logger ?? { warn() {} };
    /** @type {any[] | null} */
    this.lines = null;
    this.mutex = createMutex();
  }

  async ensureLoaded() {
    if (this.lines !== null) return;
    if (!existsSync(this.file)) {
      this.lines = [];
      return;
    }
    const raw = readFileSync(this.file, "utf8");
    const lines = [];
    for (const line of raw.split("\n")) {
      const t = line.trim();
      if (!t || t.startsWith("#")) continue;
      try {
        lines.push(JSON.parse(t));
      } catch (error) {
        this.logger.warn(`received-ack: skipping corrupt JSONL line: ${error}`);
      }
    }
    this.lines = lines;
  }

  /** 追加一条记录（互斥 + 可选文件锁）。返回是否真正写入。 */
  async append(record) {
    return this.mutex(async () => {
      await this.ensureLoaded();
      const line = JSON.stringify({ ts: Date.now(), ...record });
      await this.withLock(this.file, async () => {
        if (!existsSync(this.file)) {
          mkdirSync(dirname(this.file), { recursive: true });
          appendFileSync(this.file, FILE_HEADER + "\n", "utf8");
        }
        appendFileSync(this.file, line + "\n", "utf8");
      });
      this.lines.push(JSON.parse(line));
      return true;
    });
  }

  /** 用户确认收到某条回复。excerpt 是该回复开头的摘要（由调用方从会话日志取出）。 */
  async ack({ sessionId, messageId, excerpt }) {
    if (!isNonEmptyString(sessionId) || !isNonEmptyString(messageId)) return false;
    return this.append({
      kind: "ack",
      sessionId,
      messageId,
      ...(isNonEmptyString(excerpt) ? { excerpt: excerpt.slice(0, 400) } : {}),
    });
  }

  /** 用户撤销确认。 */
  async unack({ sessionId, messageId }) {
    if (!isNonEmptyString(sessionId) || !isNonEmptyString(messageId)) return false;
    return this.append({ kind: "unack", sessionId, messageId });
  }

  /**
   * 当前每条消息的确认状态。
   * @returns {Map<string, { acked: boolean, delivered: boolean, ts: number, excerpt?: string }>}
   *   只包含有过记录的 messageId；acked=false 表示最新一次操作是撤销。
   */
  async stateOf(sessionId) {
    await this.ensureLoaded();
    const state = new Map();
    for (const line of this.lines) {
      if (line.sessionId !== sessionId) continue;
      if (line.kind === "ack") {
        const prev = state.get(line.messageId);
        state.set(line.messageId, {
          acked: true,
          // 每一次新的确认都是新信号：即使上一条已送达，也重新变为待送达
          delivered: false,
          ts: line.ts,
          ...(line.excerpt ? { excerpt: line.excerpt } : { ...(prev?.excerpt ? { excerpt: prev.excerpt } : {}) }),
        });
      } else if (line.kind === "unack") {
        const prev = state.get(line.messageId);
        state.set(line.messageId, { acked: false, delivered: false, ts: line.ts, excerpt: prev?.excerpt });
      } else if (line.kind === "delivered") {
        for (const id of line.messageIds ?? []) {
          const prev = state.get(id);
          if (prev) state.set(id, { ...prev, delivered: true });
        }
      }
    }
    return state;
  }

  /** 已确认且尚未送达模型的消息，按确认时间正序（旧→新）。 */
  async pending(sessionId) {
    const state = await this.stateOf(sessionId);
    const out = [];
    for (const [messageId, s] of state) {
      if (s.acked && !s.delivered) out.push({ messageId, ...s });
    }
    out.sort((a, b) => a.ts - b.ts);
    return out;
  }

  /** 标记这些确认已送达模型一次。 */
  async markDelivered(sessionId, messageIds) {
    const ids = (messageIds ?? []).filter(isNonEmptyString);
    if (ids.length === 0) return false;
    return this.append({ kind: "delivered", sessionId, messageIds: ids });
  }

  // ---------------- 评价（强赞 / 赞 / 踩 / 强踩）----------------

  /** 用户给出一种评价（四种之一）。会自动取代该回复此前的评价。 */
  async rate({ sessionId, messageId, rating, excerpt }) {
    if (!isNonEmptyString(sessionId) || !isNonEmptyString(messageId) || !isRating(rating)) return false;
    return this.append({
      kind: "rate",
      sessionId,
      messageId,
      rating,
      ...(isNonEmptyString(excerpt) ? { excerpt: excerpt.slice(0, 400) } : {}),
    });
  }

  /** 用户取消评价（再点一次同一个图标）。 */
  async unrate({ sessionId, messageId }) {
    if (!isNonEmptyString(sessionId) || !isNonEmptyString(messageId)) return false;
    return this.append({ kind: "unrate", sessionId, messageId });
  }

  /**
   * 当前每条消息的评价状态。
   * @returns {Map<string, { rating: string|null, delivered: boolean, ts: number, excerpt?: string }>}
   *   rating=null 表示最新一次操作是取消。只包含有过评价记录的 messageId。
   */
  async ratingStateOf(sessionId) {
    await this.ensureLoaded();
    const state = new Map();
    for (const line of this.lines) {
      if (line.sessionId !== sessionId) continue;
      if (line.kind === "rate") {
        const prev = state.get(line.messageId);
        state.set(line.messageId, {
          rating: line.rating,
          // 每一次新的评价都是新信号：即使上一条已送达，也重新变为待送达
          delivered: false,
          ts: line.ts,
          ...(line.excerpt ? { excerpt: line.excerpt } : { ...(prev?.excerpt ? { excerpt: prev.excerpt } : {}) }),
        });
      } else if (line.kind === "unrate") {
        const prev = state.get(line.messageId);
        state.set(line.messageId, { rating: null, delivered: false, ts: line.ts, excerpt: prev?.excerpt });
      } else if (line.kind === "rating-delivered") {
        for (const id of line.messageIds ?? []) {
          const prev = state.get(id);
          if (prev) state.set(id, { ...prev, delivered: true });
        }
      }
    }
    return state;
  }

  /** 已评价且尚未送达模型的消息，按评价时间正序（旧→新）。 */
  async pendingRatings(sessionId) {
    const state = await this.ratingStateOf(sessionId);
    const out = [];
    for (const [messageId, s] of state) {
      if (s.rating && !s.delivered) out.push({ messageId, ...s });
    }
    out.sort((a, b) => a.ts - b.ts);
    return out;
  }

  /** 标记这些评价已送达模型一次。 */
  async markRatingsDelivered(sessionId, messageIds) {
    const ids = (messageIds ?? []).filter(isNonEmptyString);
    if (ids.length === 0) return false;
    return this.append({ kind: "rating-delivered", sessionId, messageIds: ids });
  }
}

/** 取回复开头的纯文本摘要：折叠空白，超长截断并加省略号。 */
export function excerptOf(text, max = 60) {
  if (typeof text !== "string") return "";
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length === 0) return "";
  return flat.length <= max ? flat : flat.slice(0, Math.max(1, max - 1)) + "…";
}

/**
 * 把待送达的确认压成一条给模型的通知（纯函数，便于单测）。
 * 固定格式、只陈述事实（用户决定：不加给模型的指示语）。
 * 返回 null 表示无可送达内容。
 */
export function buildNotice(items, { maxPerItem = 60, maxItems = 20, maxTotal = 2000 } = {}) {
  if (!items || items.length === 0) return null;
  const PREFIX = "[收到] 用户已确认收到以下回复：";
  const take = items.slice(0, Math.max(1, maxItems));
  const parts = [];
  const included = [];
  for (const item of take) {
    const excerpt = excerptOf(item.excerpt, maxPerItem);
    const piece = `${parts.length + 1}.「${excerpt || "（无文字内容）"}」`;
    if (parts.length > 0 && PREFIX.length + parts.join(" ").length + piece.length + 1 > maxTotal) break;
    parts.push(piece);
    included.push(item);
  }
  if (parts.length === 0) return null;
  return { text: PREFIX + parts.join(" "), included };
}

/** 单条评价在通知里的描述：级别越高措辞越强烈，超级赞为最高级别。 */
function describeRating(rating) {
  switch (rating) {
    case "super-up":
      return "【超级赞】用户对这条回复极度满意——这是用户能给出的最高评价，表示这条回复远超预期、堪称典范；请把它视为后续回答的标杆，尽力复现这种质量";
    case "strong-up":
      return "【强烈点赞】用户对这条回复非常满意，认为是本次对话中特别出色、值得记住的回答；请在后续回答中延续这种做法";
    case "strong-down":
      return "【强烈点踩】用户对这条回复非常不满意，认为是明显的失误；请务必避免再出现同类问题";
    case "up":
      return "【点赞】用户对这条回复满意，请保持类似做法";
    case "down":
      return "【点踩】用户对这条回复不满意，下次回答请注意改进";
    default:
      return "【评价】用户对这条回复给出了评价";
  }
}

/** 评价在通知中的排序权重：数值越小越靠前。超级赞 > 强评价 > 普通评价。 */
function rankOf(rating) {
  if (isSuper(rating)) return 0;
  if (isStrong(rating)) return 1;
  return 2;
}

/**
 * 把待送达的评价压成一条给模型的通知（纯函数，便于单测）。
 * 级别越高的评价越靠前；存在强评价或超级赞时使用更强烈的标题。
 * 返回 null 表示无可送达内容。
 */
export function buildRatingNotice(items, { maxPerItem = 60, maxItems = 20, maxTotal = 3000 } = {}) {
  if (!items || items.length === 0) return null;
  const valid = items.filter((it) => isRating(it.rating));
  if (valid.length === 0) return null;
  // 先按级别权重、再按时间正序：超级赞最前，其次强评价，最后普通评价
  const ordered = [...valid]
    .sort((a, b) => rankOf(a.rating) - rankOf(b.rating) || a.ts - b.ts)
    .slice(0, Math.max(1, maxItems));

  const hasSuper = ordered.some((it) => isSuper(it.rating));
  const hasStrong = ordered.some((it) => isStrong(it.rating));
  const PREFIX = hasSuper
    ? "[评价·最高] 用户对以下回复给出了超级赞——这是最高级别的评价，请在后续回答中把它作为标杆："
    : hasStrong
      ? "[评价·重要] 用户对以下回复给出了强烈评价（请在后续回答中重点参考）："
      : "[评价] 用户对以下回复给出了评价：";
  const parts = [];
  const included = [];
  for (const item of ordered) {
    const excerpt = excerptOf(item.excerpt, maxPerItem);
    const piece = `${parts.length + 1}.「${excerpt || "（无文字内容）"}」${describeRating(item.rating)}`;
    if (parts.length > 0 && PREFIX.length + parts.join(" ").length + piece.length + 1 > maxTotal) break;
    parts.push(piece);
    included.push(item);
  }
  if (parts.length === 0) return null;
  return { text: PREFIX + parts.join(" "), included, strong: hasStrong || hasSuper, super: hasSuper };
}
