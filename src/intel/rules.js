// Explainable rules: relevance, categories, source quality, direction fallback,
// priority score and severity. All editable defaults live in DEFAULT_RULES.

export const CATEGORIES = {
  fed:         { label: "Fed / rates",        tier: 1 },
  inflation:   { label: "Inflation",          tier: 1 },
  labor:       { label: "Labour market",      tier: 1 },
  growth:      { label: "Growth",             tier: 2 },
  yields:      { label: "Yields / bonds",     tier: 2 },
  dollar:      { label: "US dollar",          tier: 2 },
  geopolitics: { label: "Geopolitics",        tier: 2 },
  gold:        { label: "Gold market",        tier: 2 },
  gold_demand: { label: "Gold demand / flows", tier: 2 },
  banking:     { label: "Banking / systemic", tier: 1 },
  fiscal:      { label: "Fiscal / debt",      tier: 2 },
  trade:       { label: "Trade / tariffs",    tier: 2 },
};

export const DEFAULT_RULES = {
  keywords: {
    fed: ["federal reserve", "fed ", "fed's", "fomc", "powell", "rate cut", "rate cuts", "rate hike", "rate hikes",
      "interest rate", "interest rates", "monetary policy", "fed funds", "dot plot", "jefferson", "waller", "bowman",
      "goolsbee", "logan", "kashkari", "hammack", "musalem", "schmid", "daly", "bostic", "williams", "barkin", "harker",
      "quantitative", "balance sheet", "beige book"],
    inflation: ["inflation", "cpi", "consumer price", "pce", "ppi", "producer price", "price index", "disinflation", "deflation"],
    labor: ["payrolls", "nonfarm", "non-farm", "jobless claims", "unemployment", "jobs report", "jolts", "job openings",
      "hourly earnings", "wage growth", "labor market", "labour market", "layoffs", "adp"],
    growth: ["gdp", "retail sales", "ism ", "pmi", "consumer confidence", "consumer sentiment", "recession", "economic growth",
      "industrial production", "durable goods", "housing starts", "soft landing", "hard landing"],
    yields: ["treasury yield", "treasury yields", "bond yield", "bond yields", "10-year", "two-year", "2-year", "treasuries",
      "bond market", "real yield", "real yields", "tips", "treasury auction", "bond auction", "yield curve"],
    dollar: ["dollar", "dxy", "greenback", "dollar index", "yuan", "yen", "euro ", "forex", "currency"],
    geopolitics: ["war", "missile", "airstrike", "air strike", "invasion", "military", "attack", "sanction", "sanctions",
      "ceasefire", "conflict", "nuclear", "troops", "escalat", "coup", "terror", "hostage", "drone strike", "geopolitic"],
    gold: ["gold", "bullion", "xau", "precious metal", "precious metals", "comex", "spot gold", "gold futures", "safe haven", "safe-haven"],
    gold_demand: ["central bank gold", "gold reserves", "gold purchases", "gold buying", "gold etf", "etf inflows", "etf outflows",
      "spdr gold", "world gold council", "pboc", "gold imports", "gold demand", "jewellery demand", "jewelry demand", "mine supply"],
    banking: ["bank failure", "bank run", "banking crisis", "credit crisis", "liquidity crisis", "bailout", "contagion",
      "default", "insolvency", "systemic risk", "credit event", "regional bank", "bank collapse"],
    fiscal: ["debt ceiling", "government shutdown", "shutdown", "deficit", "fiscal", "treasury issuance", "credit rating",
      "downgrade", "budget", "stimulus", "spending bill"],
    trade: ["tariff", "tariffs", "trade war", "trade deal", "export controls", "import duties", "trade talks"],
  },
  negative: ["gold medal", "olympic", "golden globe", "golden state", "gold coast", "golden retriever", "gold cup",
    "goldman", "goldberg", "golden knights", "gold rush (film)", "box office", "football", "cricket", "nba", "nfl"],
  // Phrases that push Gold one way (used when AI is unavailable, and to sanity-check AI).
  bullish: ["rate cut", "rate cuts", "cuts rates", "dovish", "easing", "weaker than expected", "softer than expected",
    "below expectations", "jobless claims rise", "claims rise", "unemployment rises", "unemployment rate rose", "layoffs",
    "recession", "slowdown", "escalat", "attack", "missile", "invasion", "airstrike", "sanction", "safe haven", "safe-haven",
    "central bank buying", "gold buying", "gold purchases", "inflows", "record high", "dollar falls", "dollar weakens",
    "dollar slides", "weaker dollar", "yields fall", "yields drop", "yields slide", "bank failure", "crisis", "default",
    "shutdown", "downgrade", "tariff", "trade war", "uncertainty", "turmoil", "sell-off in stocks", "stocks tumble"],
  bearish: ["rate hike", "rate hikes", "hawkish", "higher for longer", "hotter than expected", "stronger than expected",
    "above expectations", "beats expectations", "dollar rises", "dollar strengthens", "dollar gains", "stronger dollar",
    "yields rise", "yields climb", "yields jump", "yields surge", "ceasefire", "truce", "peace deal", "peace talks",
    "de-escalat", "outflows", "profit-taking", "risk-on", "easing tensions", "trade deal", "rally in stocks", "stocks rally",
    "gold falls", "gold slips", "gold drops", "gold retreats"],
  usdBullish: ["hawkish", "rate hike", "higher for longer", "hotter than expected", "stronger than expected", "dollar rises",
    "dollar strengthens", "yields rise", "yields climb", "beats expectations"],
  usdBearish: ["dovish", "rate cut", "cuts rates", "weaker than expected", "softer than expected", "dollar falls",
    "dollar weakens", "yields fall", "yields drop", "recession", "jobless claims rise", "downgrade", "shutdown"],
  // Used only if neither AI nor phrases give a direction. Always Low confidence.
  categoryDefault: { fed: "BEARISH", inflation: "BEARISH", labor: "BULLISH", growth: "BEARISH", yields: "BEARISH",
    dollar: "BEARISH", geopolitics: "BULLISH", gold: "BULLISH", gold_demand: "BULLISH", banking: "BULLISH",
    fiscal: "BULLISH", trade: "BULLISH" },
};

