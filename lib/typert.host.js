// lib/typert.host.js — Host 侧 Typert 工件（由 dsh-typert-loader 自动导入并注册）
//
// 手写以对应 index.js 里被 Remote("…") 标记的六个方法：
//   mark / unmark / list          —— 「收到」
//   rate / unrate / listRatings   —— 评价（强赞 / 赞 / 踩 / 强踩）
// 形态照 @szx-a/dsh-layered-memory-architecture/lib/typert.host.js（该插件在本机已验证可用）。
// loader 的校验要求：package 命名导出包、face 为 "host"、每个 invocation 的参数与结果
// 都带 strict codec 与 schema 工厂，且 model.services[].members / types 完整。

// codec 必须是 zod：Gateway 以 codec.create().parse(value) 校验入参，并在
// NamedInput 里链式调用 .optional() / .nonoptional() / .strictObject()——这些是 zod 的方法，
// schemastery 的 schema 是函数、没有 .parse，不能替代。
import { z } from "zod";

const PKG = "dsh-received-ack";
const NS = "receivedAck";

const _sessionId$schema = () => z.string().min(1);
const _messageId$schema = () => z.string().min(1);
const _markResult = () =>
  z.union([
    z.object({ ok: z.literal(true), value: z.object({ acked: z.boolean(), excerpt: z.string().optional() }) }),
    z.object({ ok: z.literal(false), error: z.object({ code: z.string() }) }),
  ]);
const _unmarkResult = () =>
  z.union([
    z.object({ ok: z.literal(true), value: z.object({ acked: z.boolean() }) }),
    z.object({ ok: z.literal(false), error: z.object({ code: z.string() }) }),
  ]);
const _listResult = () =>
  z.object({
    items: z.array(
      z.object({
        messageId: z.string(),
        acked: z.boolean(),
        delivered: z.boolean(),
        ts: z.number(),
        excerpt: z.string().optional(),
      }),
    ),
  });

// ---- 评价（强赞 / 赞 / 踩 / 强踩）----
const _rating$schema = () => z.enum(["super-up", "strong-up", "up", "down", "strong-down"]);
const _rateResult = () =>
  z.union([
    z.object({ ok: z.literal(true), value: z.object({ rating: _rating$schema() }) }),
    z.object({ ok: z.literal(false), error: z.object({ code: z.string() }) }),
  ]);
const _unrateResult = () =>
  z.union([
    z.object({ ok: z.literal(true), value: z.object({ rating: z.null() }) }),
    z.object({ ok: z.literal(false), error: z.object({ code: z.string() }) }),
  ]);
const _listRatingsResult = () =>
  z.object({
    items: z.array(
      z.object({
        messageId: z.string(),
        rating: _rating$schema().nullable(),
        delivered: z.boolean(),
        ts: z.number(),
        excerpt: z.string().optional(),
      }),
    ),
  });

const param = (method, name, factory, description) => ({
  name,
  wire: name,
  source: "json",
  codec: { mode: "strict", typeSymbol: `${PKG}#${NS}/${method}:${name}`, create: factory },
  description,
});
const result = (method, factory) => ({
  mode: "strict",
  typeSymbol: `${PKG}#${NS}/${method}:result`,
  create: factory,
});
const invocation = (method, summary, parameters, resultFactory) => ({
  id: `${PKG}#${NS}/${method}`,
  service: NS,
  namespace: NS,
  method,
  invocation: { kind: "direct" },
  summary,
  parameters,
  result: result(method, resultFactory),
});

