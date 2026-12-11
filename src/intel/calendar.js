// Economic surprise engine: indicator registry (directionality + actual sources),
// value parsing, surprise maths and plain-English explanations. No AI here.

// higher: what a HIGHER-than-consensus print means.
//   hot    = more inflation / wage pressure      -> hawkish -> USD up, Gold down
//   strong = stronger activity / labour demand   -> USD up, Gold down
//   weak   = weaker labour (claims, unemployment) -> dovish -> USD down, Gold up
//   rates  = higher policy rate                   -> USD up, Gold down
export const REGISTRY = [
  { re: /^core cpi m\/m/i, name: "US Core CPI m/m", higher: "hot", unit: "%", band: 0.05,
    src: { type: "bls", series: "CUSR0000SA0L1E", calc: "pct1" } },
  { re: /^cpi m\/m/i, name: "US CPI m/m", higher: "hot", unit: "%", band: 0.05,
    src: { type: "bls", series: "CUSR0000SA0", calc: "pct1" } },
  { re: /^core cpi y\/y/i, name: "US Core CPI y/y", higher: "hot", unit: "%", band: 0.05,
    src: { type: "bls", series: "CUUR0000SA0L1E", calc: "pct12" } },
  { re: /^cpi y\/y/i, name: "US CPI y/y", higher: "hot", unit: "%", band: 0.05,
    src: { type: "bls", series: "CUUR0000SA0", calc: "pct12" } },
  { re: /^core ppi m\/m/i, name: "US Core PPI m/m", higher: "hot", unit: "%", band: 0.05,
    src: { type: "bls", series: "WPSFD49104", calc: "pct1" } },
  { re: /^ppi m\/m/i, name: "US PPI m/m", higher: "hot", unit: "%", band: 0.05,
    src: { type: "bls", series: "WPSFD4", calc: "pct1" } },
  { re: /^non-farm employment change/i, name: "US Nonfarm Payrolls", higher: "strong", unit: "K", band: 10,
    src: { type: "bls", series: "CES0000000001", calc: "net1" } },
  { re: /^unemployment rate/i, name: "US Unemployment Rate", higher: "weak", unit: "%", band: 0.05,
    src: { type: "bls", series: "LNS14000000", calc: "value" } },
  { re: /^average hourly earnings m\/m/i, name: "US Average Hourly Earnings m/m", higher: "hot", unit: "%", band: 0.05,
    src: { type: "bls", series: "CES0500000003", calc: "pct1" } },
  { re: /^unemployment claims/i, name: "US Initial Jobless Claims", higher: "weak", unit: "K", band: 3,
    src: { type: "fred", series: "ICSA", units: "lin", scale: 0.001, dp: 0 } },
  { re: /^core pce price index m\/m/i, name: "US Core PCE m/m", higher: "hot", unit: "%", band: 0.05,
    src: { type: "fred", series: "PCEPILFE", units: "pch", scale: 1, dp: 1 } },
  { re: /^(advance|prelim|final) gdp q\/q/i, name: "US GDP q/q (annualised)", higher: "strong", unit: "%", band: 0.15,
    src: { type: "fred", series: "A191RL1Q225SBEA", units: "lin", scale: 1, dp: 1 } },
  { re: /^retail sales m\/m/i, name: "US Retail Sales m/m", higher: "strong", unit: "%", band: 0.05,
    src: { type: "fred", series: "RSAFS", units: "pch", scale: 1, dp: 1 } },
  { re: /^jolts job openings/i, name: "US JOLTS Job Openings", higher: "strong", unit: "M", band: 0.1,
    src: { type: "fred", series: "JTSJOL", units: "lin", scale: 0.001, dp: 2 } },
  { re: /^adp non-farm employment change/i, name: "US ADP Employment", higher: "strong", unit: "K", band: 10, src: null },
  { re: /^core retail sales m\/m/i, name: "US Core Retail Sales m/m", higher: "strong", unit: "%", band: 0.05, src: null },
  { re: /^ism manufacturing pmi/i, name: "US ISM Manufacturing PMI", higher: "strong", unit: "", band: 0.3, src: null },
  { re: /^ism services pmi/i, name: "US ISM Services PMI", higher: "strong", unit: "", band: 0.3, src: null },
  { re: /consumer (confidence|sentiment)/i, name: "US Consumer Confidence", higher: "strong", unit: "", band: 1, src: null },
  { re: /^federal funds rate/i, name: "Fed Funds Rate (upper bound)", higher: "rates", unit: "%", band: 0.01, src: { type: "fomc", series: "FOMC" } },
  { re: /^core pce price index y\/y/i, name: "US Core PCE y/y", higher: "hot", unit: "%", band: 0.05, src: null },
  { re: /^empire state manufacturing index|^philly fed manufacturing index/i, name: null, higher: "strong", unit: "", band: 1, src: null },
];