// ---------------- source quality ----------------
const OFFICIAL = ["federalreserve.gov", "bls.gov", "bea.gov", "treasury.gov", "home.treasury.gov", "dol.gov", "ecb.europa.eu",
  "bankofengland.co.uk", "boj.or.jp", "pbc.gov.cn", "rbi.org.in", "imf.org", "bis.org", "whitehouse.gov", "census.gov",
  "newyorkfed.org", "stlouisfed.org", "frbsf.org", "chicagofed.org", "atlantafed.org", "dallasfed.org", "kansascityfed.org",
  "clevelandfed.org", "bostonfed.org", "philadelphiafed.org", "richmondfed.org", "minneapolisfed.org", "europa.eu", "un.org"];
const ESTABLISHED = ["reuters.com", "bloomberg.com", "wsj.com", "ft.com", "cnbc.com", "apnews.com", "marketwatch.com",
  "nytimes.com", "bbc.com", "bbc.co.uk", "economist.com", "kitco.com", "fxstreet.com", "investing.com", "barrons.com",
  "theguardian.com", "aljazeera.com", "nikkei.com", "asia.nikkei.com", "scmp.com", "economictimes.indiatimes.com",
  "livemint.com", "business-standard.com", "moneycontrol.com", "cnn.com", "foxbusiness.com", "axios.com", "politico.com",
  "finance.yahoo.com", "yahoo.com", "washingtonpost.com", "forbes.com", "fortune.com", "businessinsider.com",
  "gold.org", "thehindubusinessline.com", "financialexpress.com", "ndtvprofit.com", "japantimes.co.jp", "dw.com",
  "france24.com", "abc.net.au", "cbc.ca", "lemonde.fr", "spglobal.com", "morningstar.com", "seekingalpha.com", "nasdaq.com"];

export function sourceQuality(domain) {
  const d = String(domain || "").toLowerCase().replace(/^www\./, "");
  const match = (list) => list.some((x) => d === x || d.endsWith("." + x));
  if (match(OFFICIAL)) return "OFFICIAL";
  if (match(ESTABLISHED)) return "ESTABLISHED";
  return "UNVERIFIED";
}

