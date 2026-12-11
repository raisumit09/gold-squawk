// Gold & USD intelligence panel: Brief · Calendar · News · History · Settings.
// Everything shown here comes from /api/*. No values are invented in the browser.
(() => {
  "use strict";
  const root = document.getElementById("intel");
  if (!root) return;

  // ---------- helpers ----------
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const safeUrl = (u) => (/^https?:\/\//i.test(String(u || "")) ? esc(u) : "#");
  const TZ = "Asia/Kolkata";
  const tIST = (ms, opt = {}) => (ms ? new Date(ms).toLocaleString("en-IN", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false, ...opt }) : "—");
  const dIST = (ms) => new Date(ms).toLocaleDateString("en-IN", { timeZone: TZ, weekday: "short", day: "2-digit", month: "short" });
  const ago = (ms) => { const m = Math.round((Date.now() - ms) / 60000); return m < 1 ? "just now" : m < 60 ? m + "m ago" : m < 1440 ? Math.round(m / 60) + "h ago" : Math.round(m / 1440) + "d ago"; };
  const store = { get: (k, d) => { try { return localStorage.getItem("intel_" + k) ?? d; } catch { return d; } },
    set: (k, v) => { try { localStorage.setItem("intel_" + k, v); } catch {} } };
  const adminKey = () => store.get("admin", "");
  async function api(path, opts = {}) {
    const headers = { "Content-Type": "application/json" };
    if (adminKey()) headers["X-Admin-Key"] = adminKey();
    const r = await fetch(path, { method: opts.body ? "POST" : "GET", headers, body: opts.body ? JSON.stringify(opts.body) : undefined });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || "HTTP " + r.status);
    return j;
  }
  const biasBadge = (b, conf) => {
    if (!b) return `<span class="badge b-neu">Gold: Unavailable</span>`;
    const cls = b === "BULLISH" ? "b-bull" : b === "BEARISH" ? "b-bear" : "b-neu";
    const arrow = b === "BULLISH" ? "▲" : b === "BEARISH" ? "▼" : "•";
    return `<span class="badge ${cls}" title="Directional pressure on Gold, not a guaranteed move">${arrow} GOLD ${esc(b)}${conf ? ` · ${esc(conf)} conf` : ""}</span>`;
  };
  const usdBadge = (b) => b ? `<span class="badge ${b === "BULLISH" ? "b-bull" : b === "BEARISH" ? "b-bear" : "b-neu"}">USD ${esc(b)}</span>` : "";
  const sevBadge = (s) => `<span class="badge b-s${s}">${["", "S1 CRITICAL", "S2 HIGH", "S3 MEDIUM", "S4 LOW"][s] || "—"}</span>`;
  const qualBadge = (q, n) => `<span class="badge ${q === "OFFICIAL" ? "b-off" : q === "ESTABLISHED" ? "b-est" : "b-unv"}">${q === "OFFICIAL" ? "Official" : q === "ESTABLISHED" ? "Established publisher" : "Unverified / developing"}${n ? ` · ${n} source${n > 1 ? "s" : ""}` : ""}</span>`;
  const num = (v, dp = 2) => (v === null || v === undefined ? "—" : Number(v).toFixed(dp));
  const signed = (v, dp = 2) => (v === null || v === undefined ? "" : `<span class="${v >= 0 ? "up" : "down"}">${v >= 0 ? "+" : ""}${Number(v).toFixed(dp)}</span>`);
  const reaction = (r, bias) => {
    if (!r) return "";
    const fmt = (v) => (v === null ? "pending" : (v >= 0 ? "+$" : "−$") + Math.abs(v).toFixed(2));
    let verdict = "";
    if (r.m60 !== null && bias && bias !== "NEUTRAL") {
      const hit = (bias === "BULLISH" && r.m60 > 0) || (bias === "BEARISH" && r.m60 < 0);
      verdict = hit ? ` <span class="ok">✓ matched the ${bias.toLowerCase()} call</span>` : ` <span class="bad">✗ against the call</span>`;
    }
    return `<div class="react">Gold reaction from ${num(r.at)}: 15m ${fmt(r.m15)} · 60m ${fmt(r.m60)}${verdict}</div>`;
  };
  const DISC = `<div class="disc">Informational decision-support only — not financial advice and not a trade signal. Bias labels describe likely directional pressure, not guaranteed moves. Verified facts are linked to sources; "why" text is AI/rules interpretation. Missing data is shown as Unavailable, never estimated.</div>`;

  // ---------- skeleton ----------
  root.innerHTML = `
    <div class="ibanner" id="ibanner"></div>
    <div class="itabs" id="itabs"></div>
    <div id="ibody"></div>`;
  const body = document.getElementById("ibody");
  let tab = store.get("tab", "impact");
  let isAdmin = false;
  const wantsAdmin = () => /#admin\b/.test(location.hash);
  function drawTabs() {
    const tabs = ["impact:Impact", "brief:Brief", "calendar:Calendar", "news:News", "history:History"];
    if (isAdmin || wantsAdmin()) tabs.push("settings:Settings");
    if (tab === "settings" && !(isAdmin || wantsAdmin())) tab = "brief";
    document.getElementById("itabs").innerHTML = tabs.map((x) => { const [k, l] = x.split(":"); return `<button data-tab="${k}">${l}</button>`; }).join("");
  }
  async function verifyAdmin() {
    if (!adminKey()) return false;
    try { await api("/api/config"); return true; } catch { store.set("admin", ""); return false; }
  }
  window.addEventListener("hashchange", () => { if (wantsAdmin()) { tab = "settings"; drawTabs(); render(); } });
  let refreshTimer = null;
  document.getElementById("itabs").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-tab]"); if (!b) return;
    tab = b.dataset.tab; store.set("tab", tab);
    if (tab !== "impact") { if (impFull) toggleFull(false); document.getElementById("impwrap")?.remove(); }
    render();
  });

  // ---------- live alerts from the squawk WebSocket ----------
  window.addEventListener("squawk-msg", (ev) => {
    const m = ev.detail || {};
    if (m.type !== "intel_alert") return;
    const bn = document.getElementById("ibanner");
    bn.className = "ibanner s" + (m.severity === 1 ? 1 : 2);
    bn.innerHTML = `${m.severity === 1 ? "🔴" : "🟠"} ${esc(m.title)}<small>${m.kind === "event" ? "Data release" : "News"} · ${tIST(m.ts)} IST · tap to open</small>`;
    bn.onclick = () => { bn.className = "ibanner"; if (m.kind === "story") openStory(+m.ref); else { tab = "calendar"; render(); } };
    if (tab === "brief" || tab === "news" || tab === "calendar") render(true);
  });

  async function render(quiet) {
    document.querySelectorAll("#itabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === tab));
    clearInterval(refreshTimer);
    if (!quiet) body.innerHTML = `<div class="empty">Loading…</div>`;
    try {
      if (tab === "impact") await renderImpact(quiet);
      else if (tab === "brief") await renderBrief();
      else if (tab === "calendar") await renderCalendar();
      else if (tab === "news") await renderNews();
      else if (tab === "history") await renderHistory();
      else await renderSettings();
    } catch (e) {
      body.innerHTML = `<div class="empty">Could not load: ${esc(e.message)}</div>`;
    }
    if (tab === "impact") refreshTimer = setInterval(() => { if (!document.hidden) renderImpact(true); }, 120000);
    else if (tab !== "settings" && tab !== "history") refreshTimer = setInterval(() => { if (!document.hidden) render(true); }, 60000);
  }

  // ---------- story card ----------
  function storyCard(s, open = false) {
    const sc = s.score || {};
    return `<div class="story sev${s.severity}" data-id="${s.id}">
      <div class="row">${sevBadge(s.severity)} ${biasBadge(s.gold_bias, s.gold_conf)} ${usdBadge(s.usd_bias)}
        ${s.impact ? `<span class="badge">Impact ${esc(s.impact)}</span>` : ""} ${qualBadge(s.quality, s.source_count)}
        <span class="badge">${esc(s.category_label)}</span></div>
      <h4><a href="${safeUrl(s.link)}" target="_blank" rel="noopener">${esc(s.title)}</a></h4>
      <div class="meta">${esc(s.publisher || "")} · ${tIST(s.published_at || s.first_seen, { day: "2-digit", month: "short" })} IST · ${ago(s.first_seen)}
        ${s.last_updated - s.first_seen > 60000 ? ` · updated ${ago(s.last_updated)}` : ""}
        ${s.status === "pending" ? ` · <span class="muted">AI analysis pending (rules view)</span>` : s.analysis_by === "rules" ? ` · <span class="muted">rules-only analysis</span>` : ""}</div>
      ${s.what_happened ? `<p><b>What happened:</b> ${esc(s.what_happened)}</p>` : ""}
      ${s.why_gold ? `<p><b>Why it matters for Gold:</b> ${esc(s.why_gold)}</p>` : ""}
      ${s.why_usd ? `<p><b>USD:</b> ${esc(s.why_usd)}</p>` : ""}
      ${s.transmission ? `<p class="tx">⛓ ${esc(s.transmission)}</p>` : ""}
      ${s.changed ? `<p class="muted" style="font-size:12px">What changed: ${esc(s.changed)}</p>` : ""}
      ${reaction(s.reaction, s.gold_bias)}
      <details ${open ? "open" : ""} data-story="${s.id}"><summary>Sources, timeline, confirm / invalidate · Priority ${sc.priority ?? "—"} = R${sc.R} × I${sc.I} × F${sc.F} × C${sc.C}</summary><div class="sd">Loading…</div></details>
    </div>`;
  }

  body.addEventListener("toggle", async (e) => {
    const d = e.target;
    if (d.tagName !== "DETAILS" || !d.open || !d.dataset.story || d.dataset.loaded) return;
    d.dataset.loaded = "1";
    try {
      const s = await api("/api/story?id=" + d.dataset.story);
      d.querySelector(".sd").innerHTML = `
        ${s.confirm ? `<p><b>Would confirm:</b> ${esc(s.confirm)}</p>` : ""}
        ${s.invalidate ? `<p><b>Would invalidate:</b> ${esc(s.invalidate)}</p>` : ""}
        <p class="muted" style="font-size:12px">Score: Relevance ${s.score.R}/5 × Impact ${s.score.I}/5 × Freshness ${s.score.F}/5 × Source confidence ${s.score.C}/5.
          Impact = how much it could matter; confidence = how well corroborated. Analysis by ${esc(s.analysis_by || "rules")}.</p>
        <b class="muted" style="font-size:12px">Sources (${s.articles.length})</b>
        <ul>${s.articles.map((a) => `<li>${qualBadge(a.quality)} <a href="${safeUrl(a.url)}" target="_blank" rel="noopener">${esc(a.publisher || a.domain)}</a> — ${esc(a.title)} <span class="muted">${tIST(a.published_at, { day: "2-digit", month: "short" })}</span></li>`).join("")}</ul>
        <b class="muted" style="font-size:12px">Timeline</b>
        <ul>${s.timeline.map((t) => `<li><span class="muted">${tIST(t.ts, { day: "2-digit", month: "short" })}</span> ${esc(t.note)}</li>`).join("")}</ul>
        ${s.related.length ? `<b class="muted" style="font-size:12px">Related</b><ul>${s.related.map((r) => `<li>${biasBadge(r.gold_bias)} <a href="#" data-open="${r.id}">${esc(r.title)}</a></li>`).join("")}</ul>` : ""}`;
    } catch (err) { d.querySelector(".sd").textContent = "Could not load: " + err.message; }
  }, true);
  body.addEventListener("click", (e) => {
    const a = e.target.closest("[data-open]");
    if (a) { e.preventDefault(); openStory(+a.dataset.open); }
  });
  async function openStory(id) {
    tab = "news"; store.set("tab", tab);
    document.querySelectorAll("#itabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === tab));
    const s = await api("/api/story?id=" + id);
    body.innerHTML = `<button class="ibtn" id="backNews">← All news</button><div style="height:10px"></div>${storyCard(s, true)}${DISC}`;
    document.getElementById("backNews").onclick = () => render();
    body.querySelector("details").dispatchEvent(new Event("toggle"));
  }

  // ---------- Brief ----------
  function quoteCard(q, title, dp = 2, unit = "") {
    if (!q) return `<div class="icard"><div class="k">${esc(title)}</div><div class="v muted">Unavailable</div><div class="m">No configured source</div></div>`;
    return `<div class="icard"><div class="k">${esc(q.label === q.symbol ? title : q.label)}</div>
      <div class="v">${num(q.price, dp)}${unit}</div>
      <div class="m">${q.chg !== null ? signed(q.chg, dp) + ` vs ${esc(q.vs || "~24h")} · ` : ""}${esc(q.status)}</div>
      <div class="m">${esc(q.source)} · ${tIST(q.ts, { day: "2-digit", month: "short" })} IST</div>
      ${q.range12h ? `<div class="m">12h range ${num(q.range12h.lo)} – ${num(q.range12h.hi)}</div>` : ""}</div>`;
  }
  function calRows(evs, withDay) {
    let lastDay = "";
    return evs.map((e) => {
      const day = dIST(e.ts);
      const dayRow = withDay && day !== lastDay ? `<tr class="day"><td colspan="9">${esc(day)}</td></tr>` : "";
      lastDay = day;
      const gold = e.gold_bias ? biasBadge(e.gold_bias) : e.actual ? "" : `<span class="muted">awaiting</span>`;
      return `${dayRow}<tr class="ev" data-ev="${esc(e.id)}">
        <td>${tIST(e.ts)}</td><td>${esc(e.country)}</td>
        <td><span class="imp ${esc(e.impact)}"></span>${esc(e.name)}</td>
        <td><b>${e.actual ? esc(e.actual) : `<span class="muted" title="${e.ts < Date.now() ? esc(e.has_source ? "Fetching from the official source — retried every minute for 3h, then hourly for 10 days" : e.country === "USD" ? "No free official feed for this release (FRED key or manual entry)" : "Only US releases get automatic actuals") : ""}">${e.ts >= Date.now() ? "—" : e.has_source && Date.now() - e.ts < 10 * 86400e3 ? "Fetching…" : "Unavailable"}</span>`}</b></td>
        <td>${esc(e.consensus ?? e.forecast ?? "Unavailable")}${e.consensus ? "" : e.forecast ? ' <span class="muted" title="Not yet frozen">*</span>' : ""}</td>
        <td class="hide-m">${esc(e.previous || "—")}${e.revised_prev ? ` <span class="muted">(rev ${esc(e.revised_prev)})</span>` : ""}</td>
        <td class="hide-m">${e.surprise !== null && e.surprise !== undefined ? signed(e.surprise, Math.abs(e.surprise) < 10 ? 2 : 0) : ""}</td>
        <td class="hide-m">${esc(e.verdict || "")}</td><td>${gold} ${e.usd_bias && e.usd_bias !== "MIXED" ? usdBadge(e.usd_bias) : ""}</td></tr>`;
    }).join("");
  }
  const calHead = `<tr><th>IST</th><th>Ccy</th><th>Event</th><th>Actual</th><th>Consensus</th><th class="hide-m">Previous</th><th class="hide-m">Surprise</th><th class="hide-m">Read</th><th>Bias</th></tr>`;

  // ---------- IMPACT MAP: XAUUSD chart + what moved it and why ----------
  let lwcP = null, impRange = store.get("irange2", "1m"), impMode = store.get("imode", "big"), impChart = null, impSeries = null, impBands = null, impData = null, impSel = null;
  const loadLwc = () => lwcP || (lwcP = new Promise((ok, no) => {
    if (window.LightweightCharts) return ok();
    const s = document.createElement("script"); s.src = "/vendor/lightweight-charts.js"; s.onload = ok; s.onerror = () => { lwcP = null; no(new Error("chart library failed to load")); };
    document.head.appendChild(s);
  }));
  const IST_OFF = 19800; // chart shows IST
  const toBar = (ms, bar) => Math.floor(ms / bar) * bar / 1000 + IST_OFF;
  const usd = (m) => m == null ? "—" : (m > 0 ? "+" : m < 0 ? "−" : "±") + "$" + Math.abs(m).toFixed(Math.abs(m) < 10 ? 1 : 0);
  const mvCls = (m) => m == null ? "" : m > 0 ? "up" : m < 0 ? "dn" : "";
  const SHORT = { "CPI inflation": "CPI", "PPI": "PPI", "Jobs report": "NFP", "Fed decision": "Fed", "PCE inflation": "PCE", "Jobless claims": "Claims",
    "GDP": "GDP", "Retail sales": "Retail", "JOLTS": "JOLTS", "ISM": "ISM", "Major news": "News" };
  const pinShort = (p) => SHORT[p.family] || p.title.split(" ").slice(0, 2).join(" ");
  const pinMove = (p) => p.reaction?.x5 ?? p.reaction?.m15 ?? null;
  const dtIST = (ms) => `${dIST(ms)} ${tIST(ms)}`;
  async function renderImpact(quiet) {
    const d = await api(`/api/impact?range=${impRange}&mode=${impMode}`);
    impData = d;
    if (!quiet || !document.getElementById("impchart")) {
      const full = impFull;
      document.getElementById("impwrap")?.remove();      // may sit on <body> while expanded
      document.getElementById("impslot")?.remove();
      body.innerHTML = `
        <div id="impslot"></div><div id="impwrap" class="${full ? "imp-full" : ""}">
          <div class="imp-head">
            <div><b>Impact map · XAUUSD</b><small>Pins = CPI · PPI · NFP · Fed · PCE and big headlines, with the move within 5 minutes. Shaded = 24h moves over $100.</small></div>
            <div class="imp-ctl">
              <div class="seg" id="imprange">${["1d", "1w", "1m", "3m", "6m", "1y"].map((r) => `<button data-r="${r}" class="${r === impRange ? "on" : ""}">${r.toUpperCase()}</button>`).join("")}</div>
              <div class="seg" id="impmode"><button data-m="big" class="${impMode === "big" ? "on" : ""}" title="Only releases/news that moved gold $${d.threshold}+ within 5 minutes">≥ $${d.threshold} in 5m</button><button data-m="all" class="${impMode === "all" ? "on" : ""}" title="Every CPI, PPI, NFP, Fed and PCE release">All key releases</button></div>
              <button class="ibtn" id="impexp" title="Expand chart">${full ? "✕ Close" : "⤢ Expand"}</button>
            </div>
          </div>
          <div class="imp-chart" id="impchart"><div class="empty">Loading chart…</div></div>
          <div class="imp-tip" id="imptip"></div>
          <div class="imp-legend"><span><i class="lg up"></i>pin: gold up within 5 min</span><span><i class="lg dn"></i>pin: gold down</span><span><i class="lg band"></i>24h move &gt; $100</span><span class="muted">hover a pin or shaded zone for the story</span></div>
          <div class="imp-detail" id="impdetail"></div>
        </div>
        <div class="imp-cols">
          <div><h4>What moved gold <small id="impcount"></small></h4><div id="implist"></div></div>
          <div><h4>Big 24-hour moves (over $100) <small>and why</small></h4><div id="impbands"></div>
            <h4>Coming up (US)</h4><div id="impup"></div>
            <h4>How hard each release hits gold <small>avg move in 5 min · last 12 months</small></h4><div id="impsens"></div></div>
        </div>
        <div class="disc" id="impdisc"></div>`;
      document.getElementById("imprange").onclick = (e) => {
        const b = e.target.closest("button[data-r]"); if (!b) return;
        impRange = b.dataset.r; store.set("irange2", impRange); impSel = null; renderImpact(false);
      };
      document.getElementById("impmode").onclick = (e) => {
        const b = e.target.closest("button[data-m]"); if (!b) return;
        impMode = b.dataset.m; store.set("imode", impMode); impSel = null; renderImpact(false);
      };
      document.getElementById("impexp").onclick = () => toggleFull();
      if (full) toggleFull(true);
      try { await loadLwc(); } catch (e) { document.getElementById("impchart").innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
      buildChart();
    } else updateChart();
    drawImpactLists();
  }
  let impFull = false;
  function toggleFull(force) {
    const w = document.getElementById("impwrap"); if (!w) return;
    const on = typeof force === "boolean" ? force : !impFull;
    impFull = on;
    // fixed overlay must live on <body>: a transformed ancestor would trap it inside the panel
    if (on && w.parentNode !== document.body) document.body.appendChild(w);
    if (!on) { const slot = document.getElementById("impslot"); if (slot && w.parentNode === document.body) slot.after(w); }
    w.classList.toggle("imp-full", on);
    document.body.classList.toggle("noscroll", on);
    document.getElementById("impexp").textContent = on ? "✕ Close" : "⤢ Expand";
    setTimeout(() => impChart?.timeScale().fitContent(), 60);
  }
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") toggleFull(false); });
  function buildChart() {
    const el = document.getElementById("impchart");
    if (!el || !window.LightweightCharts) return;
    if (impChart) { try { impChart.remove(); } catch {} impChart = null; }
    el.innerHTML = "";
    if (!impData.candles.length) { el.innerHTML = `<div class="empty">No XAUUSD price history for this range yet — it loads in the background (about an hour for a full year).</div>`; return; }
    const LW = window.LightweightCharts;
    impChart = LW.createChart(el, { autoSize: true,
      layout: { background: { color: "transparent" }, textColor: "#9aa3b2", fontSize: 11 },
      grid: { vertLines: { color: "rgba(255,255,255,.04)" }, horzLines: { color: "rgba(255,255,255,.05)" } },
      rightPriceScale: { borderColor: "rgba(255,255,255,.1)" },
      timeScale: { borderColor: "rgba(255,255,255,.1)", timeVisible: impData.bar < 4 * 3600e3, secondsVisible: false, minBarSpacing: 0.05 },
      crosshair: { mode: 0 }, localization: { priceFormatter: (p) => p.toFixed(2) } });
    impBands = impChart.addHistogramSeries({ priceScaleId: "bands", lastValueVisible: false, priceLineVisible: false, base: 0 });
    impChart.priceScale("bands").applyOptions({ scaleMargins: { top: 0, bottom: 0 }, visible: false });
    impSeries = impChart.addCandlestickSeries({ upColor: "#26a69a", downColor: "#ef5350", borderVisible: false, wickUpColor: "#26a69a", wickDownColor: "#ef5350" });
    updateChart();
    impChart.timeScale().fitContent();
    impChart.subscribeClick((prm) => { const p = prm.time && pinsAt(prm.time)[0]; if (p) selectPin(p, false); });
    impChart.subscribeCrosshairMove(showTip);
  }
  const pinsAt = (time) => impData.pins.filter((p) => toBar(p.ts, impData.bar) === time);
  const bandAt = (time) => impData.bands.find((b) => time >= toBar(b.from, impData.bar) && time <= toBar(b.to - 1, impData.bar));
  function showTip(prm) {
    const tip = document.getElementById("imptip");
    if (!tip) return;
    if (!prm.time || !prm.point) { tip.style.display = "none"; return; }
    const ps = pinsAt(prm.time), b = !ps.length && bandAt(prm.time);
    if (!ps.length && !b) { tip.style.display = "none"; return; }
    if (ps.length) {
      tip.innerHTML = ps.slice(0, 2).map((p) => { const r = p.reaction || {};
        return `<div class="tt"><b>${esc(p.title)}</b> <small>${dtIST(p.ts)} IST</small><div>${esc(p.why)}</div>
          <div class="tm"><span class="${mvCls(r.x5)}">5m ${usd(r.x5)}</span><span class="${mvCls(r.m15)}">15m ${usd(r.m15)}</span><span class="${mvCls(r.m60)}">1h ${usd(r.m60)}</span><span class="${mvCls(r.m240)}">4h ${usd(r.m240)}</span></div></div>`; }).join("");
    } else {
      tip.innerHTML = `<div class="tt"><b>24h move ${usd(b.move)}</b> <small>${dtIST(b.from)} → ${dtIST(b.to)} IST</small>
        <div>Gold went from $${b.start.toFixed(2)} to $${b.end.toFixed(2)} (range $${b.lo.toFixed(0)}–$${b.hi.toFixed(0)}).</div>
        ${b.note?.driver ? `<div class="drv">Driver: <b>${esc(b.note.driver)}</b></div>` : ""}
        <div>${b.note ? esc(b.note.summary) : "Searching that day's news for the cause…"}</div>
        ${b.pins.length ? `<div class="muted">Releases inside: ${esc(b.pins.join(", "))}</div>` : ""}</div>`;
    }
    const wrap = document.getElementById("impchart"), W = wrap.clientWidth;
    tip.style.display = "block";
    const tw = Math.min(340, W - 16);
    tip.style.width = tw + "px";
    tip.style.left = Math.max(8, Math.min(W - tw - 8, prm.point.x + 14)) + "px";
    tip.style.top = (wrap.offsetTop + Math.max(6, Math.min(wrap.clientHeight - tip.offsetHeight - 6, prm.point.y - 20))) + "px";
  }
  function updateChart() {
    if (!impSeries) return;
    const bar = impData.bar;
    const candles = impData.candles.map((c) => ({ time: c.t / 1000 + IST_OFF, open: c.o, high: c.h, low: c.l, close: c.c }));
    impSeries.setData(candles);
    impBands.setData(candles.map((c) => { const b = bandAt(c.time); return b ? { time: c.time, value: 1, color: b.move > 0 ? "rgba(38,166,154,.13)" : "rgba(239,83,80,.13)" } : { time: c.time, value: 0, color: "rgba(0,0,0,0)" }; }));
    const first = impData.candles[0]?.t ?? Infinity;
    const markers = impData.pins.filter((p) => p.ts >= first).map((p) => {
      const m = pinMove(p), up = m != null ? m > 0 : p.bias === "BULLISH";
      return { time: toBar(p.ts, bar), position: up ? "belowBar" : "aboveBar", shape: up ? "arrowUp" : "arrowDown",
        color: m == null ? "#8a93a5" : up ? "#26a69a" : "#ef5350", size: m != null && Math.abs(m) >= 50 ? 2 : 1,
        text: `${pinShort(p)} ${m != null ? usd(m) : ""}`.trim(), id: String(p.ts) };
    }).sort((a, b) => a.time - b.time);
    impSeries.setMarkers(markers);
  }
  function selectPin(p, zoom) {
    impSel = p.ts;
    const r = p.reaction || {};
    const lines = (p.lines || []).map((l) => `<tr><td>${esc(l.name)}</td><td><b>${esc(l.actual ?? "—")}</b></td><td>${esc(l.consensus ?? "—")}</td><td>${esc(l.previous ?? "—")}</td><td>${esc(l.verdict ?? "")}</td></tr>`).join("");
    document.getElementById("impdetail").innerHTML = `
      <div class="imp-card sel">
        <div class="imp-t">${p.kind === "news" ? "📰" : "📊"} <b>${esc(p.title)}</b> <small>${dtIST(p.ts)} IST</small> ${biasBadge(p.bias)}</div>
        <div class="imp-why">${esc(p.why)}</div>
        <div class="imp-moves"><span>Gold before <b>${r.base != null ? "$" + Number(r.base).toFixed(2) : "—"}</b></span>
          <span class="${mvCls(r.x5)}">within 5m <b>${usd(r.x5)}</b></span><span class="${mvCls(r.m15)}">15m <b>${usd(r.m15)}</b></span>
          <span class="${mvCls(r.m60)}">1h <b>${usd(r.m60)}</b></span><span class="${mvCls(r.m240)}">4h <b>${usd(r.m240)}</b></span>
          ${p.matched === true ? `<span class="ok">✓ moved the way the data pointed</span>` : p.matched === false ? `<span class="bad">✗ moved against the data</span>` : ""}</div>
        ${lines ? `<table class="imp-tbl"><tr><th>Release</th><th>Actual</th><th>Expected</th><th>Prev</th><th></th></tr>${lines}</table>` : ""}
        ${p.kind === "news" ? `<button class="linkbtn" data-story="${p.id}">Open story →</button>` : ""}
      </div>`;
    const sb = document.querySelector("#impdetail [data-story]"); if (sb) sb.onclick = () => openStory(+sb.dataset.story);
    document.querySelectorAll("#implist .imp-row").forEach((x) => x.classList.toggle("on", +x.dataset.ts === p.ts));
    if (zoom) zoomTo(p.ts - 12 * 3600e3, p.ts + 12 * 3600e3);
  }
  function zoomTo(a, b) {
    if (!impChart) return;
    const bar = impData.bar, pad = Math.max(b - a, bar * 40) / 2, mid = (a + b) / 2;
    impChart.timeScale().setVisibleRange({ from: toBar(mid - pad, bar), to: toBar(mid + pad, bar) });
    document.getElementById("impchart").scrollIntoView({ behavior: "smooth", block: "center" });
  }
  function drawImpactLists() {
    const d = impData;
    document.getElementById("impcount").textContent = d.pins.length ? `(${d.pins.length})` : "";
    document.getElementById("implist").innerHTML = d.pins.length ? d.pins.map((p) => {
      const m = pinMove(p);
      return `<div class="imp-row ${impSel === p.ts ? "on" : ""}" data-ts="${p.ts}">
        <div class="imp-mv ${mvCls(m)}">${m == null ? "—" : usd(m)}<small>${p.reaction?.x5 != null ? "in 5m" : p.reaction?.m15 != null ? "in 15m" : ""}</small></div>
        <div><b>${esc(p.title)}</b> <small>${dtIST(p.ts)}</small>
          ${p.matched === true ? `<span class="ok">✓</span>` : p.matched === false ? `<span class="bad">✗</span>` : ""}
          <div class="imp-why s">${esc(p.why)}</div></div></div>`;
    }).join("") : `<div class="empty">${d.mode === "big" ? `Nothing moved gold $${d.threshold}+ within 5 minutes in this range${d.history.done ? "" : " (history still loading)"}. Switch to “All key releases” to see every CPI/NFP/Fed print.` : "No key releases in this range."}</div>`;
    document.getElementById("implist").onclick = (e) => {
      const row = e.target.closest(".imp-row"); if (!row) return;
      const p = d.pins.find((x) => x.ts === +row.dataset.ts); if (p) selectPin(p, true);
    };
    document.getElementById("impbands").innerHTML = d.bands.length ? d.bands.map((b, i) => `
      <div class="imp-band" data-i="${i}"><span class="imp-mv ${mvCls(b.move)}">${usd(b.move)}</span>
        <div><b>${dIST(b.from)} → ${dIST(b.to)}</b> <small>${tIST(b.from)}–${tIST(b.to)} IST</small>
        <small>$${b.start.toFixed(0)} → $${b.end.toFixed(0)}${b.pins.length ? ` · ${esc(b.pins.join(", "))}` : ""}</small>
        ${b.note?.driver ? `<div class="drv">${esc(b.note.driver)}</div>` : ""}
        <div class="bwhy">${b.note ? esc(b.note.summary) : `<span class="muted">Searching that day's news for the cause…</span>`}</div>
        ${(b.note?.headlines || []).slice(0, 3).map((h) => `<a class="bhl" href="${safeUrl(h.url)}" target="_blank" rel="noopener">${esc(h.title)}${h.publisher ? ` <span class="muted">· ${esc(h.publisher)}</span>` : ""}</a>`).join("")}
        ${b.note?.by && b.note.by !== "rules" ? `<small class="muted">explained by AI from the headlines above</small>` : ""}</div></div>`).join("")
      : `<div class="empty">No 24-hour window moved more than $100 in this range.</div>`;
    document.getElementById("impbands").onclick = (e) => { if (e.target.closest("a")) return; const r = e.target.closest(".imp-band"); if (r) { const b = d.bands[+r.dataset.i]; zoomTo(b.from, b.to); } };
    document.getElementById("impup").innerHTML = d.upcoming.length ? d.upcoming.map((u) => {
      const sens = d.sensitivity.find((s) => s.family === u.family);
      return `<div class="imp-up"><span class="when">${dIST(u.ts)}<br><b>${tIST(u.ts)}</b></span>
        <div><b>${esc(u.title)}</b>${u.lines.map((l) => `<small>${esc(l.name)} · exp ${esc(l.consensus ?? "—")} · prev ${esc(l.previous ?? "—")}</small>`).join("")}
        ${sens ? `<small class="hint">Usually moves gold ~$${sens.avg} within 5 min (max $${sens.max}, ${sens.n} releases)</small>` : ""}</div></div>`;
    }).join("") : `<div class="empty">Nothing high-impact in the next 7 days.</div>`;
    const max = Math.max(1, ...d.sensitivity.map((s) => s.avg));
    document.getElementById("impsens").innerHTML = d.sensitivity.length ? d.sensitivity.map((s) => `
      <div class="sens"><span>${esc(s.family)}</span><div class="bar"><i style="width:${(s.avg / max * 100).toFixed(0)}%"></i></div>
        <b>$${s.avg}</b><small>${s.n} releases · biggest $${s.max} · ${s.bigPct}% moved $${d.threshold}+</small></div>`).join("")
      : `<div class="empty">Fills in as price history loads.</div>`;
    const h = d.history || {};
    document.getElementById("impdisc").innerHTML = `Chart = XAUUSD 15-minute data built from your TradingView feed${d.liveSince ? ` (since ${dIST(d.liveSince)})` : ""}; older history and any gaps are filled from ${esc(h.symbol || "PAXG")} 5-minute candles shifted to the XAUUSD level${h.offset != null ? ` (${usd(h.offset)})` : ""} — dollar moves match, the level can differ by a couple of dollars. ${h.done ? "" : `History is still loading${h.oldest ? `, back to ${dIST(h.oldest)} so far` : ""}. `}Moves are measured from the last price before the release. “Why” is a rules-based reading of the surprise, not a guarantee. Not financial advice.`;
    if (impSel) { const p = d.pins.find((x) => x.ts === impSel); if (p) selectPin(p, false); }
    else if (d.pins[0]) selectPin(d.pins[0], false);
    else document.getElementById("impdetail").innerHTML = "";
  }

  async function renderBrief() {
    const [b, dg] = await Promise.all([api("/api/brief"), api("/api/digest")]);
    const s = b.snapshot, d = dg.digest;
    body.innerHTML = `
      ${d ? `<div class="isec">Morning brief <span>${esc(d.day)} · generated ${tIST(d.generated_at)} IST</span></div>
        <div class="ov">${esc(d.overview)}<div class="by">Summary by ${esc(d.overview_by)} from the facts below · Top-story balance: ${d.balance.bull} Gold-bullish / ${d.balance.bear} Gold-bearish</div></div>`
        : `<div class="ov muted">The first morning brief is generated at your digest time (Settings). Live data below updates every minute.</div>`}
      <div class="isec">Today's calendar <span>times in IST · * = consensus not yet frozen</span></div>
      ${b.calendar.length ? `<div class="iwrap"><table class="ical">${calHead}${calRows(b.calendar, true)}</table></div>` : `<div class="empty">No tracked releases in the next 24h.</div>`}
      <div class="isec">What to watch</div>
      ${b.watch.length ? `<ul class="watch">${b.watch.map((w) => `<li>${w.kind === "story" ? `<a href="#" data-open="${w.id}">${esc(w.text)}</a>` : esc(w.text)}</li>`).join("")}</ul>` : `<div class="empty">Nothing flagged.</div>`}
      ${DISC}`;
    bindCalendarRows();
  }

  // ---------- Calendar ----------
  let calCache = {};
  async function renderCalendar() {
    const now = Date.now();
    const c = await api(`/api/calendar?from=${now - 2 * 86400e3}&to=${now + 7 * 86400e3}`);
    calCache = Object.fromEntries(c.events.map((e) => [e.id, e]));
    body.innerHTML = `
      <div class="isec">Economic calendar <span>Actual vs consensus (frozen just before release) vs previous · source last fetched ${c.lastFetch ? ago(c.lastFetch) : "never"}</span></div>
      ${c.events.length ? `<div class="iwrap"><table class="ical">${calHead}${calRows(c.events, true)}</table></div>` : `<div class="empty">Calendar not loaded yet — it refreshes every 2 hours.</div>`}
      <p class="muted" style="font-size:12px">Tap a row for the explanation. Actuals are pulled automatically from BLS/FRED for the main US releases (needs free API keys); others can be entered in admin mode. Consensus source: ForexFactory public feed. The surprise is always actual − consensus, never actual − previous.</p>
      ${DISC}`;
    bindCalendarRows();
  }
  function bindCalendarRows() {
    body.querySelectorAll("tr.ev").forEach((tr) => tr.addEventListener("click", async () => {
      const next = tr.nextElementSibling;
      if (next && next.classList.contains("det")) { next.remove(); return; }
      let e = calCache[tr.dataset.ev];
      if (!e) { const c = await api(`/api/calendar?from=${Date.now() - 3 * 86400e3}&to=${Date.now() + 8 * 86400e3}`); calCache = Object.fromEntries(c.events.map((x) => [x.id, x])); e = calCache[tr.dataset.ev]; }
      if (!e) return;
      const row = document.createElement("tr");
      row.className = "det";
      row.innerHTML = `<td colspan="9">
        ${e.explain ? `<p>${esc(e.explain)}</p>` : `<p class="muted">${e.actual ? "" : e.has_source ? "Actual will be fetched from the official source at release time." : "No automatic official source for this event — enter the actual manually (admin) or it stays Unavailable."}</p>`}
        ${e.actual_src ? `<p class="muted">Actual source: ${e.actual_url ? `<a href="${safeUrl(e.actual_url)}" target="_blank" rel="noopener">${esc(e.actual_src)}</a>` : esc(e.actual_src)} · recorded ${tIST(e.actual_at)} IST</p>` : ""}
        ${e.snap_at ? `<p class="muted">Consensus frozen at ${tIST(e.snap_at)} IST.${e.forecast_changed ? " " + esc(e.forecast_changed) : ""}</p>` : ""}
        ${reaction(e.reaction, e.gold_bias)}
        ${isAdmin ? `<div class="row" style="margin-top:8px;display:flex;gap:6px;flex-wrap:wrap">
            <input type="text" placeholder="Actual e.g. 0.4% or 225K" data-act style="max-width:200px">
            <button class="ibtn" data-save-act>Save actual</button>
            <select data-mybias style="max-width:160px"><option value="">My bias before release…</option><option ${e.my_bias === "BULLISH" ? "selected" : ""}>BULLISH</option><option ${e.my_bias === "BEARISH" ? "selected" : ""}>BEARISH</option><option ${e.my_bias === "NEUTRAL" ? "selected" : ""}>NEUTRAL</option></select>
            <input type="text" placeholder="Journal note" data-note value="${esc(e.my_note || "")}" style="max-width:260px">
            <button class="ibtn" data-save-j>Save journal</button></div>` : e.my_bias ? `<p class="muted">My bias: ${esc(e.my_bias)} — ${esc(e.my_note || "")}</p>` : ""}
      </td>`;
      tr.after(row);
      row.querySelector("[data-save-act]")?.addEventListener("click", async (ev) => {
        ev.stopPropagation();
        try { await api("/api/actual", { admin: true, body: { id: e.id, actual: row.querySelector("[data-act]").value } }); render(); }
        catch (err) { alertInline(row, err.message); }
      });
      row.querySelector("[data-save-j]")?.addEventListener("click", async (ev) => {
        ev.stopPropagation();
        try { await api("/api/journal", { admin: true, body: { id: e.id, my_bias: row.querySelector("[data-mybias]").value, my_note: row.querySelector("[data-note]").value } }); alertInline(row, "Saved ✓"); }
        catch (err) { alertInline(row, err.message); }
      });
      row.addEventListener("click", (ev) => ev.stopPropagation());
    }));
  }
  const alertInline = (el, msg) => { const p = document.createElement("p"); p.className = "muted"; p.textContent = msg; el.querySelector("td").appendChild(p); };

  // ---------- News ----------
  const CATS = { fed: "Fed / rates", inflation: "Inflation", labor: "Labour", growth: "Growth", yields: "Yields", dollar: "USD",
    geopolitics: "Geopolitics", gold: "Gold market", gold_demand: "Gold demand", banking: "Banking", fiscal: "Fiscal", trade: "Trade" };
  const filt = { sev: store.get("f_sev", ""), cat: "", bias: "", q: "" };
  function filterBar(extra = "") {
    return `<div class="ifilters">
      ${[1, 2, 3, 4].map((s) => `<button class="chip ${filt.sev.split(",").includes(String(s)) ? "on" : ""}" data-sev="${s}">S${s}</button>`).join("")}
      <select data-f="cat"><option value="">All topics</option>${Object.entries(CATS).map(([k, v]) => `<option value="${k}" ${filt.cat === k ? "selected" : ""}>${v}</option>`).join("")}</select>
      <select data-f="bias"><option value="">Bullish + Bearish</option><option value="BULLISH" ${filt.bias === "BULLISH" ? "selected" : ""}>Gold Bullish</option><option value="BEARISH" ${filt.bias === "BEARISH" ? "selected" : ""}>Gold Bearish</option></select>
      <input type="search" data-f="q" placeholder="Search headlines" value="${esc(filt.q)}">${extra}</div>`;
  }
  function bindFilters(rerender) {
    body.querySelectorAll("[data-sev]").forEach((b) => b.onclick = () => {
      const set = new Set(filt.sev.split(",").filter(Boolean));
      set.has(b.dataset.sev) ? set.delete(b.dataset.sev) : set.add(b.dataset.sev);
      filt.sev = [...set].sort().join(","); store.set("f_sev", filt.sev); rerender();
    });
    body.querySelectorAll("[data-f]").forEach((el) => el.onchange = () => { filt[el.dataset.f] = el.value; rerender(); });
  }
  const qs = (o) => Object.entries(o).filter(([, v]) => v !== "" && v !== null && v !== undefined).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&");

  async function renderNews() {
    const r = await api("/api/news?" + qs({ sev: filt.sev, cat: filt.cat, bias: filt.bias, q: filt.q, limit: 30 }));
    body.innerHTML = `<div class="isec">Live news <span>${r.total} relevant stories stored · newest first · every story carries a Gold bias</span></div>
      ${filterBar()}<div id="nlist">${r.stories.map((s) => storyCard(s)).join("") || `<div class="empty">No stories match.</div>`}</div>
      ${r.stories.length === 30 ? `<button class="ibtn" id="more">Load older</button>` : ""}${DISC}`;
    bindFilters(renderNews);
    let last = r.stories.at(-1)?.last_updated;
    const more = document.getElementById("more");
    if (more) more.onclick = async () => {
      const x = await api("/api/news?" + qs({ sev: filt.sev, cat: filt.cat, bias: filt.bias, q: filt.q, limit: 30, before: last }));
      document.getElementById("nlist").insertAdjacentHTML("beforeend", x.stories.map((s) => storyCard(s)).join(""));
      last = x.stories.at(-1)?.last_updated;
      if (x.stories.length < 30) more.remove();
    };
  }

  // ---------- History ----------
  async function renderHistory() {
    const today = new Date().toLocaleDateString("en-CA", { timeZone: TZ });
    const from = store.get("h_from", today), to = store.get("h_to", today);
    const range = (d, end) => Date.parse(d + "T00:00:00+05:30") + (end ? 86400e3 : 0);
    const [r, st, dg] = await Promise.all([
      api("/api/news?" + qs({ sev: filt.sev, cat: filt.cat, bias: filt.bias, q: filt.q, limit: 100, from: range(from), to: range(to, true), sort: "priority" })),
      api("/api/stats"), api("/api/digest")]);
    const statTable = (obj, title) => {
      const rows = Object.entries(obj || {});
      return `<div class="icard stat"><div class="k">${title}</div>${rows.length ? `<table><tr><th></th><th>Calls</th><th>Hit rate (60m)</th><th>Avg |move|</th></tr>
        ${rows.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${v.n}</td><td>${v.hitRate}%</td><td>$${v.avgAbsMove}</td></tr>`).join("")}</table>` : `<div class="m">No measured reactions yet.</div>`}</div>`;
    };
    body.innerHTML = `
      <div class="isec">Track record <span>${esc(st.note)}</span></div>
      <div class="igrid" style="grid-template-columns:repeat(auto-fill,minmax(260px,1fr))">
        ${statTable(st.stories.bySeverity, "Stories by severity")}${statTable(st.stories.byConfidence, "Stories by confidence")}
        ${statTable(st.events, "Data releases by impact")}
        <div class="icard"><div class="k">Archive</div><div class="kv" style="margin-top:6px">
          <span class="muted">Stories</span><span>${st.counts.stories}</span><span class="muted">Articles</span><span>${st.counts.articles}</span>
          <span class="muted">Events</span><span>${st.counts.events}</span><span class="muted">Digests</span><span>${st.counts.digests}</span></div></div>
      </div>
      <div class="isec">Past morning briefs</div>
      <div class="ifilters"><select id="dday"><option value="">Select a day…</option>${dg.days.map((d) => `<option>${d}</option>`).join("")}</select></div>
      <div id="dview"></div>
      <div class="isec">Story archive <span>sorted by priority</span></div>
      ${filterBar(`<input type="date" id="hfrom" value="${from}"><input type="date" id="hto" value="${to}">`)}
      ${r.stories.map((s) => storyCard(s)).join("") || `<div class="empty">No stories in this range.</div>`}${DISC}`;
    bindFilters(renderHistory);
    document.getElementById("hfrom").onchange = (e) => { store.set("h_from", e.target.value); renderHistory(); };
    document.getElementById("hto").onchange = (e) => { store.set("h_to", e.target.value); renderHistory(); };
    document.getElementById("dday").onchange = async (e) => {
      if (!e.target.value) return;
      const x = (await api("/api/digest?day=" + e.target.value)).digest;
      document.getElementById("dview").innerHTML = x ? `<div class="ov">${esc(x.overview)}<div class="by">${tIST(x.generated_at)} IST · by ${esc(x.overview_by)}</div></div>
        ${x.top.map((s) => storyCard(s)).join("")}` : "";
    };
  }

  // ---------- Settings ----------
  function renderSignIn(msg) {
    body.innerHTML = `<div class="isec">Admin sign-in</div>
      <div class="icard"><div class="ifilters" style="margin:0"><input type="password" id="akey" placeholder="ADMIN_KEY" style="flex:1">
        <button class="ibtn gold" id="asave">Unlock</button></div>
        <div class="m" style="margin-top:6px">${esc(msg || "Settings are visible only to the owner. The key is stored only in this browser.")}</div></div>`;
    const go = async () => {
      store.set("admin", document.getElementById("akey").value.trim());
      isAdmin = await verifyAdmin();
      if (isAdmin) { history.replaceState(null, "", location.pathname); drawTabs(); render(); }
      else renderSignIn("Wrong key — try again.");
    };
    document.getElementById("asave").onclick = go;
    document.getElementById("akey").onkeydown = (e) => { if (e.key === "Enter") go(); };
  }

  async function renderSettings() {
    if (!isAdmin) { renderSignIn(); return; }
    const [s, cfg, st] = await Promise.all([api("/api/settings"), api("/api/config"), api("/api/status")]);
    const flag = (ok, txt, how) => `<span class="${ok ? "ok" : "bad"}">${ok ? "✓" : "✗"}</span><span>${txt}${ok ? "" : ` <span class="muted">— ${how}</span>`}</span>`;
    body.innerHTML = `
      <div class="isec">Admin <span><button class="ibtn" id="alock">Sign out on this browser</button></span></div>

      <div class="isec">Connections (Cloudflare → Worker → Settings → Variables and Secrets)</div>
      <div class="icard kv">
        ${flag(cfg.ai.gemini, "Gemini AI (main analyst)", "add GEMINI_API_KEY from aistudio.google.com")}
        ${flag(cfg.ai.groq, "Groq AI (backup)", "optional: add GROQ_API_KEY from console.groq.com")}
        ${flag(cfg.telegram, "Telegram alerts", cfg.telegramBot ? "add TELEGRAM_CHAT_ID (use Find my chat below)" : "add TELEGRAM_BOT_TOKEN from @BotFather, then TELEGRAM_CHAT_ID")}
        ${cfg.bls ? flag(true, "BLS actuals (CPI, NFP, PPI…)", "") : `<div><span class="ok">✓</span> BLS actuals (CPI, NFP, PPI…) <span class="muted">— read from the official BLS release feeds (no key needed). Optional: BLS_API_KEY adds revisions.</span></div>`}
        ${flag(cfg.fred, "FRED actuals + daily yields", "add FRED_API_KEY (free, fred.stlouisfed.org)")}
        ${flag(cfg.webhookSecret, "Webhook secret", "recommended")}
      </div>

      <div class="isec">Pipeline status <span>${isAdmin ? `<button class="ibtn" id="runnow">Run now</button>` : ""}</span></div>
      <div class="icard"><div class="kv">
        <span class="muted">AI used today</span><span>Gemini ${st.ai.used.gemini || 0}/${st.ai.caps?.gemini ?? "—"} · Groq ${st.ai.used.groq || 0}/${st.ai.caps?.groq ?? "—"}</span>
        <span class="muted">Waiting for AI</span><span>${st.pending} stories</span>
        <span class="muted">Calendar</span><span>${st.calendarLast ? ago(st.calendarLast) : "never"}</span>
        <span class="muted">Last digest</span><span>${esc(st.lastDigest || "none yet")}</span>
        ${st.db ? `<span class="muted">Database use</span><span>${st.db.reads.toLocaleString()} rows read since ${ago(st.db.since)} <span class="muted">(free limit 5,000,000/day)</span></span>` : ""}
        ${Object.entries(st.ai.pause || {}).map(([k, v]) => `<span class="muted">AI paused</span><span class="bad">${k === "gemini" ? "Gemini" : "Groq"}: ${esc(v.why)} — paused until ${tIST(v.until)} IST, rules-based analysis is used meanwhile.${k === "gemini" && /credit/.test(v.why) ? ` <span class="muted">Fix: aistudio.google.com → Get API key → <b>Create API key in a new project</b> (no billing = free tier) → replace GEMINI_API_KEY in Cloudflare. Or add a free GROQ_API_KEY as backup.</span>` : ""}</span>`).join("")}
        ${st.history ? `<span class="muted">Impact Map history</span><span>${st.history.done ? "1 year loaded" : st.history.first ? `loading… back to ${dIST(st.history.first)}` : "starting…"}${st.history.symbol ? ` <span class="muted">(${esc(st.history.symbol)} 5-min candles, shifted to XAUUSD level; live TradingView ticks replace them)</span>` : ""}</span>` : ""}
        ${st.ai.lastErrors && !Object.keys(st.ai.pause || {}).length ? `<span class="muted">Last AI error</span><span class="bad">${esc(st.ai.lastErrors.errors.join(" | "))} (${ago(st.ai.lastErrors.at)})</span>` : ""}
      </div>
      <div class="iwrap"><table class="ical" style="margin-top:8px"><tr><th>Source</th><th>Status</th><th>Last OK</th><th>Note</th></tr>
        ${Object.values(st.sources).map((x) => `<tr><td>${esc(x.name)}</td><td class="${x.ok ? "ok" : "bad"}">${x.ok ? "OK" : "Error"}</td><td>${x.lastOk ? ago(x.lastOk) : "never"}</td><td class="muted">${esc(x.error || (x.count !== undefined ? x.count + " new" : ""))}</td></tr>`).join("") || `<tr><td colspan="4" class="muted">No runs yet — the schedule runs every minute after deploy.</td></tr>`}
      </table></div><pre id="runlog" class="muted" style="white-space:pre-wrap;font-size:11px"></pre></div>

      <div class="isec">Alerts & digest</div>
      <div class="icard iform">
        <div class="two"><div><label>Morning digest time (IST)</label><input type="text" id="s_digest" value="${esc(s.digestTime)}"></div>
          <div><label>Quiet hours (IST) — S1 still speaks</label><div class="two"><input type="text" id="s_qs" placeholder="23:00" value="${esc(s.quietStart)}"><input type="text" id="s_qe" placeholder="06:30" value="${esc(s.quietEnd)}"></div></div></div>
        <label>Alert behaviour</label>
        <div class="checks">
          ${[["highOnly", "S1 (critical) alerts only"], ["speakS1", "Speak S1 on squawk"], ["speakS2", "Speak S2 on squawk"], ["speakEvents", "Speak data releases"],
            ["telegramS1", "Telegram S1"], ["telegramS2", "Telegram S2"], ["telegramDigest", "Telegram morning digest"]]
            .map(([k, l]) => `<label><input type="checkbox" data-b="${k}" ${s[k] ? "checked" : ""}> ${l}</label>`).join("")}
        </div>
        <label>Topics to alert on</label>
        <div class="checks">${Object.entries(CATS).map(([k, l]) => `<label><input type="checkbox" data-cat="${k}" ${s.categories[k] !== false ? "checked" : ""}> ${l}</label>`).join("")}</div>
        <label>Key levels to watch (one per line: price, note) — shown only because you entered them</label>
        <textarea id="s_levels">${esc((s.levels || []).map((l) => `${l.price ?? l}${l.note ? ", " + l.note : ""}`).join("\n"))}</textarea>
        ${cfg.telegramBot ? `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px"><button class="ibtn" id="tgfind">Find my Telegram chat ID</button>
          ${cfg.telegram ? `<button class="ibtn gold" id="tgtest">Send test Telegram</button>` : ""}</div><div id="tgout" class="m"></div>` : ""}
      </div>

      <div class="isec">Rules (explainable, editable)</div>
      <div class="icard iform">
        <label>Phrases that push Gold BULLISH (comma-separated)</label><textarea id="r_bull">${esc(s.rules.bullish.join(", "))}</textarea>
        <label>Phrases that push Gold BEARISH</label><textarea id="r_bear">${esc(s.rules.bearish.join(", "))}</textarea>
        <label>Noise filter — phrases that mean "not about markets"</label><textarea id="r_neg">${esc(s.rules.negative.join(", "))}</textarea>
        <label>Default Gold lean per topic when wording is unclear (always shown as Low confidence)</label><textarea id="r_def">${esc(JSON.stringify(s.rules.categoryDefault, null, 1))}</textarea>
        <label>Extra relevance keywords</label><textarea id="s_kw" style="min-height:50px">${esc((s.extraKeywords || []).join(", "))}</textarea>
      </div>

      <div class="isec">Sources</div>
      <div class="icard iform">
        <label>Google News searches (one per line)</label><textarea id="s_nq">${esc(s.newsQueries.join("\n"))}</textarea>
        <label>GDELT global searches (one per line)</label><textarea id="s_gq">${esc(s.gdeltQueries.join("\n"))}</textarea>
        <label>RSS feeds (JSON: name, url, every = minutes)</label><textarea id="s_feeds">${esc(JSON.stringify(s.feeds, null, 1))}</textarea>
        <label>AI daily call caps (JSON)</label><textarea id="s_caps" style="min-height:50px">${esc(JSON.stringify(s.aiDailyCap))}</textarea>
      </div>
      <div style="display:flex;gap:8px;margin-top:12px"><button class="ibtn gold" id="ssave" ${isAdmin ? "" : "disabled"}>Save settings</button><span id="smsg" class="muted"></span></div>
      ${DISC}`;

    document.getElementById("alock").onclick = () => { store.set("admin", ""); isAdmin = false; tab = "brief"; store.set("tab", tab); drawTabs(); render(); };
    document.getElementById("runnow")?.addEventListener("click", async () => {
      const out = document.getElementById("runlog"); out.textContent = "Running…";
      try { out.textContent = (await api("/api/run", { admin: true })).log.join("\n"); } catch (e) { out.textContent = e.message; }
    });
    document.getElementById("tgfind")?.addEventListener("click", async () => {
      const out = document.getElementById("tgout");
      try { const r = await api("/api/telegram/chats", { admin: true });
        out.innerHTML = r.chats.length ? r.chats.map((c) => `Chat <b>${esc(c.id)}</b> — ${esc(c.name)} (${esc(c.type)})`).join("<br>") + "<br>Copy the number into TELEGRAM_CHAT_ID." : esc(r.hint);
      } catch (e) { out.textContent = e.message; }
    });
    document.getElementById("tgtest")?.addEventListener("click", async () => {
      const out = document.getElementById("tgout");
      out.textContent = "Sending…";
      try { const r = await api("/api/telegram/test", { admin: true }); out.innerHTML = r.ok ? '<span class="ok">Sent ✓ — check Telegram</span>' : `<span class="bad">${esc(r.error)}</span>`; }
      catch (e) { out.textContent = e.message; }
    });
    document.getElementById("ssave").onclick = async () => {
      const msg = document.getElementById("smsg");
      try {
        const list = (id, sep = ",") => document.getElementById(id).value.split(sep === "," ? /,/ : /\n/).map((x) => x.trim()).filter(Boolean);
        const payload = {
          digestTime: document.getElementById("s_digest").value.trim(), quietStart: document.getElementById("s_qs").value.trim(),
          quietEnd: document.getElementById("s_qe").value.trim(),
          categories: Object.fromEntries([...body.querySelectorAll("[data-cat]")].map((c) => [c.dataset.cat, c.checked])),
          levels: list("s_levels", "\n").map((l) => { const [p, ...n] = l.split(","); return { price: parseFloat(p), note: n.join(",").trim() }; }).filter((l) => Number.isFinite(l.price)),
          extraKeywords: list("s_kw"), newsQueries: list("s_nq", "\n"), gdeltQueries: list("s_gq", "\n"),
          feeds: JSON.parse(document.getElementById("s_feeds").value), aiDailyCap: JSON.parse(document.getElementById("s_caps").value),
          rules: { bullish: list("r_bull"), bearish: list("r_bear"), negative: list("r_neg"), categoryDefault: JSON.parse(document.getElementById("r_def").value) },
        };
        body.querySelectorAll("[data-b]").forEach((c) => (payload[c.dataset.b] = c.checked));
        const r = await api("/api/settings", { admin: true, body: payload });
        msg.textContent = r.ok ? "Saved ✓" : r.error;
      } catch (e) { msg.textContent = "Not saved: " + e.message; }
    };
  }

  // ---------- Side rails: top news (left) and Gold drivers (right) ----------
  const railL = document.getElementById("railL"), railR = document.getElementById("railR");
  let tokBox = null, facBox = null;
  if (railR) {
    railR.innerHTML = `<div id="tokbox"></div><div id="facbox"></div>`;
    tokBox = document.getElementById("tokbox"); facBox = document.getElementById("facbox");
  }

  // ---------- Gold tokens on Delta Exchange India: PAXG & XAUT vs spot gold ----------
  const money = (v, dp = 2) => (v === null || v === undefined ? "—" : Number(v).toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp }));
  const sgn = (v, dp = 2) => (v === null || v === undefined ? "—" : (v >= 0 ? "+" : "−") + "$" + Math.abs(v).toFixed(dp));
  function spark(points) {
    if (!points || points.length < 3) return `<div class="gs muted">Chart builds up over the next hour (1 point/min).</div>`;
    const W = 280, Hh = 44, xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(0, ...ys), y1 = Math.max(0, ...ys), span = y1 - y0 || 1;
    const X = (x) => ((x - x0) / (x1 - x0 || 1)) * W, Y = (y) => Hh - ((y - y0) / span) * (Hh - 4) - 2;
    const line = points.map((p) => `${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join(" ");
    return `<svg class="spark" viewBox="0 0 ${W} ${Hh}" preserveAspectRatio="none"><line x1="0" x2="${W}" y1="${Y(0)}" y2="${Y(0)}" class="zero"/>
      <polyline points="${line}"/></svg><div class="gs muted">Gap over the last 2h · dashed line = no gap</div>`;
  }
  async function renderTokens() {
    if (!tokBox) return;
    let d;
    try { d = await api("/api/tokens"); } catch (e) { tokBox.innerHTML = `<div class="rhead">Gold tokens</div><div class="empty">Delta prices unavailable: ${esc(e.message)}</div>`; return; }
    for (const t of d.items || []) liveGaps[t.symbol] = Number.isFinite(t.gap) ? t.gap : null;
    renderTradeCards();
    const goldAge = d.gold ? (Date.now() - d.gold.ts) / 60000 : null;
    const stale = goldAge === null || goldAge > 5;
    const name = { PAXGUSD: "PAXG", XAUTUSD: "XAUT" };
    tokBox.innerHTML = `
      <div class="rhead">Gold tokens <span>Delta Exchange India · perpetuals</span></div>
      <div class="tokgrid">${d.items.map((t) => t.error ? `<div class="tok"><div class="tk">${name[t.symbol]}/USD</div><div class="tv muted">Unavailable</div><div class="tm">${esc(t.error)}</div></div>` : `
        <div class="tok"><div class="tk">${name[t.symbol]}/USD <span>perp</span></div>
          <div class="tv">${money(t.price)}</div>
          <div class="tm">${t.chg24h !== null ? `<span class="${t.chg24h >= 0 ? "up" : "down"}">${t.chg24h >= 0 ? "+" : ""}${t.chg24h.toFixed(2)}% 24h</span>` : ""}</div>
          <div class="tm">${t.bid && t.ask ? `spread $${(t.ask - t.bid).toFixed(2)}` : ""}${t.funding !== null ? ` · fund ${t.funding.toFixed(4)}%` : ""}</div></div>`).join("")}</div>
      ${d.items.map((t) => {
        if (t.error || t.gap === null) return `<div class="gap"><div class="gk">${name[t.symbol]} − Gold</div><div class="gv muted">Unavailable</div>
          <div class="gs">${d.gold ? "" : "Needs a live XAUUSD price from the squawk feed."}</div></div>`;
        const c = t.ctx || {}, h1 = c.h1, d1 = c.d1;
        const outside = d1 && d1.n > 30 && (t.gap > d1.max || t.gap < d1.min);
        return `<div class="gap ${t.gap >= 0 ? "prem" : "disc"}">
          <div class="gk">${name[t.symbol]} − Gold <span>${t.gap >= 0 ? "premium" : "discount"}</span></div>
          <div class="gv">${sgn(t.gap)} <small>(${t.gapPct >= 0 ? "+" : ""}${t.gapPct.toFixed(3)}%)</small></div>
          ${outside ? `<div class="galert">⚠ Outside its 24h range — unusual gap</div>` : ""}
          <div class="gs">${h1 ? `1h avg ${sgn(h1.avg)}` : "1h avg —"} · ${d1 ? `24h range ${sgn(d1.min)} … ${sgn(d1.max)}` : "24h range —"}</div>
          ${spark(c.spark)}
        </div>`;
      }).join("")}
      <div class="gref ${stale ? "bad" : ""}">Gold reference: ${d.gold ? `XAUUSD ${money(d.gold.price)} · ${esc(d.gold.source)} · ${ago(d.gold.ts)}` : "no live XAUUSD price yet"}
        ${stale ? "<br>Gold price is not fresh (market closed or no alert) — gaps may be misleading." : ""}</div>
      <div class="fnote">Token price = mid of best bid/ask on Delta. Gap = token − spot gold. Tokens trade 24/7; spot gold does not.</div>`;
  }
  setInterval(() => { if (!document.hidden) renderTokens(); }, 15000);

  // ======================= TRADE ALERTS =======================
  const liveGaps = {};
  let goldNow = null, tradeData = { open: [], closed: [] };
  const tradesEl = document.getElementById("trades");
  window.addEventListener("squawk-msg", (ev) => {
    const m = ev.detail || {};
    if (m.type === "tick" && Number.isFinite(m.price)) { goldNow = m.price; renderTradeCards(); }
    if (m.type === "trade") { showTradePopup(m); loadTrades(); }
  });
  const f2 = (v) => (v === null || v === undefined || !Number.isFinite(+v) ? "—" : (+v).toFixed(2));
  async function loadTrades() {
    try { tradeData = await api("/api/trades"); if (tradeData.gold && goldNow === null) goldNow = tradeData.gold.price; } catch { return; }
    renderTradeCards();
  }
  function levelsTable(t, useLive) {
    const g = (sym, fixed) => (useLive && Number.isFinite(liveGaps[sym]) ? liveGaps[sym] : fixed?.gap ?? null);
    const row = (name, gap) => gap === null ? `<tr><td>${name}</td><td colspan="3" class="muted">gap unavailable</td></tr>` :
      `<tr><td>${name}<small>${name === "XAUUSD" ? "" : ` ${gap >= 0 ? "+" : ""}${f2(gap)}`}</small></td><td>${f2(t.entry + gap)}</td><td>${f2(t.sl + gap)}</td><td>${t.tp ? f2(t.tp + gap) : "—"}</td></tr>`;
    return `<table class="tlv"><tr><th></th><th>Entry</th><th>Stop</th><th>Target</th></tr>${row("XAUUSD", 0)}${row("PAXGUSD", g("PAXGUSD", t.paxg))}${row("XAUTUSD", g("XAUTUSD", t.xaut))}</table>`;
  }
  function renderTradeCards() {
    if (!tradesEl) return;
    const open = tradeData.open || [];
    const recent = (tradeData.closed || []).slice(0, 4);
    tradesEl.innerHTML = open.map((t) => {
      const pnl = t.status === "ACTIVE" && goldNow !== null ? (goldNow - t.entry) * (t.side === "LONG" ? 1 : -1) : null;
      return `<div class="tcard ${t.side}">
        <div class="thead"><span class="tside">${t.side === "LONG" ? "▲ LONG" : "▼ SHORT"} GOLD</span>
          <span class="tstat ${t.status}">${t.status === "PENDING" ? `Pending · waits for ${f2(t.entry)}` : "Active"}</span>
          ${pnl !== null ? `<span class="tpnl ${pnl >= 0 ? "up" : "down"}">${pnl >= 0 ? "+" : "−"}$${f2(Math.abs(pnl))}</span>` : ""}</div>
        ${levelsTable(t, true)}
        <div class="tfoot">${t.rr ? `R:R 1:${t.rr} · ` : ""}risk $${f2(t.risk)} · ${ago(t.ts)}${t.note ? ` · ${esc(t.note)}` : ""}</div>
        <div class="tnote">PAXG/XAUT levels follow the live gap to gold.</div>
      </div>`;
    }).join("") + (recent.length ? `<div class="trecent">Recent: ${recent.map((t) => `<span class="${(t.result ?? 0) >= 0 ? "up" : "down"}">${t.side === "LONG" ? "▲" : "▼"} ${t.result === null ? esc(t.status) : (t.result >= 0 ? "+" : "−") + "$" + f2(Math.abs(t.result))}</span>`).join(" · ")}</div>` : "");
  }
  setInterval(() => { if (!document.hidden) loadTrades(); }, 30000);

  // ----- ring sound (Web Audio; unlocked by the first tap anywhere on the page) -----
  let actx = null;
  const unlockAudio = () => { try { actx = actx || new (window.AudioContext || window.webkitAudioContext)(); if (actx.state === "suspended") actx.resume(); } catch {} };
  ["pointerdown", "keydown", "touchstart"].forEach((e) => document.addEventListener(e, unlockAudio, { passive: true }));
  function ring(kind) {
    if (!actx) return;
    const tone = (freq, t0, dur, vol = 0.25) => {
      const o = actx.createOscillator(), g = actx.createGain();
      o.type = "sine"; o.frequency.value = freq;
      g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(vol, t0 + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      o.connect(g).connect(actx.destination); o.start(t0); o.stop(t0 + dur + 0.05);
    };
    const t = actx.currentTime + 0.05;
    if (kind === "NEW" || kind === "TRIGGERED") {
      for (let i = 0; i < 3; i++) { tone(988, t + i * 0.7, 0.45); tone(1319, t + i * 0.7 + 0.18, 0.45); }
    } else if (kind === "TP_HIT") { [784, 988, 1175, 1568].forEach((f, i) => tone(f, t + i * 0.14, 0.4)); }
    else if (kind === "SL_HIT") { [880, 698, 523].forEach((f, i) => tone(f, t + i * 0.22, 0.5)); }
    else tone(880, t, 0.4, 0.18);
  }

  // ----- popup -----
  const pop = document.createElement("div");
  pop.className = "tpop"; pop.style.display = "none";
  document.body.appendChild(pop);
  function showTradePopup(m) {
    const t = m.trade, big = ["NEW", "TRIGGERED", "TP_HIT", "SL_HIT", "CLOSED", "BREAKEVEN"].includes(m.kind);
    const tone = m.kind === "TP_HIT" ? "win" : m.kind === "SL_HIT" ? "loss" : t.side === "LONG" ? "long" : "short";
    pop.innerHTML = `<div class="tbox ${tone} ${big ? "" : "small"}">
      <div class="tkind">${esc(m.kind === "NEW" ? "TRADE ALERT" : m.head)}</div>
      ${m.kind === "NEW" ? `<div class="tbig">${t.side === "LONG" ? "▲ LONG GOLD" : "▼ SHORT GOLD"}</div>
        <div class="tsub">${t.status === "PENDING" ? `Pending — triggers at ${f2(t.entry)}` : "Market entry — active now"}</div>` : ""}
      ${["NEW", "TRIGGERED", "BE", "SL_MOVED", "TP_MOVED"].includes(m.kind) ? levelsTable(t, false) : ""}
      ${["TP_HIT", "SL_HIT", "CLOSED", "BREAKEVEN"].includes(m.kind) ? `<div class="tsub">Entry ${f2(t.entry)} → ${f2(t.close_price)} (XAUUSD)</div>` : ""}
      ${t.note && m.kind === "NEW" ? `<div class="tsub">📝 ${esc(t.note)}</div>` : ""}
      ${t.rr && m.kind === "NEW" ? `<div class="tsub">Risk $${f2(t.risk)} · R:R 1:${t.rr}</div>` : ""}
      <button class="tok-btn">Got it</button>
      <div class="tdisc">Informational alert · not financial advice</div></div>`;
    pop.style.display = "flex";
    pop.querySelector(".tok-btn").onclick = () => (pop.style.display = "none");
    ring(m.kind);
    if (m.speak && window.squawkSayAlert && window.squawkActive && window.squawkActive()) setTimeout(() => window.squawkSayAlert(m.speak), m.kind === "NEW" ? 2200 : 800);
    if (navigator.vibrate) try { navigator.vibrate(m.kind === "NEW" ? [300, 150, 300, 150, 300] : 200); } catch {}
  }
  const EFFECT = { SUPPORTIVE: ["▲", "Supportive", "f-sup"], HEADWIND: ["▼", "Headwind", "f-head"], NEUTRAL: ["•", "Neutral", "f-neu"], UNAVAILABLE: ["?", "Unavailable", "f-na"] };
  function countdown(ts) { const m = Math.max(0, Math.round((ts - Date.now()) / 60000)); return m < 60 ? `in ${m}m` : `in ${Math.floor(m / 60)}h ${m % 60}m`; }
  async function renderRails() {
    if (!railL && !railR) return;
    let d;
    try { d = await api("/api/rails"); } catch { return; }
    if (railL) railL.innerHTML = `
      <div class="rhead">Most important now <span>last 24h · ranked</span></div>
      ${d.top.length ? d.top.slice(0, 8).map((s) => `
        <a class="rnews sev${s.severity}" href="#" data-open="${s.id}">
          <div class="rtop">${s.gold_bias === "BULLISH" ? `<span class="rb up">▲ GOLD BULLISH</span>` : `<span class="rb down">▼ GOLD BEARISH</span>`}
            <span class="rconf">${esc((s.gold_conf || "").toLowerCase())} conf</span><span class="rsev">S${s.severity}</span></div>
          <div class="rtitle">${esc(s.title)}</div>
          ${s.why_gold ? `<div class="rwhy">${esc(s.why_gold)}</div>` : ""}
          <div class="rmeta">${esc(s.publisher || "")} · ${ago(s.first_seen)}${s.source_count > 1 ? ` · ${s.source_count} sources` : ""}</div>
        </a>`).join("") : `<div class="empty">No relevant stories in the last 24h yet.</div>`}`;
    if (railR) {
      const f = d.factors, c = f.counts;
      facBox.innerHTML = `
        <div class="rhead">What's moving Gold <span>live drivers</span></div>
        <div class="fbal"><span class="up">▲ ${c.SUPPORTIVE} supportive</span><span class="down">▼ ${c.HEADWIND} headwinds</span><span class="muted">• ${c.NEUTRAL} neutral</span></div>
        <div class="fnote">Factor balance from stored data — context, not a forecast or signal.</div>
        ${f.next ? `<div class="fnext"><div class="k">Next high-impact release</div><b>${esc(f.next.name)}</b><div>${tIST(f.next.ts, { day: "2-digit", month: "short" })} IST · ${countdown(f.next.ts)}</div>
          <div class="muted">Consensus ${esc(f.next.consensus ?? "Unavailable")} · previous ${esc(f.next.previous || "—")}</div></div>` : ""}
        ${f.list.map((x) => { const [ic, lab, cls] = EFFECT[x.effect];
          return `<div class="fac ${cls}" tabindex="0"><div class="frow"><span class="fname">${esc(x.name)}</span><span class="feff">${ic} ${lab}</span></div>
            <div class="fread">${esc(x.reading)}</div><div class="fmore"><div class="fwhy">${esc(x.why)}</div><div class="fsrc">${esc(x.source)}</div></div></div>`; }).join("")}`;
    }
  }
  railR?.addEventListener("click", (e) => { const f = e.target.closest(".fac"); if (f) f.classList.toggle("open"); });
  [railL, railR].forEach((r) => r && r.addEventListener("click", (e) => {
    const a = e.target.closest("[data-open]");
    if (!a) return;
    e.preventDefault();
    openStory(+a.dataset.open).then(() => root.scrollIntoView({ behavior: "smooth", block: "start" }));
  }));
  window.addEventListener("squawk-msg", (ev) => { if (ev.detail?.type === "intel_alert") renderRails(); });
  setInterval(() => { if (!document.hidden) renderRails(); }, 120000);

  (async () => {
    isAdmin = await verifyAdmin();
    if (wantsAdmin()) tab = "settings";
    drawTabs();
    render();
    renderRails();
    renderTokens();
    loadTrades();
  })();
})();
