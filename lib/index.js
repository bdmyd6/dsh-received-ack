// lib/index.js — dsh-received-ack 插件主体（Host 侧）
//
// 职责：
//   H1 Remote 服务 `receivedAck`：mark / unmark / list，供浏览器按钮调用
//   H2 存储：~/.dsh/data/dsh-received-ack/acknowledgements.jsonl（见 store.js）
//   H3 注入：agent/pre-step waterfall，把「尚未送达模型」的确认压成一条通知
//      追加进 decision.messages。不唤醒 agent；通知随模型下一次工作送达一次。
//
// 契约依据（DSH 0.2.2-rc.5，源码核实）：
//   - Remote 服务形态照 GoalService / MemoryBodyService：extends TypertRemoteService，
//     super(ctx, "<namespace>")，方法用 @Remote("<name>") 标注
//   - 浏览器侧由本包 client.js 自行 ctx.remote.$mount(TYPERT_REMOTE)（官方 api-remotes
//     只挂载官方包；第三方包必须自己 mount）
//   - agent/pre-step 是 waterfall：先 await next()，再返回 { ...decision, messages }。
//     只有 kind==="enter" 且 messages 非空的步骤才会发模型请求
//   - 目标必须是 append-origin 的 assistant/message（与官方 message-feedback 一致）
//   - 不要给 Config 加 .volatile()（schemastery 会把值变成 {get()} 引用对象）

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import z from "zod";
import s from "@deepseek-ai/schemastery";
import { dshHomePath } from "@deepseek-ai/dsh-home-paths";
import { withFileLock } from "@deepseek-ai/dsh-atomic-write";
import { Remote, TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol";
// The root exports both helpers in rc.5 and Alpha; Alpha removed the /surface subpath.
import { isAppendSurfaceEvent, deriveEventMessage } from "@deepseek-ai/dsh-session";
import { createUserMessage } from "@deepseek-ai/dsh-llm/message";
import { AckStore, excerptOf, buildNotice, buildRatingNotice, isRating } from "./store.js";

export const name = "dsh-received-ack";
export const namespace = "receivedAck";
export const PACKAGE = "dsh-received-ack";

// 同步 schema：Host 端在 execute 前用它校验入参（与 typert 工件共用一个定义）
export const markInput = z.object({ sessionId: z.string().min(1), messageId: z.string().min(1) });
export const unmarkInput = markInput;
export const listInput = z.object({ sessionId: z.string().min(1) });
const ackState = z.object({
  messageId: z.string(),
  acked: z.boolean(),
  delivered: z.boolean(),
  ts: z.number(),
  excerpt: z.string().optional(),
});
export const markResult = z.union([
  z.object({ ok: z.literal(true), value: z.object({ acked: z.boolean(), excerpt: z.string().optional() }) }),
  z.object({ ok: z.literal(false), error: z.object({ code: z.string() }) }),
]);
export const unmarkResult = z.union([
  z.object({ ok: z.literal(true), value: z.object({ acked: z.boolean() }) }),
  z.object({ ok: z.literal(false), error: z.object({ code: z.string() }) }),
]);
export const listResult = z.object({ items: z.array(ackState) });

// ---- 评价（超级赞 / 强赞 / 赞 / 踩 / 强踩）----
// 五种互斥评价：super-up（超级赞）/ strong-up（强赞）/ up（赞）/ down（踩）/ strong-down（强踩）。
// 必须与 store.js 的 RATINGS、typert.host.js 的 _rating$schema 保持一致——
// 此前这里漏了 super-up，导致超级赞被 Host 以 bad-request 拒绝。
const ratingEnum = z.enum(["super-up", "strong-up", "up", "down", "strong-down"]);
const ratingState = z.object({
  messageId: z.string(),
  rating: ratingEnum.nullable(),
  delivered: z.boolean(),
  ts: z.number(),
  excerpt: z.string().optional(),
});
export const rateResult = z.union([
  z.object({ ok: z.literal(true), value: z.object({ rating: ratingEnum }) }),
  z.object({ ok: z.literal(false), error: z.object({ code: z.string() }) }),
]);
export const unrateResult = z.union([
  z.object({ ok: z.literal(true), value: z.object({ rating: z.null() }) }),
  z.object({ ok: z.literal(false), error: z.object({ code: z.string() }) }),
]);
export const listRatingsResult = z.object({ items: z.array(ratingState) });

export const inject = ["sessions", "agents"];

export const Config = s.object({
  // 关闭后只记录、不通知模型（按钮与存储照常）
  notifyEnabled: s.boolean().default(true),
  // 每条摘要的字符上限
  excerptChars: s.number().step(1).min(10).max(200).default(60),
  // 一条通知最多聚合几条确认
  maxItems: s.number().step(1).min(1).max(50).default(20),
  // 一条通知的总字符上限
  maxTotalChars: s.number().step(1).min(200).max(6000).default(2000),
});

const NS = "dsh-received-ack";

// 运行时不支持 `@Remote("x")` 装饰器语法（DSH 构建会把它编译成 __esDecorate 形式）。
// 这里按 TC39 方法装饰器契约手动应用：Remote(name)(value, context) 返回 undefined，
// 只通过 context.addInitializer 登记一个「实例构造后」运行的标记函数（见 test/verify-decorator.cjs）。
const instanceInitializers = [];
function remoteDecorate(ctor, names) {
  for (const name of names) {
    const descriptor = Object.getOwnPropertyDescriptor(ctor.prototype, name);
    if (!descriptor) throw new TypeError(`received-ack: method ${name} missing`);
    Remote(name)(descriptor.value, {
      kind: "method",
      name,
      static: false,
      private: false,
      access: { has: (obj) => name in obj, get: (obj) => obj[name] },
      addInitializer: (fn) => instanceInitializers.push([ctor, fn]),
    });
  }
}
function runInstanceInitializers(instance) {
  for (const [ctor, fn] of instanceInitializers) {
    if (instance instanceof ctor) fn.call(instance);
  }
}

export class ReceivedAckService extends TypertRemoteService {
  // 服务类以 static inject 声明依赖（模块级 inject 对 class 形式不生效）
  static inject = ["sessions", "agents"];
  static Config = Config;

  constructor(ctx, config) {
    super(ctx, namespace);
    this.config = config;
    const dataDir = dshHomePath("data", PACKAGE);
    // 必须在构造 store 之前建目录：withFileLock 第一步就打开 <file>.lock
    try {
      mkdirSync(dataDir, { recursive: true });
    } catch (error) {
      ctx.logger.warn(`received-ack: data dir unavailable (${dataDir})`, error);
    }
    this.store = new AckStore({ file: join(dataDir, "acknowledgements.jsonl"), withLock: withFileLock, logger: ctx.logger });
    ctx.logger.info(`received-ack: activated, data file: ${join(dataDir, "acknowledgements.jsonl")}`);

    // 把 mark / unmark / list 标记为 Remote 方法（等价于 @Remote("…") 装饰器）
    runInstanceInitializers(this);

    // ---- H3 通知注入：在服务主上下文注册 pre-step ----
    // 必须注册在主上下文而非 agent.ctx：pre-step waterfall 不传播到 agent 子上下文，
    // 且 agent/created 每个 agent 只触发一次——本插件激活之前就已存在的会话（例如正在
    // 进行的对话）不会再触发该事件，按 agent 注册会漏掉它们。
    ctx.on("agent/pre-step", (payload, next) => this.onPreStep(payload, next));
  }

  /** 只对根 agent 注入：确认针对的是主对话里的回复，子 agent 回合不重复注入 */
  isRootAgent(agent) {
    try {
      const roots = this.ctx.agents?.roots?.();
      return Array.isArray(roots) ? roots.includes(agent) : true;
    } catch {
      return true;
    }
  }

  async onPreStep(payload, next) {
    const decision = await next();
    try {
      const agent = payload?.agent;
      if (!agent) return decision;
      if (!this.config.notifyEnabled) return decision;
      if (!decision || decision.kind === "reject") return decision;
      if (!Array.isArray(decision.messages) || decision.messages.length === 0) return decision;
      if (!this.isRootAgent(agent)) return decision;
      const sessionId = agent.session?.id;
      if (!sessionId) return decision;

      // 评价通知放在「收到」通知之前：强赞/强踩是分量最重的信号，让模型最先看到
      const extra = [];

      const pendingRatings = await this.store.pendingRatings(sessionId);
      if (pendingRatings.length > 0) {
        const ratingNotice = buildRatingNotice(pendingRatings, {
          maxPerItem: this.config.excerptChars,
          maxItems: this.config.maxItems,
          maxTotal: this.config.maxTotalChars,
        });
        if (ratingNotice) {
          extra.push(createUserMessage({
            content: [{ type: "text", text: ratingNotice.text }],
            source: { kind: NS, form: "notice", summary: ratingNotice.strong ? "用户强烈评价通知" : "用户评价通知" },
          }));
          // 先落盘再注入：宁可少送一次，也不让同一条评价被反复送达
          await this.store.markRatingsDelivered(sessionId, ratingNotice.included.map((it) => it.messageId));
          this.ctx.logger.info(`received-ack: notified ${ratingNotice.included.length} rating(s) in session ${sessionId}`);
        }
      }

      const pending = await this.store.pending(sessionId);
      if (pending.length > 0) {
        const notice = buildNotice(pending, {
          maxPerItem: this.config.excerptChars,
          maxItems: this.config.maxItems,
          maxTotal: this.config.maxTotalChars,
        });
        if (notice) {
          extra.push(createUserMessage({
            content: [{ type: "text", text: notice.text }],
            source: { kind: NS, form: "notice", summary: "用户确认收到通知" },
          }));
          await this.store.markDelivered(sessionId, notice.included.map((it) => it.messageId));
          this.ctx.logger.info(`received-ack: notified ${notice.included.length} acknowledgement(s) in session ${sessionId}`);
        }
      }

      if (extra.length === 0) return decision;
      return { ...decision, messages: [...decision.messages, ...extra] };
    } catch (error) {
      this.ctx.logger.warn("received-ack: pre-step notice skipped (ignored)", error);
      return decision;
    }
  }

  /** 在会话日志里找到某条 append-origin 的 assistant 消息并取其纯文本 */
  findAssistantText(session, messageId) {
    const events = session.snapshotEvents();
    for (const event of events) {
      if (event.type !== "assistant/message" || !isAppendSurfaceEvent(event)) continue;
      const message = deriveEventMessage(event);
      if (message?.id !== messageId) continue;
      return message.content
        .filter((block) => block?.type === "text" && typeof block.text === "string")
        .map((block) => block.text)
        .join("\n");
    }
    return undefined;
  }

  resolveSession(sessionId) {
    return this.ctx.sessions?.get?.(sessionId);
  }

  // Remote 方法按「命名参数」接收（与 typert.host.js 的 parameters 一一对应），
  // 不是单个 request 对象：Gateway 按参数名 wire 逐个传递。此前写成 mark(request)
  // 导致 request 为 undefined、校验失败（点击时提示「标记失败」）。
  async mark(sessionId, messageId) {
    const input = markInput.safeParse({ sessionId, messageId });
    if (!input.success) return { ok: false, error: { code: "bad-request" } };
    const session = this.resolveSession(input.data.sessionId);
    if (!session) return { ok: false, error: { code: "session-not-found" } };
    const text = this.findAssistantText(session, input.data.messageId);
    if (text === undefined) return { ok: false, error: { code: "target-not-found" } };
    const excerpt = excerptOf(text, this.config.excerptChars);
    await this.store.ack({ sessionId: input.data.sessionId, messageId: input.data.messageId, excerpt });
    return { ok: true, value: { acked: true, ...(excerpt ? { excerpt } : {}) } };
  }

  async unmark(sessionId, messageId) {
    const input = unmarkInput.safeParse({ sessionId, messageId });
    if (!input.success) return { ok: false, error: { code: "bad-request" } };
    if (!this.resolveSession(input.data.sessionId)) return { ok: false, error: { code: "session-not-found" } };
    await this.store.unack({ sessionId: input.data.sessionId, messageId: input.data.messageId });
    return { ok: true, value: { acked: false } };
  }

  async list(sessionId) {
    const input = listInput.safeParse({ sessionId });
    if (!input.success) return { ok: false, error: { code: "bad-request" } };
    const state = await this.store.stateOf(input.data.sessionId);
    return {
      items: [...state].map(([messageId, s]) => ({
        messageId,
        acked: s.acked,
        delivered: s.delivered,
        ts: s.ts,
        ...(s.excerpt ? { excerpt: s.excerpt } : {}),
      })),
    };
  }

  // ---------------- 评价（强赞 / 赞 / 踩 / 强踩）----------------

  /** 给出一种评价（五种之一）。会自动取代该回复此前的评价（五种互斥）。 */
  async rate(sessionId, messageId, rating) {
    if (!isRating(rating)) return { ok: false, error: { code: "bad-request" } };
    const input = markInput.safeParse({ sessionId, messageId });
    if (!input.success) return { ok: false, error: { code: "bad-request" } };
    const session = this.resolveSession(input.data.sessionId);
    if (!session) return { ok: false, error: { code: "session-not-found" } };
    const text = this.findAssistantText(session, input.data.messageId);
    if (text === undefined) return { ok: false, error: { code: "target-not-found" } };
    const excerpt = excerptOf(text, this.config.excerptChars);
    await this.store.rate({ sessionId: input.data.sessionId, messageId: input.data.messageId, rating, excerpt });
    return { ok: true, value: { rating } };
  }

  /** 取消评价（再点一次同一个图标）。 */
  async unrate(sessionId, messageId) {
    const input = markInput.safeParse({ sessionId, messageId });
    if (!input.success) return { ok: false, error: { code: "bad-request" } };
    if (!this.resolveSession(input.data.sessionId)) return { ok: false, error: { code: "session-not-found" } };
    await this.store.unrate({ sessionId: input.data.sessionId, messageId: input.data.messageId });
    return { ok: true, value: { rating: null } };
  }

  /** 读取某会话全部评价状态。 */
  async listRatings(sessionId) {
    const input = listInput.safeParse({ sessionId });
    if (!input.success) return { ok: false, error: { code: "bad-request" } };
    const state = await this.store.ratingStateOf(input.data.sessionId);
    return {
      items: [...state].map(([messageId, s]) => ({
        messageId,
        rating: s.rating,
        delivered: s.delivered,
        ts: s.ts,
        ...(s.excerpt ? { excerpt: s.excerpt } : {}),
      })),
    };
  }
}

remoteDecorate(ReceivedAckService, ["mark", "unmark", "list", "rate", "unrate", "listRatings"]);

export default ReceivedAckService;

// Loader 以 config 行激活插件时，apply 收到的第二个参数就是该行的 config
export function apply(ctx, config) {
  ctx.plugin(ReceivedAckService, config);
}