// ---------------- relevance + category ----------------
const reCache = new Map();
function phraseRe(list) {
  const key = list.join("|");
  if (!reCache.has(key)) {
    const esc = list.filter(Boolean).map((p) => p.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    reCache.set(key, esc.length ? new RegExp("(?:^|[^a-z])(" + esc.join("|") + ")", "g") : null);
  }
  return reCache.get(key);
}
function count(re, text) {
  if (!re) return 0;
  re.lastIndex = 0;
  let n = 0;
  while (re.exec(text)) n++;
  return n;
}

export function classify(title, desc, rules = DEFAULT_RULES) {
  const t = " " + String(title || "").toLowerCase() + " ";
  const b = " " + String(desc || "").toLowerCase() + " ";
  const negHit = count(phraseRe(rules.negative), t + b) > 0;
  let best = null, bestScore = 0, total = 0, titleHit = false;
  const hits = {};
  for (const cat of Object.keys(rules.keywords)) {
    const kw = rules.keywords[cat].concat(cat === "gold" ? (rules.extraKeywords || []) : []);
    const re = phraseRe(kw);
    const th = count(re, t), bh = count(re, b);
    const score = th * 2 + bh + (cat === "gold" || cat === "gold_demand" ? th : 0);
    if (score > 0) hits[cat] = score;
    if (th) titleHit = true;
    total += score;
    const weight = score + (CATEGORIES[cat]?.tier === 1 ? 0.5 : 0);
    if (score > 0 && weight > bestScore) { bestScore = weight; best = cat; }
  }
  // Gold-specific stories are categorised as gold even if a macro word also appears.
  if (hits.gold_demand) best = "gold_demand";
  let R = total >= 7 ? 5 : total >= 5 ? 4 : total >= 3 ? 3 : total >= 2 ? 2 : total >= 1 ? 1 : 0;
  if (negHit && !hits.fed && !hits.inflation && !hits.labor && !hits.gold_demand) R = 0;
  if (!titleHit && R < 3) R = Math.min(R, 1);
  return { category: best || "gold", R, hits, titleHit };
}

// ---------------- direction fallback ----------------
export function rulesDirection(title, desc, category, rules = DEFAULT_RULES) {
  const text = " " + (String(title || "") + " " + String(desc || "")).toLowerCase() + " ";
  const bull = count(phraseRe(rules.bullish), text);
  const bear = count(phraseRe(rules.bearish), text);
  const ub = count(phraseRe(rules.usdBullish), text);
  const us = count(phraseRe(rules.usdBearish), text);
  let gold, conf, why;
  if (bull !== bear) {
    gold = bull > bear ? "BULLISH" : "BEARISH";
    conf = Math.abs(bull - bear) >= 2 ? "MEDIUM" : "LOW";
    why = `Rule match: ${bull} gold-supportive vs ${bear} gold-negative signals in the headline.`;
  } else {
    gold = (rules.categoryDefault || {})[category] || "BULLISH";
    conf = "LOW";
    why = `No clear directional wording; using the ${CATEGORIES[category]?.label || category} default lean. Treat as weak.`;
  }
  const usd = ub > us ? "BULLISH" : us > ub ? "BEARISH" : (category === "geopolitics" ? "MIXED" : "MIXED");
  return { gold_bias: gold, gold_conf: conf, usd_bias: usd, why };
}

// Headlines that usually move Gold/USD a lot. Used when AI has not (yet) rated impact.
export const HIGH_IMPACT = ["rate decision", "cuts interest rates", "raises interest rates", "holds rates", "holds interest rates",
  "keeps rates", "leaves rates unchanged", "rates unchanged", "fomc statement", "fed decision", "cuts rates", "raises rates", "hikes rates",
  "rate cut", "rate hike", "emergency", "intervention", "invasion", "declares war", "nuclear", "missile strike", "airstrike",
  "bank failure", "bank collapse", "bank run", "defaults on", "downgrade", "shutdown", "nonfarm payrolls", "jobs report",
  "cpi ", "consumer price index", "inflation data", "pce", "dot plot", "powell says", "powell signals", "record high",
  "all-time high", "plunge", "plunges", "surges", "soars", "crash", "sanctions on", "tariffs on", "ceasefire", "escalat"];
export function rulesImpact(title, desc, category) {
  const t = " " + (String(title || "") + " " + String(desc || "")).toLowerCase() + " ";
  if (count(phraseRe(HIGH_IMPACT), t) > 0) return "HIGH";
  return CATEGORIES[category]?.tier === 1 ? "MEDIUM" : "LOW";
}

// ---------------- scoring ----------------
export function impactScore(impact, category, official) {
  let i = impact === "HIGH" ? 5 : impact === "MEDIUM" ? 3 : impact === "LOW" ? 1
    : (CATEGORIES[category]?.tier === 1 ? 3 : 2);
  if (official && i < 5) i += 1;
  return i;
}

export function confidenceScore(quality, sourceCount, official) {
  if (official) return 5;
  if (quality === "ESTABLISHED") return sourceCount >= 3 ? 5 : 4;
  if (sourceCount >= 3) return 3;
  if (sourceCount >= 2) return 2;
  return 1;
}

export function freshnessScore(firstSeen, now = Date.now()) {
  const age = (now - firstSeen) / 60000;
  return age < 30 ? 5 : age < 120 ? 4 : age < 360 ? 3 : age < 1440 ? 2 : 1;
}

export function severityOf(R, I, C, F) {
  const priority = R * I * F * C;
  let sev;
  if (I >= 5 && C >= 4 && R >= 4 && F >= 4) sev = 1;
  else if (I >= 4 && C >= 3 && R >= 3 && F >= 3) sev = 2;
  else if (R >= 2 && I >= 2) sev = 3;
  else sev = 4;
  if (C <= 2 && sev < 3) sev = 3;            // single-source / unverified can never alert
  return { priority, severity: sev };
}

export const SEV_LABEL = { 1: "S1 Critical", 2: "S2 High", 3: "S3 Medium", 4: "S4 Low" };
