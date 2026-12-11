// IntelHub: one Durable Object with its own SQLite database. It stores all news,
// events, ticks and digests, and makes every decision. Network I/O is done by the
// scheduled Worker (src/intel/tick.js), which keeps this object's CPU use tiny.

import { DurableObject } from "cloudflare:workers";
import {
  DEFAULT_RULES, CATEGORIES, SEV_LABEL, classify, rulesDirection, sourceQuality, rulesImpact,
  impactScore, confidenceScore, freshnessScore, severityOf,
} from "./rules.js";
import { assess, lookup, spokenEvent, fmtValue } from "./calendar.js";
import { pastReleases } from "./history.js";
import { DEFAULT_FEEDS, DEFAULT_NEWS_QUERIES, DEFAULT_GDELT_QUERIES, sendTelegram } from "./sources.js";
import { tokens, jaccard, urlKey, istDay, istHHMM, hhmmToMin, istParts, inQuietHours, escapeHtml, clampWords } from "./text.js";

const H = 3600e3, MIN = 60e3, DAY = 24 * H, C15 = 15 * MIN;
const GOLD = "XAUUSD";
const MACRO_LABEL = { DXY: "US Dollar Index", US10Y: "US 10Y yield", US02Y: "US 2Y yield", US30Y: "US 30Y yield",
  DFII10: "10Y real yield (TIPS)", DGS10: "US 10Y yield", DGS2: "US 2Y yield", DTWEXBGS: "Broad USD index" };
const KEEP_COUNTRIES = { USD: ["High", "Medium"], EUR: ["High"], GBP: ["High"], JPY: ["High"], CNY: ["High"], CHF: ["High"] };

export const DEFAULT_SETTINGS = {
  digestTime: "07:00", quietStart: "", quietEnd: "", highOnly: false, speakS1: true, speakS2: false,
  telegramS1: true, telegramS2: true, telegramDigest: true, speakEvents: true,
  categories: Object.fromEntries(Object.keys(CATEGORIES).map((k) => [k, true])),
  levels: [], extraKeywords: [],
  feeds: DEFAULT_FEEDS, newsQueries: DEFAULT_NEWS_QUERIES, gdeltQueries: DEFAULT_GDELT_QUERIES,
  rules: { bullish: DEFAULT_RULES.bullish, bearish: DEFAULT_RULES.bearish, categoryDefault: DEFAULT_RULES.categoryDefault,
    negative: DEFAULT_RULES.negative },
  aiDailyCap: { gemini: 450, groq: 300 },
  gdeltOn: false,   // GDELT rate-limits Cloudflare's shared IPs almost always; Google + Bing News cover the same ground
};

const nn = (v) => (v === undefined ? null : v);
const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

