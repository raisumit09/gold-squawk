/**
 * XAUUSD Voice Squawk — Cloudflare Workers edition.
 *
 * One Durable Object ("main") holds every phone's WebSocket and the latest
 * price, so TradingView webhooks fan out to all listeners instantly.
 * Uses the WebSocket Hibernation API: idle time costs nothing, and phones
 * stay connected while the object sleeps.
 *
 * Routes:  GET /  (index.html from /public)   GET /health
 *          POST /webhook   POST /simulate?price=   WS /ws
 */
import { DurableObject } from "cloudflare:workers";
import { IntelHub } from "./intel/hub.js";
import { runTick, intelStub } from "./intel/tick.js";
import { xfetch, sendTelegram, fetchDelta, DELTA_SYMBOLS } from "./intel/sources.js";

export { IntelHub };

// Symbols that are macro context (stored for the Brief), not spoken on the gold squawk.
const MACRO_SYMBOLS = /^(DXY|US10Y|US02Y|US05Y|US30Y|TNX|DX1!|USDJPY|EURUSD|SPX|VIX)$/i;

const DEFAULT_SYMBOL = "XAUUSD";
const DEFAULT_PRICE = 3650.0;
const PRICE_RE = /(\d{3,6}(?:\.\d+)?)/;

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });

export default {
  async fetch(request, env, ctx) {
    // Static files (index.html, intel.js) are served by Workers Assets before this runs.
    const url = new URL(request.url);
    const path = url.pathname;
    if (path.startsWith("/internal/")) return json({ error: "not found" }, 404);

    if (path.startsWith("/api/")) {
      // Admin-only for every method: settings, status, config, manual data, Telegram tools.
      const adminPaths = ["/api/settings", "/api/status", "/api/config", "/api/actual", "/api/journal",
        "/api/telegram/chats", "/api/run", "/api/telegram/test"];
      const adminWrite = (path === "/api/trades" && request.method === "POST") || path === "/api/trades/update";
      if (adminPaths.includes(path) || adminWrite) {
        if (!env.ADMIN_KEY) return json({ error: "Set the ADMIN_KEY secret in Cloudflare to enable admin actions." }, 403);
        if (request.headers.get("X-Admin-Key") !== env.ADMIN_KEY) return json({ error: "Wrong admin key" }, 401);
      }
      if (path === "/api/telegram/chats") return telegramChats(env);
      if (path === "/api/telegram/test") {
        if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) return json({ ok: false, error: "TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID secret is missing." });
        try { await sendTelegram(env, "✅ <b>Gold Squawk test</b>\nTelegram alerts are connected. You'll get S1/S2 news, data releases and the morning brief here."); return json({ ok: true }); }
        catch (e) { return json({ ok: false, error: String(e.message || e) }); }
      }
      if (path === "/api/run") { const log = await runTick(env); return json({ ok: true, log }); }
      if (path === "/api/config") return json(configFlags(env));
      if (path === "/api/dev/usage" && env.TEST_MOCK_BASE) return intelStub(env).fetch("https://intel/internal/usage");
      if (path === "/api/dev/seedimpact" && env.TEST_MOCK_BASE) return intelStub(env).fetch("https://intel/internal/seedimpact", { method: "POST" });
      if (path === "/api/dev/seed" && env.TEST_MOCK_BASE) return intelStub(env).fetch("https://intel/internal/seed", { method: "POST" });
      if (path === "/api/tokens") return tokens(env, ctx);
      if (path === "/api/trades" && request.method === "POST") {
        // attach live token prices so PAXG/XAUT levels use the gap at this exact moment
        const b = await request.json().catch(() => ({}));
        const q = await Promise.allSettled(DELTA_SYMBOLS.map((s) => fetchDelta(env, s)));
        b.tokens = Object.fromEntries(DELTA_SYMBOLS.map((s, i) => [s, q[i].status === "fulfilled" ? q[i].value.price : null]));
        return intelStub(env).fetch("https://intel/api/trades", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) });
      }
      return intelStub(env).fetch(request);
    }

    if (path === "/webhook" && request.method === "POST") {
      const text = await request.text().catch(() => "");
      const data = parseBody(text);
      const sym = String(data.symbol || "").trim();
      if (sym && MACRO_SYMBOLS.test(sym)) {
        const secret = (env.WEBHOOK_SECRET || "").trim();
        if (secret && !safeEqual(String(data.secret || ""), secret)) return json({ ok: false, error: "bad secret" }, 401);
        const price = toNumber(data.price);
        if (price === null) return json({ ok: true, ignored: true });
        ctx.waitUntil(intelStub(env).fetch("https://intel/internal/macro", { method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ symbol: sym.toUpperCase().replace("TNX", "US10Y"), price, ts: Date.now(), source: "TradingView" }) }));
        return json({ ok: true, macro: sym.toUpperCase() });
      }
      return env.HUB.get(env.HUB.idFromName("main")).fetch(new Request(request.url, { method: "POST", body: text, headers: request.headers }));
    }

    // Simulated prices are for the owner only (prevents anyone pushing fake ticks to listeners).
    if (path === "/simulate" && env.ADMIN_KEY && request.headers.get("X-Admin-Key") !== env.ADMIN_KEY) {
      return json({ error: "admin only" }, 401);
    }
    const stub = env.HUB.get(env.HUB.idFromName("main"));
    return stub.fetch(request);
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(runTick(env).catch((e) => console.log("tick failed", e?.stack || e)));
  },
};

