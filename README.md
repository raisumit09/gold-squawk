# XAUUSD Voice Squawk + Gold & USD Intelligence (Cloudflare, free)

One page, one permanent link:

- **Squawk** (top): live gold price spoken into your earphones from TradingView alerts.
- **Intelligence** (below): **Brief · Calendar · News · History · Settings**.
  - Every news story gets a **Gold BULLISH or BEARISH** call with confidence (High / Medium / Low), plus the USD bias, impact, severity, sources and the reasoning chain.
  - Economic releases are judged on **actual vs consensus**, never actual vs previous. The consensus is frozen just before release.
  - Critical items are **spoken on the squawk**, sent to **Telegram**, and shown as a banner.
  - A **7:00 AM IST morning brief** is generated every day and kept in history.
  - **Track record:** after each alert it measures how gold actually moved at +15 and +60 minutes, so you can see whether the calls work.

Runs entirely on free tiers: Cloudflare Workers (free plan), Gemini API (free tier), GDELT, Google News RSS, official feeds.

---

## How it works (every minute, automatically)

```
Sources ──▶ Rules filter ──▶ Dedupe + cluster ──▶ AI analysis ──▶ Severity ──▶ Store forever ──▶ Alerts
GDELT (world news, 65 langs)    noise out          same story =      Gemini → Groq →   rules-capped   history +    squawk voice
Google News searches            relevance score    1 card + timeline  rules fallback                  reactions    Telegram, banner
Fed / BLS / ECB / Treasury feeds
ForexFactory calendar → BLS / FRED official actuals
```

| Severity | Meaning | What happens |
|---|---|---|
| 🔴 S1 Critical | High impact **and** official or 3+ established sources, fresh | Spoken + Telegram + banner |
| 🟠 S2 High | Important, well sourced | Telegram + banner (spoken if you enable it) |
| 🟡 S3 Medium | Relevant | Feed only |
| ⚪ S4 Low | Background | Stored |

**Single-source / unverified stories can never go above S3**, no matter what the AI says.
Priority = Relevance × Impact × Freshness × Source confidence (each 1–5), shown on every card.

