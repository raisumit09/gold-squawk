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
  if (!r.ok) throw new Error(`GDELT: HTTP ${r.status}`);
  const text = await r.text();
  let j;
  try { j = JSON.parse(text); } catch {
    const msg = text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 140);
    throw new Error(/limit|too many|slow down/i.test(msg) ? `GDELT rate limit — will retry later: "${msg}"` : `GDELT replied: "${msg || "(empty)"}"`);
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

export async function fetchFred(env, series, units = "lin", limit = 3) {
  const url = `https://api.stlouisfed.org/fred/series/observations?series_id=${series}&api_key=${env.FRED_API_KEY}` +
    `&file_type=json&sort_order=desc&limit=${limit}&units=${units}`;
  const r = await xfetch(env, url, {}, "fred");
  if (!r.ok) throw new Error(`FRED ${series}: HTTP ${r.status}`);
  return r.json();
}

// ---------- Telegram ----------
export async function sendTelegram(env, text) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) return false;
  const r = await xfetch(env, `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text: text.slice(0, 4000), parse_mode: "HTML", disable_web_page_preview: true }),
  }, "telegram");
  return r.ok;
}