export const TYPERT = {
  package: PKG,
  face: "host",
  schemas: [],
  invocations: [
    invocation(
      "mark",
      "Record that the user confirmed receiving one assistant message.",
      [
        param("mark", "sessionId", _sessionId$schema, "Session that owns the message."),
        param("mark", "messageId", _messageId$schema, "Finalized assistant message the user confirmed."),
      ],
      _markResult,
    ),
    invocation(
      "unmark",
      "Withdraw a previous received confirmation.",
      [
        param("unmark", "sessionId", _sessionId$schema, "Session that owns the message."),
        param("unmark", "messageId", _messageId$schema, "Message whose confirmation is withdrawn."),
      ],
      _unmarkResult,
    ),
    invocation(
      "list",
      "Read the current received-confirmation state of one session.",
      [param("list", "sessionId", _sessionId$schema, "Session to inspect.")],
      _listResult,
    ),
    // ---- 评价 ----
    invocation(
      "rate",
      "Record one of four mutually exclusive ratings for an assistant message.",
      [
        param("rate", "sessionId", _sessionId$schema, "Session that owns the message."),
        param("rate", "messageId", _messageId$schema, "Finalized assistant message being rated."),
        param("rate", "rating", _rating$schema, "One of super-up | strong-up | up | down | strong-down."),
      ],
      _rateResult,
    ),
    invocation(
      "unrate",
      "Withdraw the rating of an assistant message.",
      [
        param("unrate", "sessionId", _sessionId$schema, "Session that owns the message."),
        param("unrate", "messageId", _messageId$schema, "Message whose rating is withdrawn."),
      ],
      _unrateResult,
    ),
    invocation(
      "listRatings",
      "Read the current rating state of one session.",
      [param("listRatings", "sessionId", _sessionId$schema, "Session to inspect.")],
      _listRatingsResult,
    ),
  ],
  // loader 要求 TYPERT.model 存在，且 services/events/objects 均为数组
  model: {
    services: [
      {
        tags: [],
        key: NS,
        exportName: "ReceivedAckService",
        members: [
          {
            kind: "method",
            name: "mark",
            signature: "mark(sessionId: string, messageId: string): Promise<MarkResult>",
            summary: "Record that the user confirmed receiving one assistant message.",
          },
          {
            kind: "method",
            name: "unmark",
            signature: "unmark(sessionId: string, messageId: string): Promise<UnmarkResult>",
            summary: "Withdraw a previous received confirmation.",
          },
          {
            kind: "method",
            name: "list",
            signature: "list(sessionId: string): Promise<ListResult>",
            summary: "Read the current received-confirmation state of one session.",
          },
          {
            kind: "method",
            name: "rate",
            signature: "rate(sessionId: string, messageId: string, rating: Rating): Promise<RateResult>",
            summary: "Record one of four mutually exclusive ratings for an assistant message.",
          },
          {
            kind: "method",
            name: "unrate",
            signature: "unrate(sessionId: string, messageId: string): Promise<UnrateResult>",
            summary: "Withdraw the rating of an assistant message.",
          },
          {
            kind: "method",
            name: "listRatings",
            signature: "listRatings(sessionId: string): Promise<ListRatingsResult>",
            summary: "Read the current rating state of one session.",
          },
        ],
        types: [
          { name: "MarkResult", declaration: "export type MarkResult = { ok: true; value: { acked: boolean; excerpt?: string } } | { ok: false; error: { code: string } };" },
          { name: "UnmarkResult", declaration: "export type UnmarkResult = { ok: true; value: { acked: boolean } } | { ok: false; error: { code: string } };" },
          { name: "ListResult", declaration: "export type ListResult = { items: { messageId: string; acked: boolean; delivered: boolean; ts: number; excerpt?: string }[] };" },
          { name: "Rating", declaration: "export type Rating = 'super-up' | 'strong-up' | 'up' | 'down' | 'strong-down';" },
          { name: "RateResult", declaration: "export type RateResult = { ok: true; value: { rating: Rating } } | { ok: false; error: { code: string } };" },
          { name: "UnrateResult", declaration: "export type UnrateResult = { ok: true; value: { rating: null } } | { ok: false; error: { code: string } };" },
          { name: "ListRatingsResult", declaration: "export type ListRatingsResult = { items: { messageId: string; rating: Rating | null; delivered: boolean; ts: number; excerpt?: string }[] };" },
        ],
      },
    ],
    events: [],
    objects: [],
  },
  events: [],
  objects: [],
};
