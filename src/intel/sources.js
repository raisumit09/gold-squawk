// Fetchers + parsers. Every external URL goes through `xfetch`, so tests can
// point the whole pipeline at a mock server via env.TEST_MOCK_BASE.

import { decodeEntities, stripTags, domainOf } from "./text.js";

export const DEFAULT_FEEDS = [
  { name: "Federal Reserve press releases", url: "https://www.federalreserve.gov/feeds/press_all.xml", every: 1 },
  { name: "Federal Reserve speeches", url: "https://www.federalreserve.gov/feeds/speeches.xml", every: 5 },
  { name: "BLS latest releases", url: "https://www.bls.gov/feed/bls_latest.rss", every: 5 },
  { name: "ECB press", url: "https://www.ecb.europa.eu/rss/press.html", every: 10 },
];

export const DEFAULT_NEWS_QUERIES = [
  "gold price", "gold prices fed", "federal reserve interest rates", "powell fed", "us inflation cpi",
  "us jobs report payrolls", "jobless claims", "treasury yields", "dollar index", "central bank gold buying",
  "gold etf flows", "geopolitical tensions gold", "sanctions oil", "bank crisis", "tariffs dollar",
];

export const DEFAULT_GDELT_QUERIES = [
  "(gold OR bullion OR xau) sourcelang:english",
  '("federal reserve" OR fomc OR powell OR "interest rates" OR inflation OR "treasury yields") sourcelang:english',
  '(sanctions OR missile OR invasion OR ceasefire OR "bank failure" OR tariffs OR "central bank") sourcelang:english',
];

const UA = "Mozilla/5.0 (compatible; GoldSquawkIntel/1.0; personal research)";