// Live PAXG / XAUT quotes from Delta Exchange India + gap vs spot gold. Cached 5 s so many open tabs = few upstream calls.
// In-memory (per isolate) because the Cache API is a no-op on *.workers.dev addresses.
let tokenMemo = { exp: 0, body: null };
async function tokens(env, ctx) {
  if (tokenMemo.body && tokenMemo.exp > Date.now()) return new Response(tokenMemo.body, { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=5" } });
  const [quotes, gctx] = await Promise.all([
    Promise.allSettled(DELTA_SYMBOLS.map((s) => fetchDelta(env, s))),
    intelStub(env).fetch("https://intel/internal/gapctx").then((r) => r.json()).catch(() => ({})),
  ]);
  const gold = gctx.gold || null;
  const items = DELTA_SYMBOLS.map((sym, i) => {
    const q = quotes[i];
    if (q.status !== "fulfilled" || !q.value.price) return { symbol: sym, error: q.reason?.message || "Unavailable", ctx: gctx.symbols?.[sym] || null };
    const v = q.value;
    const gap = gold ? +(v.price - gold.price).toFixed(2) : null;
    return { ...v, gap, gapPct: gold ? +((v.price - gold.price) / gold.price * 100).toFixed(3) : null, ctx: gctx.symbols?.[sym] || null };
  });
  const body = JSON.stringify({ now: Date.now(), gold, items, source: "Delta Exchange India (public API)" });
  tokenMemo = { exp: Date.now() + 8000, body };
  return new Response(body, { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=5" } });
}

function configFlags(env) {
  return { ai: { gemini: !!env.GEMINI_API_KEY, groq: !!env.GROQ_API_KEY }, telegram: !!(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID),
    telegramBot: !!env.TELEGRAM_BOT_TOKEN, bls: !!env.BLS_API_KEY, fred: !!env.FRED_API_KEY, admin: !!env.ADMIN_KEY,
    webhookSecret: !!env.WEBHOOK_SECRET };
}

async function telegramChats(env) {
  if (!env.TELEGRAM_BOT_TOKEN) return json({ error: "Add the TELEGRAM_BOT_TOKEN secret first." }, 400);
  const r = await xfetch(env, `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/getUpdates`, {}, "telegram");
  const j = await r.json().catch(() => ({}));
  const chats = {};
  for (const u of j.result || []) {
    const c = u.message?.chat || u.channel_post?.chat;
    if (c) chats[c.id] = { id: c.id, name: c.title || [c.first_name, c.last_name].filter(Boolean).join(" ") || c.username, type: c.type };
  }
  return json({ chats: Object.values(chats), hint: "Send any message to your bot first, then reload this." });
}

function toNumber(v) {
  const n = parseFloat(String(v ?? "").replace(/,/g, "").trim());
  return Number.isFinite(n) && n > 0 ? n : null;
}

function parseBody(text) {
  text = (text || "").trim();
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    if (typeof parsed === "number") return { price: parsed };
    return { text };
  } catch {
    return { text };
  }
}

function normalize(data) {
  let price = toNumber(data.price);
  const text = String(data.text ?? "").trim().slice(0, 300);
  if (price === null && text) {
    const m = text.replace(/,/g, "").match(PRICE_RE);
    if (m) price = toNumber(m[1]);
  }
  const payload = {
    type: "tick",
    symbol: String(data.symbol || DEFAULT_SYMBOL).slice(0, 20),
    price: price === null ? null : Math.round(price * 100) / 100,
    event: String(data.event || (text ? "text" : "move")).slice(0, 30),
    text,
    ts: Date.now(),
  };
  const tv = toNumber(data.tv_ms);
  if (tv !== null) payload.tv_ms = Math.round(tv);
  const regime = String(data.regime || "").toUpperCase();
  if (["FAST", "NORMAL", "CALM"].includes(regime)) payload.regime = regime;
  return payload;
}

function safeEqual(a, b) {
  const enc = new TextEncoder();
  const x = enc.encode(a), y = enc.encode(b);
  if (x.byteLength !== y.byteLength) return false;
  return crypto.subtle.timingSafeEqual(x, y);
}

export class SquawkHub extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.env = env;
    this.latest = null;
    this.seq = 0;
    ctx.blockConcurrencyWhile(async () => {
      this.latest = (await ctx.storage.get("latest")) || null;
      this.seq = (await ctx.storage.get("seq")) || 0;
    });
  }

  openSockets(exclude) {
    return this.ctx.getWebSockets().filter((ws) => ws !== exclude && ws.readyState === 1);
  }

  send(ws, obj) {
    try { ws.send(JSON.stringify(obj)); } catch { /* dead socket: runtime cleans up */ }
  }

  broadcast(obj, exclude) {
    const msg = JSON.stringify(obj);
    for (const ws of this.openSockets(exclude)) {
      try { ws.send(msg); } catch {}
    }
  }

  broadcastListeners(exclude) {
    const count = this.openSockets(exclude).length;
    this.broadcast({ type: "listeners", count }, exclude);
  }

  async publish(payload) {
    this.seq += 1;
    payload.seq = this.seq;
    this.broadcast(payload);
    if (payload.price !== null && this.env.INTEL) {
      const stub = this.env.INTEL.get(this.env.INTEL.idFromName("main"));
      this.ctx.waitUntil(stub.fetch("https://intel/internal/tick", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ symbol: "XAUUSD", price: payload.price, ts: payload.ts, source: payload.event === "simulate" ? "Simulated" : "TradingView" }) })
        .catch(() => {}));
    }
    if (payload.price !== null || !this.latest) {
      this.latest = payload;
      // Persist so a newly opened phone sees the last price even after hibernation.
      this.ctx.storage.put({ latest: payload, seq: this.seq });
    }
  }

  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    if (path === "/ws") {
      if (request.headers.get("Upgrade") !== "websocket") {
        return new Response("Expected WebSocket", { status: 426 });
      }
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);
      if (this.latest) this.send(server, { ...this.latest, silent: true });
      this.broadcastListeners();
      return new Response(null, { status: 101, webSocket: client });
    }

    if (path === "/internal/announce" && method === "POST") {
      const b = await request.json().catch(() => ({}));
      if (b.alert) this.broadcast({ type: "intel_alert", ...b.alert, ts: Date.now() });
      if (b.trade) this.broadcast({ type: "trade", ...b.trade, speak: b.tradeSpeak || null });
      if (b.speak) this.broadcast({ type: "tick", symbol: "XAUUSD", price: null, event: "intel", text: String(b.speak).slice(0, 300), ts: Date.now(), intel: true });
      return json({ ok: true });
    }

    if (path === "/health" && method === "GET") {
      return json({ status: "ok", listeners: this.openSockets().length, lock_screen_mode: false });
    }

    if (path === "/webhook" && method === "POST") {
      let text = "";
      try { text = await request.text(); } catch {}
      const data = parseBody(text);
      const secret = (this.env.WEBHOOK_SECRET || "").trim();
      if (secret && !safeEqual(String(data.secret || ""), secret)) {
        return json({ ok: false, error: "bad secret" }, 401);
      }
      const payload = normalize(data);
      if (payload.price === null && !payload.text) {
        return json({ ok: true, ignored: true, listeners: this.openSockets().length });
      }
      await this.publish(payload);
      return json({ ok: true, listeners: this.openSockets().length });
    }

    if (path === "/simulate" && method === "POST") {
      let price = toNumber(url.searchParams.get("price"));
      if (price === null) {
        const base = (this.latest && this.latest.price) || DEFAULT_PRICE;
        price = base + (Math.random() < 0.5 ? -1 : 1) * (0.4 + Math.random() * 2.8);
      }
      const payload = normalize({ symbol: DEFAULT_SYMBOL, price, event: "simulate" });
      await this.publish(payload);
      return json({ ok: true, price: payload.price, listeners: this.openSockets().length });
    }

    // The phone page asks for these; lock-screen audio needs the Mac version.
    if (path === "/settings") {
      return json({ ok: true, lock_screen_mode: false, voices: [] });
    }
    if (path === "/say") return json({ ok: true, stream_listeners: 0 });
    if (path === "/stream.mp3") {
      return json({ ok: false, error: "Lock-screen mode is only available on the Mac version" }, 503);
    }

    return json({ ok: false, error: "not found" }, 404);
  }

  // ---- WebSocket Hibernation handlers ----
  async webSocketMessage(ws, message) {
    if (typeof message === "string" && message.trim().toLowerCase() === "ping") {
      this.send(ws, { type: "pong", ts: Date.now() });
    }
  }

  async webSocketClose(ws, code) {
    try { ws.close(code === 1005 ? 1000 : code, "bye"); } catch {}
    this.broadcastListeners(ws);
  }

  async webSocketError(ws) {
    this.broadcastListeners(ws);
  }
}
