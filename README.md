# XAUUSD Voice Squawk: Cloudflare edition (free, Mac can be off)

Runs on Cloudflare's free Workers plan. You get one permanent link like
`https://gold-squawk.YOURNAME.workers.dev`. It never sleeps, never changes, and doesn't need your Mac.

```
TradingView ──webhook──▶ Cloudflare (always on) ──WebSocket──▶ phone browser ──▶ 🎧
```

**Limitation:** speech is done by the phone's browser, so **the screen must stay on**. The app keeps it awake automatically. Lock-screen mode needs the Mac version.

---

## Part 1: Put the code on GitHub (5 min)

1. Go to **github.com** → **Sign up** (or log in).
2. Top-right **+** → **New repository**.
   - Repository name: `gold-squawk`
   - Choose **Private**
   - Click **Create repository**
3. On the next page click the link **"uploading an existing file"**.
4. Open Finder → **Desktop → gold-squawk-cloudflare**. Select **everything inside it** (⌘A) and drag it into the GitHub upload box. This includes the `src` and `public` folders.
5. Wait until every file is listed, then click **Commit changes**.
6. Check the repo shows: `public/`, `src/`, `wrangler.jsonc`, `package.json`, `gold_squawk.pine`, `README.md`.

## Part 2: Deploy on Cloudflare (5 min)

1. Go to **dash.cloudflare.com** → **Sign up** (free, no card needed) → verify your email.
2. Left menu: **Compute (Workers)** → **Workers & Pages**.
3. Click **Create application**.
4. Next to **Import a repository** click **Get started**.
5. Click **Connect GitHub**. In the GitHub popup choose **Only select repositories** → `gold-squawk` → **Install & Authorize**.
6. Select the **gold-squawk** repository.
7. On the settings screen leave everything as it is:
   - Project name: `gold-squawk`
   - Build command: *(empty)*
   - Deploy command: `npx wrangler deploy`
8. Click **Save and Deploy**. Wait about 1 minute for **Success**.
9. Click **Continue to project**. Your link is shown under **Domains**, like
   `gold-squawk.yourname.workers.dev`.
   - First time only: Cloudflare may ask you to pick a **workers.dev subdomain**. Pick anything, e.g. `nikhil`.

**Check it:** open `https://gold-squawk.YOURNAME.workers.dev/health` → you should see `{"status":"ok",...}`.

## Part 3: Test on your phone (1 min)

1. Open `https://gold-squawk.YOURNAME.workers.dev` on your phone, earphones in.
2. Tap **START SQUAWK** → you hear "Squawk on".
3. Tap **Simulate Tick** → you hear a price.

## Part 4: Point TradingView at it (2 min)

1. TradingView → **Alerts** panel (⏰ in the right sidebar) → hover your squawk alert → ✏️ **Edit**.
2. **Notifications** → Webhook URL → replace with
   `https://gold-squawk.YOURNAME.workers.dev/webhook`
3. **Save**. Done. You never have to change this URL again.

## Part 5 (recommended): Add a secret so nobody can fake prices

Your link is public, so lock the webhook:
1. Cloudflare → your **gold-squawk** Worker → **Settings** → **Variables and Secrets** → **+ Add**.
2. Type: **Secret**. Name: `WEBHOOK_SECRET`. Value: something random, e.g. `goldkey839`. Click **Deploy**.
3. TradingView chart → the **XAUUSD Voice Squawk Feed** indicator ⚙️ → **Webhook secret** = `goldkey839` → OK.
4. **Delete the alert and create it again.** Alerts keep a frozen copy of old indicator settings. Condition: XAUUSD Voice Squawk Feed → Any alert() function call → Webhook = your `/webhook` link.

---

## Updating later
Edit or upload a file in the GitHub repo → **Commit**. Cloudflare redeploys automatically in about 1 minute. The link stays the same.

## Free plan usage
TradingView sends at most ~1 alert per 15 s (≈5,800/day). Cloudflare's free plan allows 100,000 requests/day, so you're far inside the limit.

## Troubleshooting
| Problem | Fix |
|---|---|
| Build failed in Cloudflare | Open the build log. Usually a file is missing: check `src/worker.js` and `public/index.html` are in GitHub, inside those folders. |
| `/health` works, phone stuck on RECONNECTING | Hard-refresh the page. Some office Wi-Fi blocks WebSockets, so try 4G. |
| Simulate speaks, TradingView doesn't | Webhook URL must end in `/webhook`. If you set a secret, it must match in the indicator, and the alert must be recreated. Check TradingView's Alerts → Log. |
| Silent after locking phone | Expected in this version. Keep the screen on (the app does it automatically while the tab is in front). |