export function lookup(title, country) {
  if (country && country !== "USD") return null;
  return REGISTRY.find((r) => r.re.test(String(title || "").trim())) || null;
}

export function parseValue(s) {
  if (s === null || s === undefined) return null;
  const m = /(-?\d+(?:\.\d+)?)/.exec(String(s).replace(/,/g, "").replace(/^</, ""));
  return m ? parseFloat(m[1]) : null;
}

export function fmtValue(n, unit, dp) {
  if (n === null || n === undefined || !Number.isFinite(n)) return "Unavailable";
  const d = dp ?? (unit === "%" ? 1 : unit === "M" ? 2 : 0);
  return n.toFixed(d) + (unit || "");
}

const TRANSMISSION = {
  hot: {
    above: "Hotter inflation → markets price a more hawkish Fed (fewer/later cuts) → higher yields and USD → headwind for non-yielding Gold.",
    below: "Cooler inflation → markets price a more dovish Fed → lower yields and softer USD → supportive for Gold.",
  },
  strong: {
    above: "Stronger activity/labour data → less need for Fed cuts → yields and USD can rise → pressure on Gold.",
    below: "Weaker activity/labour data → more room for Fed cuts → yields and USD can fall → supportive for Gold.",
  },
  weak: {
    above: "Higher reading = weaker labour market (counter-intuitive: a bigger number is bad news) → more dovish Fed pricing → USD/yields lower → supportive for Gold.",
    below: "Lower reading = firmer labour market → less dovish Fed pricing → USD/yields firmer → pressure on Gold.",
  },
  rates: {
    above: "Higher policy rate than expected → higher yields and USD → negative for Gold.",
    below: "Lower policy rate than expected → lower yields and USD → positive for Gold.",
  },
};

const VERDICT = {
  hot: { above: "Hotter than expected", below: "Cooler than expected" },
  strong: { above: "Stronger than expected", below: "Weaker than expected" },
  weak: { above: "Weaker labour (higher than expected)", below: "Firmer labour (lower than expected)" },
  rates: { above: "More hawkish than expected", below: "More dovish than expected" },
};

// Returns the full assessment for an event once actual + consensus are known.
export function assess({ title, impact, actual, consensus, previous, revisedPrev }) {
  const reg = lookup(title, "USD");
  const a = parseValue(actual), c = parseValue(consensus), p = parseValue(previous), rp = parseValue(revisedPrev);
  const out = { surprise: null, surprise_pct: null, verdict: null, gold_bias: null, usd_bias: null, conf: null, explain: null };
  if (a === null) return out;
  const unit = reg?.unit ?? (/%/.test(String(actual)) ? "%" : "");
  const facts = [];
  facts.push(`Observed fact: ${reg?.name || title} printed ${actual}${c !== null ? ` vs ${consensus} consensus` : " (consensus unavailable)"}` +
    `${p !== null ? `; previous ${previous}` : ""}.`);
  if (rp !== null && p !== null && rp !== p) {
    facts.push(`Revision: previous revised from ${previous} to ${revisedPrev} (${rp > p ? "up" : "down"}), which ${
      (reg?.higher === "weak") === (rp > p) ? "leans dovish" : "leans hawkish"} and can change how the headline is read.`);
  }
  if (c === null || !reg) {
    out.verdict = c === null ? "No consensus to compare" : "Direction not encoded";
    out.explain = facts.concat(["Caveat: without a consensus (or encoded indicator meaning) the surprise cannot be judged."]).join(" ");
    return out;
  }
  const s = +(a - c).toFixed(4);
  out.surprise = s;
  if (unit !== "%" && c !== 0) out.surprise_pct = +((s / Math.abs(c)) * 100).toFixed(1);
  const side = Math.abs(s) <= reg.band ? "inline" : s > 0 ? "above" : "below";
  if (side === "inline") {
    out.verdict = "In line";
    out.gold_bias = "NEUTRAL";
    out.usd_bias = "MIXED";
    out.conf = "LOW";
    facts.push(`Surprise: ${s >= 0 ? "+" : ""}${s}${unit} vs consensus → in line; little new information.`);
    facts.push("Likely bias: no clear edge from the headline; watch the details, revisions and Fed reaction.");
  } else {
    out.verdict = VERDICT[reg.higher][side];
    const goldUp = (reg.higher === "weak") === (side === "above");
    out.gold_bias = goldUp ? "BULLISH" : "BEARISH";
    out.usd_bias = goldUp ? "BEARISH" : "BULLISH";
    const big = Math.abs(s) >= reg.band * 4 + (unit === "%" ? 0.05 : 0);
    out.conf = big && impact === "High" ? "HIGH" : "MEDIUM";
    facts.push(`Surprise: ${s > 0 ? "+" : ""}${s}${unit}${out.surprise_pct !== null ? ` (${out.surprise_pct > 0 ? "+" : ""}${out.surprise_pct}%)` : ""} vs consensus → ${out.verdict}.`);
    facts.push(`Transmission: ${TRANSMISSION[reg.higher][side]}`);
    facts.push(`Likely bias: Gold ${out.gold_bias.toLowerCase()}, USD ${out.usd_bias.toLowerCase()} — directional pressure, not a guaranteed move.`);
  }
  facts.push("Caveats: one print rarely changes the Fed path alone; check revisions, the details (core vs headline), and whether markets had already priced it.");
  out.explain = facts.join(" ");
  return out;
}