export async function xfetch(env, url, init = {}, key = "") {
  let target = url;
  if (env.TEST_MOCK_BASE) target = env.TEST_MOCK_BASE.replace(/\/$/, "") + "/" + (key || "x") + "?u=" + encodeURIComponent(url);
  const headers = { "User-Agent": UA, Accept: "*/*", ...(init.headers || {}) };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), init.timeout || 15000);
  try {
    return await fetch(target, { ...init, headers, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

// ---------- RSS / Atom ----------
function tag(block, name) {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "i").exec(block);
  return m ? decodeEntities(m[1]).trim() : "";
}
function attr(block, name, a) {
  const m = new RegExp(`<${name}\\b[^>]*\\b${a}="([^"]*)"`, "i").exec(block);
  return m ? decodeEntities(m[1]) : "";
}

export function parseRss(xml, via, feedName) {
  const items = [];
  const blocks = String(xml).match(/<item\b[\s\S]*?<\/item>/gi) || String(xml).match(/<entry\b[\s\S]*?<\/entry>/gi) || [];
  for (const b of blocks.slice(0, 60)) {
    let title = stripTags(tag(b, "title"));
    let link = tag(b, "link") || attr(b, "link", "href");
    const desc = stripTags(tag(b, "description") || tag(b, "summary")).slice(0, 400);
    const date = tag(b, "pubDate") || tag(b, "updated") || tag(b, "published") || tag(b, "dc:date");
    let publisher = stripTags(tag(b, "source")) || feedName || "";
    let pubDomain = domainOf(attr(b, "source", "url"));
    if (via === "gnews") {
      // Google News titles end with " - Publisher"
      const m = / - ([^-]{2,60})$/.exec(title);
      if (m) { title = title.slice(0, m.index).trim(); publisher = publisher || m[1].trim(); }
    }
    if (!title || !link) continue;
    const ts = Date.parse(date);
    items.push({
      title, url: link.trim(), desc: via === "gnews" ? "" : desc, publisher,
      domain: pubDomain || domainOf(link), published_at: Number.isFinite(ts) ? ts : Date.now(), via,
    });
  }
  return items;
}

export async function fetchFeed(env, feed) {
  const r = await xfetch(env, feed.url, {}, "feed");
  if (!r.ok) throw new Error(`${feed.name}: HTTP ${r.status}`);
  return parseRss(await r.text(), "official", feed.name);
}

export async function fetchGoogleNews(env, query) {
  const url = "https://news.google.com/rss/search?q=" + encodeURIComponent(query + " when:2h") + "&hl=en-US&gl=US&ceid=US:en";
  const r = await xfetch(env, url, {}, "gnews");
  if (!r.ok) throw new Error(`Google News "${query}": HTTP ${r.status}`);
  return parseRss(await r.text(), "gnews");
}

export async function fetchGdelt(env, query) {
  const url = "https://api.gdeltproject.org/api/v2/doc/doc?query=" + encodeURIComponent(query) +
    "&mode=ArtList&format=json&maxrecords=75&timespan=30min&sort=DateDesc";
  const r = await xfetch(env, url, { timeout: 20000 }, "gdelt");
  if (!r.ok) { const e = new Error(`GDELT: HTTP ${r.status}${r.status === 429 ? " (too many requests — pausing 1h)" : ""}`); e.backoff = r.status === 429; throw e; }
  const text = await r.text();
  let j;
  try { j = JSON.parse(text); } catch {
    const msg = text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 140);
    const e = new Error(/limit|too many|slow down/i.test(msg) ? `GDELT rate limit — pausing 1h: "${msg}"` : `GDELT replied: "${msg || "(empty)"}"`);
    e.backoff = /limit|too many|slow down/i.test(msg);
    throw e;
  }
  return (j.articles || []).map((a) => {
    const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(a.seendate || "");
    const ts = m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : Date.now();
    return { title: stripTags(a.title), url: a.url, desc: "", publisher: a.domain, domain: domainOf(a.url) || a.domain,
      published_at: ts, via: "gdelt" };
  }).filter((a) => a.title && a.url);
}

// ---------- economic calendar (ForexFactory public weekly feed) ----------
export async function fetchCalendar(env) {
  const r = await xfetch(env, "https://nfs.faireconomy.media/ff_calendar_thisweek.json", {}, "calendar");
  if (!r.ok) throw new Error(`Calendar: HTTP ${r.status}`);
  const j = await r.json();
  return (Array.isArray(j) ? j : []).map((e) => ({
    title: String(e.title || "").trim(), country: String(e.country || "").trim(), ts: Date.parse(e.date),
    impact: e.impact || "", forecast: e.forecast || "", previous: e.previous || "",
  })).filter((e) => e.title && Number.isFinite(e.ts));
}

// ---------- official actuals ----------
export async function fetchBls(env, seriesIds) {
  const y = new Date().getUTCFullYear();
  const r = await xfetch(env, "https://api.bls.gov/publicAPI/v2/timeseries/data/", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ seriesid: seriesIds, startyear: String(y - 1), endyear: String(y), calculations: true,
      registrationkey: env.BLS_API_KEY }),
  }, "bls");
  if (!r.ok) throw new Error(`BLS: HTTP ${r.status}`);
  return r.json();
}

export async function fetchBlsV1(env, seriesIds) {
  const r = await xfetch(env, "https://api.bls.gov/publicAPI/v1/timeseries/data/", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ seriesid: seriesIds }),
  }, "bls");
  if (!r.ok) throw new Error(`BLS (no key): HTTP ${r.status}`);
  const j = await r.json();
  if (j.status && j.status !== "REQUEST_SUCCEEDED") throw new Error(`BLS (no key): ${(j.message || []).join(" ").slice(0, 160) || j.status}`);
  return j;
}

