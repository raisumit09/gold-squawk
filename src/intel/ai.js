// AI layer: summarises and connects evidence. It never invents data and never
// overrides the rules' severity caps. Providers: Gemini -> Groq -> (rules).

import { xfetch } from "./sources.js";
import { CATEGORIES } from "./rules.js";

const SYSTEM = `You are a macro analyst for a trader of Gold (XAU/USD) and the US dollar.
You receive numbered news items (headline, publisher, optional snippet). For EACH item return analysis.

Core relationships:
- Hotter inflation -> more hawkish Fed pricing -> USD/yields up -> Gold pressure.
- Weaker labour data -> more dovish Fed pricing -> USD/yields down -> Gold support.
- Stronger growth -> may lift USD/yields (depends on inflation/Fed).
- Geopolitical stress / financial instability -> safe-haven demand for Gold; USD reaction varies.
- Higher real yields -> headwind for non-yielding Gold.
- Central-bank buying, ETF inflows, physical demand -> Gold support independent of USD.

Strict rules:
- Use ONLY facts in the item. Never invent numbers, quotes, dates or sources.
- gold_bias MUST be "BULLISH" or "BEARISH" (never neutral). If drivers conflict, choose the more likely NET effect and set gold_confidence "LOW", and say what conflicts in why_gold.
- usd_bias: "BULLISH", "BEARISH" or "MIXED".
- impact = how much it could matter for Gold if the interpretation is correct: "HIGH", "MEDIUM" or "LOW". Routine commentary/opinion = LOW.
- relevant = false if the item is not really about Gold, USD, rates, macro data, geopolitics or systemic risk.
- category: one of ${Object.keys(CATEGORIES).join(", ")}.
- Keep each text field short and plain English.

Return JSON: {"items":[{"id":<number>,"relevant":true,"category":"...","what_happened":"<=35 words","why_gold":"<=40 words","why_usd":"<=30 words","transmission":"chain using arrows, <=25 words","gold_bias":"BULLISH|BEARISH","gold_confidence":"HIGH|MEDIUM|LOW","usd_bias":"BULLISH|BEARISH|MIXED","impact":"HIGH|MEDIUM|LOW","confirm":"what would confirm, <=18 words","invalidate":"what would invalidate, <=18 words"}]}`;

function userPrompt(items) {
  return "Items:\n" + items.map((it) =>
    `[${it.id}] ${it.title}\n    publisher: ${it.publisher || "unknown"} (${it.quality}); sources reporting: ${it.source_count}` +
    (it.desc ? `\n    snippet: ${String(it.desc).slice(0, 300)}` : "")).join("\n");
}

function extractJson(text) {
  try { return JSON.parse(text); } catch {}
  const m = /\{[\s\S]*\}/.exec(String(text || ""));
  if (m) { try { return JSON.parse(m[0]); } catch {} }
  return null;
}

const ENUM = {
  gold_bias: ["BULLISH", "BEARISH"], gold_confidence: ["HIGH", "MEDIUM", "LOW"],
  usd_bias: ["BULLISH", "BEARISH", "MIXED"], impact: ["HIGH", "MEDIUM", "LOW"],
};

export function validate(raw, ids) {
  const out = {};
  const arr = Array.isArray(raw?.items) ? raw.items : Array.isArray(raw) ? raw : [];
  for (const x of arr) {
    const id = Number(x?.id);
    if (!ids.includes(id)) continue;
    const up = (k) => String(x[k] || "").toUpperCase().trim();
    const ok = Object.entries(ENUM).every(([k, vals]) => vals.includes(up(k)));
    if (!ok) continue;
    const s = (k, n) => String(x[k] || "").replace(/\s+/g, " ").trim().slice(0, n);
    out[id] = {
      relevant: x.relevant !== false, category: CATEGORIES[x.category] ? x.category : null,
      what_happened: s("what_happened", 300), why_gold: s("why_gold", 320), why_usd: s("why_usd", 260),
      transmission: s("transmission", 220), gold_bias: up("gold_bias"), gold_conf: up("gold_confidence"),
      usd_bias: up("usd_bias"), impact: up("impact"), confirm: s("confirm", 160), invalidate: s("invalidate", 160),
    };
  }
  return out;
}