export class IntelHub extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.env = env;
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS stories(id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT, snippet TEXT,
        first_seen INTEGER, last_updated INTEGER, category TEXT, tokens TEXT, source_count INTEGER DEFAULT 1,
        quality TEXT, official INTEGER DEFAULT 0, status TEXT, attempts INTEGER DEFAULT 0,
        what_happened TEXT, why_gold TEXT, why_usd TEXT, transmission TEXT, gold_bias TEXT, gold_conf TEXT,
        usd_bias TEXT, impact TEXT, confirm TEXT, invalidate TEXT, analysis_by TEXT,
        r INTEGER, i INTEGER, c INTEGER, priority INTEGER, severity INTEGER, alerted_sev INTEGER DEFAULT 9,
        hidden INTEGER DEFAULT 0, changed TEXT, gold_at REAL, gold_at_ts INTEGER, gold_15 REAL, gold_60 REAL);
      CREATE INDEX IF NOT EXISTS st_upd ON stories(last_updated);
      CREATE INDEX IF NOT EXISTS st_first ON stories(first_seen);
      CREATE INDEX IF NOT EXISTS st_status ON stories(status);
      CREATE TABLE IF NOT EXISTS articles(id INTEGER PRIMARY KEY AUTOINCREMENT, story_id INTEGER, url TEXT,
        url_key TEXT UNIQUE, title TEXT, publisher TEXT, domain TEXT, quality TEXT, published_at INTEGER,
        fetched_at INTEGER, via TEXT);
      CREATE INDEX IF NOT EXISTS ar_story ON articles(story_id);
      CREATE TABLE IF NOT EXISTS timeline(id INTEGER PRIMARY KEY AUTOINCREMENT, story_id INTEGER, ts INTEGER, kind TEXT, note TEXT);
      CREATE INDEX IF NOT EXISTS tl_story ON timeline(story_id);
      CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY, title TEXT, country TEXT, ts INTEGER, impact TEXT,
        forecast TEXT, previous TEXT, consensus TEXT, snap_at INTEGER, pre_period TEXT, actual TEXT,
        actual_src TEXT, actual_url TEXT, actual_at INTEGER, revised_prev TEXT, surprise REAL, surprise_pct REAL,
        verdict TEXT, gold_bias TEXT, usd_bias TEXT, conf TEXT, explain TEXT, alerted INTEGER DEFAULT 0,
        gold_at REAL, gold_at_ts INTEGER, gold_15 REAL, gold_60 REAL, my_bias TEXT, my_note TEXT, updated INTEGER,
        forecast_changed TEXT);
      CREATE INDEX IF NOT EXISTS ev_ts ON events(ts);
      CREATE TABLE IF NOT EXISTS ticks(ts INTEGER, symbol TEXT, price REAL, source TEXT);
      CREATE INDEX IF NOT EXISTS tk_sym ON ticks(symbol, ts);
      CREATE TABLE IF NOT EXISTS digests(id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, day TEXT, data TEXT);
      CREATE TABLE IF NOT EXISTS alerts(id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, kind TEXT, ref TEXT,
        severity INTEGER, category TEXT, title TEXT, tg TEXT, speak TEXT, sent INTEGER DEFAULT 0, link TEXT);
      CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY, v TEXT);
      CREATE TABLE IF NOT EXISTS trades(id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, side TEXT, entry REAL, sl REAL, tp REAL,
        note TEXT, status TEXT, created_price REAL, gap_paxg REAL, gap_xaut REAL, triggered_at INTEGER, closed_at INTEGER,
        close_price REAL, result REAL, sl_orig REAL, updated INTEGER);
      CREATE INDEX IF NOT EXISTS tr_status ON trades(status);
      CREATE INDEX IF NOT EXISTS st_goldat ON stories(gold_at_ts);
      CREATE INDEX IF NOT EXISTS ev_goldat ON events(gold_at_ts);
      CREATE INDEX IF NOT EXISTS al_ts ON alerts(ts);
      CREATE INDEX IF NOT EXISTS dg_ts ON digests(ts);
      CREATE INDEX IF NOT EXISTS st_sev ON stories(severity, first_seen);
      CREATE TABLE IF NOT EXISTS candles(ts INTEGER PRIMARY KEY, o REAL, h REAL, l REAL, c REAL, src TEXT DEFAULT 'tv');
      CREATE TABLE IF NOT EXISTS move_notes(k INTEGER PRIMARY KEY, to_ts INTEGER, move REAL, status TEXT, tries INTEGER DEFAULT 0,
        last_try INTEGER, headlines TEXT, driver TEXT, summary TEXT, by TEXT, at INTEGER);
      CREATE TABLE IF NOT EXISTS reactions(ts INTEGER PRIMARY KEY, base REAL, x5 REAL, m5 REAL, m15 REAL, m60 REAL, m240 REAL, src TEXT);
    `);
    // v2 migration: candles made by the first Impact Map release have no 'src' column
    try { this.sql.exec("ALTER TABLE candles ADD COLUMN src TEXT DEFAULT 'tv'"); } catch {}
  }

  // ---------------- small helpers ----------------
  // ================= MEMORY LAYER (keeps free-tier row reads low) =================
  // Working data lives in memory; the database is read once on start-up, then only for new/changed rows.
  M() { return (this.mem = this.mem || { cache: new Map(), ticks: {}, stories: null, recent: null }); }
  cached(key, ttl, fn) {
    const c = this.M().cache, hit = c.get(key), t = Date.now();
    if (hit && hit.exp > t) return hit.val;
    const val = fn();
    c.set(key, { exp: t + ttl, val });
    if (c.size > 200) for (const k of c.keys()) { c.delete(k); if (c.size < 150) break; }
    return val;
  }
  invalidate(...prefixes) { const c = this.M().cache; for (const k of [...c.keys()]) if (prefixes.some((p) => k.startsWith(p))) c.delete(k); }
  // last 24h of ticks per symbol, ascending [ts, price]
  memTicks(sym) {
    const m = this.M();
    if (!m.ticks[sym]) m.ticks[sym] = this.q("SELECT ts, price FROM ticks WHERE symbol=? AND ts>=? ORDER BY ts", sym, Date.now() - DAY).map((r) => [r.ts, r.price]);
    return m.ticks[sym];
  }
  pushTick(sym, ts, price) {
    const arr = this.M().ticks[sym];
    if (!arr) return;
    arr.push([ts, price]);
    if (arr.length > 1 && arr[arr.length - 2][0] > ts) arr.sort((a, b) => a[0] - b[0]);
    const cut = Date.now() - DAY;
    let i = 0; while (i < arr.length && arr[i][0] < cut) i++;
    if (i) arr.splice(0, i);
  }
  priceAt(sym, ts, maxAgeMs) {   // last tick at or before ts (binary search)
    const a = this.memTicks(sym);
    let lo = 0, hi = a.length - 1, ans = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (a[mid][0] <= ts) { ans = mid; lo = mid + 1; } else hi = mid - 1; }
    return ans >= 0 && ts - a[ans][0] <= maxAgeMs ? a[ans][1] : null;
  }
  // lightweight index of recent stories (36h) for ranking, factors and de-duplication
  memStories() {
    const m = this.M();
    if (!m.stories) {
      m.stories = new Map();
      for (const r of this.q("SELECT id, category, gold_bias, severity, r, i, c, first_seen, last_updated, hidden, title, tokens FROM stories WHERE last_updated>?", Date.now() - 36 * H))
        m.stories.set(r.id, { ...r, tok: JSON.parse(r.tokens || "[]"), tokens: undefined });
    }
    const cut = Date.now() - 36 * H;
    for (const [id, v] of m.stories) if (v.last_updated < cut) m.stories.delete(id);
    return m.stories;
  }
  syncStory(s, tok) {
    const map = this.M().stories;
    if (!map || !s) return;
    const prev = map.get(s.id);
    map.set(s.id, { id: s.id, category: s.category, gold_bias: s.gold_bias, severity: s.severity, r: s.r, i: s.i, c: s.c,
      first_seen: s.first_seen, last_updated: s.last_updated, hidden: s.hidden, title: s.title, tok: tok || prev?.tok || JSON.parse(s.tokens || "[]") });
    this.invalidate("top", "rails", "brief", "news", "factors");
  }

  // Every query counts rows read/written, so the free-tier budget can be watched.
  q(sql, ...b) { const c = this.sql.exec(sql, ...b.map(nn)); const a = c.toArray(); this.meter(c); return a; }
  one(sql, ...b) { return this.q(sql, ...b)[0] || null; }
  run(sql, ...b) { this.meter(this.sql.exec(sql, ...b.map(nn))); }
  meter(c) { this.rr = (this.rr || 0) + (c.rowsRead || 0); this.rw = (this.rw || 0) + (c.rowsWritten || 0); }
  get(k, d = null) { const r = this.one("SELECT v FROM kv WHERE k=?", k); if (!r) return d; try { return JSON.parse(r.v); } catch { return d; } }
  set(k, v) { this.run("INSERT INTO kv(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", k, JSON.stringify(v)); }

  settings() {
    const s = { ...DEFAULT_SETTINGS, ...(this.get("settings", {}) || {}) };
    // drop the retired Treasury RSS address from previously saved settings
    s.feeds = (s.feeds || []).filter((f) => !/home\.treasury\.gov\/news\/press-releases\/feed/.test(f.url || ""));
    s.rules = { ...DEFAULT_SETTINGS.rules, ...(s.rules || {}) };
    s.categories = { ...DEFAULT_SETTINGS.categories, ...(s.categories || {}) };
    return s;
  }
  rules() {
    const s = this.settings();
    return { ...DEFAULT_RULES, ...s.rules, keywords: DEFAULT_RULES.keywords, extraKeywords: s.extraKeywords || [],
      usdBullish: DEFAULT_RULES.usdBullish, usdBearish: DEFAULT_RULES.usdBearish };
  }

  lastPrice(symbol, beforeTs = null) {
    return beforeTs === null
      ? this.one("SELECT ts, price, source FROM ticks WHERE symbol=? ORDER BY ts DESC LIMIT 1", symbol)
      : this.one("SELECT ts, price, source FROM ticks WHERE symbol=? AND ts<=? ORDER BY ts DESC LIMIT 1", symbol, beforeTs);
  }

  // ---------------- routing ----------------
  async fetch(request) {
    const url = new URL(request.url);
    const p = url.pathname;
    const body = request.method === "POST" ? await request.json().catch(() => ({})) : {};
    const now = Date.now();
    const r0 = this.rr || 0;
    try { return await this.route(p, url, request, body, now); }
    finally {
      const d = (this.rr || 0) - r0;
      this.usage = this.usage || {};
      const u = this.usage[p] = this.usage[p] || { calls: 0, reads: 0 };
      u.calls++; u.reads += d;
    }
  }

  async route(p, url, request, body, now) {
    try {
      switch (p) {
        case "/internal/usage": return json({ totalReads: this.rr || 0, totalWrites: this.rw || 0, byPath: this.usage || {} });
        case "/internal/seedimpact": if (this.env.TEST_MOCK_BASE) return json(this.seedImpact(now)); return json({ error: "dev only" }, 403);
        case "/internal/seed": if (this.env.TEST_MOCK_BASE) return json(this.seed(now)); return json({ error: "dev only" }, 403);
        // internal (called only by the Worker)
        case "/internal/plan": return json(this.plan(now));
        case "/internal/ingest": return json(this.ingest(body.items || [], now));
        case "/internal/scored": return json(this.applyScores(body, now));
        case "/internal/source": this.sourceStatus(body, now); return json({ ok: true });
        case "/internal/calendar": return json(this.upsertCalendar(body.events || [], now));
        case "/internal/snapshot": return json(this.snapshot(body, now));
        case "/internal/actual": return json(this.recordActual(body, now));
        case "/internal/tick": this.recordTick(body.symbol || GOLD, body.price, body.ts || now, body.source || "TradingView"); return json({ ok: true });
        case "/internal/macro": this.recordMacro(body, now); return json({ ok: true });
        case "/internal/alerts/claim": return json(this.claimAlerts(now));
        case "/internal/digest/facts": return json(this.digestFacts(now));
        case "/internal/digest/save": return json(this.saveDigest(body, now));
        // public API
        case "/api/brief": return json(this.cached("brief", 90e3, () => this.brief(now)));
        case "/api/rails": return json(this.cached("rails", 90e3, () => ({ now, top: this.topStories(now, 12), factors: this.factors(now) })));
        case "/internal/gapctx": return json(this.gapContext(now));
        case "/api/news": return json(this.cached("news:" + url.search, 60e3, () => this.news(url.searchParams, now)));
        case "/api/story": return json(this.story(+url.searchParams.get("id"), now));
        case "/api/calendar": return json(this.cached("cal:" + url.search.replace(/from=\d+|to=\d+/g, ""), 60e3, () => this.calendar(url.searchParams, now)));
        case "/api/digest": return json(this.digest(url.searchParams.get("day")));
        case "/api/stats": return json(this.cached("stats", 600e3, () => this.stats()));
        case "/api/status": return json(this.status(now));
        case "/api/settings":
          if (request.method === "POST") return json(this.saveSettings(body));
          return json(this.settings());
        case "/api/actual": return json(this.recordActual({ ...body, source: "Manual entry", manual: true }, now));
        case "/api/journal": return json(this.journal(body));
        case "/api/trades":
          if (request.method === "POST") return json(this.createTrade(body, now));
          return json(this.listTrades(now));
        case "/api/trades/update": return json(this.updateTrade(body, now));
        case "/api/impact": {
          const range = ["1d", "1w", "1m", "3m", "6m", "1y"].includes(url.searchParams.get("range")) ? url.searchParams.get("range") : "1m";
          const mode = url.searchParams.get("mode") === "all" ? "all" : "big";
          return json(this.cached(`impact:${range}:${mode}`, 120e3, () => this.impact(range, mode, now)));
        }
        case "/internal/history": return json(this.ingestHistory(body, now));
        case "/internal/explain": return json(this.saveMoveNews(body, now));
        case "/internal/explain/ai": return json(this.saveMoveAI(body, now));
        case "/api/alerts": return json(this.q("SELECT id, ts, kind, ref, severity, title, link FROM alerts ORDER BY ts DESC LIMIT 30"));
        default: return json({ error: "not found" }, 404);
      }
    } catch (e) {
      return json({ error: String(e?.message || e) }, 500);
    }
  }

  // Dev-only: a realistic day of data to measure query cost.
  seedImpact(now) {
    // dev only: 12 days of XAUUSD ticks with jumps at realistic releases
    const E = [ // [hoursAgo, title, actual, consensus, previous, verdict, bias, jump60]
      [24 * 9 + 5, "Non-Farm Employment Change", "64K", "50K", "119K", "Stronger", "BEARISH", -18],
      [24 * 9 + 5, "Unemployment Rate", "4.6%", "4.4%", "4.4%", "Weaker", "BULLISH", 0],
      [24 * 6 + 5, "Unemployment Claims", "236K", "220K", "191K", "Weaker", "BULLISH", 9],
      [24 * 2 + 5, "CPI m/m", "0.4%", "0.3%", "0.3%", "Hotter", "BEARISH", -31],
      [24 * 2 + 5, "Core CPI m/m", "0.3%", "0.3%", "0.2%", "In line", "NEUTRAL", 0],
      [24 * 1 + 2, "Federal Funds Rate", "3.75%", "3.75%", "4.00%", "In line", "NEUTRAL", 6],
      [6, "Unemployment Claims", "214K", "225K", "236K", "Stronger", "BULLISH", -7],
    ];
    const jumps = new Map();
    for (const e of E) {
      const ts = Math.floor((now - e[0] * H) / C15) * C15 + 30 * MIN;
      this.run(`INSERT OR REPLACE INTO events(id,title,country,ts,impact,forecast,previous,consensus,actual,verdict,gold_bias,actual_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`, "seed-" + e[1] + ts, e[1], "USD", ts, "High", e[3], e[4], e[3], e[2], e[5], e[6], ts);
      jumps.set(ts, (jumps.get(ts) || 0) + e[7]);
    }
    for (const [h, t, c] of [[30, "CPI m/m", "0.3%"], [30, "Core CPI m/m", "0.3%"], [80, "Non-Farm Employment Change", "45K"]])
      this.run("INSERT OR REPLACE INTO events(id,title,country,ts,impact,forecast,previous,consensus) VALUES(?,?,?,?,?,?,?,?)", "up-" + t + h, t, "USD", now + h * H, "High", c, "0.4%", c);
    const sts = now - 4 * DAY;
    this.run(`INSERT INTO stories(title,first_seen,last_updated,category,tokens,status,gold_bias,gold_conf,why_gold,severity,priority,hidden,r,i,c)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,0,5,5,4)`, "Israel strikes Iranian energy facilities; oil jumps 6%", sts, sts, "geo", "[]", "scored", "BULLISH", "HIGH",
      "Escalation raises safe-haven demand for gold.", 1, 200);
    jumps.set(Math.floor(sts / C15) * C15, 22);
    let p = 4180, t0 = now - 12 * DAY;
    this.run("DELETE FROM ticks WHERE symbol=?", GOLD); this.run("DELETE FROM candles");
    for (let ts = t0; ts < now; ts += 2 * MIN) {
      const b = Math.floor(ts / C15) * C15;
      for (const [jt, j] of jumps) if (ts >= jt && ts < jt + 60 * MIN) p += j / 30;
      p += (Math.sin(ts / 7e6) * 0.15) + (((ts * 9301 + 49297) % 233280) / 233280 - 0.5) * 1.6;
      this.run("INSERT INTO ticks(ts,symbol,price,source) VALUES(?,?,?,?)", ts, GOLD, +p.toFixed(2), "TradingView");
    }
    this.set("candles:v1", 0); const m = this.M(); m.candles = null; this.invalidate("");
    return { ok: true };
  }
  seed(now) {
    const cats = Object.keys(CATEGORIES);
    for (let i = 0; i < 1000; i++) {
      const ts = now - Math.floor(Math.random() * DAY);
      const row = this.one(`INSERT INTO stories(title, first_seen, last_updated, category, tokens, source_count, quality, official, status,
        gold_bias, gold_conf, usd_bias, impact, r, i, c, priority, severity, analysis_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id`,
        `Seed story ${i} about gold fed yields`, ts, ts, cats[i % cats.length], JSON.stringify(["seed", "story", "gold" + (i % 50), "fed" + i]),
        1 + (i % 3), "ESTABLISHED", 0, "scored", i % 2 ? "BULLISH" : "BEARISH", "MEDIUM", "MIXED", "MEDIUM", 3, 3, 4, 144, 3, "seed");
      this.run("INSERT INTO articles(story_id,url,url_key,title,publisher,domain,quality,published_at,fetched_at,via) VALUES(?,?,?,?,?,?,?,?,?,?)",
        row.id, "https://x.com/" + i, "seed" + i, "t", "Pub", "reuters.com", "ESTABLISHED", ts, ts, "gnews");
    }
    for (let i = 0; i < 3000; i++) this.run("INSERT INTO ticks(ts,symbol,price,source) VALUES(?,?,?,?)", now - i * 28000, GOLD, 3770 + Math.sin(i / 50) * 10, "TradingView");
    for (const sym of ["PAXGUSD", "XAUTUSD"]) for (let i = 0; i < 1440; i++)
      this.run("INSERT INTO ticks(ts,symbol,price,source) VALUES(?,?,?,?)", now - i * 60000 + 500, sym, 3772 + Math.sin(i / 40) * 10, "Delta Exchange India");
    this.rr = 0; this.usage = {};
    return { ok: true };
  }

  // ---------------- plan (what the Worker should do this minute) ----------------
  plan(now) {
    const s = this.settings();
    this.maintenance(now);
    const day = istDay(now);
    const used = this.get("ai:" + day, {});
    const budget = { gemini: (s.aiDailyCap?.gemini ?? 450) - (used.gemini || 0), groq: (s.aiDailyCap?.groq ?? 300) - (used.groq || 0) };
    const aiPause = this.get("ai:pause", {});
    for (const k of Object.keys(aiPause)) if (aiPause[k].until > now) budget[k] = 0;
    // price history for the Impact Map: refresh the last 26h every 30 min (fills feed gaps), otherwise walk back 4 days per minute
    const hp = this.get("hist", {});
    let history = null;
    if (!(hp.pauseUntil > now)) {
      if (now - (hp.recentAt || 0) > 30 * MIN) history = { kind: "recent", start: now - 26 * H, end: now };
      else if (!hp.done) { const end = hp.oldest || now - 26 * H; history = { kind: "back", start: end - 4 * DAY, end }; }
    }
    const pending = this.pendingForAI();
    const calLast = this.get("cal:last", 0);
    const snap = this.q(`SELECT id, title, country, ts FROM events WHERE snap_at IS NULL AND ts<=? AND ts>=?`, now + 12 * MIN, now - 3 * H);
    // Releases still missing an actual: every minute for 3h, then hourly catch-up for 10 days.
    const hourly = !!this.env.TEST_ALL_SOURCES || Math.floor(now / MIN) % 60 === 7;
    const poll = this.q(`SELECT id, title, country, ts, pre_period FROM events WHERE actual IS NULL AND ts<=? AND ts>=? AND country='USD'`,
      now, now - (hourly ? 10 * DAY : 3 * H)).filter((e) => lookup(e.title, e.country)?.src);
    const digestMin = hhmmToMin(s.digestTime) ?? 420;
    const p = istParts(now);
    const digestDue = this.get("digest:last", "") !== day && p.h * 60 + p.mi >= digestMin && p.h * 60 + p.mi < digestMin + 120;
    return {
      settings: { feeds: s.feeds, newsQueries: s.newsQueries, gdeltQueries: s.gdeltQueries, gdeltOn: !!s.gdeltOn },
      history, explain: this.nextToExplain(now), gnewsPauseUntil: this.get("gnews:pauseUntil", 0), blsV1PauseUntil: this.get("blsv1:pauseUntil", 0),
      pending, budget, calendarDue: now - calLast > 2 * H, snapshot: snap, poll, digestDue,
      macroDue: now - this.get("macro:last", 0) > 2 * H,
      gdeltPauseUntil: this.get("gdelt:pauseUntil", 0),
    };
  }

  maintenance(now) {
    // 1) finalize stories that AI could not score in time -> rules-only analysis
    for (const st of this.q("SELECT id FROM stories WHERE status='pending' AND (first_seen<? OR attempts>=2)", now - 8 * MIN)) {
      this.run("UPDATE stories SET status='rules', analysis_by='rules' WHERE id=?", st.id);
      this.addTimeline(st.id, now, "analysis", "AI unavailable in time — rules-only analysis");
      this.rescore(st.id, now);
    }
    // 2) market reaction after alerts (+15m / +60m)
    for (const tbl of ["stories", "events"]) {
      for (const r of this.q(`SELECT id, gold_at_ts FROM ${tbl} WHERE gold_at_ts>? AND gold_at_ts<? AND gold_60 IS NULL`, now - 4 * H, now - 15 * MIN)) {
        const after = (from, to) => { const a = this.memTicks(GOLD).find((t) => t[0] >= from && t[0] <= to); return a ? { price: a[1] } : null; };
        const p15 = after(r.gold_at_ts + 15 * MIN, r.gold_at_ts + 30 * MIN);
        const p60 = after(r.gold_at_ts + 60 * MIN, r.gold_at_ts + 90 * MIN);
        if (p15) this.run(`UPDATE ${tbl} SET gold_15=? WHERE id=? AND gold_15 IS NULL`, p15.price, r.id);
        if (p60) this.run(`UPDATE ${tbl} SET gold_60=? WHERE id=?`, p60.price, r.id);
        else if (now - r.gold_at_ts > 3 * H) this.run(`UPDATE ${tbl} SET gold_60=-1 WHERE id=?`, r.id); // no data
      }
    }
    // 3) prune old ticks hourly
    if (now - this.get("prune:last", 0) > H) {
      this.run("DELETE FROM ticks WHERE ts<?", now - 30 * DAY);
      this.run("DELETE FROM candles WHERE ts<?", now - 380 * DAY);
      this.set("prune:last", now);
    }
  }

  pendingForAI() {
    return this.q(`SELECT id, title, snippet AS desc, quality, source_count,
        (SELECT publisher FROM articles a WHERE a.story_id=s.id ORDER BY published_at LIMIT 1) AS publisher
      FROM stories s WHERE status='pending' AND hidden=0 ORDER BY r DESC, first_seen DESC LIMIT 6`);
  }

  sourceStatus(b, now) {
    if (b.key === "gdelt:pause") { this.set("gdelt:pauseUntil", now + (b.pauseMin || 60) * MIN); return; }
    if (b.key === "gnews:pause") { this.set("gnews:pauseUntil", now + (b.pauseMin || 20) * MIN); return; }
    if (b.key === "blsv1:pause") { this.set("blsv1:pauseUntil", now + (b.pauseMin || 360) * MIN); return; }
    if (b.key === "history" && !b.ok) { const hp = this.get("hist", {}); hp.pauseUntil = now + 15 * MIN; this.set("hist", hp); }
    const m = this.M();
    const st = m.sources || (m.sources = this.get("sources", {}));
    const prev = st[b.key] || {};
    st[b.key] = { name: b.name || b.key, ok: !!b.ok, at: now, count: b.count ?? prev.count ?? 0,
      error: b.ok ? null : String(b.error || "").slice(0, 200), lastOk: b.ok ? now : prev.lastOk || null };
    // persist only when something changed state, or every 10 minutes (saves writes)
    if (prev.ok !== st[b.key].ok || prev.error !== st[b.key].error || now - (m.sourcesSaved || 0) > 10 * MIN) {
      this.set("sources", st); m.sourcesSaved = now;
    }
  }

  // ---------------- ingestion: filter -> dedupe -> cluster ----------------
  ingest(items, now) {
    const rules = this.rules();
    const paused = this.get("ai:pause", {}), live = (k) => !(paused[k]?.until > now);
    const aiOn = !!((this.env.GEMINI_API_KEY && live("gemini")) || (this.env.GROQ_API_KEY && live("groq")));
    let added = 0, merged = 0, skipped = 0;
    const recent = [...this.memStories().values()].map((r) => ({ id: r.id, tok: r.tok }));
    for (const it of items) {
      if (!it?.title || !it?.url) { skipped++; continue; }
      if (it.published_at && now - it.published_at > 24 * H) { skipped++; continue; }   // old news is not news
      const key = urlKey(it.url, it.title, it.publisher);
      if (this.one("SELECT 1 AS x FROM articles WHERE url_key=?", key)) { skipped++; continue; }
      const cls = classify(it.title, it.desc, rules);
      const quality = it.via === "official" ? "OFFICIAL" : sourceQuality(it.domain);
      if (cls.R === 0 || (cls.R < 2 && quality !== "OFFICIAL")) { skipped++; continue; }
      // Official statements on tier-1 topics (Fed, inflation, labour, banking) are always highly relevant.
      if (quality === "OFFICIAL" && CATEGORIES[cls.category]?.tier === 1) cls.R = Math.max(cls.R, 4);
      const tok = tokens(it.title);
      let best = null;
      for (const r of recent) {
        const { j, shared } = jaccard(tok, r.tok);
        if (j >= 0.45 && shared >= 3 && (!best || j > best.j)) best = { id: r.id, j };
      }
      const pub = Math.min(it.published_at || now, now);
      if (best) {
        this.run(`INSERT OR IGNORE INTO articles(story_id,url,url_key,title,publisher,domain,quality,published_at,fetched_at,via)
          VALUES(?,?,?,?,?,?,?,?,?,?)`, best.id, it.url, key, it.title, it.publisher, it.domain, quality, pub, now, it.via);
        this.onNewSource(best.id, it, quality, now);
        merged++;
      } else {
        const dir = rulesDirection(it.title, it.desc, cls.category, rules);
        const official = quality === "OFFICIAL" ? 1 : 0;
        const row = this.one(`INSERT INTO stories(title, snippet, first_seen, last_updated, category, tokens, source_count, quality,
            official, status, gold_bias, gold_conf, usd_bias, why_gold, r, analysis_by, impact)
          VALUES(?,?,?,?,?,?,1,?,?,?,?,?,?,?,?,'rules',?) RETURNING id`,
          it.title, String(it.desc || "").slice(0, 400), pub, now, cls.category, JSON.stringify(tok), quality, official,
          aiOn ? "pending" : "rules", dir.gold_bias, dir.gold_conf, dir.usd_bias, dir.why, cls.R, rulesImpact(it.title, it.desc, cls.category));
        this.run(`INSERT OR IGNORE INTO articles(story_id,url,url_key,title,publisher,domain,quality,published_at,fetched_at,via)
          VALUES(?,?,?,?,?,?,?,?,?,?)`, row.id, it.url, key, it.title, it.publisher, it.domain, quality, pub, now, it.via);
        this.addTimeline(row.id, now, "new", `First seen via ${it.publisher || it.domain || it.via}`);
        this.rescore(row.id, now, { silent: true });
        if (!aiOn) this.maybeAlertStory(row.id, now);
        recent.push({ id: row.id, tok });
        added++;
      }
    }
    return { added, merged, skipped };
  }

  onNewSource(id, it, quality, now) {
    const agg = this.one(`SELECT COUNT(DISTINCT COALESCE(NULLIF(domain,''), publisher)) AS n,
      MAX(CASE quality WHEN 'OFFICIAL' THEN 3 WHEN 'ESTABLISHED' THEN 2 ELSE 1 END) AS q FROM articles WHERE story_id=?`, id);
    const q = agg.q === 3 ? "OFFICIAL" : agg.q === 2 ? "ESTABLISHED" : "UNVERIFIED";
    const before = this.one("SELECT source_count, quality FROM stories WHERE id=?", id);
    this.run("UPDATE stories SET source_count=?, quality=?, official=?, last_updated=? WHERE id=?",
      agg.n, q, q === "OFFICIAL" ? 1 : 0, now, id);
    if (agg.n !== before.source_count) {
      this.addTimeline(id, now, "source", `+ ${it.publisher || it.domain} (${quality.toLowerCase()}) · now ${agg.n} sources`);
      this.rescore(id, now);
    }
  }

  addTimeline(id, ts, kind, note) {
    this.run("INSERT INTO timeline(story_id, ts, kind, note) VALUES(?,?,?,?)", id, ts, kind, note);
  }

  // Recompute R/I/C/F -> priority + severity, record changes, maybe alert.
  rescore(id, now, { silent = false } = {}) {
    const s = this.one("SELECT * FROM stories WHERE id=?", id);
    if (!s) return;
    const I = impactScore(s.impact, s.category, s.official);
    const C = confidenceScore(s.quality, s.source_count, s.official);
    const F = freshnessScore(s.first_seen, now);
    const R = s.r || 1;
    const { priority, severity } = severityOf(R, I, C, F);
    const changes = [];
    if (s.severity && severity !== s.severity) changes.push(`Severity ${SEV_LABEL[s.severity]} → ${SEV_LABEL[severity]}`);
    if (s.c && C !== s.c) changes.push(`Source confidence ${s.c} → ${C}`);
    this.run("UPDATE stories SET i=?, c=?, priority=?, severity=?, changed=COALESCE(?, changed) WHERE id=?",
      I, C, priority, severity, changes.length ? changes.join("; ") : null, id);
    this.memStories();
    this.syncStory({ ...s, i: I, c: C, priority, severity }, null);
    if (changes.length && !silent) this.addTimeline(id, now, "rescore", changes.join("; "));
    if (s.status !== "pending") this.maybeAlertStory(id, now);
  }

  // ---------------- AI results ----------------
  applyScores(body, now) {
    const { results = {}, ids = [], provider, errors = [] } = body;
    const day = istDay(now);
    if (provider) {
      const used = this.get("ai:" + day, {});
      used[provider] = (used[provider] || 0) + 1;
      this.set("ai:" + day, used);
    }
    if (errors.length) this.set("ai:lastErrors", { at: now, errors: errors.slice(0, 4) });
    // A key with no credits / billing problem will fail all day: stop calling it for 6h and say why.
    const pause = this.get("ai:pause", {});
    for (const e of errors) {
      const prov = /^gemini/i.test(e) ? "gemini" : /^groq/i.test(e) ? "groq" : null;
      if (prov && /HTTP 402|credits are depleted|billing|PERMISSION_DENIED|API key not valid|HTTP 401/i.test(e)) {
        pause[prov] = { until: now + 6 * H, why: /402|credit|billing/i.test(e) ? "no credits on this key (paid/prepaid project)" : "key rejected" };
      }
    }
    if (provider && pause[provider]) delete pause[provider];
    this.set("ai:pause", pause);
    let applied = 0;
    for (const id of ids) {
      const a = results[id];
      if (!a) { this.run("UPDATE stories SET attempts=attempts+1 WHERE id=?", id); continue; }
      const s = this.one("SELECT category, r FROM stories WHERE id=?", id);
      if (!s) continue;
      const category = a.category || s.category;
      const hidden = a.relevant ? 0 : 1;
      this.run(`UPDATE stories SET status='scored', analysis_by=?, category=?, hidden=?, what_happened=?, why_gold=?, why_usd=?,
          transmission=?, gold_bias=?, gold_conf=?, usd_bias=?, impact=?, confirm=?, invalidate=?, r=? WHERE id=?`,
        provider, category, hidden, a.what_happened, a.why_gold, a.why_usd, a.transmission, a.gold_bias, a.gold_conf,
        a.usd_bias, a.impact, a.confirm, a.invalidate, hidden ? 1 : s.r, id);
      this.addTimeline(id, now, "analysis", `Analysed by ${provider}: Gold ${a.gold_bias} (${a.gold_conf}), impact ${a.impact}${hidden ? " — marked not relevant" : ""}`);
      this.rescore(id, now, { silent: true });
      applied++;
    }
    return { applied };
  }

  // ---------------- alerts ----------------
  maybeAlertStory(id, now) {
    const s = this.one("SELECT * FROM stories WHERE id=?", id);
    if (!s || s.hidden || s.status === "pending") return;
    const st = this.settings();
    if (s.severity > 2 || s.severity >= s.alerted_sev) return;
    if (st.categories[s.category] === false) return;
    if (st.highOnly && s.severity !== 1) return;
    const art = this.one("SELECT url, publisher, published_at FROM articles WHERE story_id=? ORDER BY CASE quality WHEN 'OFFICIAL' THEN 0 WHEN 'ESTABLISHED' THEN 1 ELSE 2 END, published_at LIMIT 1", id);
    const upgrade = s.alerted_sev !== 9;
    const gp = this.lastPrice(GOLD);
    this.run("UPDATE stories SET alerted_sev=?, gold_at=COALESCE(gold_at, ?), gold_at_ts=COALESCE(gold_at_ts, ?) WHERE id=?",
      s.severity, gp?.price ?? null, gp ? now : null, id);
    const icon = s.severity === 1 ? "🔴" : "🟠";
    const tg = `${icon} <b>${SEV_LABEL[s.severity]}${upgrade ? " (upgraded)" : ""}</b> · Gold <b>${s.gold_bias}</b> (${(s.gold_conf || "").toLowerCase()} conf) · USD ${s.usd_bias || "MIXED"}\n` +
      `<b>${escapeHtml(s.title)}</b>\n` +
      (s.what_happened ? `What: ${escapeHtml(s.what_happened)}\n` : "") +
      (s.why_gold ? `Why Gold: ${escapeHtml(s.why_gold)}\n` : "") +
      `Impact ${s.impact || "n/a"} · ${s.source_count} source(s) · ${s.quality}\n` +
      (art ? `<a href="${escapeHtml(art.url)}">${escapeHtml(art.publisher || "source")}</a> · ${istHHMM(art.published_at)} IST\n` : "") +
      `<i>Informational, not financial advice.</i>`;
    const speak = `${s.severity === 1 ? "Breaking" : "Update"}. Gold ${String(s.gold_bias).toLowerCase()}. ${clampWords(s.title, 16)}`;
    this.run("INSERT INTO alerts(ts, kind, ref, severity, category, title, tg, speak, link) VALUES(?,?,?,?,?,?,?,?,?)",
      now, "story", String(id), s.severity, s.category, s.title, tg, speak, art?.url || null);
  }

  claimAlerts(now) {
    const st = this.settings();
    const quiet = inQuietHours(now, st.quietStart, st.quietEnd);
    const rows = this.q("SELECT * FROM alerts WHERE sent=0 ORDER BY ts LIMIT 10");
    if (rows.length) this.run(`UPDATE alerts SET sent=1 WHERE id IN (${rows.map((r) => r.id).join(",")})`);
    return rows.map((a) => {
      const isEvent = a.kind === "event";
      const telegram = !quiet && (a.severity === 1 ? st.telegramS1 : st.telegramS2);
      const speak = (isEvent ? st.speakEvents : a.severity === 1 ? st.speakS1 : st.speakS2) && !(quiet && a.severity !== 1);
      return { id: a.id, kind: a.kind, ref: a.ref, severity: a.severity, title: a.title, tg: a.tg,
        speak: speak ? a.speak : null, telegram, link: a.link };
    });
  }

  // ---------------- calendar ----------------
  upsertCalendar(events, now) {
    let n = 0;
    for (const e of events) {
      const keep = KEEP_COUNTRIES[e.country];
      if (!keep || !keep.includes(e.impact)) continue;
      const id = `${e.country}|${e.title}|${e.ts}`;
      const ex = this.one("SELECT snap_at, forecast FROM events WHERE id=?", id);
      if (!ex) {
        this.run(`INSERT INTO events(id,title,country,ts,impact,forecast,previous,updated) VALUES(?,?,?,?,?,?,?,?)`,
          id, e.title, e.country, e.ts, e.impact, e.forecast, e.previous, now);
        n++;
      } else if (!ex.snap_at) {
        const changed = ex.forecast && e.forecast && ex.forecast !== e.forecast ? `Consensus changed ${ex.forecast} → ${e.forecast} at ${istHHMM(now)} IST` : null;
        this.run("UPDATE events SET forecast=?, previous=?, impact=?, updated=?, forecast_changed=COALESCE(?, forecast_changed) WHERE id=?",
          e.forecast, e.previous, e.impact, now, changed, id);
      } else {
        this.run("UPDATE events SET previous=COALESCE(previous, ?), updated=? WHERE id=?", e.previous, now, id);
      }
    }
    this.set("cal:last", now);
    return { inserted: n };
  }

  // Freeze the consensus that existed immediately before release.
  snapshot(b, now) {
    const e = this.one("SELECT * FROM events WHERE id=?", b.id);
    if (!e || e.snap_at) return { ok: false };
    this.run("UPDATE events SET consensus=?, snap_at=?, pre_period=? WHERE id=?",
      e.forecast || null, now, b.pre_period || null, b.id);
    return { ok: true };
  }

  recordActual(b, now) {
    const e = this.one("SELECT * FROM events WHERE id=?", b.id);
    if (!e) return { ok: false, error: "event not found" };
    if (e.actual && !b.manual) return { ok: false, error: "already recorded" };
    const reg = lookup(e.title, e.country);
    const consensus = e.consensus ?? e.forecast;
    let actual = String(b.actual ?? "").trim();
    if (!actual) return { ok: false, error: "empty actual" };
    if (typeof b.actual === "number") actual = fmtValue(b.actual, reg?.unit, b.dp);
    let revised = b.revisedPrev !== undefined && b.revisedPrev !== null && Number.isFinite(+b.revisedPrev)
      ? fmtValue(+b.revisedPrev, reg?.unit, b.dp) : null;
    if (revised !== null && parseFloat(revised) === parseFloat(String(e.previous || "").replace(/[^0-9.-]/g, ""))) revised = null;
    const r = assess({ title: e.title, impact: e.impact, actual, consensus, previous: e.previous, revisedPrev: revised });
    const gp = this.lastPrice(GOLD);
    this.run(`UPDATE events SET actual=?, actual_src=?, actual_url=?, actual_at=?, revised_prev=?, surprise=?, surprise_pct=?, verdict=?,
        gold_bias=?, usd_bias=?, conf=?, explain=?, consensus=COALESCE(consensus, ?), snap_at=COALESCE(snap_at, ?),
        gold_at=?, gold_at_ts=? WHERE id=?`,
      actual, b.source || "Unknown", b.url || null, now, revised, r.surprise, r.surprise_pct, r.verdict, r.gold_bias, r.usd_bias,
      r.conf, r.explain, consensus, now, gp?.price ?? null, gp ? now : null, b.id);
    // Alert: High-impact USD releases -> S1, Medium -> S2
    if (e.country === "USD" && !e.alerted) {
      const sev = e.impact === "High" && r.verdict !== "In line" ? 1 : 2;
      const name = reg?.name || e.title;
      const tg = `${sev === 1 ? "🔴" : "🟠"} <b>DATA: ${escapeHtml(name)}</b>\n` +
        `Actual <b>${escapeHtml(actual)}</b> · Consensus ${escapeHtml(consensus || "Unavailable")} · Previous ${escapeHtml(e.previous || "—")}` +
        `${revised ? ` (rev. ${escapeHtml(revised)})` : ""}\n` +
        `${escapeHtml(r.verdict || "")}${r.gold_bias ? ` → Gold <b>${r.gold_bias}</b>, USD ${r.usd_bias}` : ""}\n` +
        `Source: ${escapeHtml(b.source || "")}\n<i>Informational, not financial advice.</i>`;
      const speak = spokenEvent(name, actual, consensus, r.verdict, r.gold_bias, r.usd_bias);
      this.run("UPDATE events SET alerted=1 WHERE id=?", b.id);
      this.run("INSERT INTO alerts(ts, kind, ref, severity, category, title, tg, speak, link) VALUES(?,?,?,?,?,?,?,?,?)",
        now, "event", b.id, sev, "data", `${name}: ${actual} vs ${consensus || "n/a"}`, tg, speak, b.url || null);
    }
    return { ok: true, ...r };
  }

  journal(b) {
    this.run("UPDATE events SET my_bias=?, my_note=? WHERE id=?", b.my_bias || null, String(b.my_note || "").slice(0, 500), b.id);
    return { ok: true };
  }

  // ---------------- market data ----------------
  recordTick(symbol, price, ts, source) {
    const p = Number(price);
    if (!Number.isFinite(p) || p <= 0) return;
    const sym = String(symbol).toUpperCase();
    this.run("INSERT INTO ticks(ts, symbol, price, source) VALUES(?,?,?,?)", ts, sym, p, source);
    if (!/daily/i.test(source)) this.pushTick(sym, ts, p);
    if (sym === GOLD && source !== "Simulated") { this.checkTrades(p, ts); if (!/daily/i.test(source)) this.addCandle(ts, p); }
  }

  // ======================= IMPACT MAP (XAUUSD) =======================
  // 15-minute XAUUSD candles kept in memory (1 year). Live TradingView ticks build them ('tv');
  // gaps and history before the feed started come from PAXG 5-minute candles shifted to the XAUUSD level ('pax').
  memCandles() {
    const m = this.M();
    if (m.candles) return m.candles;
    if (!this.get("candles:v1")) {           // one-time backfill from stored ticks
      const map = new Map();
      for (const r of this.q("SELECT ts, price FROM ticks WHERE symbol=? AND source NOT IN ('Simulated') AND source NOT LIKE '%daily%' ORDER BY ts", GOLD)) {
        const b = Math.floor(r.ts / C15) * C15, k = map.get(b);
        if (!k) map.set(b, [b, r.price, r.price, r.price, r.price]); else { k[2] = Math.max(k[2], r.price); k[3] = Math.min(k[3], r.price); k[4] = r.price; }
      }
      for (const c of map.values()) this.run("INSERT OR REPLACE INTO candles(ts,o,h,l,c,src) VALUES(?,?,?,?,?,'tv')", ...c);
      this.set("candles:v1", Date.now());
    }
    m.candles = this.q("SELECT ts, o, h, l, c, src FROM candles WHERE ts>=? ORDER BY ts", Date.now() - 372 * DAY).map((r) => [r.ts, r.o, r.h, r.l, r.c, r.src || "tv"]);
    return m.candles;
  }
  candleIdx(ts) { // first index with candle time >= ts
    const a = this.memCandles(); let lo = 0, hi = a.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (a[mid][0] < ts) lo = mid + 1; else hi = mid; }
    return lo;
  }
  addCandle(ts, p) {
    const b = Math.floor(ts / C15) * C15;
    this.run(`INSERT INTO candles(ts,o,h,l,c,src) VALUES(?,?,?,?,?,'tv') ON CONFLICT(ts) DO UPDATE SET
      o=CASE WHEN src='tv' THEN o ELSE excluded.o END, h=CASE WHEN src='tv' THEN MAX(h,excluded.h) ELSE excluded.h END,
      l=CASE WHEN src='tv' THEN MIN(l,excluded.l) ELSE excluded.l END, c=excluded.c, src='tv'`, b, p, p, p, p);
    const arr = this.M().candles;
    if (!arr) return;
    const last = arr[arr.length - 1];
    if (last && last[0] === b) {
      if (last[5] !== "tv") { last[1] = last[2] = last[3] = p; last[5] = "tv"; }
      last[2] = Math.max(last[2], p); last[3] = Math.min(last[3], p); last[4] = p;
    } else if (!last || b > last[0]) arr.push([b, p, p, p, p, "tv"]);
    else { const i = this.candleIdx(b); if (arr[i]?.[0] === b) { const c = arr[i]; if (c[5] !== "tv") { c[1] = c[2] = c[3] = p; c[5] = "tv"; } c[2] = Math.max(c[2], p); c[3] = Math.min(c[3], p); c[4] = p; } else arr.splice(i, 0, [b, p, p, p, p, "tv"]); }
  }
  // XAUUSD close of the last 15m candle that ended at or before T (null if no data nearby).
  closeAt(T, tol = 45 * MIN) {
    const a = this.memCandles();
    const i = this.candleIdx(T - C15 + 1) - 1;  // last candle with start <= T - C15
    const c = a[i];
    return c && T - (c[0] + C15) <= tol ? c[4] : null;
  }

  // Release times (UTC ms) that deserve a measured reaction: past key releases, calendar events, S1 news.
  eventTimes(from, to) {
    const set = new Set();
    for (const e of pastReleases()) if (e.ts >= from && e.ts <= to) set.add(e.ts);
    for (const r of this.q("SELECT DISTINCT ts FROM events WHERE country='USD' AND ts>=? AND ts<=?", from, to)) set.add(r.ts);
    for (const r of this.q("SELECT first_seen FROM stories WHERE severity=1 AND hidden=0 AND first_seen>=? AND first_seen<=?", from, to)) set.add(r.first_seen);
    return [...set].sort((a, b) => a - b);
  }
  memReactions() {
    const m = this.M();
    if (!m.reactions) m.reactions = new Map(this.q("SELECT * FROM reactions").map((r) => [r.ts, r]));
    return m.reactions;
  }
  // Price history chunk from the cron (5-minute PAXG candles).
  ingestHistory(b, now) {
    const hist = this.get("hist", {});
    const rows = (b.rows || []).filter((r) => r.t && r.c > 0).sort((x, y) => x.t - y.t);
    if (b.kind === "recent") hist.recentAt = now;
    if (b.kind === "back") {
      hist.oldest = b.start;
      hist.empties = rows.length ? 0 : (hist.empties || 0) + 1;
      if (hist.empties >= 3 || b.start < now - 368 * DAY) hist.done = true;
    }
    if (rows.length) hist.first = Math.min(hist.first || Infinity, rows[0].t);
    // level shift PAXG -> XAUUSD from the live gap (dollar moves are unaffected)
    const g = this.gapContext(now).symbols?.PAXGUSD?.d1;
    if (g && g.n > 20) hist.offset = -g.avg;
    const off = /PAXG/.test(b.symbol || "PAXG") ? hist.offset || 0 : 0;
    hist.symbol = b.symbol;
    this.set("hist", hist);
    if (!rows.length) return { stored: 0 };
    // 15-minute candles
    const map = new Map();
    for (const r of rows) {
      const k = Math.floor(r.t / C15) * C15, c = map.get(k);
      const o = r.o + off, h = r.h + off, l = r.l + off, cl = r.c + off;
      if (!c) map.set(k, [k, o, h, l, cl]); else { c[2] = Math.max(c[2], h); c[3] = Math.min(c[3], l); c[4] = cl; }
    }
    const arr = this.memCandles();
    for (const c of map.values()) {
      const [k, o, h, l, cl] = c.map((v, i) => (i ? +v.toFixed(2) : v));
      this.run(`INSERT INTO candles(ts,o,h,l,c,src) VALUES(?,?,?,?,?,'pax') ON CONFLICT(ts) DO UPDATE SET o=excluded.o, h=excluded.h, l=excluded.l, c=excluded.c
        WHERE candles.src='pax' AND (candles.c<>excluded.c OR candles.h<>excluded.h OR candles.l<>excluded.l OR candles.o<>excluded.o)`, k, o, h, l, cl);
      const i = this.candleIdx(k);
      if (arr[i]?.[0] === k) { if (arr[i][5] === "pax") arr[i] = [k, o, h, l, cl, "pax"]; }
      else arr.splice(i, 0, [k, o, h, l, cl, "pax"]);
    }
    // 5-minute reactions around every release / S1 headline inside this chunk
    const FIVE = 5 * MIN, by = new Map(rows.map((r) => [Math.floor(r.t / FIVE) * FIVE, r]));
    const reacts = this.memReactions();
    for (const T of this.eventTimes(rows[0].t + FIVE, rows[rows.length - 1].t)) {
      const s = Math.floor(T / FIVE) * FIVE, c0 = by.get(s), prev = by.get(s - FIVE) || by.get(s - 2 * FIVE);
      if (!c0 || !prev) continue;
      const base = prev.c, up = c0.h - base, dn = base - c0.l;
      const at = (mins) => { const c = by.get(s + mins * MIN); return c ? +(c.c - base).toFixed(2) : null; };
      const row = { ts: T, base: +(base + off).toFixed(2), x5: +(up >= dn ? up : -dn).toFixed(2), m5: +(c0.c - base).toFixed(2),
        m15: at(10), m60: at(55), m240: at(235), src: "pax" };
      const old = reacts.get(T);
      if (old && old.src === "tv") continue;
      if (old && ["x5", "m5", "m15", "m60", "m240"].every((k) => old[k] === row[k] || row[k] === null)) continue;
      for (const k of ["m15", "m60", "m240"]) if (row[k] === null && old) row[k] = old[k];
      this.run("INSERT OR REPLACE INTO reactions(ts,base,x5,m5,m15,m60,m240,src) VALUES(?,?,?,?,?,?,?,?)",
        row.ts, row.base, row.x5, row.m5, row.m15, row.m60, row.m240, row.src);
      reacts.set(T, row);
    }
    this.invalidate("impact:");
    return { stored: rows.length };
  }
  // Reaction from live TradingView ticks (last 24h), precise to the tick.
  liveReaction(T, now) {
    if (now < T + 5 * MIN) return null;
    const t = this.memTicks(GOLD);
    if (!t.length || t[0][0] > T - 10 * MIN) return null;
    let base = null, hi = -Infinity, lo = Infinity, p5 = null;
    for (const [ts, p] of t) {
      if (ts <= T) { if (T - ts <= 10 * MIN) base = p; continue; }
      if (ts > T + 5 * MIN) break;
      hi = Math.max(hi, p); lo = Math.min(lo, p); p5 = p;
    }
    if (base === null || p5 === null) return null;
    const at = (mins) => { if (now < T + mins * MIN) return null; const p = this.priceAt(GOLD, T + mins * MIN, 10 * MIN); return p ? +(p - base).toFixed(2) : null; };
    const up = hi - base, dn = base - lo;
    return { ts: T, base, x5: +(up >= dn ? up : -dn).toFixed(2), m5: +(p5 - base).toFixed(2), m15: at(15), m60: at(60), m240: at(240), src: "tv" };
  }
  reactionAt(T, now) {
    const live = now - T < DAY ? this.liveReaction(T, now) : null;
    if (live) return live;
    const r = this.memReactions().get(T);
    const base = r?.base ?? this.closeAt(T, 60 * MIN);
    if (base == null) return null;
    const mv = (mins) => { if (T + mins * MIN > now) return null; const p = this.closeAt(T + mins * MIN + C15, 30 * MIN); return p === null ? null : +(p - base).toFixed(2); };
    if (r) return { ...r, m15: r.m15 ?? mv(15), m60: r.m60 ?? mv(60), m240: r.m240 ?? mv(240) };
    return { ts: T, base, x5: null, m5: null, m15: mv(15), m60: mv(60), m240: mv(240), src: "15m" };
  }

  // ---------- Why did gold move > $100 in 24h? (any news, not only US releases) ----------
  yearBands(now) { return this.cached("bands:1y", 20 * MIN, () => bigWindows(this.memCandles(), this.candleIdx(now - 367 * DAY), 100)); }
  memNotes() {
    const m = this.M();
    if (!m.notes) m.notes = this.q("SELECT * FROM move_notes").map((r) => ({ ...r, headlines: JSON.parse(r.headlines || "[]") }));
    return m.notes;
  }
  noteFor(b) { return this.memNotes().find((n) => n.k >= b.from - 12 * H && n.k <= b.to && Math.sign(n.move) === Math.sign(b.move)) || null; }
  nextToExplain(now) {
    if (Math.floor(now / MIN) % 2 !== 1) return null;            // every other minute (Google News runs on the even ones)
    for (const b of this.yearBands(now)) {                        // newest first
      if (b.to > now - 45 * MIN) continue;                        // window still running
      const n = this.noteFor(b);
      if (n && (n.status === "done" || n.tries >= 4 || now - (n.last_try || 0) < 30 * MIN)) continue;
      return { k: n?.k ?? b.from, from: b.from, to: b.to, move: b.move, needAI: true };
    }
    return null;
  }
  // Headlines from the window -> ranked list + rules summary. Returns what the AI should read.
  saveMoveNews(b, now) {
    const notes = this.memNotes();
    let n = notes.find((x) => x.k === b.k);
    if (!n) { n = { k: b.k, to_ts: b.to, move: b.move, status: "pending", tries: 0, headlines: [] }; notes.push(n); }
    n.tries++; n.last_try = now; n.to_ts = b.to; n.move = b.move;
    const up = b.move > 0;
    const seen = [];
    const cand = [...(b.items || [])];
    // plus our own stored stories from that window (any category)
    for (const s of this.q(`SELECT title, first_seen AS published_at, (SELECT publisher FROM articles a WHERE a.story_id=s.id LIMIT 1) AS publisher,
        (SELECT url FROM articles a WHERE a.story_id=s.id LIMIT 1) AS url FROM stories s WHERE first_seen>=? AND first_seen<=? AND hidden=0 AND severity<=3 LIMIT 40`, b.from - 12 * H, b.to)) cand.push(s);
    const ranked = [];
    for (const it of cand) {
      const title = String(it.title || "").trim();
      if (!title || title.length < 20) continue;
      const tok = tokens(title);
      if (seen.some((x) => jaccard(x, tok).j >= 0.5)) continue;
      seen.push(tok);
      const t = " " + title.toLowerCase() + " ";
      const cls = classify(title, "", this.rules());
      let score = cls.R;
      if (/\b(gold|bullion|xau|precious metals?)\b/.test(t)) score += 2;
      if (/ (as|after|amid|on|following|despite|over) /.test(t)) score += 2;
      if (DRIVER_RE.test(t)) score += 3;
      const rise = /\b(jump|jumps|rise|rises|rose|rall(y|ies|ied)|surge|surges|soar|soars|climb|climbs|gain|gains|record|highs?|spike|spikes|rebound)/.test(t);
      const fall = /\b(fall|falls|fell|drop|drops|slide|slides|slump|slumps|tumble|tumbles|plunge|plunges|sink|sinks|retreat|retreats|loses|lower|crash|selloff|sell-off)/.test(t);
      const goldDir = /\b(gold|bullion|xau)\b/.test(t) && (rise !== fall) ? (rise ? 1 : -1) : 0;
      if (goldDir) score += goldDir === (up ? 1 : -1) ? 4 : -4;
      if (score < 4) continue;
      ranked.push({ title, url: it.url || null, publisher: it.publisher || it.domain || "", ts: it.published_at || null, score, category: cls.category || null });
    }
    ranked.sort((x, y) => y.score - x.score || (x.ts || 0) - (y.ts || 0));
    n.headlines = ranked.slice(0, 8);
    if (n.headlines.length) {
      const top = n.headlines[0];
      const clause = causeOf(top.title);
      n.driver = clause ? clause.slice(0, 60) : (CATEGORIES[top.category]?.label || "News flow");
      n.summary = `Gold ${up ? "rose" : "fell"} $${Math.abs(b.move)} in 24 hours. Most likely driver from that day's news: ${clause ? `“${clause}”` : `“${top.title}”`}` +
        `${top.publisher ? ` (${top.publisher})` : ""}.` + (n.headlines[1] ? ` Also in the news: “${n.headlines[1].title}”.` : "");
      n.by = "rules"; n.status = "done";
    } else {
      n.summary = b.error ? `News search failed (${b.error}) — will retry.` : `No clear news cause found for this window — the move may have come from flows, positioning or a technical break.`;
      n.status = b.error ? "pending" : (n.tries >= 3 ? "done" : "pending"); n.by = "rules";
    }
    n.at = now;
    this.run(`INSERT OR REPLACE INTO move_notes(k,to_ts,move,status,tries,last_try,headlines,driver,summary,by,at) VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      n.k, n.to_ts, n.move, n.status, n.tries, n.last_try, JSON.stringify(n.headlines), n.driver || null, n.summary, n.by, n.at);
    this.invalidate("impact:");
    if (!n.headlines.length) return { k: n.k, facts: null };
    const fmt = (ms) => new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC";
    const facts = `Gold (XAUUSD) moved ${b.move > 0 ? "+" : "-"}$${Math.abs(b.move)} between ${fmt(b.from)} and ${fmt(b.to)}.\nHeadlines from that window (best matches first):\n` +
      n.headlines.map((h, i) => `${i + 1}. ${h.title}${h.publisher ? ` — ${h.publisher}` : ""}${h.ts ? ` (${fmt(h.ts)})` : ""}`).join("\n");
    return { k: n.k, facts };
  }
  saveMoveAI(b, now) {
    const n = this.memNotes().find((x) => x.k === b.k);
    if (!n || !b.summary) return { ok: false };
    n.summary = b.summary; n.driver = b.driver || n.driver; n.by = b.used || "ai"; n.at = now; n.status = "done";
    if (b.used) { const day = istDay(now), used = this.get("ai:" + day, {}); used[b.used] = (used[b.used] || 0) + 1; this.set("ai:" + day, used); }
    this.run("UPDATE move_notes SET summary=?, driver=?, by=?, at=?, status='done' WHERE k=?", n.summary, n.driver, n.by, now, n.k);
    this.invalidate("impact:");
    return { ok: true };
  }

  impact(range, mode, now) {
    const span = { "1d": DAY, "1w": 7 * DAY, "1m": 31 * DAY, "3m": 92 * DAY, "6m": 183 * DAY, "1y": 366 * DAY }[range];
    const from = now - span;
    const bar = { "1d": C15, "1w": C15, "1m": H, "3m": H, "6m": 4 * H, "1y": 4 * H }[range];
    const all = this.memCandles();
    const out = [];
    for (let i = this.candleIdx(from); i < all.length; i++) {
      const c = all[i], b = Math.floor(c[0] / bar) * bar, last = out[out.length - 1];
      if (last && last.t === b) { last.h = Math.max(last.h, c[2]); last.l = Math.min(last.l, c[3]); last.c = c[4]; }
      else out.push({ t: b, o: c[1], h: c[2], l: c[3], c: c[4] });
    }
    for (const c of out) { c.o = +c.o.toFixed(2); c.h = +c.h.toFixed(2); c.l = +c.l.toFixed(2); c.c = +c.c.toFixed(2); }
    const BIG = 25;
    const isBig = (r) => r && (r.x5 != null ? Math.abs(r.x5) >= BIG : r.m15 != null && Math.abs(r.m15) >= BIG);
    // ---- releases: stored calendar (live) + built-in history, merged by time ----
    const evs = new Map();
    for (const e of pastReleases()) if (e.ts >= from && e.ts <= now) evs.set(e.title + "|" + e.ts, e);
    for (const e of this.q("SELECT * FROM events WHERE country='USD' AND ts>=? AND ts<=? AND actual IS NOT NULL", from, now)) {
      const dup = [...evs.keys()].find((k) => k.startsWith(e.title + "|") && Math.abs(+k.split("|")[1] - e.ts) < 3 * H);
      if (dup) evs.delete(dup);
      evs.set(e.title + "|" + e.ts, e);
    }
    const groups = new Map();
    for (const e of evs.values()) {
      const reg = lookup(e.title, "USD");
      const a = e.verdict ? e : { ...e, ...assess({ title: e.title, impact: e.impact, actual: e.actual, consensus: e.consensus ?? e.forecast, previous: e.previous }) };
      const g = groups.get(e.ts) || []; g.push({ ...a, name: reg?.name || e.title, reg }); groups.set(e.ts, g);
    }
    const pins = [];
    for (const [ts, list] of groups) {
      const lead = [...list].sort((x, y) => (KEY_FAMILY.has(familyOf(y.name)) - KEY_FAMILY.has(familyOf(x.name))) ||
        ((y.gold_bias && y.gold_bias !== "NEUTRAL") - (x.gold_bias && x.gold_bias !== "NEUTRAL")) ||
        Math.abs(y.surprise_pct ?? y.surprise ?? 0) - Math.abs(x.surprise_pct ?? x.surprise ?? 0))[0];
      const fam = familyOf(lead.name), key = KEY_FAMILY.has(fam);
      if (!key && !list.some((e) => e.impact === "High" || e.impact === "Medium")) continue;
      const r = this.reactionAt(ts, now), big = isBig(r);
      if (!(big || (mode === "all" && key))) continue;
      pins.push({ kind: "data", ts, family: fam, key, big, title: fam === "Other" ? lead.name : familyTitle(lead.name),
        bias: lead.gold_bias || null, verdict: lead.verdict || null,
        lines: list.map((e) => ({ name: e.name, actual: e.actual, consensus: e.consensus ?? e.forecast ?? null, previous: e.previous ?? null, verdict: e.verdict || null })),
        reaction: r, why: whyData(lead, list, r) });
    }
    // ---- big headlines (S1 news) that moved gold >= $25 in 5 min ----
    for (const s of this.q("SELECT id, title, first_seen, gold_bias, gold_conf, why_gold, category FROM stories WHERE severity=1 AND hidden=0 AND first_seen>=? ORDER BY priority DESC LIMIT 200", from)) {
      if ([...groups.keys()].some((t) => Math.abs(t - s.first_seen) < 30 * MIN)) continue;
      const r = this.reactionAt(s.first_seen, now);
      if (!isBig(r)) continue;
      pins.push({ kind: "news", id: s.id, ts: s.first_seen, family: "Major news", big: true, title: s.title, bias: s.gold_bias, conf: s.gold_conf,
        category: CATEGORIES[s.category]?.label || s.category, reaction: r, why: whyNews(s, r) });
    }
    pins.sort((a, b) => b.ts - a.ts);
    for (const p of pins) {
      const mv = p.reaction?.x5 ?? p.reaction?.m15;
      p.matched = mv == null || !["BULLISH", "BEARISH"].includes(p.bias) ? null : (p.bias === "BULLISH") === (mv > 0);
    }
    // ---- 24-hour windows where gold moved more than $100 ----
    const bands = bigWindows(all, this.candleIdx(from - DAY), 100).filter((w) => w.to >= from).map((w) => ({
      ...w, pins: pins.filter((p) => p.ts >= w.from - H && p.ts <= w.to).map((p) => p.title).slice(0, 4),
      note: (() => { const n = this.noteFor(w); return n ? { status: n.status, driver: n.driver, summary: n.summary, by: n.by, headlines: n.headlines.slice(0, 4) } : null; })() }));
    // ---- upcoming US releases (7 days) ----
    const up = new Map();
    for (const e of this.q("SELECT * FROM events WHERE country='USD' AND ts>? AND ts<? ORDER BY ts", now, now + 7 * DAY)) {
      const name = lookup(e.title, e.country)?.name || e.title, fam = familyOf(name);
      if (e.impact !== "High" && !KEY_FAMILY.has(fam)) continue;
      const g = up.get(e.ts) || { ts: e.ts, family: fam, title: fam === "Other" ? name : familyTitle(name), lines: [] };
      g.lines.push({ name, consensus: e.consensus ?? e.forecast ?? null, previous: e.previous });
      up.set(e.ts, g);
    }
    // ---- how hard each family moves gold: every release in the last year, not just the filtered pins ----
    const sens = this.cached("impact:sens", 600e3, () => {
      const acc = {};
      const seen = new Set();
      const yr = [...pastReleases(), ...this.q("SELECT title, ts, gold_bias FROM events WHERE country='USD' AND impact='High' AND actual IS NOT NULL AND ts>=?", now - 366 * DAY)];
      for (const e of yr) {
        const fam = familyOf(lookup(e.title, "USD")?.name || e.title);
        if (fam === "Other" || seen.has(fam + e.ts)) continue;
        seen.add(fam + e.ts);
        const r = this.reactionAt(e.ts, now), mv = r?.x5 ?? null;
        if (mv == null) continue;
        const f = acc[fam] = acc[fam] || { family: fam, n: 0, sum: 0, big: 0, max: 0 };
        f.n++; f.sum += Math.abs(mv); f.big += Math.abs(mv) >= BIG ? 1 : 0; f.max = Math.max(f.max, Math.abs(mv));
      }
      return Object.values(acc).map((f) => ({ family: f.family, n: f.n, avg: +(f.sum / f.n).toFixed(1), max: +f.max.toFixed(0), bigPct: Math.round(f.big / f.n * 100) }))
        .sort((a, b) => b.avg - a.avg);
    });
    const hist = this.get("hist", {});
    const tv = all.find((c) => c[5] === "tv");
    return { range, mode, bar, now, candles: out, pins, bands, upcoming: [...up.values()], sensitivity: sens, threshold: BIG,
      dataSince: all[0]?.[0] ?? null, liveSince: tv?.[0] ?? null,
      history: { symbol: hist.symbol || null, oldest: hist.first || null, done: !!hist.done, offset: hist.offset ?? null } };
  }

  // ======================= TRADE ALERTS =======================
  // All levels are XAUUSD. PAXG/XAUT levels = XAUUSD level + that token's gap to gold (token − gold).
  tradeOut(t, now) {
    const conv = (gap) => (gap === null || gap === undefined ? null : {
      gap: +gap.toFixed(2), entry: +(t.entry + gap).toFixed(2), sl: +(t.sl + gap).toFixed(2), tp: t.tp ? +(t.tp + gap).toFixed(2) : null });
    const risk = Math.abs(t.entry - t.sl), reward = t.tp ? Math.abs(t.tp - t.entry) : null;
    return { ...t, risk: +risk.toFixed(2), reward: reward === null ? null : +reward.toFixed(2),
      rr: reward === null || !risk ? null : +(reward / risk).toFixed(2), paxg: conv(t.gap_paxg), xaut: conv(t.gap_xaut) };
  }

  listTrades(now) {
    const open = this.q("SELECT * FROM trades WHERE status IN ('PENDING','ACTIVE') ORDER BY ts DESC").map((t) => this.tradeOut(t, now));
    const closed = this.q("SELECT * FROM trades WHERE status NOT IN ('PENDING','ACTIVE') AND ts>? ORDER BY COALESCE(closed_at, ts) DESC LIMIT 15", now - 14 * DAY)
      .map((t) => this.tradeOut(t, now));
    const gold = this.lastPrice(GOLD);
    return { now, open, closed, gold: gold ? { price: gold.price, ts: gold.ts } : null };
  }

  createTrade(b, now) {
    const side = String(b.side || "").toUpperCase();
    const entry = +b.entry, sl = +b.sl, tp = b.tp === "" || b.tp === null || b.tp === undefined ? null : +b.tp;
    if (!["LONG", "SHORT"].includes(side)) return { ok: false, error: "Choose LONG or SHORT." };
    if (!(entry > 0)) return { ok: false, error: "Entry price is required." };
    if (!(sl > 0)) return { ok: false, error: "Stop loss is required." };
    if (tp !== null && !(tp > 0)) return { ok: false, error: "Take profit must be a price (or leave it empty)." };
    if (side === "LONG" && !(sl < entry)) return { ok: false, error: "For a LONG, stop loss must be BELOW entry." };
    if (side === "SHORT" && !(sl > entry)) return { ok: false, error: "For a SHORT, stop loss must be ABOVE entry." };
    if (tp !== null && side === "LONG" && !(tp > entry)) return { ok: false, error: "For a LONG, take profit must be ABOVE entry." };
    if (tp !== null && side === "SHORT" && !(tp < entry)) return { ok: false, error: "For a SHORT, take profit must be BELOW entry." };
    const gold = this.lastPrice(GOLD);
    const cur = gold && now - gold.ts < 10 * MIN ? gold.price : null;
    // Token gaps: live prices sent by the Worker, else the latest stored minute prices.
    const gapOf = (sym) => {
      const live = Number(b.tokens?.[sym]);
      const tok = Number.isFinite(live) && live > 0 ? live : this.lastPrice(sym)?.price;
      return tok && gold ? +(tok - gold.price).toFixed(2) : null;
    };
    const market = cur === null || Math.abs(cur - entry) <= Math.max(0.5, entry * 0.0002);
    const row = this.one(`INSERT INTO trades(ts, side, entry, sl, tp, note, status, created_price, gap_paxg, gap_xaut, triggered_at, sl_orig, updated)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING *`, now, side, entry, sl, tp, String(b.note || "").slice(0, 200),
      market ? "ACTIVE" : "PENDING", cur, gapOf("PAXGUSD"), gapOf("XAUTUSD"), market ? now : null, sl, now);
    const t = this.tradeOut(row, now);
    this.notifyTrade("NEW", t, now);
    return { ok: true, trade: t };
  }

  updateTrade(b, now) {
    const t0 = this.one("SELECT * FROM trades WHERE id=?", +b.id);
    if (!t0) return { ok: false, error: "Trade not found." };
    const open = ["PENDING", "ACTIVE"].includes(t0.status);
    if (!open) return { ok: false, error: "Trade is already closed." };
    const gold = this.lastPrice(GOLD);
    const dir = t0.side === "LONG" ? 1 : -1;
    switch (b.action) {
      case "cancel":
        this.run("UPDATE trades SET status='CANCELLED', closed_at=?, updated=? WHERE id=?", now, now, t0.id);
        this.notifyTrade("CANCELLED", this.tradeOut(this.one("SELECT * FROM trades WHERE id=?", t0.id), now), now);
        break;
      case "close": {
        const px = +b.price > 0 ? +b.price : gold?.price;
        if (!px) return { ok: false, error: "No live gold price — enter the close price." };
        if (t0.status === "PENDING") return { ok: false, error: "Trade never triggered — use Cancel." };
        const res = +((px - t0.entry) * dir).toFixed(2);
        this.run("UPDATE trades SET status='CLOSED', closed_at=?, close_price=?, result=?, updated=? WHERE id=?", now, px, res, now, t0.id);
        this.notifyTrade("CLOSED", this.tradeOut(this.one("SELECT * FROM trades WHERE id=?", t0.id), now), now);
        break;
      }
      case "be": case "sl": {
        const nsl = b.action === "be" ? t0.entry : +b.price;
        if (!(nsl > 0)) return { ok: false, error: "Enter the new stop price." };
        if (gold && (dir === 1 ? nsl >= gold.price : nsl <= gold.price) && t0.status === "ACTIVE")
          return { ok: false, error: `That stop is already beyond the current price (${gold.price}).` };
        this.run("UPDATE trades SET sl=?, updated=? WHERE id=?", nsl, now, t0.id);
        this.notifyTrade(b.action === "be" ? "BE" : "SL_MOVED", this.tradeOut(this.one("SELECT * FROM trades WHERE id=?", t0.id), now), now);
        break;
      }
      case "tp": {
        const ntp = b.price === "" || b.price === null ? null : +b.price;
        if (ntp !== null && (dir === 1 ? ntp <= t0.entry : ntp >= t0.entry)) return { ok: false, error: "Take profit is on the wrong side of entry." };
        this.run("UPDATE trades SET tp=?, updated=? WHERE id=?", ntp, now, t0.id);
        this.notifyTrade("TP_MOVED", this.tradeOut(this.one("SELECT * FROM trades WHERE id=?", t0.id), now), now);
        break;
      }
      default: return { ok: false, error: "Unknown action." };
    }
    return { ok: true, trade: this.tradeOut(this.one("SELECT * FROM trades WHERE id=?", t0.id), now) };
  }

  // Runs on every live XAUUSD tick: trigger pending entries, detect TP / SL.
  checkTrades(price, ts) {
    const now = Date.now();
    for (const t of this.q("SELECT * FROM trades WHERE status IN ('PENDING','ACTIVE')")) {
      if (t.status === "PENDING") {
        const fromAbove = (t.created_price ?? price) > t.entry;
        if (fromAbove ? price <= t.entry : price >= t.entry) {
          this.run("UPDATE trades SET status='ACTIVE', triggered_at=?, updated=? WHERE id=?", ts, now, t.id);
          this.notifyTrade("TRIGGERED", this.tradeOut({ ...t, status: "ACTIVE", triggered_at: ts }, now), now, price);
        }
        continue;
      }
      const long = t.side === "LONG";
      const slHit = long ? price <= t.sl : price >= t.sl;
      const tpHit = t.tp !== null && (long ? price >= t.tp : price <= t.tp);
      if (slHit || tpHit) {
        const lvl = slHit ? t.sl : t.tp;
        const res = +((lvl - t.entry) * (long ? 1 : -1)).toFixed(2);
        const status = slHit ? (Math.abs(t.sl - t.entry) < 0.01 ? "BREAKEVEN" : "SL_HIT") : "TP_HIT";
        this.run("UPDATE trades SET status=?, closed_at=?, close_price=?, result=?, updated=? WHERE id=?", status, ts, lvl, res, now, t.id);
        this.notifyTrade(status, this.tradeOut({ ...t, status, close_price: lvl, result: res, closed_at: ts }, now), now, price);
      }
    }
  }

  notifyTrade(kind, t, now, price = null) {
    const f = (v) => (v === null || v === undefined ? "—" : Number(v).toFixed(2));
    const side = t.side === "LONG" ? "LONG" : "SHORT";
    const icon = { NEW: t.side === "LONG" ? "🟢" : "🔴", TRIGGERED: "⚡", TP_HIT: "✅", SL_HIT: "🛑", BREAKEVEN: "⚪", CLOSED: "🔒",
      CANCELLED: "✖", BE: "🔧", SL_MOVED: "🔧", TP_MOVED: "🔧" }[kind] || "•";
    const head = {
      NEW: `TRADE ALERT · ${side} GOLD`, TRIGGERED: `ENTRY TRIGGERED · ${side} GOLD`, TP_HIT: `TAKE PROFIT HIT · ${side} +$${f(t.result)}`,
      SL_HIT: `STOP LOSS HIT · ${side} −$${f(Math.abs(t.result))}`, BREAKEVEN: `STOPPED AT BREAKEVEN · ${side}`,
      CLOSED: `CLOSED · ${side} ${t.result >= 0 ? "+" : "−"}$${f(Math.abs(t.result))}`, CANCELLED: `CANCELLED · ${side} trade #${t.id}`,
      BE: `STOP MOVED TO BREAKEVEN · ${side}`, SL_MOVED: `STOP MOVED · ${side}`, TP_MOVED: `TARGET UPDATED · ${side}`,
    }[kind];
    const row = (name, e, s2, t2, gap) => `<code>${name.padEnd(8)}</code> Entry <b>${f(e)}</b> · SL <b>${f(s2)}</b>${t2 !== undefined ? ` · TP <b>${t2 === null ? "—" : f(t2)}</b>` : ""}${gap !== undefined && gap !== null ? ` <i>(gap ${gap >= 0 ? "+" : ""}${f(gap)})</i>` : ""}`;
    const lines = [`${icon} <b>${escapeHtml(head)}</b>`];
    if (["NEW", "TRIGGERED", "BE", "SL_MOVED", "TP_MOVED"].includes(kind)) {
      if (kind === "NEW") lines.push(t.status === "PENDING" ? `Pending — triggers when gold reaches <b>${f(t.entry)}</b>${t.created_price ? ` (now ${f(t.created_price)})` : ""}` : "Market entry — active now");
      lines.push(row("XAUUSD", t.entry, t.sl, t.tp));
      if (t.paxg) lines.push(row("PAXGUSD", t.paxg.entry, t.paxg.sl, t.paxg.tp, t.paxg.gap));
      if (t.xaut) lines.push(row("XAUTUSD", t.xaut.entry, t.xaut.sl, t.xaut.tp, t.xaut.gap));
      lines.push(`Risk $${f(t.risk)}${t.reward !== null ? ` · Reward $${f(t.reward)} · R:R 1:${t.rr}` : ""}`);
      if (t.note && kind === "NEW") lines.push(`📝 ${escapeHtml(t.note)}`);
    } else if (t.close_price) {
      lines.push(`Entry ${f(t.entry)} → ${f(t.close_price)} (XAUUSD)`);
    }
    lines.push(`<i>Trade #${t.id} · ${istHHMM(now)} IST · Not financial advice.</i>`);
    const sp = (v) => spokenPrice(v);
    const sideW = side.toLowerCase();
    const speak = {
      NEW: `Trade alert. ${sideW} gold. Entry ${sp(t.entry)}. Stop ${sp(t.sl)}.${t.tp ? ` Target ${sp(t.tp)}.` : ""}${t.status === "PENDING" ? " Pending." : ""}`,
      TRIGGERED: `Entry triggered. ${sideW} gold at ${sp(t.entry)}.`, TP_HIT: `Target hit. ${sideW} gold, plus ${Math.round(t.result)} dollars.`,
      SL_HIT: `Stop loss hit. ${sideW} gold.`, BREAKEVEN: `Stopped at breakeven.`, CLOSED: `Trade closed. ${sideW} gold.`,
      CANCELLED: `${sideW} trade cancelled.`, BE: `Stop moved to breakeven.`, SL_MOVED: `Stop moved to ${sp(t.sl)}.`,
      TP_MOVED: t.tp ? `Target moved to ${sp(t.tp)}.` : `Target removed.`,
    }[kind];
    const payload = { kind, head, trade: t, price, ts: now };
    const env = this.env;
    this.ctx.waitUntil((async () => {
      try { await sendTelegram(env, lines.join("\n")); } catch (e) { this.sourceStatus({ key: "telegram", name: "Telegram delivery", ok: false, error: e.message }, Date.now()); }
      try {
        await env.HUB.get(env.HUB.idFromName("main")).fetch("https://squawk/internal/announce", {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ trade: payload, tradeSpeak: speak }) });
      } catch {}
    })());
  }
  recordMacro(b, now) {
    if (b.done) { this.set("macro:last", now); return; }
    const sym = String(b.symbol || "").toUpperCase();
    if (!sym) return;
    if (b.date) {
      // Daily close: one tick per observation date (deduped), never later than now
      const ts = Math.min(Date.parse(`${b.date}T${b.time || "21:00:00"}Z`), now);
      if (!this.one("SELECT 1 AS x FROM ticks WHERE symbol=? AND ts=? AND source=?", sym, ts, b.source))
        this.recordTick(sym, b.price, ts, b.source || "daily");
    } else {
      this.recordTick(sym, b.price, b.ts || now, b.source || "TradingView");
    }
  }

  quote(symbol, now, liveFor = 2 * H) {
    const last = this.lastPrice(symbol);
    if (!last) return null;
    let ref = this.lastPrice(symbol, last.ts - 20 * H), since = "~24h";
    if (!ref) {   // feed younger than a day: compare with the first tick we have (if at least 1h old)
      const first = this.one("SELECT ts, price FROM ticks WHERE symbol=? AND ts>=? AND source NOT LIKE '%daily%' ORDER BY ts LIMIT 1", symbol, now - DAY);
      if (first && last.ts - first.ts >= H) { ref = first; since = "since " + istHHMM(first.ts) + " IST"; }
    }
    const daily = /daily/i.test(String(last.source));
    // compare with the previous observation from the same kind of source
    const prevSame = daily ? this.one("SELECT price FROM ticks WHERE symbol=? AND source=? AND ts<? ORDER BY ts DESC LIMIT 1", symbol, last.source, last.ts) : ref;
    const live = !daily && now - last.ts < liveFor;
    return { symbol, label: MACRO_LABEL[symbol] || symbol, price: last.price, ts: last.ts, source: last.source,
      status: live ? "Live" : daily ? "Daily close (delayed)" : "Stale", vs: daily ? "prev day" : since,
      chg: prevSame ? +(last.price - prevSame.price).toFixed(symbol === GOLD ? 2 : 3) : null };
  }

  snapshotData(now) {
    const gold = this.quote(GOLD, now, 30 * MIN);
    if (gold) {
      const pts = this.memTicks(GOLD).filter((t) => t[0] >= now - 12 * H).map((t) => t[1]);
      gold.range12h = pts.length ? { lo: Math.min(...pts), hi: Math.max(...pts) } : null;
    }
    const pick = (a, b) => this.quote(a, now) || this.quote(b, now);
    const dxy = pick("DXY", "DTWEXBGS");
    const y10 = pick("US10Y", "DGS10");
    const y2 = pick("US02Y", "DGS2");
    const real = this.quote("DFII10", now);
    let mood = { label: "Unavailable", why: "Needs a Gold change and a US10Y change (Treasury data loads within a few minutes)." };
    if (gold?.chg != null && y10?.chg != null) {
      const g = gold.chg, y = y10.chg, d = dxy?.chg;
      if (g > 0 && y < 0) mood = { label: "Risk-off", why: "Gold up while yields fall: haven demand / softer rate expectations." };
      else if (g < 0 && y > 0) mood = { label: "Risk-on / rates pressure", why: "Gold down while yields rise: rate pressure on non-yielding Gold." };
      else if (g > 0 && y > 0) mood = { label: "Mixed", why: "Gold up despite higher yields: haven bid or flow demand outweighing rates." };
      else mood = { label: "Mixed", why: "Gold down despite lower yields: USD strength, liquidation or profit-taking." };
      if (d != null) mood.why += ` USD index ${d >= 0 ? "up" : "down"} ${Math.abs(d)}.`;
    }
    return { gold, dxy, y10, y2, real, mood, session: sessionName(now) };
  }

  // ---------------- read APIs ----------------
  storyOut(s, now) {
    const F = freshnessScore(s.first_seen, now);
    const top = this.one(`SELECT url, publisher, domain, published_at FROM articles WHERE story_id=?
      ORDER BY CASE quality WHEN 'OFFICIAL' THEN 0 WHEN 'ESTABLISHED' THEN 1 ELSE 2 END, published_at LIMIT 1`, s.id);
    const move = (p) => (p && p > 0 && s.gold_at ? +(p - s.gold_at).toFixed(2) : null);
    return {
      id: s.id, title: s.title, first_seen: s.first_seen, last_updated: s.last_updated, category: s.category,
      category_label: CATEGORIES[s.category]?.label || s.category, source_count: s.source_count, quality: s.quality,
      status: s.status, analysis_by: s.analysis_by, what_happened: s.what_happened, why_gold: s.why_gold, why_usd: s.why_usd,
      transmission: s.transmission, gold_bias: s.gold_bias, gold_conf: s.gold_conf, usd_bias: s.usd_bias, impact: s.impact,
      confirm: s.confirm, invalidate: s.invalidate, severity: s.severity, changed: s.changed, hidden: !!s.hidden,
      score: { R: s.r, I: s.i, F, C: s.c, priority: (s.r || 0) * (s.i || 0) * F * (s.c || 0) },
      link: top?.url, publisher: top?.publisher || top?.domain, published_at: top?.published_at,
      reaction: s.gold_at ? { at: s.gold_at, m15: move(s.gold_15), m60: move(s.gold_60) } : null,
    };
  }

  news(sp, now) {
    const where = ["hidden=0"], b = [];
    if (sp.get("hidden") === "1") where[0] = "1=1";
    const sev = (sp.get("sev") || "").split(",").map(Number).filter(Boolean);
    if (sev.length) where.push(`severity IN (${sev.join(",")})`);
    if (sp.get("cat")) { where.push("category=?"); b.push(sp.get("cat")); }
    if (sp.get("bias")) { where.push("gold_bias=?"); b.push(sp.get("bias").toUpperCase()); }
    if (sp.get("q")) { where.push("title LIKE ?"); b.push("%" + sp.get("q").slice(0, 80) + "%"); }
    if (sp.get("before")) { where.push("last_updated<?"); b.push(+sp.get("before")); }
    if (sp.get("from")) { where.push("first_seen>=?"); b.push(+sp.get("from")); }
    if (sp.get("to")) { where.push("first_seen<?"); b.push(+sp.get("to")); }
    const limit = Math.min(+sp.get("limit") || 30, 100);
    const order = sp.get("sort") === "priority" ? "priority DESC, last_updated DESC" : "last_updated DESC";
    const rows = this.q(`SELECT * FROM stories WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT ${limit}`, ...b);
    return { stories: rows.map((s) => this.storyOut(s, now)), total: this.cached("count", 1800e3, () => this.one("SELECT COUNT(*) AS n FROM stories WHERE hidden=0").n) };
  }

  story(id, now) {
    const s = this.one("SELECT * FROM stories WHERE id=?", id);
    if (!s) return { error: "not found" };
    return {
      ...this.storyOut(s, now),
      articles: this.q("SELECT url, title, publisher, domain, quality, published_at, via FROM articles WHERE story_id=? ORDER BY published_at", id),
      timeline: this.q("SELECT ts, kind, note FROM timeline WHERE story_id=? ORDER BY ts", id),
      related: this.q(`SELECT id, title, gold_bias, severity, first_seen FROM stories WHERE id<>? AND category=? AND hidden=0
        AND first_seen>? ORDER BY first_seen DESC LIMIT 5`, id, s.category, s.first_seen - 3 * DAY),
    };
  }

  eventOut(e) {
    const reg = lookup(e.title, e.country);
    const move = (p) => (p && p > 0 && e.gold_at ? +(p - e.gold_at).toFixed(2) : null);
    const auto = !!reg?.src && (reg.src.type !== "fred" || !!this.env.FRED_API_KEY);
    return { ...e, name: reg?.name || e.title, has_source: auto, consensus: e.consensus ?? null,
      reaction: e.gold_at ? { at: e.gold_at, m15: move(e.gold_15), m60: move(e.gold_60) } : null };
  }

  calendar(sp, now) {
    const from = +sp.get("from") || now - DAY, to = +sp.get("to") || now + 7 * DAY;
    return { events: this.q("SELECT * FROM events WHERE ts>=? AND ts<? ORDER BY ts", from, to).map((e) => this.eventOut(e)),
      lastFetch: this.get("cal:last", null) };
  }

  topStories(now, n = 10) {
    return this.cached("top:" + n, 90e3, () => {
      const ranked = [...this.memStories().values()].filter((s) => !s.hidden && s.first_seen > now - DAY)
        .map((s) => ({ id: s.id, sev: s.severity || 4, p: (s.r || 0) * (s.i || 0) * freshnessScore(s.first_seen, now) * (s.c || 0) }))
        .sort((a, b) => b.p - a.p || a.sev - b.sev).slice(0, n);
      if (!ranked.length) return [];
      const rows = this.q(`SELECT * FROM stories WHERE id IN (${ranked.map(() => "?").join(",")})`, ...ranked.map((r) => r.id));
      const byId = new Map(rows.map((r) => [r.id, r]));
      return ranked.map((r) => byId.get(r.id)).filter(Boolean).map((s) => this.storyOut(s, now));
    });
  }

  watchList(now) {
    const st = this.settings();
    const out = [];
    for (const e of this.q("SELECT * FROM events WHERE ts>=? AND ts<? AND impact='High' ORDER BY ts LIMIT 8", now, now + DAY)) {
      out.push({ kind: "event", ts: e.ts, text: `${e.country} ${lookup(e.title, e.country)?.name || e.title} at ${istHHMM(e.ts)} IST` +
        ` — consensus ${e.consensus ?? e.forecast ?? "Unavailable"}, previous ${e.previous || "—"}` });
    }
    for (const s of [...this.memStories().values()].filter((x) => !x.hidden && x.severity <= 2 && x.last_updated > now - 6 * H)
      .sort((a, b) => a.severity - b.severity || b.last_updated - a.last_updated).slice(0, 4)) {
      out.push({ kind: "story", id: s.id, text: `Developing (${SEV_LABEL[s.severity]}): ${s.title} — Gold ${s.gold_bias}` });
    }
    for (const lv of st.levels || []) {
      const v = Number(lv.price ?? lv);
      if (Number.isFinite(v)) out.push({ kind: "level", text: `Your level ${v.toFixed(2)}${lv.note ? " — " + lv.note : ""} (user-entered)` });
    }
    return out;
  }

  // ---------- Gold-token gaps: token price minus spot gold (XAUUSD from the squawk feed) ----------
  gapContext(now) {
    return this.cached("gapctx", 60e3, () => {
      const g = this.memTicks(GOLD), last = g[g.length - 1];
      const out = { gold: last ? { price: last[1], ts: last[0], source: "TradingView" } : null, symbols: {} };
      for (const sym of ["PAXGUSD", "XAUTUSD"]) {
        const pts = [];
        for (const [ts, price] of this.memTicks(sym)) {
          const gp = this.priceAt(GOLD, ts, 3 * MIN);
          if (gp) pts.push({ ts, gap: +(price - gp).toFixed(2) });
        }
        const stat = (list) => list.length ? { n: list.length, avg: +(list.reduce((a, p) => a + p.gap, 0) / list.length).toFixed(2),
          min: Math.min(...list.map((p) => p.gap)), max: Math.max(...list.map((p) => p.gap)) } : null;
        out.symbols[sym] = { h1: stat(pts.filter((p) => p.ts >= now - H)), d1: stat(pts),
          spark: pts.filter((p) => p.ts >= now - 2 * H).map((p) => [p.ts, p.gap]) };
      }
      return out;
    });
  }

  // ---------- What is moving Gold right now (right-hand panel) ----------
  // Each factor: reading from stored data only, effect on Gold (SUPPORTIVE / HEADWIND / NEUTRAL / UNAVAILABLE), why, source.
  factors(now) {
    const out = [];
    const snap = this.snapshotData(now);
    const fmtAgo = (ts) => { const m = Math.round((now - ts) / 60000); return m < 60 ? m + "m ago" : m < 2880 ? Math.round(m / 60) + "h ago" : Math.round(m / 1440) + "d ago"; };
    const quoteFactor = (key, name, q, upIsBad, unit, why) => {
      if (!q || q.chg === null || q.chg === undefined) {
        out.push({ key, name, effect: "UNAVAILABLE", reading: q ? `${q.price}${unit}` : "Unavailable", why: "Needs two readings to see the direction.", source: q?.source || "—" });
        return;
      }
      const flat = Math.abs(q.chg) < (unit === "%" ? 0.01 : 0.05);
      const effect = flat ? "NEUTRAL" : (q.chg > 0) === upIsBad ? "HEADWIND" : "SUPPORTIVE";
      out.push({ key, name, effect, reading: `${q.price}${unit} (${q.chg >= 0 ? "+" : ""}${q.chg} ${q.vs || ""})`,
        why: flat ? "Little change — no clear pressure." : why[q.chg > 0 ? 0 : 1], source: `${q.source} · ${q.status}`, ts: q.ts });
    };
    quoteFactor("real", "Real yields (10Y TIPS)", snap.real, true, "%", ["Higher real yields raise the cost of holding non-yielding Gold.", "Falling real yields lower the cost of holding Gold."]);
    quoteFactor("y10", "US 10Y Treasury yield", snap.y10, true, "%", ["Rising yields compete with Gold for capital.", "Falling yields make Gold relatively more attractive."]);
    quoteFactor("usd", "US Dollar (DXY)", snap.dxy, true, "", ["A stronger dollar makes Gold dearer for non-USD buyers.", "A weaker dollar supports dollar-priced Gold."]);

    // Released data: latest inflation and labour prints with a verdict
    const evFactor = (key, name, re, fallbackCats) => {
      const matches = this.q("SELECT * FROM events WHERE actual IS NOT NULL AND country='USD' AND ts>? ORDER BY ts DESC LIMIT 30", now - 35 * DAY)
        .filter((e) => re.test(lookup(e.title, e.country)?.name || e.title));
      // Releases that land together (CPI + Core CPI): the one that surprised most wins.
      const sameTime = matches.filter((e) => matches[0] && e.ts === matches[0].ts);
      const ev = sameTime.sort((x, y) => ((y.gold_bias && y.gold_bias !== "NEUTRAL") - (x.gold_bias && x.gold_bias !== "NEUTRAL")) ||
        Math.abs(y.surprise_pct ?? y.surprise ?? 0) - Math.abs(x.surprise_pct ?? x.surprise ?? 0))[0];
      if (ev && ev.gold_bias && ev.gold_bias !== "NEUTRAL") {
        out.push({ key, name, effect: ev.gold_bias === "BULLISH" ? "SUPPORTIVE" : "HEADWIND",
          reading: `${lookup(ev.title, ev.country)?.name || ev.title}: ${ev.actual} vs ${ev.consensus ?? "n/a"} (${ev.verdict})`,
          why: ev.gold_bias === "BULLISH" ? "Surprise points to a more dovish Fed path." : "Surprise points to a more hawkish Fed path.",
          source: `${ev.actual_src || "official"} · ${fmtAgo(ev.ts)}`, ts: ev.ts });
        return;
      }
      if (ev) {
        out.push({ key, name, effect: "NEUTRAL", reading: `${lookup(ev.title, ev.country)?.name || ev.title}: ${ev.actual} (${ev.verdict || "no consensus"})`,
          why: "Latest print was in line — no fresh pressure.", source: `${ev.actual_src || "official"} · ${fmtAgo(ev.ts)}`, ts: ev.ts });
        return;
      }
      storyFactor(key, name, fallbackCats, "No recent official release recorded; reading from news flow.");
    };
    const storyFactor = (key, name, cats, note) => {
      const rows = [...this.memStories().values()].filter((r) => !r.hidden && r.first_seen > now - DAY && cats.includes(r.category));
      if (!rows.length) { out.push({ key, name, effect: "NEUTRAL", reading: "No relevant stories in 24h", why: note || "Quiet — no pressure from this driver.", source: "News pipeline" }); return; }
      const w = (s) => (s === 1 ? 3 : s === 2 ? 2 : 1);
      let bull = 0, bear = 0;
      for (const r of rows) (r.gold_bias === "BULLISH" ? (bull += w(r.severity)) : (bear += w(r.severity)));
      const effect = bull === bear ? "NEUTRAL" : bull > bear ? "SUPPORTIVE" : "HEADWIND";
      const nb = rows.filter((r) => r.gold_bias === "BULLISH").length;
      const top = rows.sort((a, b) => a.severity - b.severity || b.first_seen - a.first_seen)[0];
      out.push({ key, name, effect, reading: `${rows.length} stories · ${nb} bullish / ${rows.length - nb} bearish`,
        why: `Lead story: ${top.title}`, source: "News flow, weighted by severity · 24h" });
    };
    storyFactor("fed", "Fed policy expectations", ["fed"]);
    evFactor("inflation", "Inflation data", /CPI|PCE|PPI/i, ["inflation"]);
    evFactor("labour", "Labour market data", /Payroll|Claims|Unemployment|Earnings|JOLTS|ADP/i, ["labor"]);
    storyFactor("geo", "Geopolitics & trade risk", ["geopolitics", "trade"]);
    storyFactor("demand", "Central-bank & ETF demand", ["gold_demand", "gold"]);
    storyFactor("stress", "Financial stress", ["banking", "fiscal"]);
    const mood = snap.mood;
    out.push({ key: "mood", name: "Risk mood", effect: mood.label === "Risk-off" ? "SUPPORTIVE" : mood.label.startsWith("Risk-on") ? "HEADWIND" : mood.label === "Unavailable" ? "UNAVAILABLE" : "NEUTRAL",
      reading: mood.label, why: mood.why, source: "Gold vs US10Y moves" });
    const next = this.one("SELECT * FROM events WHERE ts>? AND country='USD' AND impact='High' ORDER BY ts LIMIT 1", now);
    const counts = { SUPPORTIVE: 0, HEADWIND: 0, NEUTRAL: 0, UNAVAILABLE: 0 };
    for (const f of out) counts[f.effect]++;
    return { list: out, counts,
      next: next ? { name: lookup(next.title, next.country)?.name || next.title, ts: next.ts, consensus: next.consensus ?? next.forecast ?? null, previous: next.previous } : null };
  }

  brief(now) {
    const latest = this.one("SELECT ts, day FROM digests ORDER BY ts DESC LIMIT 1");
    return {
      now, snapshot: this.snapshotData(now),
      calendar: this.q("SELECT * FROM events WHERE ts>=? AND ts<? ORDER BY ts", now - 12 * H, now + DAY).map((e) => this.eventOut(e)),
      top: this.topStories(now, 8), watch: this.watchList(now), digest: latest,
      alerts: this.q("SELECT id, ts, kind, ref, severity, title, link FROM alerts WHERE ts>? ORDER BY ts DESC LIMIT 5", now - 45 * MIN),
    };
  }

  digestFacts(now) {
    const snap = this.snapshotData(now);
    const top = this.topStories(now, 8);
    const evs = this.q("SELECT * FROM events WHERE ts>=? AND ts<? ORDER BY ts", now - 18 * H, now + DAY);
    const L = [];
    if (snap.gold) L.push(`Gold ${snap.gold.price}${snap.gold.chg != null ? ` (24h change ${snap.gold.chg})` : ""}`);
    for (const k of ["dxy", "y10", "y2", "real"]) if (snap[k]) L.push(`${snap[k].label} ${snap[k].price}${snap[k].chg != null ? ` (chg ${snap[k].chg})` : ""} [${snap[k].status}]`);
    L.push(`Risk mood: ${snap.mood.label} — ${snap.mood.why}`);
    for (const e of evs) {
      L.push(e.actual
        ? `Released: ${e.title} (${e.country}) actual ${e.actual} vs consensus ${e.consensus ?? "n/a"} → ${e.verdict || ""}; Gold ${e.gold_bias || "n/a"}`
        : `Upcoming ${istHHMM(e.ts)} IST: ${e.title} (${e.country}, ${e.impact}) consensus ${e.consensus ?? e.forecast ?? "n/a"}, previous ${e.previous || "n/a"}`);
    }
    for (const s of top) L.push(`Story [${SEV_LABEL[s.severity]}] ${s.title} — Gold ${s.gold_bias} (${s.gold_conf}); ${s.why_gold || ""}`);
    return { facts: L.join("\n"), snapshot: snap, top, events: evs.map((e) => this.eventOut(e)), watch: this.watchList(now) };
  }

  saveDigest(b, now) {
    const f = this.digestFacts(now);
    const day = istDay(now);
    const bull = f.top.filter((s) => s.gold_bias === "BULLISH").length, bear = f.top.filter((s) => s.gold_bias === "BEARISH").length;
    const fallback = `Top-story balance: ${bull} Gold-bullish vs ${bear} Gold-bearish. ` +
      (f.events.filter((e) => !e.actual && e.impact === "High").length
        ? `Key scheduled risk: ${f.events.filter((e) => !e.actual && e.impact === "High").map((e) => `${e.title} at ${istHHMM(e.ts)} IST`).join(", ")}.`
        : "No high-impact releases scheduled in the next 24h.");
    const data = { generated_at: now, day, overview: b.overview || fallback, overview_by: b.overview ? b.used : "rules",
      snapshot: f.snapshot, events: f.events, top: f.top, watch: f.watch, balance: { bull, bear } };
    this.run("INSERT INTO digests(ts, day, data) VALUES(?,?,?)", now, day, JSON.stringify(data));
    this.set("digest:last", day);
    const tg = `☀️ <b>Gold & USD Morning Brief — ${day}</b>\n\n${escapeHtml(data.overview)}\n\n` +
      (f.snapshot.gold ? `Gold ${f.snapshot.gold.price}${f.snapshot.gold.chg != null ? ` (${f.snapshot.gold.chg >= 0 ? "+" : ""}${f.snapshot.gold.chg})` : ""} · Mood: ${f.snapshot.mood.label}\n` : "") +
      `\n<b>Top stories</b>\n` + f.top.slice(0, 5).map((s) => `• ${s.gold_bias === "BULLISH" ? "🟢" : "🔴"} ${escapeHtml(s.title)}`).join("\n") +
      `\n\n<b>Today</b>\n` + (f.events.filter((e) => !e.actual).slice(0, 6).map((e) => `• ${istHHMM(e.ts)} ${e.country} ${escapeHtml(e.title)} (cons ${escapeHtml(e.consensus ?? e.forecast ?? "n/a")})`).join("\n") || "• No major releases") +
      `\n\n<i>Informational, not financial advice.</i>`;
    return { ok: true, tg, send: this.settings().telegramDigest };
  }

  digest(day) {
    const r = day ? this.one("SELECT data FROM digests WHERE day=? ORDER BY ts DESC LIMIT 1", day)
      : this.one("SELECT data FROM digests ORDER BY ts DESC LIMIT 1");
    return { digest: r ? JSON.parse(r.data) : null, days: this.q("SELECT DISTINCT day FROM digests ORDER BY day DESC LIMIT 60").map((x) => x.day) };
  }

  // Did Gold move the way we said? (only where we have a reaction measurement)
  stats() {
    const rows = this.q("SELECT severity, gold_bias, gold_conf, gold_at, gold_15, gold_60, category FROM stories WHERE gold_at IS NOT NULL AND gold_60 IS NOT NULL AND gold_60>0");
    const ev = this.q("SELECT impact, gold_bias, gold_at, gold_60 FROM events WHERE gold_at IS NOT NULL AND gold_60 IS NOT NULL AND gold_60>0 AND gold_bias IN ('BULLISH','BEARISH')");
    const agg = (list, keyFn) => {
      const m = {};
      for (const r of list) {
        const k = keyFn(r), mv = r.gold_60 - r.gold_at;
        const hit = (r.gold_bias === "BULLISH" && mv > 0) || (r.gold_bias === "BEARISH" && mv < 0);
        m[k] = m[k] || { n: 0, hits: 0, avgAbsMove: 0 };
        m[k].n++; m[k].hits += hit ? 1 : 0; m[k].avgAbsMove += Math.abs(mv);
      }
      for (const k in m) { m[k].hitRate = +(m[k].hits / m[k].n * 100).toFixed(0); m[k].avgAbsMove = +(m[k].avgAbsMove / m[k].n).toFixed(2); }
      return m;
    };
    return {
      stories: { bySeverity: agg(rows, (r) => SEV_LABEL[r.severity]), byConfidence: agg(rows, (r) => r.gold_conf || "n/a"),
        byCategory: agg(rows, (r) => CATEGORIES[r.category]?.label || r.category) },
      events: agg(ev, (r) => r.impact), counts: {
        stories: this.one("SELECT COUNT(*) AS n FROM stories").n, articles: this.one("SELECT COUNT(*) AS n FROM articles").n,
        events: this.one("SELECT COUNT(*) AS n FROM events").n, digests: this.one("SELECT COUNT(*) AS n FROM digests").n },
      note: "Hit = Gold moved in the called direction 60 minutes after the alert. Small samples are noise; judge after 30+ alerts.",
    };
  }

  status(now) {
    const day = istDay(now);
    const gdeltOn = !!this.settings().gdeltOn;
    const sources = Object.fromEntries(Object.entries(this.M().sources || this.get("sources", {}))
      .filter(([k, v]) => now - (v.at || 0) < DAY && (gdeltOn || k !== "gdelt")));
    return { now, sources, ai: { used: this.get("ai:" + day, {}), caps: this.settings().aiDailyCap,
      lastErrors: this.get("ai:lastErrors", null), pause: Object.fromEntries(Object.entries(this.get("ai:pause", {})).filter(([, v]) => v.until > now)) },
      calendarLast: this.get("cal:last", null), history: this.get("hist", {}),
      pending: this.one("SELECT COUNT(*) AS n FROM stories WHERE status='pending'").n,
      lastDigest: this.get("digest:last", null), lastTick: this.get("tick:last", null),
      db: { reads: this.rr || 0, writes: this.rw || 0, since: (this.M().started = this.M().started || now) } };
  }

  saveSettings(b) {
    const cur = this.settings();
    const allowed = ["digestTime", "quietStart", "quietEnd", "highOnly", "speakS1", "speakS2", "speakEvents", "telegramS1",
      "telegramS2", "telegramDigest", "categories", "levels", "extraKeywords", "feeds", "newsQueries", "gdeltQueries", "rules", "aiDailyCap", "gdeltOn"];
    const next = { ...cur };
    for (const k of allowed) if (b[k] !== undefined) next[k] = b[k];
    if (next.digestTime && hhmmToMin(next.digestTime) === null) return { ok: false, error: "digestTime must be HH:MM" };
    this.set("settings", next);
    return { ok: true, settings: this.settings() };
  }
}