export function spokenEvent(name, actual, consensus, verdict, goldBias, usdBias) {
  const clean = (s) => String(s || "").replace(/%/g, " percent").replace(/(\d)K\b/g, "$1 thousand").replace(/(\d)M\b/g, "$1 million");
  const n = String(name || "").replace(/^US /, "U S ").replace(/m\/m/i, "month on month").replace(/y\/y/i, "year on year").replace(/q\/q/i, "quarter on quarter");
  let s = `${n}: ${clean(actual)}`;
  if (consensus) s += ` versus ${clean(consensus)} expected`;
  s += `. ${verdict || ""}.`;
  if (goldBias && goldBias !== "NEUTRAL") s += ` Gold ${goldBias.toLowerCase()}, dollar ${String(usdBias || "").toLowerCase()}.`;
  return s;
}

// Which reference period should a release on `releaseMs` report? (monthly BLS series)
export function expectedBlsPeriod(releaseMs) {
  const d = new Date(releaseMs);
  let y = d.getUTCFullYear(), m = d.getUTCMonth(); // 0-based current month -> previous month 1-based = m
  if (m === 0) { y -= 1; m = 12; }
  return `${y}-M${String(m).padStart(2, "0")}`;
}

// Parse a BLS v2 response into { [series]: {period, value, prevValue} } using the requested calc.
export function parseBls(json, wanted) {
  const out = {};
  for (const s of json?.Results?.series || []) {
    const spec = wanted[s.seriesID];
    if (!spec) continue;
    const rows = (s.data || []).filter((r) => /^M\d\d$/.test(r.period) && r.period !== "M13");
    if (!rows.length) continue;
    const pick = (r) => {
      if (!r) return null;
      if (spec.calc === "value") return parseFloat(r.value);
      if (spec.calc === "net1") return parseFloat(r.calculations?.net_changes?.["1"]);
      if (spec.calc === "pct1") return parseFloat(r.calculations?.pct_changes?.["1"]);
      if (spec.calc === "pct12") return parseFloat(r.calculations?.pct_changes?.["12"]);
      return null;
    };
    out[s.seriesID] = { period: `${rows[0].year}-${rows[0].period}`, value: pick(rows[0]), prevValue: pick(rows[1]) };
  }
  return out;
}

// Key-free BLS (API v1) has no calculations: derive them from the official index/levels.
export function parseBlsLevels(json, wanted) {
  const out = {};
  for (const s of json?.Results?.series || []) {
    const spec = wanted[s.seriesID];
    if (!spec) continue;
    const rows = (s.data || []).filter((r) => /^M\d\d$/.test(r.period) && r.period !== "M13")
      .map((r) => ({ key: `${r.year}-${r.period}`, v: parseFloat(r.value) })).filter((r) => Number.isFinite(r.v));
    if (rows.length < 2) continue;
    const calc = (i) => {
      const a = rows[i], b = rows[i + 1], y = rows[i + 12];
      if (!a) return null;
      if (spec.calc === "value") return a.v;
      if (spec.calc === "net1") return b ? Math.round(a.v - b.v) : null;
      if (spec.calc === "pct1") return b ? +(((a.v / b.v) - 1) * 100).toFixed(1) : null;
      if (spec.calc === "pct12") return y ? +(((a.v / y.v) - 1) * 100).toFixed(1) : null;
      return null;
    };
    out[s.seriesID] = { period: rows[0].key, value: calc(0), prevValue: calc(1), computed: spec.calc !== "value" };
  }
  return out;
}