async function callGemini(env, system, user) {
  const model = env.GEMINI_MODEL || "gemini-3.1-flash-lite";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${env.GEMINI_API_KEY}`;
  const base = { responseMimeType: "application/json", temperature: 0.2, maxOutputTokens: 4096 };
  const send = (gen) => xfetch(env, url, {
    method: "POST", headers: { "Content-Type": "application/json" }, timeout: 55000,
    body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents: [{ role: "user", parts: [{ text: user }] }], generationConfig: gen }),
  }, "gemini");
  // Ask for minimal "thinking" so replies come back in seconds, not minutes.
  let r = await send({ ...base, thinkingConfig: /gemini-2/.test(model) ? { thinkingBudget: 0 } : { thinkingLevel: "low" } });
  if (r.status === 400) r = await send(base);   // model doesn't support that setting: retry plain
  if (!r.ok) throw new Error(`Gemini ${model}: HTTP ${r.status} ${(await r.text()).slice(0, 160)}`);
  const j = await r.json();
  return j?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") || "";
}

async function callGroq(env, system, user) {
  const model = env.GROQ_MODEL || "openai/gpt-oss-120b";
  const r = await xfetch(env, "https://api.groq.com/openai/v1/chat/completions", {
    method: "POST", timeout: 45000,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.GROQ_API_KEY}` },
    body: JSON.stringify({ model, temperature: 0.2, response_format: { type: "json_object" },
      messages: [{ role: "system", content: system }, { role: "user", content: user }] }),
  }, "groq");
  if (!r.ok) throw new Error(`Groq ${model}: HTTP ${r.status} ${(await r.text()).slice(0, 160)}`);
  const j = await r.json();
  return j?.choices?.[0]?.message?.content || "";
}

export function providers(env, budget) {
  const list = [];
  if (env.GEMINI_API_KEY && (budget?.gemini ?? 1) > 0) list.push(["gemini", callGemini]);
  if (env.GROQ_API_KEY && (budget?.groq ?? 1) > 0) list.push(["groq", callGroq]);
  return list;
}

// Score a batch of stories. Returns { provider, results: {id: analysis}, errors: [] }.
export async function scoreBatch(env, items, budget) {
  const errors = [];
  const ids = items.map((i) => i.id);
  for (const [name, fn] of providers(env, budget)) {
    try {
      const text = await fn(env, SYSTEM, userPrompt(items));
      const results = validate(extractJson(text), ids);
      if (Object.keys(results).length) return { provider: name, results, errors, used: name };
      errors.push(`${name}: reply had no valid items`);
    } catch (e) {
      const msg = String(e.message || e);
      errors.push(/abort/i.test(msg) ? `${name}: no reply within 55s (timed out)` : msg);
    }
  }
  return { provider: null, results: {}, errors, used: null };
}

// One short paragraph for the morning digest, built ONLY from supplied facts.
export async function writeOverview(env, facts, budget) {
  const system = "You write a 4-6 sentence morning overview for a Gold/USD trader. Use ONLY the facts provided. " +
    "No invented numbers or levels. Plain English. End with the single most important thing to watch today. " +
    'Return JSON {"overview":"..."}';
  for (const [name, fn] of providers(env, budget)) {
    try {
      const j = extractJson(await fn(env, system, facts));
      if (j?.overview) return { text: String(j.overview).slice(0, 1200), used: name };
    } catch {}
  }
  return { text: null, used: null };
}

// Why did gold move so much in this 24h window? Uses ONLY the supplied headlines.
export async function explainMove(env, facts, budget) {
  const system = "You explain big moves in spot gold (XAUUSD) to a trader. Use ONLY the headlines provided — never invent events, numbers or quotes. " +
    "Write 2-3 short sentences: first the single most likely driver (e.g. an election result, a war escalation, a Fed surprise, tariffs, a data shock), " +
    "then the transmission to gold (safe-haven demand, USD, real yields, rate expectations), then any secondary driver. " +
    "If the headlines do not explain the move, say the cause is unclear from news and that positioning/flows may be responsible. " +
    'Return JSON {"driver":"3-6 word label","summary":"..."}';
  for (const [name, fn] of providers(env, budget)) {
    try {
      const j = extractJson(await fn(env, system, facts));
      if (j?.summary) return { summary: String(j.summary).slice(0, 700), driver: String(j.driver || "").slice(0, 60), used: name };
    } catch {}
  }
  return null;
}
