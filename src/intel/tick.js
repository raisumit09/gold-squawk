// Runs once a minute (Cloudflare Cron). Does all network I/O, then hands results
// to IntelHub. Each step is isolated: one failing source never stops the rest.

import { fetchFeed, fetchGoogleNews, fetchGdelt, fetchCalendar, fetchBls, fetchFred, sendTelegram, fetchTreasury, fetchDxyDaily,
  fetchDelta, DELTA_SYMBOLS, fetchBlsV1, fetchFomcStatement, fetchBingNews, fetchBlsFeed, BLS_FEED_OF, fetchGoldHistory, fetchNewsWindow } from "./sources.js";
import { scoreBatch, writeOverview, explainMove } from "./ai.js";
import { lookup, parseBls, parseBlsLevels, parseFred, expectedBlsPeriod, parseFomcRate, parseBlsFeedValue } from "./calendar.js";


export function intelStub(env) { return env.INTEL.get(env.INTEL.idFromName("main")); }
export function squawkStub(env) { return env.HUB.get(env.HUB.idFromName("main")); }

async function hub(env, path, body) {
  const r = await intelStub(env).fetch("https://intel" + path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });
  return r.json();
}

async function step(env, key, name, fn, log) {
  try {
    const count = await fn();
    await hub(env, "/internal/source", { key, name, ok: true, count: typeof count === "number" ? count : undefined });
    log.push(`${key}: ok${typeof count === "number" ? ` (${count})` : ""}`);
  } catch (e) {
    await hub(env, "/internal/source", { key, name, ok: false, error: String(e?.message || e) });
    log.push(`${key}: ERROR ${e?.message || e}`);
  }
}