// Find the FOMC statement published around `ts` on the Fed's press feed and return its page text.
export async function fetchFomcStatement(env, ts) {
  const r = await xfetch(env, "https://www.federalreserve.gov/feeds/press_all.xml", {}, "feed");
  if (!r.ok) throw new Error(`Fed feed: HTTP ${r.status}`);
  const items = parseRss(await r.text(), "official", "Federal Reserve");
  const hit = items.find((i) => /FOMC statement/i.test(i.title) && Math.abs(i.published_at - ts) < 18 * 3600e3);
  if (!hit) return null;
  const p = await xfetch(env, hit.url, {}, "fomcpage");
  if (!p.ok) throw new Error(`FOMC statement page: HTTP ${p.status}`);
  return { url: hit.url, text: stripTags(await p.text()) };
}

export async function fetchFred(env, series, units = "lin", limit = 3) {
  const url = `https://api.stlouisfed.org/fred/series/observations?series_id=${series}&api_key=${env.FRED_API_KEY}` +
    `&file_type=json&sort_order=desc&limit=${limit}&units=${units}`;
  const r = await xfetch(env, url, {}, "fred");
  if (!r.ok) throw new Error(`FRED ${series}: HTTP ${r.status}`);
  return r.json();
}

// ---------- keyless daily macro: US Treasury yield curves + ECB FX (for DXY) ----------
function treasuryRows(xml, fields) {
  const rows = [];
  for (const b of String(xml).match(/<m:properties>[\s\S]*?<\/m:properties>/g) || []) {
    const date = (/<d:NEW_DATE[^>]*>([^<]+)</.exec(b) || [])[1];
    if (!date) continue;
    const row = { date: date.slice(0, 10) };
    for (const f of fields) {
      const v = parseFloat((new RegExp(`<d:${f}[^>]*>([^<]*)<`).exec(b) || [])[1]);
      row[f] = Number.isFinite(v) ? v : null;
    }
    rows.push(row);
  }
  return rows.sort((a, b) => a.date.localeCompare(b.date));
}

// kind: "daily_treasury_yield_curve" (BC_2YEAR, BC_10YEAR) or "daily_treasury_real_yield_curve" (TC_10YEAR)
export async function fetchTreasury(env, kind, fields) {
  const d = new Date();
  const ym = (y, m) => `${y}${String(m).padStart(2, "0")}`;
  const months = [ym(d.getUTCFullYear(), d.getUTCMonth() + 1)];
  const prev = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1));
  months.push(ym(prev.getUTCFullYear(), prev.getUTCMonth() + 1));
  let rows = [];
  for (const m of months) {
    const r = await xfetch(env, `https://home.treasury.gov/resource-center/data-chart-center/interest-rates/pages/xml?data=${kind}&field_tdr_date_value_month=${m}`, {}, "treasury");
    if (!r.ok) throw new Error(`US Treasury ${kind}: HTTP ${r.status}`);
    rows = treasuryRows(await r.text(), fields).concat(rows);
    if (rows.length >= 2) break;
  }
  return rows.slice(-2);
}

// ICE US Dollar Index formula applied to ECB reference rates (base USD).
export function dxyFromRates(r) {
  const need = ["EUR", "JPY", "GBP", "CAD", "SEK", "CHF"];
  if (!need.every((k) => r[k] > 0)) return null;
  const v = 50.14348112 * Math.pow(1 / r.EUR, -0.576) * Math.pow(r.JPY, 0.136) * Math.pow(1 / r.GBP, -0.119) *
    Math.pow(r.CAD, 0.091) * Math.pow(r.SEK, 0.042) * Math.pow(r.CHF, 0.036);
  return +v.toFixed(3);
}

export async function fetchDxyDaily(env) {
  const start = new Date(Date.now() - 12 * 86400e3).toISOString().slice(0, 10);
  const r = await xfetch(env, `https://api.frankfurter.dev/v1/${start}..?base=USD&symbols=EUR,JPY,GBP,CAD,SEK,CHF`, {}, "fx");
  if (!r.ok) throw new Error(`ECB rates (Frankfurter): HTTP ${r.status}`);
  const j = await r.json();
  return Object.keys(j.rates || {}).sort().slice(-2).map((date) => ({ date, value: dxyFromRates(j.rates[date]) })).filter((x) => x.value);
}