// "3-3/4" -> 3.75, "4" -> 4, "4-1/4" -> 4.25
function fracPercent(t) {
  const m = /^(\d+)(?:[-\s](\d)\/(\d))?$/.exec(String(t).trim());
  return m ? +m[1] + (m[2] ? +m[2] / +m[3] : 0) : null;
}
// Upper bound of the fed funds target range from the official FOMC statement text.
export function parseFomcRate(text) {
  const t = String(text || "").replace(/\s+/g, " ");
  const m = /target range for the federal funds rate (?:at|to) (\d+(?:[-\s]\d\/\d)?) to (\d+(?:[-\s]\d\/\d)?) percent/i.exec(t);
  if (!m) return null;
  const hi = fracPercent(m[2]);
  return hi === null ? null : { upper: hi, lower: fracPercent(m[1]) };
}

export function parseFred(json, spec) {
  const obs = (json?.observations || []).filter((o) => o.value !== "." && o.value !== "");
  if (!obs.length) return null;
  const v = (o) => (o ? +(parseFloat(o.value) * (spec.scale || 1)).toFixed(spec.dp ?? 1) : null);
  return { period: obs[0].date, value: v(obs[0]), prevValue: v(obs[1]) };
}

// Headline numbers straight from the BLS release feed text (keyless; no API quota).
// entries: [{title, text, ts, url}] newest first. Returns {value, period, url, feedTs} or null.
const VERB = "(increased|increases|rose|rises|advanced|advances|climbed|decreased|decreases|fell|falls|declined|declines|dropped|was unchanged|were unchanged|unchanged)";
const sgn = (v, n) => (/unchanged/i.test(v) ? 0 : /decreas|fell|falls|declin|dropp/i.test(v) ? -n : n);
export function parseBlsFeedValue(series, entries, eventTs) {
  const e = (entries || []).find((x) => x.ts && x.ts >= eventTs - 3 * 3600e3 && x.ts <= eventTs + 5 * 86400e3);
  if (!e) return null;
  const t = e.text;
  const pct = (re) => { const m = re.exec(t); if (!m) return null; return sgn(m[1], parseFloat(m[2] ?? "0")); };
  let v = null;
  switch (series) {
    case "CUSR0000SA0": // CPI m/m — headline title "CPI for all items increases 0.4% in October"
      v = pct(new RegExp(`(?:CPI for all items|Consumer Price Index for All Urban Consumers \\(CPI-U\\))\\s+${VERB}\\s*(?:by\\s+)?(\\d+(?:\\.\\d+)?)?\\s*(?:%|percent)?`, "i")); break;
    case "CUSR0000SA0L1E": // core CPI m/m
      v = pct(new RegExp(`all items less food and energy\\s+${VERB}\\s*(\\d+(?:\\.\\d+)?)?\\s*(?:%|percent)?(?!\\s*(?:over|for) the (?:last )?12)`, "i")); break;
    case "CUUR0000SA0": case "CUUR0000SA0L1E": { // y/y: the sentence that mentions "12 months"
      const core = series === "CUUR0000SA0L1E";
      const sent = t.split(/(?<=\.)\s+/).find((x) => /12 months/i.test(x) && (core ? /less food and energy/i.test(x) : /all items index/i.test(x) && !/less food/i.test(x)));
      const m = sent && new RegExp(`${VERB}\\s+(\\d+(?:\\.\\d+)?)\\s*(?:%|percent)`, "i").exec(sent);
      if (m) v = sgn(m[1], parseFloat(m[2]));
      break;
    }
    case "WPSFD4":
      v = pct(new RegExp(`(?:PPI for final demand|Producer Price Index for final demand)\\s+${VERB}\\s*(\\d+(?:\\.\\d+)?)?\\s*(?:%|percent)?`, "i")); break;
    case "WPSFD49104":
      v = pct(new RegExp(`final demand less foods, energy, and trade services\\s+${VERB}\\s*(\\d+(?:\\.\\d+)?)?\\s*(?:%|percent)?`, "i")); break;
    case "CES0000000001": { // "payroll employment rises by 64,000" / "changes little (+64,000)" / "(-6,000)"
      let m = /payroll employment[^.;]*?\(\s*([+-−]?\s*[\d,]+)\s*\)/i.exec(t);
      if (m) v = parseInt(m[1].replace(/[\s,]/g, "").replace("−", "-"), 10) / 1000;
      else if ((m = new RegExp(`payroll employment\\s+${VERB}\\s+by\\s+([\\d,]+)`, "i").exec(t))) v = sgn(m[1], parseInt(m[2].replace(/,/g, ""), 10) / 1000);
      break;
    }
    case "LNS14000000": {
      const m = /unemployment rate[^.;]*?(\d+(?:\.\d+)?)\s*(?:%|percent)/i.exec(t);
      if (m) v = parseFloat(m[1]);
      break;
    }
  }
  if (v === null || !Number.isFinite(v)) return null;
  return { value: v, period: "feed:" + e.ts, url: e.url, feedTs: e.ts, prevValue: null };
}