**Gold bias rule:** every story gets BULLISH or BEARISH, never "neutral". When the drivers conflict, the call is marked **Low confidence** and the reason explains the conflict. (Calendar releases that land exactly on consensus show "In line / Neutral", because there's no surprise to read.)

---

## Setup (about 20 minutes, all free)

### 1. Upload the new code
1. github.com → your **gold-squawk** repo → **Add file → Upload files**.
2. Drag in **everything** from this folder: `src`, `public`, `test`, `wrangler.jsonc`, `package.json`, `package-lock.json`, `gold_squawk.pine`, `macro_feed.pine`, `README.md`.
3. **Commit changes.** Cloudflare redeploys in about 1 minute. The every-minute schedule and the new database turn on automatically.

### 2. Add your keys in Cloudflare
Cloudflare → **Workers & Pages → gold-squawk → Settings → Variables and Secrets → + Add**. Use type **Secret** for each:

| Name | Where to get it (free) | Needed for |
|---|---|---|
| `ADMIN_KEY` | Make one up, e.g. a long random word | Saving settings, manual actuals, journal |
| `GEMINI_API_KEY` | aistudio.google.com → Get API key | AI analysis (main) |
| `GROQ_API_KEY` | console.groq.com → API Keys | AI backup (optional) |
| `TELEGRAM_BOT_TOKEN` | Telegram → @BotFather → /newbot | Phone alerts |
| `TELEGRAM_CHAT_ID` | See step 3 | Phone alerts |
| `BLS_API_KEY` | data.bls.gov/registrationEngine | Auto actuals: CPI, NFP, PPI, unemployment, wages |
| `FRED_API_KEY` | fredaccount.stlouisfed.org → API Keys | Auto actuals: claims, PCE, GDP, retail sales, JOLTS + daily yields/USD |

Optional plain-text variables:
- `GEMINI_MODEL`: the exact model ID shown in AI Studio, if it's not `gemini-3.1-flash-lite`. If the AI shows errors in Settings → Pipeline status, this is usually why.
- `GROQ_MODEL`: default `openai/gpt-oss-120b`.

Nothing breaks without keys. Without AI keys, stories get rules-only analysis. Without BLS/FRED keys, actuals show "Unavailable" and you can type them in.

### 3. Telegram chat ID
1. Open your new bot in Telegram and send it any message (e.g. "hi").
2. Open the squawk page → **Settings** → paste your `ADMIN_KEY` → **Save key**.
3. Click **Find my Telegram chat ID** and copy the number into the `TELEGRAM_CHAT_ID` secret.

### 4. Check it's running
Squawk page → **Settings → Pipeline status**. Within 2–3 minutes you should see sources marked **OK** and stories appearing in **News**. Click **Run now** to force a run.

### 5. Optional: live DXY and yields in the Brief
Without this, the snapshot uses FRED **daily closes**, labelled "Daily close (delayed)".
1. In TradingView, open a `TVC:DXY` chart → Pine Editor → paste `macro_feed.pine` → Save → Add to chart.
2. Create an alert: **Squawk Macro Feed → Any alert() function call**, webhook = your `/webhook` URL. Set the same **Webhook secret** as the gold indicator.
3. Repeat on `TVC:US10Y` and `TVC:US02Y`. That's 3 alerts in total. They feed the Brief and are never spoken.

---

## Trade Desk (admin): trade alerts

Open **`https://YOUR-SITE.workers.dev/admin`** on your phone or laptop and sign in with your `ADMIN_KEY`.

1. Tap **LONG** or **SHORT**.
2. Enter **Entry** (tap "Live … · use" for the current price), **Stop loss** (required) and **Take profit** (optional), all in **XAUUSD**.
3. The preview shows the **PAXGUSD / XAUTUSD** levels, converted with each token's live gap to gold, plus risk, reward and R:R.
4. Tap **Send**, then tap again to confirm.

Everyone on the squawk page gets a **popup + bell + spoken alert**, and Telegram receives the full levels.

- **Pending vs market:** if the entry is away from the live price, the trade waits and fires **"Entry triggered"** when gold touches it.
- **Automatic:** TP hit / SL hit / breakeven stop are detected from the live XAUUSD feed and alerted the same way.
- **Manual:** *Stop → breakeven*, *Move SL*, *Edit TP*, *Close now*, *Cancel*. Every change is alerted.
- On the squawk page, the active trade card shows live P/L, and PAXG/XAUT levels that follow the live gap.
- The bell needs one tap on the page first (browser rule). START SQUAWK counts. Spoken alerts need START SQUAWK on.

## Using it
- **Brief:** morning summary, market snapshot (each value shows its source, time and Live / Delayed status), today's calendar, top stories, what to watch.
- **Calendar:** tap a row for the explanation (observed fact → surprise → transmission → bias → caveats). In admin mode you can type an actual, and record **your own bias before the release** (journal).
- **News:** filter by severity, topic, Gold bias or search. Open "Sources, timeline…" on any card to see every outlet that reported it, the update timeline, and what would confirm or invalidate the call.
- **History:** date-range archive, past morning briefs, and the **track record** (hit rate of calls 60 minutes later, by severity and confidence). Judge it after 30+ alerts.
- **Settings:** digest time, quiet hours (S1 still speaks), S1-only mode, which topics alert you, your key levels, the editable rules (bullish/bearish phrases, noise filter, topic defaults), news searches, RSS feeds, AI daily caps.

---

## Free-tier limits and honest caveats
- **Speed:** official feeds (Fed etc.) are checked every minute. Google News every 2 minutes, GDELT every 5. Breaking news typically lands **1–15 minutes** after publication. That's good, but it isn't a Bloomberg terminal.
- **AI quotas change.** Daily caps are set below the free limits (Settings → AI caps). When a quota runs out, it switches to Groq, and then to rules-only analysis. Alerts keep working throughout.
- **Consensus forecasts** come from the free ForexFactory weekly feed (unofficial, for personal use). If it fails, the consensus shows **Unavailable** and no surprise is calculated.
- **Actuals** come from BLS/FRED official data. Events with no free official feed (ISM, ADP, Fed rate decision) can be typed in, or stay "Unavailable".
- **News text:** headlines and links only, plus the AI's own short summary. Full articles are never copied.
- **Spoken alerts** need the squawk page open with **START SQUAWK** on and the screen on. **Telegram** works with the phone locked.
- **Not financial advice.** Bias labels describe likely directional pressure, not guaranteed moves, and are never buy/sell instructions.

## Files
| Path | What |
|---|---|
| `src/worker.js` | Router, webhook, squawk WebSocket hub, schedule |
| `src/intel/hub.js` | Intelligence database + all decisions (stories, events, alerts, digest, stats) |
| `src/intel/tick.js` | Every-minute pipeline (fetch → analyse → alert) |
| `src/intel/rules.js` | Relevance, source quality, Gold direction rules, severity |
| `src/intel/calendar.js` | Indicator meanings, surprise maths, explanations |
| `src/intel/sources.js` | GDELT, Google News, RSS, calendar, BLS, FRED, Telegram |
| `src/intel/ai.js` | Gemini / Groq analysis with strict validation |
| `public/index.html`, `intel.js`, `intel.css` | The page |
| `test/unit.test.js` | Logic tests (`npm test`) |
| `gold_squawk.pine`, `macro_feed.pine` | TradingView indicators |