// ---------- Delta Exchange India perpetuals (public, no key) ----------
export const DELTA_SYMBOLS = ["PAXGUSD", "XAUTUSD"];
export async function fetchDelta(env, symbol) {
  const r = await xfetch(env, `https://api.india.delta.exchange/v2/tickers/${symbol}`, { timeout: 8000 }, "delta");
  if (!r.ok) throw new Error(`Delta ${symbol}: HTTP ${r.status}`);
  const j = await r.json();
  const t = j.result || j;
  const n = (v) => { const x = parseFloat(v); return Number.isFinite(x) ? x : null; };
  const bid = n(t.quotes?.best_bid), ask = n(t.quotes?.best_ask);
  const mid = bid && ask ? (bid + ask) / 2 : null;
  return { symbol, price: mid ?? n(t.close) ?? n(t.mark_price), last: n(t.close), mark: n(t.mark_price), spot: n(t.spot_price),
    bid, ask, funding: n(t.funding_rate), chg24h: n(t.mark_change_24h ?? t.ltp_change_24h),
    ts: t.timestamp ? Math.round(Number(t.timestamp) / 1000) : Date.now(), type: t.contract_type || "" };
}

// ---------- Telegram ----------
export async function sendTelegram(env, text) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) return false;
  const r = await xfetch(env, `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text: text.slice(0, 4000), parse_mode: "HTML", disable_web_page_preview: true }),
  }, "telegram");
  if (!r.ok) throw new Error(`Telegram: ${(await r.json().catch(() => ({}))).description || "HTTP " + r.status}`);
  return true;
}

// ---------- Bing News RSS (keyless backup when Google News throttles Cloudflare) ----------
export async function fetchBingNews(env, query) {
  const url = "https://www.bing.com/news/search?q=" + encodeURIComponent(query) + "&format=rss&qft=interval%3d%227%22";
  const r = await xfetch(env, url, {}, "bing");
  if (!r.ok) throw new Error(`Bing News "${query}": HTTP ${r.status}`);
  const xml = await r.text();
  return parseRss(xml, "bing").map((it, i) => {
    let u = it.url;
    try { const p = new URL(u); if (/bing\.com$/i.test(p.hostname) && p.searchParams.get("url")) u = p.searchParams.get("url"); } catch {}
    const block = (xml.match(/<item\b[\s\S]*?<\/item>/gi) || [])[i] || "";
    const src = /<News:Source>([\s\S]*?)<\/News:Source>/i.exec(block);
    return { ...it, url: u, domain: domainOf(u), publisher: src ? stripTags(decodeEntities(src[1])) : it.publisher };
  }).filter((it) => it.published_at > Date.now() - 6 * 3600e3);
}

// ---------- BLS release feeds (keyless, official headline numbers) ----------
const BLS_FEEDS = { cpi: "https://www.bls.gov/feed/cpi.rss", ppi: "https://www.bls.gov/feed/ppi.rss", empsit: "https://www.bls.gov/feed/empsit.rss" };
export const BLS_FEED_OF = { CUSR0000SA0: "cpi", CUSR0000SA0L1E: "cpi", CUUR0000SA0: "cpi", CUUR0000SA0L1E: "cpi",
  WPSFD4: "ppi", WPSFD49104: "ppi", CES0000000001: "empsit", LNS14000000: "empsit" };
export async function fetchBlsFeed(env, kind) {
  const r = await xfetch(env, BLS_FEEDS[kind], { headers: { Accept: "application/atom+xml, application/rss+xml, */*" } }, "blsfeed");
  if (!r.ok) throw new Error(`BLS ${kind} feed: HTTP ${r.status}`);
  const xml = await r.text();
  const blocks = xml.match(/<entry\b[\s\S]*?<\/entry>/gi) || xml.match(/<item\b[\s\S]*?<\/item>/gi) || [];
  return blocks.slice(0, 4).map((b) => {
    const title = stripTags(tag(b, "title"));
    const content = stripTags(tag(b, "content") || tag(b, "summary") || tag(b, "description"));
    const when = Date.parse(tag(b, "published") || tag(b, "updated") || tag(b, "pubDate"));
    return { title, text: (title + ". " + content).replace(/\s+/g, " "), ts: Number.isFinite(when) ? when : 0,
      url: (attr(b, "link", "href") || tag(b, "link")).trim() };
  });
}

// ---------- Gold price history (keyless): Delta Exchange India PAXG 5-minute candles ----------
// PAXG tracks spot gold; dollar moves around news are the same, the level differs by a few dollars
// (the hub shifts the level by the live XAUUSD−PAXG gap).
export async function fetchGoldHistory(env, startMs, endMs) {
  const s = Math.floor(startMs / 1000), e = Math.floor(endMs / 1000);
  for (const sym of ["MARK:PAXGUSD", "PAXGUSD"]) {
    const url = `https://api.india.delta.exchange/v2/history/candles?resolution=5m&symbol=${encodeURIComponent(sym)}&start=${s}&end=${e}`;
    const r = await xfetch(env, url, { timeout: 15000 }, "deltahist");
    if (!r.ok) { if (sym === "PAXGUSD") throw new Error(`Delta history: HTTP ${r.status}`); continue; }
    const j = await r.json().catch(() => ({}));
    const rows = (j.result || []).map((c) => ({ t: +c.time * 1000, o: +c.open, h: +c.high, l: +c.low, c: +c.close }))
      .filter((c) => c.t && c.c > 0).sort((a, b) => a.t - b.t);
    if (rows.length || sym === "PAXGUSD") return { symbol: sym, rows };
  }
  return { symbol: "PAXGUSD", rows: [] };
}