export async function runTick(env, nowArg) {
  const now = nowArg || Date.now();
  const m = Math.floor(now / 60000);
  const log = [];
  const plan = await hub(env, "/internal/plan", { now });
  const cfg = plan.settings || {};

  // ---- 1. News: official feeds, Google News, GDELT ----
  const all = !!env.TEST_ALL_SOURCES;
  const feeds = (cfg.feeds || []).filter((f, i) => all || m % Math.max(1, f.every || 5) === i % Math.max(1, f.every || 5)).slice(0, 3);
  for (const f of feeds) {
    await step(env, "feed:" + f.url, f.name, async () => {
      const items = await fetchFeed(env, f);
      return (await hub(env, "/internal/ingest", { items })).added;
    }, log);
  }
  const nq = cfg.newsQueries || [];
  if (nq.length && (all || m % 2 === 0)) {
    const q = nq[Math.floor(m / 2) % nq.length];
    await step(env, "gnews", "News search (Google, Bing backup)", async () => {
      // Google often throttles Cloudflare's shared IPs (HTTP 503/429): fall back to Bing News for that minute.
      let items;
      if (plan.gnewsPauseUntil > now) items = await fetchBingNews(env, q);
      else {
        try { items = await fetchGoogleNews(env, q); }
        catch (e) {
          if (/HTTP (429|503)/.test(e.message)) await hub(env, "/internal/source", { key: "gnews:pause", pauseMin: 20 });
          items = await fetchBingNews(env, q).catch((e2) => { throw new Error(`${e.message}; Bing backup: ${e2.message}`); });
        }
      }
      return (await hub(env, "/internal/ingest", { items })).added;
    }, log);
  }
  const gq = cfg.gdeltQueries || [];
  if (cfg.gdeltOn && gq.length && (all || (m % 15 === 7 && !(plan.gdeltPauseUntil > now)))) {
    const q = gq[Math.floor(m / 15) % gq.length];
    await step(env, "gdelt", "GDELT global news", async () => {
      let items;
      try { items = await fetchGdelt(env, q); }
      catch (e) { if (e.backoff) await hub(env, "/internal/source", { key: "gdelt:pause", pauseMin: 60 }); throw e; }
      return (await hub(env, "/internal/ingest", { items })).added;
    }, log);
  }

  // ---- 1b. Gold tokens on Delta Exchange India (history for the gap boxes) ----
  await step(env, "delta", "Delta Exchange India (PAXG, XAUT)", async () => {
    const res = await Promise.allSettled(DELTA_SYMBOLS.map((s) => fetchDelta(env, s)));
    let n = 0;
    for (const r of res) {
      if (r.status !== "fulfilled" || !r.value.price) continue;
      await hub(env, "/internal/tick", { symbol: r.value.symbol, price: r.value.price, ts: Date.now(), source: "Delta Exchange India" });
      n++;
    }
    if (!n) throw new Error(res.map((r) => r.reason?.message).filter(Boolean).join(" | ") || "no prices");
    return n;
  }, log);

  // ---- 1c. Gold price history for the Impact Map (1 year backfill + gap repair, keyless) ----
  if (plan.history) {
    await step(env, "history", "Gold price history (Impact Map)", async () => {
      const { start, end, kind } = plan.history;
      const { symbol, rows } = await fetchGoldHistory(env, start, end);
      const r = await hub(env, "/internal/history", { start, end, kind, symbol, rows });
      return r.stored;
    }, log);
  }

  // ---- 1d. Why did gold move > $100 in 24h? Search that window's news (any topic: wars, elections, Fed, tariffs…) ----
  if (plan.explain) {
    await step(env, "explain", "Big-move explainer (news search)", async () => {
      const x = plan.explain;
      const items = [];
      let error = null;
      for (const q of ["gold price", "gold (war OR election OR Fed OR tariffs OR dollar OR crisis OR sanctions)"]) {
        try { items.push(...await fetchNewsWindow(env, q, x.from, x.to)); } catch (e) { error = e.message; }
      }
      const r = await hub(env, "/internal/explain", { ...x, items, error: items.length ? null : error });
      if (r.facts && !plan.pending?.length) {               // don't compete with live news scoring for the AI quota
        const ai = await explainMove(env, r.facts, plan.budget);
        if (ai) await hub(env, "/internal/explain/ai", { k: r.k, ...ai });
      }
      if (!items.length && error) throw new Error(error);
      return items.length;
    }, log);
  }

  // ---- 2. AI analysis of pending stories (one batch per minute) ----
  if (plan.pending?.length) {
    const res = await scoreBatch(env, plan.pending, plan.budget);
    await hub(env, "/internal/scored", { ids: plan.pending.map((p) => p.id), results: res.results, provider: res.provider, errors: res.errors });
    log.push(`ai: ${res.provider || "none"} scored ${Object.keys(res.results).length}/${plan.pending.length}${res.errors.length ? " errors: " + res.errors.join(" | ") : ""}`);
  }

  // ---- 3. Economic calendar ----
  if (plan.calendarDue) {
    await step(env, "calendar", "Economic calendar (ForexFactory)", async () => {
      const events = await fetchCalendar(env);
      await hub(env, "/internal/calendar", { events });
      return events.length;
    }, log);
  }
  if (plan.snapshot?.length || plan.poll?.length) {
    await step(env, "actuals", "Official actuals (BLS/FRED)", async () => {
      const all = [...(plan.snapshot || []).map((e) => ({ ...e, mode: "snap" })), ...(plan.poll || []).map((e) => ({ ...e, mode: "poll" }))];
      all.blsV1PauseUntil = plan.blsV1PauseUntil || 0;
      const data = await fetchOfficial(env, all);
      if (data._blsPause) await hub(env, "/internal/source", { key: "blsv1:pause", pauseMin: 360 });
      let n = 0;
      for (const e of plan.snapshot || []) {
        const src = lookup(e.title, e.country)?.src;
        const d = src ? data[src.series] : null;
        await hub(env, "/internal/snapshot", { id: e.id, pre_period: d && e.ts > now ? d.period : null });
      }
      for (const e of plan.poll || []) {
        const reg = lookup(e.title, e.country);
        const d = data[reg.src.series];
        if (!d || d.value === null || !Number.isFinite(d.value)) continue;
        if (d.feedTs && !(d.feedTs >= e.ts - 3 * 3600e3 && d.feedTs <= e.ts + 5 * 86400e3)) continue;
        const fresh = reg.src.type === "fomc" || d.feedTs ? true
          : e.pre_period ? d.period !== e.pre_period
          : reg.src.type === "bls" ? d.period === expectedBlsPeriod(e.ts)
          : Date.parse(d.period) > e.ts - 12 * 86400e3;
        if (!fresh) continue;
        const dp = reg.unit === "%" ? 1 : reg.unit === "M" ? 2 : 0;
        const label = reg.src.type === "fomc" ? "Federal Reserve FOMC statement" : d.feedTs ? "BLS release (official feed)"
          : reg.src.type === "bls" ? `BLS ${reg.src.series}${d.computed ? " (computed from official index — may differ ±0.1 from headline)" : ""}`
          : `FRED (${reg.src.series})`;
        await hub(env, "/internal/actual", { id: e.id, actual: d.value, dp: reg.src.type === "fomc" ? 2 : dp, revisedPrev: d.prevValue, source: label,
          url: d.url || (reg.src.type === "bls" ? `https://data.bls.gov/timeseries/${reg.src.series}` : `https://fred.stlouisfed.org/series/${reg.src.series}`) });
        n++;
      }
      const overdue = (plan.poll || []).some((e) => now - e.ts > 45 * 60e3 && lookup(e.title, e.country)?.src?.type === "bls");
      if (!n && overdue && data._errors?.length) throw new Error(data._errors.join(" | "));
      return n;
    }, log);
  }

  // ---- 4. Daily macro closes (keyless): US Treasury yields + real yield, DXY from ECB rates ----
  if (plan.macroDue) {
    await step(env, "macro", "Daily yields & USD (US Treasury, ECB)", async () => {
      const posts = [];
      const nom = await fetchTreasury(env, "daily_treasury_yield_curve", ["BC_2YEAR", "BC_10YEAR"]);
      for (const r of nom) {
        if (r.BC_10YEAR !== null) posts.push({ symbol: "US10Y", price: r.BC_10YEAR, date: r.date, source: "US Treasury (daily)" });
        if (r.BC_2YEAR !== null) posts.push({ symbol: "US02Y", price: r.BC_2YEAR, date: r.date, source: "US Treasury (daily)" });
      }
      const real = await fetchTreasury(env, "daily_treasury_real_yield_curve", ["TC_10YEAR"]).catch(() => []);
      for (const r of real) if (r.TC_10YEAR !== null) posts.push({ symbol: "DFII10", price: r.TC_10YEAR, date: r.date, source: "US Treasury (daily)" });
      const dxy = await fetchDxyDaily(env).catch(() => []);
      for (const r of dxy) posts.push({ symbol: "DXY", price: r.value, date: r.date, time: "13:15:00", source: "Computed from ECB rates (daily)" });
      for (const p of posts) await hub(env, "/internal/macro", p);
      await hub(env, "/internal/macro", { done: true });
      return posts.length;
    }, log);
  }

  // ---- 5. Morning digest ----
  if (plan.digestDue) {
    await step(env, "digest", "Morning digest", async () => {
      const f = await hub(env, "/internal/digest/facts", {});
      const ov = await writeOverview(env, f.facts, plan.budget);
      const saved = await hub(env, "/internal/digest/save", { overview: ov.text, used: ov.used });
      if (saved.send) await sendTelegram(env, saved.tg);
      return 1;
    }, log);
  }

  // ---- 6. Alerts: Telegram + spoken squawk + page banner ----
  const alerts = await hub(env, "/internal/alerts/claim", {});
  for (const a of alerts) {
    if (a.telegram) {
      try { await sendTelegram(env, a.tg); await hub(env, "/internal/source", { key: "telegram", name: "Telegram delivery", ok: true, count: 1 }); }
      catch (e) { await hub(env, "/internal/source", { key: "telegram", name: "Telegram delivery", ok: false, error: e.message }); log.push("telegram: " + e.message); }
    }
    try {
      await squawkStub(env).fetch("https://squawk/internal/announce", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ speak: a.speak, alert: { id: a.id, kind: a.kind, ref: a.ref, severity: a.severity, title: a.title, link: a.link } }),
      });
    } catch (e) { log.push("announce: " + e.message); }
  }
  if (alerts.length) log.push(`alerts: ${alerts.length}`);
  return log;
}

