// lib/client.js — dsh-received-ack 浏览器端
//
// 加载方式（DSH Desktop boot 插件契约）：classic script，script 执行期只调用
// window.__ModuleLoader__.load({ id, factory })，id 必须等于包名；副作用都在 factory 里。
// React 来自 require('react')（浏览器模块表），不要另外打包 React。
//
// 职责：
//   - 自己 mount 本包的 Remote（官方 api-remotes 只挂官方包；第三方包必须自己 mount）
//   - 在 conversation.chat.assistant-actions 注册一个文字标签按钮：
//       未确认显示「Get」，点击确认；确认后显示「Get √」并变为主题强调色；
//       长按 500ms 取消确认（用户要求：收到容易、取消要有代价）
//   - 同一 Cell 里若官方 feedback 条目存在，本条目排在它后面（order 更大）
//
// 样式只用主题变量（--dsw-*），明暗模式自动适配；不 import 任何 Harness Client 包。

window.__ModuleLoader__.load({
  id: "dsh-received-ack",
  factory: (require) => {
    const React = require("react");
    const { createElement: h, useState, useEffect, useCallback, useRef } = React;
    // createPortal 把特效渲染到 document.body 下的独立容器。
    // 为什么必须这么做：特效原本渲染在消息行内部，而主题（dsh-claude-style）对屏幕外的
    // 内容使用 content-visibility:auto —— 浏览器会直接跳过这类内容的渲染。于是当被点赞的
    // 回复已滚出屏幕或消息很矮时，粒子/光环/大拇指一律不渲染，只有长回复的会话才能看到。
    // 渲染到 body 之后，特效不再受任何消息行的裁切、变换或可见性判定影响。
    let createPortal = null;
    try {
      const ReactDOM = require("react-dom");
      createPortal = ReactDOM.createPortal ?? ReactDOM.default?.createPortal ?? null;
    } catch { createPortal = null; }
    // 特效专用容器：全局只建一个，卸载时移除
    let fxHost = null;
    function ensureFxHost() {
      if (typeof document === "undefined") return null;
      if (fxHost && fxHost.isConnected) return fxHost;
      fxHost = document.createElement("div");
      fxHost.setAttribute("data-dsh-received-ack-fx", "1");
      fxHost.style.cssText = "position:fixed;left:0;top:0;width:0;height:0;pointer-events:none;z-index:2147483000;";
      document.body.appendChild(fxHost);
      return fxHost;
    }
    // 把一组特效节点渲染到 body 容器；没有 portal 能力时退回原位渲染（保持旧行为）
    function FxPortal({ children }) {
      const host = ensureFxHost();
      if (!createPortal || !host) return children;
      return createPortal(children, host);
    }

    const NS = "receivedAck";
    const PKG = "dsh-received-ack";
    const SLOT = "conversation.chat.assistant-actions";
    const ENTRY_ID = "received-ack";
    const LONG_PRESS_MS = 500;

    // ---- 彩蛋规则（与 lib/combo.js 保持一致；浏览器端无法 import，故内联同一份逻辑）----
    // 连击：两次点赞间隔 ≤ 1.5s 算连击，否则算取消；连击到第 10 次触发超级赞。
    // 实测快速连点约 330–430ms 一次；原先的 600ms 对中途稍慢的点击过于苛刻，
    // 导致连点经常被判定成“取消”而无法到达超级赞。
    const COMBO_WINDOW_MS = 1500;
    const SUPER_AT = 10;
    const COMBO_SIZE_MIN = 30;
    const COMBO_SIZE_MAX = 180;
    // 连击停止后，大拇指先停留 COMBO_LINGER_MS，再用 COMBO_FADE_MS 淡出。
    // 停留时间必须大于连击窗口（1.5s），否则连击中途大拇指就会消失。
    const COMBO_LINGER_MS = 1700;
    const COMBO_FADE_MS = 400;
    // 来回切换：赞踩互切达到 6 次时锁定 3 秒，并飘出生气表情
    const FLIP_LIMIT = 6;
    const ANGRY_LOCK_MS = 3000;
    const comboSize = (n) => {
      const steps = SUPER_AT - 1;
      const t = Math.min(Math.max(n - 1, 0), steps) / steps;
      return Math.round(COMBO_SIZE_MIN + (COMBO_SIZE_MAX - COMBO_SIZE_MIN) * t);
    };

    // ---- 点击交互动画 ----
    // 1) 按钮：带回弹的弹性缩放（先过冲再回稳，比单次缩放更有“活”感）
    // 2) 对勾：用描边动画“画”出来（stroke-dashoffset），比缩放弹入更顺滑
    // 3) 粒子：确认时从按钮中心向四周迸出 10 个小点，带旋转与淡出，700ms 后自动清理
    // 样式随组件渲染（卸载即移除），不写进全局样式表；动画只影响外观，不影响点击判定
    const ANIM_STYLE_ID = "dsh-received-ack-anim";
    const ANIM_CSS = `
@keyframes dsh-received-ack-spring {
  0%   { transform: scale(1); }
  30%  { transform: scale(1.22); }
  55%  { transform: scale(0.94); }
  75%  { transform: scale(1.04); }
  100% { transform: scale(1); }
}
@keyframes dsh-received-ack-unspring {
  0%   { transform: scale(1); }
  35%  { transform: scale(0.9); }
  70%  { transform: scale(1.05); }
  100% { transform: scale(1); }
}
@keyframes dsh-received-ack-draw {
  0%   { stroke-dashoffset: 20; opacity: 0; }
  40%  { opacity: 1; }
  100% { stroke-dashoffset: 0; opacity: 1; }
}
@keyframes dsh-received-ack-burst {
  0%   { transform: translate(0, 0) scale(1) rotate(0deg); opacity: 1; }
  100% { transform: translate(var(--dx), var(--dy)) scale(0.2) rotate(var(--rot)); opacity: 0; }
}
/* 评价：普通点击的弹跳 */
@keyframes dsh-received-ack-rate-pop {
  0%   { transform: scale(1); }
  35%  { transform: scale(1.28); }
  65%  { transform: scale(0.92); }
  100% { transform: scale(1); }
}
/* 评价：升级为强赞/强踩时的放大 + 回弹，观感更强烈
   （峰值控制在 1.7 倍：28px 的按钮放大到约 48px，不会超出操作栏而被裁切） */
@keyframes dsh-received-ack-rate-strong {
  0%   { transform: scale(1) rotate(0deg); }
  22%  { transform: scale(1.7) rotate(-8deg); }
  45%  { transform: scale(1.35) rotate(5deg); }
  65%  { transform: scale(1.5) rotate(-3deg); }
  82%  { transform: scale(1.4) rotate(1deg); }
  100% { transform: scale(1) rotate(0deg); }
}
/* 强赞时显示一个“大拇指”幻影，从按钮中心向上飘并淡出（尺寸约为初版的三分之一） */
@keyframes dsh-received-ack-big-ghost {
  0%   { transform: translate(-50%, -50%) scale(0.5) rotate(-8deg); opacity: 1; }
  30%  { transform: translate(-50%, -110%) scale(1) rotate(5deg); opacity: 0.9; }
  70%  { transform: translate(-50%, -190%) scale(1.1) rotate(-2deg); opacity: 0.45; }
  100% { transform: translate(-50%, -260%) scale(1.15) rotate(0deg); opacity: 0; }
}
/* 强赞时的扩散光环（24px 起始，扩到 5 倍 ≈ 120px 直径；渲染在全屏图层，不受裁切） */
@keyframes dsh-received-ack-ring {
  0%   { transform: scale(0.2); opacity: 0.85; }
  100% { transform: scale(5); opacity: 0; }
}
/* 超级赞：金色光环连续扩散三圈 + 整体闪光 */
@keyframes dsh-received-ack-super-ring {
  0%   { transform: scale(0.2); opacity: 1; }
  100% { transform: scale(9); opacity: 0; }
}
@keyframes dsh-received-ack-super-flash {
  0%   { opacity: 0; }
  15%  { opacity: 0.55; }
  100% { opacity: 0; }
}
@keyframes dsh-received-ack-super-pop {
  0%   { transform: translate(-50%, -50%) scale(0.6) rotate(-10deg); }
  25%  { transform: translate(-50%, -70%) scale(1.15) rotate(8deg); }
  50%  { transform: translate(-50%, -60%) scale(0.95) rotate(-5deg); }
  75%  { transform: translate(-50%, -65%) scale(1.05) rotate(3deg); }
  100% { transform: translate(-50%, -50%) scale(1) rotate(0deg); }
}
/* 连击时的大拇指：每点一次播放一次弹性摇晃。
   摇晃角度由 --wobble（每次点击随机生成，-10° ~ +10°）控制，
   先向随机方向摆过去，再回弹、再轻微反向，最后回正——与强赞同类但有随机性。 */
@keyframes dsh-received-ack-combo-wobble {
  0%   { transform: rotate(0deg) scale(0.92); }
  30%  { transform: rotate(var(--wobble, 6deg)) scale(1.06); }
  55%  { transform: rotate(calc(var(--wobble, 6deg) * -0.55)) scale(0.98); }
  75%  { transform: rotate(calc(var(--wobble, 6deg) * 0.25)) scale(1.02); }
  100% { transform: rotate(0deg) scale(1); }
}
/* 生气表情：从按钮位置向上飘并淡出，带轻微左右晃动 */
@keyframes dsh-received-ack-angry {
  0%   { transform: translate(-50%, -50%) scale(0.5) rotate(0deg); opacity: 0; }
  15%  { transform: translate(-50%, -70%) scale(1.15) rotate(-8deg); opacity: 1; }
  35%  { transform: translate(-48%, -110%) scale(1) rotate(6deg); opacity: 1; }
  55%  { transform: translate(-52%, -150%) scale(1) rotate(-6deg); opacity: 1; }
  80%  { transform: translate(-50%, -200%) scale(1.05) rotate(3deg); opacity: 0.6; }
  100% { transform: translate(-50%, -250%) scale(1.1) rotate(0deg); opacity: 0; }
}
/* 生气表情的“怒气”符号（💢），比表情飘得更快、更高 */
@keyframes dsh-received-ack-angry-mark {
  0%   { transform: translate(-50%, -50%) scale(0.4); opacity: 0; }
  20%  { transform: translate(-50%, -90%) scale(1.1); opacity: 1; }
  100% { transform: translate(-50%, -320%) scale(1.3); opacity: 0; }
}`;
    function EnsureAnimStyle() {
      if (typeof document === "undefined") return null;
      if (!document.getElementById(ANIM_STYLE_ID)) {
        const el = document.createElement("style");
        el.id = ANIM_STYLE_ID;
        el.textContent = ANIM_CSS;
        document.head.appendChild(el);
      }
      return null;
    }

    // 粒子迸发：以按钮中心为原点，粒子沿不同方向飞出。
    // 用 CSS 变量把每个粒子的终点传给动画；颜色取主题强调色，深浅模式自动适配。
    // scale 参数控制规模：普通点赞用 1，强赞用 2.6（粒子更多、更远、更大）。
    function buildParticles(count, scale) {
      return Array.from({ length: count }, (_, i) => {
        const angle = (360 / count) * i * 2.399963 + (i % 2 ? 12 : -8); // 黄金角分布，避免过于规整
        const dist = (16 + (i % 4) * 7) * scale;
        const rad = (angle * Math.PI) / 180;
        return {
          dx: `${Math.cos(rad) * dist}px`,
          dy: `${Math.sin(rad) * dist}px`,
          rot: `${(i % 2 ? 1 : -1) * (120 + i * 18)}deg`,
          size: Math.max(2, Math.round((3 + (i % 3)) * (scale > 1.5 ? 1.5 : 1))),
          delay: `${(i % 5) * 16}ms`,
          round: i % 3 === 0,
          // 少量粒子更亮，制造层次
          bright: i % 4 === 1,
        };
      });
    }
    const PARTICLES = buildParticles(14, 1);
    const PARTICLES_STRONG = buildParticles(40, 2.6);
    // ---- 强赞特效层 ----
    // 关键：特效不再渲染在操作栏内部（会被操作栏裁切、或叠在别的卡片上），
    // 而是渲染到一个固定定位的全屏图层里，层级高于输入框等一切界面元素。
    // 圆心取按钮在屏幕上的实际位置，所以可以放心以按钮为中心、想多大就多大。
    const FX_Z_INDEX = 2147483000; // 接近 int32 上限，高于界面所有元素
    const FX_ACCENT = "var(--dsw-alias-brand-primary)";

    // 取按钮中心在视口中的坐标
    function centerOf(el) {
      if (!el || typeof el.getBoundingClientRect !== "function") return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }

    function ParticleBurst({ accent, strong, origin }) {
      const particles = strong ? PARTICLES_STRONG : PARTICLES;
      if (!origin) return null;
      return h("span",
        {
          "aria-hidden": true,
          style: {
            position: "fixed", left: origin.x, top: origin.y,
            width: 0, height: 0, pointerEvents: "none", zIndex: FX_Z_INDEX,
          },
        },
        particles.map((p, i) =>
          h("span", {
            key: i,
            style: {
              position: "absolute",
              left: `${-p.size / 2}px`, top: `${-p.size / 2}px`,
              width: `${p.size}px`, height: `${p.size}px`,
              borderRadius: p.round ? "50%" : "2px",
              background: p.bright ? "var(--dsw-alias-brand-text, #fff)" : accent,
              boxShadow: strong ? `0 0 ${p.size}px ${accent}` : undefined,
              "--dx": p.dx, "--dy": p.dy, "--rot": p.rot,
              animation: `dsh-received-ack-burst ${strong ? 0.9 : 0.6}s cubic-bezier(0.2, 0.7, 0.3, 1) ${p.delay} forwards`,
            },
          })
        )
      );
    }

    // 扩散光环：以按钮中心为圆心向外扩散，尺寸不受操作栏限制
    function ShockRing({ accent, origin }) {
      if (!origin) return null;
      return h("span", {
        "aria-hidden": true,
        style: {
          position: "fixed", left: origin.x, top: origin.y,
          width: 24, height: 24, marginLeft: -12, marginTop: -12,
          borderRadius: "50%", pointerEvents: "none", zIndex: FX_Z_INDEX,
          border: `2px solid ${accent}`,
          animation: "dsh-received-ack-ring 0.7s cubic-bezier(0.2, 0.7, 0.3, 1) forwards",
        },
      });
    }

    // 超级赞特效：三圈金色光环依次扩散 + 一次全屏闪光 + 放大的大拇指弹跳
    const SUPER_GOLD = "#f5b301";
    function SuperBurst({ origin }) {
      if (!origin) return null;
      const rings = [0, 160, 320]; // 三圈，依次延迟
      return h("span", { style: { position: "static" } },
        // 全屏闪光：短暂的暖色覆盖，快速淡出
        h("span", {
          "aria-hidden": true,
          key: "flash",
          style: {
            position: "fixed", left: 0, top: 0, right: 0, bottom: 0,
            pointerEvents: "none", zIndex: FX_Z_INDEX - 2,
            background: "radial-gradient(circle at 50% 60%, rgba(245,179,1,0.55), rgba(245,179,1,0) 60%)",
            animation: "dsh-received-ack-super-flash 0.7s ease-out forwards",
          },
        }),
        rings.map((delay) =>
          h("span", {
            "aria-hidden": true,
            key: `ring-${delay}`,
            style: {
              position: "fixed", left: origin.x, top: origin.y,
              width: 30, height: 30, marginLeft: -15, marginTop: -15,
              borderRadius: "50%", pointerEvents: "none", zIndex: FX_Z_INDEX,
              border: `3px solid ${SUPER_GOLD}`,
              boxShadow: `0 0 12px ${SUPER_GOLD}`,
              animation: `dsh-received-ack-super-ring 0.9s cubic-bezier(0.2, 0.7, 0.3, 1) ${delay}ms forwards`,
            },
          })
        ),
        // 放大的大拇指：在按钮位置弹跳
        h("span", {
          "aria-hidden": true,
          key: "thumb",
          style: {
            position: "fixed", left: origin.x, top: origin.y,
            width: COMBO_SIZE_MAX, height: COMBO_SIZE_MAX,
            marginLeft: -COMBO_SIZE_MAX / 2, marginTop: -COMBO_SIZE_MAX / 2,
            pointerEvents: "none", zIndex: FX_Z_INDEX + 1, color: SUPER_GOLD,
            animation: "dsh-received-ack-super-pop 0.9s cubic-bezier(0.34, 1.56, 0.64, 1) forwards",
          },
        }, h(ThumbUpIcon, { filled: true, size: COMBO_SIZE_MAX })),
      );
    }

    // 生气表情：一个 😠 加一个 💢，从按钮位置向上飘出并淡出
    function AngryFace({ origin }) {
      if (!origin) return null;
      return h("span", { style: { position: "static" } },
        h("span", {
          "aria-hidden": true,
          key: "face",
          style: {
            position: "fixed", left: origin.x, top: origin.y,
            width: 56, height: 56, marginLeft: -28, marginTop: -28,
            pointerEvents: "none", zIndex: FX_Z_INDEX + 1,
            fontSize: "56px", lineHeight: "56px", textAlign: "center",
            animation: "dsh-received-ack-angry 1.4s cubic-bezier(0.2, 0.7, 0.3, 1) forwards",
          },
        }, "😠"),
        h("span", {
          "aria-hidden": true,
          key: "mark",
          style: {
            position: "fixed", left: origin.x, top: origin.y,
            width: 36, height: 36, marginLeft: -18, marginTop: -18,
            pointerEvents: "none", zIndex: FX_Z_INDEX + 2,
            fontSize: "36px", lineHeight: "36px", textAlign: "center",
            animation: "dsh-received-ack-angry-mark 1.2s cubic-bezier(0.2, 0.7, 0.3, 1) forwards",
          },
        }, "💢"),
      );
    }
    // ---- 本包 Remote 的浏览器侧描述（与 lib/typert.host.js 一一对应，位置参数）----
    // 浏览器里拿不到 zod；$mount 只要求 descriptor 结构，codec 的 create 不会被调用
    // （官方 client.js 同样是手写 descriptor）。保留最小形态以通过 $mount 校验。
    const passthrough = { parse: (v) => v };
    const param = (method, name) => ({
      name, wire: name, source: "json",
      codec: { mode: "strict", typeSymbol: `${PKG}#${NS}/${method}:${name}`, create: () => passthrough },
    });
    const descriptor = (method, parameters) => ({
      id: `${PKG}#${NS}/${method}`,
      service: NS, namespace: NS, method,
      invocation: { kind: "direct" },
      parameters,
      result: { mode: "strict", typeSymbol: `${PKG}#${NS}/${method}:result`, create: () => passthrough },
    });
    const TYPERT_REMOTE = {
      package: PKG,
      descriptors: [
        descriptor("mark", [param("mark", "sessionId"), param("mark", "messageId")]),
        descriptor("unmark", [param("unmark", "sessionId"), param("unmark", "messageId")]),
        descriptor("list", [param("list", "sessionId")]),
        // 评价（强赞 / 赞 / 踩 / 强踩）
        descriptor("rate", [param("rate", "sessionId"), param("rate", "messageId"), param("rate", "rating")]),
        descriptor("unrate", [param("unrate", "sessionId"), param("unrate", "messageId")]),
        descriptor("listRatings", [param("listRatings", "sessionId")]),
      ],
    };

    // ---- toast：一条短提示，2 秒后消失 ----
    function Toast({ text }) {
      return h("div", {
        role: "status",
        style: {
          position: "fixed", bottom: "80px", left: "50%", transform: "translateX(-50%)",
          padding: "8px 16px", borderRadius: "var(--dsw-radius-sm, 6px)",
          background: "var(--dsw-alias-label-primary)", color: "var(--dsw-alias-bg-base)",
          fontSize: "13px", zIndex: 9999, pointerEvents: "none",
        },
      }, text);
    }

    function ReceivedAckButton({ messageId, receivedAck }) {
      const [acked, setAcked] = useState(null); // null=未知 true/false
      const [busy, setBusy] = useState(false);
      const [toast, setToast] = useState(null);
      // 刚完成一次确认/取消：用于触发一次弹动动画，动画结束后清空
      const [justChanged, setJustChanged] = useState(null); // "ack" | "unack" | null
      // 对号只应在“真正确认”时重画一次：用独立计数器作 key，
      // 不把 justChanged 算进 key——否则动画结束清空 justChanged 时 key 变化，对号会被重新挂载并再画一遍
      const [ackCount, setAckCount] = useState(0);
      const animTimerRef = useRef(null);
      const timerRef = useRef(null);
      const longPressedRef = useRef(false);

      const animate = useCallback((kind) => {
        setJustChanged(kind);
        // 仅“确认”递增；取消不递增（取消时对号直接消失，无需重画）
        if (kind === "ack") setAckCount((n) => n + 1);
        if (animTimerRef.current) window.clearTimeout(animTimerRef.current);
        animTimerRef.current = window.setTimeout(() => setJustChanged(null), 450);
      }, []);
      useEffect(() => () => { if (animTimerRef.current) window.clearTimeout(animTimerRef.current); }, []);

      // 首次挂载时读取该消息的确认状态
      useEffect(() => {
        let cancelled = false;
        receivedAck.list(String(messageId)).then((state) => {
          if (!cancelled) setAcked(state);
        }, () => { if (!cancelled) setAcked(false); });
        return () => { cancelled = true; };
      }, [messageId]);

      const flash = useCallback((text) => {
        setToast(text);
        window.setTimeout(() => setToast(null), 2000);
      }, []);

      const clearPress = useCallback(() => {
        if (timerRef.current) { window.clearTimeout(timerRef.current); timerRef.current = null; }
      }, []);

      const onPointerDown = useCallback(() => {
        if (busy) return;
        longPressedRef.current = false;
        if (acked) {
          timerRef.current = window.setTimeout(() => {
            longPressedRef.current = true;
            receivedAck.unmark(String(messageId)).then(
              () => { setAcked(false); animate("unack"); }, // 取消成功同样不弹提示：按钮恢复为「Get」即为反馈
              (err) => { console.error("[dsh-received-ack] unmark failed:", err); flash(describeFailure(err)); },
            );
          }, LONG_PRESS_MS);
        }
      }, [acked, busy, messageId, receivedAck, flash]);

      const onPointerUp = useCallback(() => {
        clearPress();
        if (longPressedRef.current || busy) return;
        if (!acked) {
          setBusy(true);
          receivedAck.mark(String(messageId)).then(
            () => { setAcked(true); animate("ack"); }, // 成功时不弹提示：按钮变为「Get √」并弹动一下即为反馈
            (err) => { console.error("[dsh-received-ack] mark failed:", err); flash(describeFailure(err)); },
          ).finally(() => setBusy(false));
        }
      }, [acked, busy, clearPress, messageId, receivedAck, flash]);

      const onPointerLeave = clearPress;

      // 状态未知时也直接显示「Get」：按钮永不空白；list() 完成前不响应点击，避免误操作
      const title = acked ? "已标记为收到（长按可取消）" : "标记为收到";

      const accent = "var(--dsw-alias-brand-primary)";
      return h("span", { style: { display: "inline-flex", alignItems: "center" } },
        h(EnsureAnimStyle),
        h("button", {
          type: "button",
          "aria-pressed": acked === true,
          "aria-label": title,
          title,
          disabled: acked === null || busy,
          onPointerDown, onPointerUp, onPointerLeave,
          style: {
            position: "relative", // 作为粒子迸发的定位原点
            display: "inline-flex", alignItems: "center",
            font: "inherit", fontSize: "12px", lineHeight: "18px",
            padding: "0 8px", borderRadius: "var(--dsw-radius-sm, 6px)",
            cursor: "pointer", whiteSpace: "nowrap",
            transition: "background-color 0.18s ease, color 0.18s ease, border-color 0.18s ease",
            // 未确认：细边框的透明标签；已确认：主题强调色底 + 配套文字色
            border: acked ? `1px solid ${accent}` : "1px solid var(--dsw-alias-border-l3, var(--dsw-alias-border-l4))",
            background: acked ? accent : "transparent",
            color: acked ? "var(--dsw-alias-brand-text)" : "var(--dsw-alias-label-secondary)",
            // 刚确认：弹性回弹；刚取消：回弹；平时不动
            animation: justChanged === "ack"
              ? "dsh-received-ack-spring 0.5s cubic-bezier(0.34, 1.56, 0.64, 1)"
              : justChanged === "unack"
                ? "dsh-received-ack-unspring 0.4s ease"
                : "none",
          },
        },
          // 文字「Get」
          h("span", null, "Get"),
          // 对勾：SVG 描边动画“画”出来，比文字缩放更顺滑
          acked
            ? h("svg", {
                "aria-hidden": true,
                width: 12, height: 12, viewBox: "0 0 12 12",
                style: { marginLeft: "4px", overflow: "visible", display: "inline-block" },
                key: `check-${ackCount}`,
              },
              h("path", {
                d: "M2 6.5 L4.8 9.2 L10 3",
                fill: "none",
                stroke: "currentColor",
                strokeWidth: 1.8,
                strokeLinecap: "round",
                strokeLinejoin: "round",
                strokeDasharray: 20,
                style: { animation: "dsh-received-ack-draw 0.42s ease-out forwards" },
              })
            )
            : null,
          // 粒子迸发：仅在“刚确认”时渲染，随 justChanged 清空而卸载
          justChanged === "ack" ? h(ParticleBurst, { accent }) : null,
        ),
        toast ? h(Toast, { text: toast }) : null,
      );
    }

    // ---- 评价按钮：赞 / 踩（四种互斥状态，长按升级为强赞 / 强踩）----
    // 规则（用户要求）：
    //   未点击：空心图标；点击：填色为强调色并带弹跳动效，点赞有粒子、点踩没有
    //   再点同一个图标：取消；长按已激活的图标：升级为“强”（强赞 / 强踩）
    //   强赞 / 强踩：更大幅度的动画；强赞额外显示一个放大的大拇指幻影
    const STRONG_MAP = { up: "strong-up", down: "strong-down" };
    const NORMAL_OF = { "strong-up": "up", "strong-down": "down" };

    // 空心 / 实心大拇指（朝上），用 stroke-width 与 fill 切换；size 默认 18，幻影用 96
    function ThumbUpIcon({ filled, size = 18 }) {
      return h("svg", { width: size, height: size, viewBox: "0 0 24 24", "aria-hidden": true, style: { display: "block" } },
        h("path", {
          d: "M7 10v11H4a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1h3zm0 0l4.2-7.4A2 2 0 0 1 14.9 4l-.7 5.3H19a2 2 0 0 1 2 2.3l-1.4 8A2 2 0 0 1 17.6 21H7",
          fill: filled ? "currentColor" : "none",
          stroke: "currentColor",
          strokeWidth: 1.8,
          strokeLinejoin: "round",
          strokeLinecap: "round",
        })
      );
    }
    // 点踩 = 大拇指朝下（把朝上的图形旋转 180°）
    function ThumbDownIcon({ filled }) {
      return h("svg", { width: 18, height: 18, viewBox: "0 0 24 24", "aria-hidden": true, style: { display: "block", transform: "rotate(180deg)" } },
        h("path", {
          d: "M7 10v11H4a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1h3zm0 0l4.2-7.4A2 2 0 0 1 14.9 4l-.7 5.3H19a2 2 0 0 1 2 2.3l-1.4 8A2 2 0 0 1 17.6 21H7",
          fill: filled ? "currentColor" : "none",
          stroke: "currentColor",
          strokeWidth: 1.8,
          strokeLinejoin: "round",
          strokeLinecap: "round",
        })
      );
    }

    // 强赞时的“大拇指幻影”：尺寸适中（约初版的三分之一），从按钮中心升起并淡出。
    // 同样渲染在全屏图层，位于粒子和光环之下。
    function BigThumbGhost({ accent, origin }) {
      if (!origin) return null;
      return h("span", {
        "aria-hidden": true,
        style: {
          position: "fixed", left: origin.x, top: origin.y,
          width: 30, height: 30, marginLeft: -15, marginTop: -15,
          pointerEvents: "none", zIndex: FX_Z_INDEX - 1, color: accent,
          animation: "dsh-received-ack-big-ghost 1s cubic-bezier(0.2, 0.7, 0.3, 1) forwards",
        },
      }, h(ThumbUpIcon, { filled: true, size: 30 }));
    }

    function RatingButtons({ messageId, receivedAck }) {
      const [rating, setRating] = useState(null); // null=未知；"none"=无评价；否则为五种之一
      // 说明：评价按钮不使用 busy 状态——连击时点击间隔 < 600ms，用 busy 会挡住后续点击。
      // 改为立即更新本地状态、后台写入失败时回滚（见 applyRating）。
      const [toast, setToast] = useState(null);
      // 动画：{ kind: "pop"|"strong"|"combo", dir: "up"|"down", ghost: boolean, n: number, size?: number }
      const [anim, setAnim] = useState(null);
      const [burst, setBurst] = useState(null); // 点赞粒子：{ n } 触发一次重渲染
      const timerRef = useRef(null);
      const longPressedRef = useRef(false);
      const animTimerRef = useRef(null);
      const burstTimerRef = useRef(null);
      // 两个按钮的 DOM 引用：用于取按钮在屏幕上的坐标，作为特效圆心
      const btnUpRef = useRef(null);
      const btnDownRef = useRef(null);
      const refOf = (dir) => (dir === "up" ? btnUpRef : btnDownRef);
      // 触发特效时记录的圆心（屏幕坐标）
      const [origin, setOrigin] = useState(null);

      // ---- 彩蛋状态 ----
      // 连击：{ combo: number, lastUpAt: number, superShown: boolean }；用 ref 保存，避免闭包读到旧值
      const comboRef = useRef({ combo: 0, lastUpAt: 0, superShown: false });
      // 当前评价的“权威副本”，用 ref 保存。
      // 为什么不能只依赖 rating（React state）：快速连点时，React 要等事件处理函数返回后才会
      // 重新渲染，所以下一次点击拿到的处理函数闭包里仍是旧的 rating。若据此判断“是否已点赞”，
      // 第二次点击会被误判为“首次点赞”，连击计数被反复重置，永远到不了超级赞。
      // ref 在点击之间始终是最新的，因此连击判定一律读取 ratingRef。
      const ratingRef = useRef("none");
      const setRatingBoth = useCallback((next) => {
        ratingRef.current = next ?? "none";
        setRating(next ?? "none");
      }, []);
      // 连击时持续显示的大拇指：{ size, fading }；连击停止后先停留再淡出（见 COMBO_LINGER_MS）
      const [comboThumbState, setComboThumbState] = useState(null);
      const comboLingerRef = useRef(null);
      // 来回切换计数与锁定截止时间
      const flipRef = useRef({ flips: 0, lockedUntil: 0 });
      const [locked, setLocked] = useState(false);
      const lockTimerRef = useRef(null);
      // 超级赞特效：{ n } 触发一次重渲染
      const [superFx, setSuperFx] = useState(null);
      const superTimerRef = useRef(null);
      // 生气表情特效：{ n }
      const [angryFx, setAngryFx] = useState(null);
      const angryTimerRef = useRef(null);
      useEffect(() => () => {
        if (lockTimerRef.current) window.clearTimeout(lockTimerRef.current);
        if (superTimerRef.current) window.clearTimeout(superTimerRef.current);
        if (angryTimerRef.current) window.clearTimeout(angryTimerRef.current);
        if (comboLingerRef.current) window.clearTimeout(comboLingerRef.current);
      }, []);

      // 首次挂载时读取该消息的评价
      useEffect(() => {
        let cancelled = false;
        receivedAck.listRatings(String(messageId)).then((r) => {
          if (!cancelled) {
            const initial = r || "none";
            setRating(initial);
            ratingRef.current = initial; // 连击判定读取的是 ref，必须在加载时同步
            lastSavedRatingRef.current = initial; // 回滚基准 = 页面加载时已保存的评价
          }
        }, () => { if (!cancelled) setRating("none"); });
        return () => { cancelled = true; };
      }, [messageId]);
      useEffect(() => () => {
        if (animTimerRef.current) window.clearTimeout(animTimerRef.current);
        if (burstTimerRef.current) window.clearTimeout(burstTimerRef.current);
      }, []);

      const flash = useCallback((text) => {
        setToast(text);
        window.setTimeout(() => setToast(null), 2000);
      }, []);

      const clearPress = useCallback(() => {
        if (timerRef.current) { window.clearTimeout(timerRef.current); timerRef.current = null; }
      }, []);

      // 触发一次动画；强评价持续更久，并（仅强赞）显示大拇指幻影与大规模粒子。
      // 圆心取对应按钮在屏幕上的实时位置，特效渲染在全屏图层、不受操作栏裁切。
      const play = useCallback((kind, dir, ghost) => {
        const isStrong = kind === "strong";
        setOrigin(centerOf(refOf(dir).current));
        setAnim((a) => ({ kind, dir, ghost, n: (a?.n ?? 0) + 1 }));
        if (animTimerRef.current) window.clearTimeout(animTimerRef.current);
        animTimerRef.current = window.setTimeout(() => setAnim(null), isStrong ? 1100 : 450);
        if (ghost) {
          // 强赞：大规模粒子（strong=true）
          setBurst((b) => ({ n: (b?.n ?? 0) + 1, strong: true }));
          if (burstTimerRef.current) window.clearTimeout(burstTimerRef.current);
          burstTimerRef.current = window.setTimeout(() => setBurst(null), 1100);
        }
      }, []);

      // 当前评价对应的方向（"up" / "down" / null）。用于决定按钮的“已激活”外观。
      // 必须包含 super-up：此前漏了它，导致超级赞在界面上显示成“未评价”
      // （后台存的是超级赞，按钮却是灰色空心）。
      const currentNormal = rating === "super-up" || rating === "strong-up" || rating === "up" ? "up"
        : rating === "strong-down" || rating === "down" ? "down" : null;

      // 最近一次“已成功写入后台”的评价，用于失败时回滚。
      // 用 ref 而不是闭包里的 rating：延迟写入（连击结束后）时，闭包捕获的可能是
      // 尚未保存的中间状态，回滚会回到错误的值。
      const lastSavedRatingRef = useRef("none");

      // 应用一次评价：立即更新本地状态（ref + state），后台写入失败时回滚到最近一次保存成功的值。
      // 不使用 busy 状态——连击时点击间隔很短，用 busy 会挡住后续点击。
      const applyRatingRaw = useCallback(async (next) => {
        setRatingBoth(next);
        try {
          if (next === null) await receivedAck.unrate(String(messageId));
          else await receivedAck.rate(String(messageId), next);
          lastSavedRatingRef.current = next ?? "none";
        } catch (err) {
          // 完整记录失败原因：code、后台返回的 detail、原始响应，便于在控制台定位
          console.error("[dsh-received-ack] rating failed:", {
            next,
            code: err?.code,
            detail: err?.detail,
            message: err?.message,
            stack: err?.stack,
          });
          setRatingBoth(lastSavedRatingRef.current);
          flash(describeFailure(err));
          throw err;
        }
      }, [messageId, receivedAck, flash, setRatingBoth]);

      // 触发“生气”彩蛋：锁定 3 秒，期间赞 / 踩都不可点击，并飘出生气表情
      const triggerAngry = useCallback((dir) => {
        const now = Date.now();
        flipRef.current = { flips: 0, lockedUntil: now + ANGRY_LOCK_MS };
        setLocked(true);
        setOrigin(centerOf(refOf(dir).current));
        setAngryFx((a) => ({ n: (a?.n ?? 0) + 1 }));
        if (angryTimerRef.current) window.clearTimeout(angryTimerRef.current);
        angryTimerRef.current = window.setTimeout(() => setAngryFx(null), 1500);
        if (lockTimerRef.current) window.clearTimeout(lockTimerRef.current);
        lockTimerRef.current = window.setTimeout(() => setLocked(false), ANGRY_LOCK_MS);
      }, []);

      const onPointerDown = useCallback((dir) => {
        if (locked) return;
        longPressedRef.current = false;
        // 长按升级为“强”：
        //   - 无评价 → 直接给强赞 / 强踩
        //   - 当前是该方向的普通评价 → 升级（赞→强赞，踩→强踩）
        //   - 已是该方向的强评价或超级赞 → 不可再长按
        //   - 是另一方向的评价 → 不长按（先点一下切换，再长按升级）
        const cur = ratingRef.current; // 读取 ref，避免闭包里的旧值
        const curNormal = cur === "strong-up" || cur === "up" || cur === "super-up" ? "up"
          : cur === "strong-down" || cur === "down" ? "down" : null;
        const isTop = cur === STRONG_MAP[dir] || cur === "super-up";
        const isOtherDir = curNormal !== null && curNormal !== dir;
        if (!isTop && !isOtherDir) {
          timerRef.current = window.setTimeout(() => {
            longPressedRef.current = true;
            const next = STRONG_MAP[dir];
            applyRatingRaw(next).then(() => {
              // 长按升级后重置连击，避免与连击彩蛋的状态互相干扰
              comboRef.current = { combo: 0, lastUpAt: 0, superShown: false };
              setComboThumbState(null);
              play("strong", dir, dir === "up");
            });
          }, LONG_PRESS_MS);
        }
      }, [locked, applyRatingRaw, play]);

      // 连击进行中：让大拇指持续显示并平滑变大；每点一次随机一个摇晃角度。
      // 停止连击后先停留、再淡出、最后移除。
      const showComboThumb = useCallback((c, size) => {
        setOrigin(c);
        // 摇晃角度在 -10° ~ +10° 内随机；n 递增使内层重新播放摇晃动画
        const wobble = Math.round((Math.random() * 20 - 10) * 10) / 10;
        setComboThumbState((t) => ({ size, fading: false, wobble, n: (t?.n ?? 0) + 1 }));
        if (comboLingerRef.current) window.clearTimeout(comboLingerRef.current);
        comboLingerRef.current = window.setTimeout(() => {
          // 第一步：开始淡出
          setComboThumbState((t) => (t ? { ...t, fading: true } : t));
          // 第二步：淡出动画结束后移除
          comboLingerRef.current = window.setTimeout(() => setComboThumbState(null), COMBO_FADE_MS);
        }, COMBO_LINGER_MS);
      }, []);

      const onPointerUp = useCallback((dir) => {
        clearPress();
        if (longPressedRef.current || locked) return;
        const now = Date.now();

        // 诊断日志：记录每次点击时的状态，便于在浏览器控制台定位连击问题
        console.log("[dsh-received-ack] click", {
          dir,
          ratingRef: ratingRef.current,
          combo: comboRef.current.combo,
          sinceLast: comboRef.current.combo > 0 ? now - comboRef.current.lastUpAt : null,
          window: COMBO_WINDOW_MS,
        });

        // ---- 点赞：应用连击彩蛋 ----
        // 注意：一律读取 ratingRef.current，而不是闭包里的 rating（见 ratingRef 的说明）
        if (dir === "up") {
          const cur = ratingRef.current;
          const isUp = cur === "up" || cur === "strong-up" || cur === "super-up";
          const curNormal = cur === "strong-up" || cur === "up" || cur === "super-up" ? "up"
            : cur === "strong-down" || cur === "down" ? "down" : null;
          // 用 combo > 0 表示“已有上一次点击”，而不是 lastUpAt > 0：
          // 后者在时间戳恰好为 0 时会误判为“没有上一次点击”。
          const within = comboRef.current.combo > 0 && now - comboRef.current.lastUpAt <= COMBO_WINDOW_MS;
          const c = centerOf(refOf("up").current);

          if (!isUp) {
            // 当前不是点赞（无评价 / 点踩）→ 给出普通赞，连击从 1 开始
            // 若是从点踩切过来，记一次“来回切换”
            if (curNormal === "down") {
              flipRef.current.flips += 1;
              if (flipRef.current.flips >= FLIP_LIMIT) { triggerAngry(dir); return; }
            }
            comboRef.current = { combo: 1, lastUpAt: now, superShown: false };
            applyRatingRaw("up").then(() => play("pop", "up", false)).catch(() => {});
            showComboThumb(c, comboSize(1));
            setBurst((b) => ({ n: (b?.n ?? 0) + 1, strong: false }));
            if (burstTimerRef.current) window.clearTimeout(burstTimerRef.current);
            burstTimerRef.current = window.setTimeout(() => setBurst(null), 900);
            return;
          }

          if (!within) {
            // 已点赞但超出 1.5 秒 → 取消（与“再点取消”一致）
            comboRef.current = { combo: 0, lastUpAt: 0, superShown: false };
            setComboThumbState(null);
            applyRatingRaw(null).catch(() => {});
            return;
          }

          // 连击：大拇指逐次变大，并持续显示（不再每点一次就消失）
          const combo = comboRef.current.combo + 1;
          comboRef.current = { combo, lastUpAt: now, superShown: comboRef.current.superShown };
          const size = comboSize(combo);
          showComboThumb(c, size);

          if (combo >= SUPER_AT) {
            // 第十次 → 进入超级赞
            // 立即保存，不再延迟：延迟保存依赖一个独立的“连击结束”定时器，
            // 该定时器可能被其他操作清掉，导致界面变金色但请求从未发出（表现为“标记失败”）。
            // 这里是连击的终点，只有这一次写入，不存在并发问题。
            // 保存与光环都只在“首次进入”时执行一次：之后继续点只保留摇晃动效，不重复写入后台
            if (!comboRef.current.superShown) {
              comboRef.current.superShown = true;
              applyRatingRaw("super-up").catch(() => {});
              setSuperFx((s) => ({ n: (s?.n ?? 0) + 1 }));
              if (superTimerRef.current) window.clearTimeout(superTimerRef.current);
              superTimerRef.current = window.setTimeout(() => setSuperFx(null), 1400);
              setBurst((b) => ({ n: (b?.n ?? 0) + 1, strong: true }));
              if (burstTimerRef.current) window.clearTimeout(burstTimerRef.current);
              burstTimerRef.current = window.setTimeout(() => setBurst(null), 1400);
            }
            return;
          }
          // 普通连击：保持“赞”，不写后台，只更新大拇指尺寸
          return;
        }

        // ---- 点踩 ----（同样读取 ratingRef，避免闭包里的旧值）
        if (dir === "down") {
          const cur = ratingRef.current;
          const curNormal = cur === "strong-up" || cur === "up" || cur === "super-up" ? "up"
            : cur === "strong-down" || cur === "down" ? "down" : null;
          if (cur === "down" || cur === "strong-down") {
            // 已点踩 → 取消
            applyRatingRaw(null).catch(() => {});
            comboRef.current = { combo: 0, lastUpAt: 0, superShown: false };
            setComboThumbState(null);
            return;
          }
          // 从赞切到踩：记一次“来回切换”
          if (curNormal === "up") {
            flipRef.current.flips += 1;
            if (flipRef.current.flips >= FLIP_LIMIT) { triggerAngry(dir); return; }
          }
          comboRef.current = { combo: 0, lastUpAt: 0, superShown: false };
          setComboThumbState(null);
          applyRatingRaw("down").then(() => play("pop", "down", false)).catch(() => {});
        }
      }, [locked, clearPress, applyRatingRaw, play, triggerAngry, showComboThumb]);

      const onPointerLeave = clearPress;

      const iconBtn = (dir) => {
        const active = currentNormal === dir;
        const strong = active && (rating === "strong-up" || rating === "strong-down");
        const isSuperState = active && rating === "super-up";
        const a = anim && anim.dir === dir ? anim : null;
        const title = locked
          ? "冷静一下…"
          : isSuperState
            ? "已超级赞（再点取消）"
            : active
              ? (strong ? (dir === "up" ? "已强赞（1.5 秒内连点可变大，再点取消）" : "已强踩（再点取消）") : (dir === "up" ? "已点赞（1.5 秒内连点可变大，长按强赞，再点取消）" : "已点踩（长按升级为强踩，再点取消）"))
              : (dir === "up" ? "点赞（长按直接强赞）" : "点踩（长按直接强踩）");
        return h("button", {
          key: dir,
          ref: refOf(dir),
          type: "button",
          "aria-pressed": active,
          "aria-label": dir === "up" ? "点赞" : "点踩",
          "aria-disabled": locked || rating === null,
          title,
          // 锁定期与状态未知时不可点击（锁定用 aria-disabled 而非 disabled，保留样式）
          disabled: rating === null,
          // 锁定期不可点击：用单独的 style 键会因重复而被覆盖，故合并进下面的 style 对象
          onPointerDown: () => onPointerDown(dir),
          onPointerUp: () => onPointerUp(dir),
          onPointerLeave,
          style: {
            pointerEvents: locked ? "none" : undefined,
            position: "relative",
            display: "inline-flex", alignItems: "center", justifyContent: "center",
            width: 28, height: 28, padding: 0, border: 0, borderRadius: "var(--dsw-radius-sm, 6px)",
            background: "transparent",
            cursor: locked ? "not-allowed" : "pointer",
            opacity: locked ? 0.45 : 1,
            transition: "opacity 0.2s ease",
            color: isSuperState
              ? SUPER_GOLD
              : active ? "var(--dsw-alias-brand-primary)" : "var(--dsw-alias-label-secondary)",
            // 强评价 / 超级赞：图标静止时放大一点（动画进行中由动画接管，避免叠加）
            transform: !a ? (isSuperState ? "scale(1.45)" : strong ? "scale(1.25)" : undefined) : undefined,
            ...(locked ? {} : {
              transition: a ? "color 0.18s ease" : "color 0.18s ease, transform 0.25s cubic-bezier(0.34, 1.56, 0.64, 1), opacity 0.2s ease",
              animation: a
                ? (a.kind === "strong"
                  ? "dsh-received-ack-rate-strong 1s cubic-bezier(0.34, 1.56, 0.64, 1)"
                  : a.kind === "combo"
                    ? "dsh-received-ack-rate-pop 0.3s cubic-bezier(0.34, 1.56, 0.64, 1)"
                    : "dsh-received-ack-rate-pop 0.45s cubic-bezier(0.34, 1.56, 0.64, 1)")
                : "none",
            }),
          },
        },
          dir === "up" ? h(ThumbUpIcon, { filled: active }) : h(ThumbDownIcon, { filled: active }),
        );
      };

      const accent = FX_ACCENT;
      // 连击时的大拇指：渲染在全屏图层，连击期间持续显示，尺寸随连击次数增大（30 → 180px）。
      // 结构分两层，分别解决三个问题：
      //   外层：固定锚定在按钮中心，只负责定位与淡出。margin 不加过渡——
      //         否则每次变大时它会“向上滑”，看起来像在飘。
      //   内层：真正的大拇指。尺寸变化平滑过渡；每点一次播放一次“随机摇晃”动画，
      //         摇晃角度在固定范围内随机，既有强赞那种活力，又不会每次一样。
      // 全程使用同一个元素（key 固定），只改属性，所以不会出现删除重建导致的抽搐。
      const isSuperNow = rating === "super-up";
      const thumbSize = comboThumbState ? comboThumbState.size : 0;
      // 每次点击换一个 key，让内层重新播放摇晃动画（外层保持不变）
      const comboThumbEl = comboThumbState && origin
        ? h("span", {
            "aria-hidden": true,
            key: "combo-thumb-anchor",
            style: {
              // 外层就是大拇指本身的大小与位置，不再用 0×0 的容器包住绝对定位的子元素——
              // 0×0 的 fixed 容器在部分情况下会裁切掉子元素，导致连点时看不到动画。
              position: "fixed", left: origin.x, top: origin.y,
              width: thumbSize, height: thumbSize,
              // 水平居中；底边落在按钮中心下方 14px，使大拇指立在按钮上方
              marginLeft: -thumbSize / 2, marginTop: -thumbSize + 14,
              pointerEvents: "none", zIndex: FX_Z_INDEX - 1,
              color: isSuperNow ? SUPER_GOLD : accent,
              // 尺寸平滑过渡（变大）；位置随尺寸直接变化，不做过渡（避免上滑）
              transition: "width 0.18s ease-out, height 0.18s ease-out, margin-left 0.18s ease-out, margin-top 0.18s ease-out, color 0.2s ease, opacity 0.4s ease",
              opacity: comboThumbState.fading ? 0 : 1,
              transformOrigin: "50% 90%",
              // 每次点击随机一个摇晃角度（-10° ~ +10°），通过 CSS 变量传给动画
              "--wobble": `${comboThumbState.wobble}deg`,
            },
          },
          // 内层只负责播放摇晃动画：key 每次点击变化，使动画重新开始
          h("span", {
            key: `combo-thumb-${comboThumbState.n}`,
            style: {
              display: "block",
              width: "100%", height: "100%",
              transformOrigin: "50% 90%",
              animation: "dsh-received-ack-combo-wobble 0.32s cubic-bezier(0.34, 1.56, 0.64, 1)",
              "--wobble": `${comboThumbState.wobble}deg`,
            },
          }, h(ThumbUpIcon, { filled: true, size: thumbSize }))
        )
        : null;
      // 特效渲染在按钮之外：fixed 定位 + 极高 z-index，浮于输入框等一切界面元素之上
      const fx = anim && anim.dir === "up" && anim.ghost
        ? h("span", { style: { position: "static" } },
            h(BigThumbGhost, { accent, origin, key: `ghost-${anim.n}` }),
            h(ShockRing, { accent, origin, key: `ring-${anim.n}` }),
          )
        : null;
      const fxParticles = burst
        ? h(ParticleBurst, { accent, strong: Boolean(burst.strong), origin, key: `burst-${burst.n}` })
        : null;
      // 超级赞：三圈金色光环 + 闪光 + 大拇指弹跳
      const fxSuper = superFx ? h(SuperBurst, { origin, key: `super-${superFx.n}` }) : null;
      // 生气表情：来回切换过多时飘出
      const fxAngry = angryFx ? h(AngryFace, { origin, key: `angry-${angryFx.n}` }) : null;

      // 特效全部渲染到 body 下的独立容器（见文件顶部 FxPortal 的说明），
      // 与按钮所在的 DOM 树完全分离，不再受消息行的可见性判定或裁切影响。
      return h("span", { style: { display: "inline-flex", alignItems: "center", gap: "2px" } },
        iconBtn("up"),
        iconBtn("down"),
        h(FxPortal, null,
          comboThumbEl,
          fx,
          fxParticles,
          fxSuper,
          fxAngry,
        ),
        toast ? h(Toast, { text: toast }) : null,
      );
    }

    // 把失败原因翻译成用户能看懂、也能反馈给开发者的提示（不再一律显示「请重试」）
    const ERROR_TEXT = {
      "bad-request": "请求参数无效",
      "session-not-found": "找不到当前会话",
      "target-not-found": "这条回复还不能标记（可能尚未生成完整）",
    };
    function describeFailure(err) {
      const code = err && err.code ? String(err.code) : "";
      if (code && ERROR_TEXT[code]) return `${ERROR_TEXT[code]}（${code}）`;
      if (code) return `标记失败：${code}`;
      return `标记失败：${(err && err.message) || "请重试"}`;
    }

    // 每个会话各建一套调用闭包：sessionId 绑定在 inject(sessionId) 里，多个会话同时渲染也互不串扰
    function createCalls(remote, sessionId) {
      const sid = String(sessionId);
      // 统一解包：外层 {ok,value|error} 是通道结果，内层 {ok,value|error} 是业务结果。
      // 抛出的错误必须带上 code（和完整响应），否则日志里只剩“Error: rate”，无法定位原因。
      const unwrap = (r, what) => {
        if (!r) { const e = new Error(`${what}: empty reply`); e.code = "empty-reply"; throw e; }
        if (!r.ok) {
          const code = r.error?.code || "gateway-error";
          const e = new Error(`${what}: ${code}`); e.code = code; e.detail = r.error; throw e;
        }
        const v = r.value;
        if (v && v.ok === false) {
          const code = v.error?.code || "unknown";
          const e = new Error(`${what}: ${code}`); e.code = code; e.detail = v.error; throw e;
        }
        return v && v.value !== undefined ? v.value : v;
      };
      return {
        mark: async (messageId) => unwrap(await remote.mark(sid, messageId), "mark"),
        unmark: async (messageId) => unwrap(await remote.unmark(sid, messageId), "unmark"),
        // 返回该消息的确认状态；未知/读取失败按「未确认」处理
        list: async (messageId) => {
          const v = unwrap(await remote.list(sid), "list");
          const item = v?.items?.find((it) => it.messageId === messageId);
          return item ? item.acked === true : false;
        },
        // ---- 评价 ----
        rate: async (messageId, rating) => unwrap(await remote.rate(sid, messageId, rating), "rate"),
        unrate: async (messageId) => unwrap(await remote.unrate(sid, messageId), "unrate"),
        // 返回该消息的评价（四种之一）或 null；未知/读取失败按「无评价」处理
        listRatings: async (messageId) => {
          const v = unwrap(await remote.listRatings(sid), "listRatings");
          const item = v?.items?.find((it) => it.messageId === messageId);
          return item && item.rating ? item.rating : null;
        },
      };
    }

    async function apply(ctx) {
      // mount 本包 Remote；dispose 随 ctx 生命周期
      const dispose = await ctx.remote.$mount(TYPERT_REMOTE);
      ctx.effect(() => () => { dispose(); }, "received-ack remote dispose");
      const remote = ctx.get(`remote.${NS}`);
      if (!remote) throw new Error(`${NS} remote did not mount`);

      ctx.slots.inject(SLOT, () => ctx.slots.register({
        name: SLOT,
        id: ENTRY_ID,
        order: 11,
        inject: (sessionId) => ({ receivedAck: createCalls(remote, sessionId) }),
      }, ReceivedAckButton));

      // 评价按钮：以同 id（feedback）低优先级遮蔽官方点赞点踩条目，
      // 避免出现两对按钮（做法与原 dsh-feedback-combined 插件一致，已验证可用）。
      ctx.slots.inject(SLOT, () => ctx.slots.register({
        name: SLOT,
        id: "feedback",
        priority: -1, // 同 cell 低值优先 → 遮蔽官方（官方未声明 priority，视为 0）
        order: 10,
        inject: (sessionId) => ({ receivedAck: createCalls(remote, sessionId) }),
      }, RatingButtons));

      // 插件卸载时移除挂在 body 上的特效容器，避免残留节点
      ctx.effect(() => () => {
        if (fxHost && fxHost.isConnected) fxHost.remove();
        fxHost = null;
      }, "received-ack fx host dispose");
    }

    return { inject: ["slots", "remote"], apply };
  },
});