// ---------- News from a past window (to explain big gold moves) ----------
const ymd = (ms) => new Date(ms).toISOString().slice(0, 10);
export async function fetchNewsWindow(env, query, fromMs, toMs) {
  // Google News understands after:/before: (dates are UTC days, "before" is exclusive)
  const q = `${query} after:${ymd(fromMs - 86400e3)} before:${ymd(toMs + 86400e3)}`;
  const url = "https://news.google.com/rss/search?q=" + encodeURIComponent(q) + "&hl=en-US&gl=US&ceid=US:en";
  let items = [], gErr = null;
  try {
    const r = await xfetch(env, url, {}, "gnewswin");
    if (!r.ok) throw new Error(`Google News: HTTP ${r.status}`);
    items = parseRss(await r.text(), "gnews");
  } catch (e) { gErr = e; }
  if (!items.length) {
    // Bing has no date filter: put the dates into the query and keep only items dated inside the window
    const d = new Date(fromMs).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
    try { items = await fetchBingNewsAny(env, `${query} ${d}`); }
    catch (e2) { if (gErr) throw new Error(`${gErr.message}; Bing: ${e2.message}`); throw e2; }
  }
  return items.filter((it) => it.published_at >= fromMs - 18 * 3600e3 && it.published_at <= toMs + 6 * 3600e3);
}
async function fetchBingNewsAny(env, query) {
  const r = await xfetch(env, "https://www.bing.com/news/search?q=" + encodeURIComponent(query) + "&format=rss", {}, "bing");
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const xml = await r.text();
  const blocks = xml.match(/<item\b[\s\S]*?<\/item>/gi) || [];
  return parseRss(xml, "bing").map((it, i) => {
    let u = it.url;
    try { const p = new URL(u); if (/bing\.com$/i.test(p.hostname) && p.searchParams.get("url")) u = p.searchParams.get("url"); } catch {}
    const src = /<News:Source>([\s\S]*?)<\/News:Source>/i.exec(blocks[i] || "");
    return { ...it, url: u, domain: domainOf(u), publisher: src ? stripTags(decodeEntities(src[1])) : it.publisher };
  });
}