// Fetch official data for snapshot/poll events: BLS (key or key-free), FRED (key), FOMC statement (no key).
async function fetchOfficial(env, events) {
  const bls = {}, fred = {}, fomc = [];
  for (const e of events) {
    const src = lookup(e.title, e.country)?.src;
    if (!src) continue;
    if (src.type === "bls") bls[src.series] = src;
    if (src.type === "fred" && env.FRED_API_KEY) fred[src.series] = src;
    if (src.type === "fomc" && e.mode === "poll") fomc.push(e);
  }
  const out = {};
  if (Object.keys(bls).length) {
    if (env.BLS_API_KEY) Object.assign(out, parseBls(await fetchBls(env, Object.keys(bls)), bls));
    else {
      // Keyless: read the headline straight from the BLS release feeds (no daily quota).
      const pollEv = events.filter((e) => e.mode === "poll");
      const kinds = [...new Set(Object.keys(bls).map((s) => BLS_FEED_OF[s]).filter(Boolean))];
      const feeds = {};
      for (const k of kinds) { try { feeds[k] = await fetchBlsFeed(env, k); } catch (e) { out._errors = (out._errors || []).concat(e.message); } }
      for (const series of Object.keys(bls)) {
        for (const e of pollEv) {
          if (lookup(e.title, e.country)?.src?.series !== series) continue;
          const v = parseBlsFeedValue(series, feeds[BLS_FEED_OF[series]], e.ts);
          if (v) { out[series] = v; break; }
        }
      }
      // Old keyless API only as a last resort, and never while it is rate-limited (shared Cloudflare IPs hit its daily cap).
      const missing = Object.keys(bls).filter((s) => !out[s]);
      if (missing.length && pollEv.length && !(events.blsV1PauseUntil > Date.now())) {
        try { Object.assign(out, parseBlsLevels(await fetchBlsV1(env, missing), bls)); }
        catch (e) { if (/429/.test(e.message)) out._blsPause = true; out._errors = (out._errors || []).concat(e.message); }
      }
    }
  }
  for (const [series, spec] of Object.entries(fred).slice(0, 4)) {
    const v = parseFred(await fetchFred(env, series, spec.units, 3), spec);
    if (v) out[series] = v;
  }
  if (fomc.length) {
    const st = await fetchFomcStatement(env, fomc[0].ts);
    const rate = st && parseFomcRate(st.text);
    if (rate) out.FOMC = { period: "fomc:" + fomc[0].ts, value: rate.upper, prevValue: null, url: st.url };
  }
  return out;
}