function sessionName(now) {
  const h = new Date(now).getUTCHours();
  if (h >= 13 && h < 21) return "New York";
  if (h >= 7 && h < 13) return h < 12 ? "London" : "London / New York overlap";
  return "Asia";
}

// "3780.50" -> "37 80 point 5" (same style as the squawk)
function spokenPrice(v) {
  const s2 = Math.abs(Number(v)).toFixed(2);
  const [ip, dec] = s2.split(".");
  let w = ip;
  if (ip.length === 4) { const hi = ip.slice(0, 2), lo = ip.slice(2); w = lo === "00" ? `${hi} hundred` : lo[0] === "0" ? `${hi} oh ${lo[1]}` : `${hi} ${lo}`; }
  return dec[0] !== "0" ? `${w} point ${dec[0]}` : w;
}



// ---------- Impact map helpers ----------
const KEY_FAMILY = new Set(["CPI inflation", "PPI", "Jobs report", "Fed decision", "PCE inflation"]);
function familyOf(name) {
  const n = String(name || "");
  if (/PCE/i.test(n)) return "PCE inflation";
  if (/CPI/i.test(n)) return "CPI inflation";
  if (/PPI/i.test(n)) return "PPI";
  if (/Payroll|Non-?Farm|Unemployment Rate|Hourly Earnings/i.test(n)) return "Jobs report";
  if (/Claims/i.test(n)) return "Jobless claims";
  if (/Fed Funds|FOMC|Federal Funds/i.test(n)) return "Fed decision";
  if (/GDP/i.test(n)) return "GDP";
  if (/Retail/i.test(n)) return "Retail sales";
  if (/JOLTS/i.test(n)) return "JOLTS";
  if (/ISM/i.test(n)) return "ISM";
  return "Other";
}
function familyTitle(name) {
  const f = familyOf(name);
  return { "CPI inflation": "US CPI", "PCE inflation": "US Core PCE", "PPI": "US PPI", "Jobs report": "US jobs report (NFP)", "Jobless claims": "US jobless claims",
    "Fed decision": "Fed rate decision", "GDP": "US GDP", "Retail sales": "US retail sales", "JOLTS": "US JOLTS", "ISM": "US ISM" }[f] || name;
}
const CHAIN = {
  hot: { BEARISH: "hotter inflation → markets price a more hawkish Fed → higher yields and a stronger USD → pressure on gold",
    BULLISH: "cooler inflation → markets price more Fed cuts → lower yields and a weaker USD → support for gold" },
  strong: { BEARISH: "stronger economy → less need for Fed cuts → yields and USD up → pressure on gold",
    BULLISH: "weaker economy → more room for Fed cuts → yields and USD down → support for gold" },
  weak: { BULLISH: "softer labour market → more dovish Fed pricing → USD and yields lower → support for gold",
    BEARISH: "firmer labour market → less dovish Fed pricing → USD and yields higher → pressure on gold" },
  rates: { BEARISH: "a more hawkish Fed path → higher yields and USD → pressure on gold", BULLISH: "a more dovish Fed path → lower yields and USD → support for gold" },
};
const money = (m) => "$" + Math.abs(m).toFixed(Math.abs(m) < 10 ? 1 : 0);
const moved = (m) => `gold ${m > 0 ? "jumped" : "dropped"} ${money(m)} within 5 minutes`;
function whyData(e, list, r) {
  const name = e.name || e.title;
  const exp = e.consensus ?? e.forecast;
  const mv = r?.x5 ?? null, mvTxt = mv != null ? moved(mv) : r?.m15 != null ? `gold ${r.m15 > 0 ? "rose" : "fell"} ${money(r.m15)} in 15 minutes` : null;
  const m = mv ?? r?.m15 ?? null;
  const others = list.filter((x) => x !== e && x.actual).map((x) => `${x.name.replace(/^US /, "")} ${x.actual}${x.consensus ?? x.forecast ? ` vs ${x.consensus ?? x.forecast}` : ""}`).join("; ");
  const extra = others ? ` (Also: ${others}.)` : "";
  if (familyOf(name) === "Fed decision") {
    const a = parseFloat(e.actual), p = parseFloat(e.previous);
    const act = Number.isFinite(p) ? (a > p ? `raised rates to ${e.actual}` : a < p ? `cut rates to ${e.actual}` : `held rates at ${e.actual}`) : `set rates at ${e.actual}`;
    const surprise = exp && parseFloat(exp) !== a ? ` — a surprise (expected ${exp})` : " — as expected";
    if (m == null) return `Fed ${act}${surprise}. No price data around the decision to measure the reaction.`;
    return `Fed ${act}${surprise} → ${mvTxt}. ${exp && parseFloat(exp) !== a ? (CHAIN.rates[e.gold_bias] || "") : "With the decision priced in, the move came from the statement / Powell's press-conference tone on future cuts or hikes."}`.trim();
  }
  if (!e.actual) return `${name}: actual not recorded.`;
  const head = exp ? `${name.replace(/^US /, "")} was expected at ${exp} but came in at ${e.actual}` : `${name.replace(/^US /, "")} came in at ${e.actual}`;
  const v = String(e.verdict || "").toLowerCase();
  if (m == null) return `${head}${v ? ` (${v})` : ""}. No gold price data around the release to measure the reaction.${extra}`;
  if (!e.gold_bias || e.gold_bias === "NEUTRAL" || !exp)
    return `${exp ? `${name.replace(/^US /, "")} came in as expected at ${e.actual}` : head} → ${mvTxt} anyway — the move came from other details in the release (revisions, sub-components) or positioning.${extra}`;
  const reg = lookup(e.title, "USD");
  const fits = (e.gold_bias === "BULLISH") === (m > 0);
  if (fits) return `${head} (${v}) → ${mvTxt}. Why: ${CHAIN[reg?.higher]?.[e.gold_bias] || "the surprise shifted Fed expectations"}.${extra}`;
  return `${head} (${v}) → ${mvTxt} — the opposite of the usual reaction. Likely priced in already, or other parts of the report (core, revisions, sub-components) mattered more.${extra}`;
}
function whyNews(s, r) {
  const m = r?.x5 ?? r?.m15;
  if (m == null) return s.why_gold || "Major news flagged S1.";
  const fits = (s.gold_bias === "BULLISH") === (m > 0);
  return fits ? `Headline hit → ${moved(m)}. ${s.why_gold || ""}`.trim()
    : `Headline hit → ${moved(m)}, against the expected ${String(s.gold_bias).toLowerCase()} read — other drivers outweighed it.`;
}
// 24-hour windows where XAUUSD moved more than `thr` dollars (15m candles). One window per move (the biggest), no overlaps.
function bigWindows(a, startIdx, thr) {
  const wins = [];
  let j = startIdx;
  for (let i = Math.max(0, startIdx); i < a.length; i++) {
    const t0 = a[i][0];
    if (j < i) j = i;
    while (j + 1 < a.length && a[j + 1][0] <= t0 + DAY) j++;
    if (a[j][0] - t0 < 20 * H) continue;           // weekend / data gap: not a real 24h window
    let hi = -Infinity, lo = Infinity;
    for (let k = i; k <= j; k++) { hi = Math.max(hi, a[k][2]); lo = Math.min(lo, a[k][3]); }
    const d = a[j][4] - a[i][4];
    if (Math.abs(d) >= thr) wins.push({ from: t0, to: a[j][0] + C15, move: +d.toFixed(0), hi: +hi.toFixed(2), lo: +lo.toFixed(2), start: +a[i][4].toFixed(2), end: +a[j][4].toFixed(2) });
  }
  // keep the strongest window per cluster of overlapping windows with the same direction
  wins.sort((x, y) => Math.abs(y.move) - Math.abs(x.move));
  const kept = [];
  for (const w of wins) if (!kept.some((k) => w.from < k.to && w.to > k.from)) kept.push(w);
  return kept.sort((x, y) => y.from - x.from);
}

const DRIVER_RE = /\b(war|wars|missile|strike|strikes|attack|invasion|ceasefire|truce|nuclear|iran|israel|russia|ukraine|china|taiwan|north korea|election|elections|midterm|midterms|vote|votes|impeach|president|trump|congress|senate|house|shutdown|tariff|tariffs|trade war|sanction|sanctions|fed|powell|fomc|rate cut|rate hike|rates|inflation|cpi|jobs|payrolls|recession|dollar|yields|treasur|bank|banks|crisis|default|downgrade|debt|central bank|etf|safe[- ]haven|geopolitic|tension|tensions|oil|opec)\b/;
// "Gold jumps as Trump loses midterms" -> "Trump loses midterms"
function causeOf(title) {
  const t = String(title).replace(/\s+[-|–]\s+[^-|–]{2,40}$/, "");
  const m = /\b(?:as|after|amid|on|following|over)\s+(.{8,120})$/i.exec(t);
  if (!m) return null;
  const c = m[1].replace(/[.;:,]+$/, "").trim();
  return /^(the )?(day|week|month|monday|tuesday|wednesday|thursday|friday|track|course|pace)\b/i.test(c) ? null : c.charAt(0).toUpperCase() + c.slice(1);
}
