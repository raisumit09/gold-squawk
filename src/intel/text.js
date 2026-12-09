// Small text/time helpers shared by the intelligence pipeline.

const STOP = new Set(("the a an and or of to in on for at by with from as is are was were be been it its " +
  "that this after before over under into amid says said say will would could may might new up down " +
  "than more most less vs via about against what why how when who report reports update live news").split(" "));

export function tokens(text) {
  return [...new Set(String(text || "").toLowerCase()
    .replace(/&[a-z]+;/g, " ")
    .replace(/[^a-z0-9%$. ]+/g, " ")
    .split(/\s+/)
    .map((t) => t.replace(/^\.+|\.+$/g, ""))
    .filter((t) => t.length >= 3 && !STOP.has(t)))];
}

export function jaccard(a, b) {
  if (!a.length || !b.length) return { j: 0, shared: 0 };
  const B = new Set(b);
  let shared = 0;
  for (const t of a) if (B.has(t)) shared++;
  return { j: shared / (a.length + b.length - shared), shared };
}

export function normTitle(t) {
  return String(t || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

export function urlKey(url, title, publisher) {
  try {
    const u = new URL(url);
    if (u.hostname.endsWith("news.google.com")) return "gn:" + normTitle(title) + "|" + normTitle(publisher);
    for (const k of [...u.searchParams.keys()]) if (/^(utm_|fbclid|gclid|ref|cmpid|mod)/i.test(k)) u.searchParams.delete(k);
    return (u.hostname.replace(/^www\./, "") + u.pathname.replace(/\/+$/, "") + (u.search || "")).toLowerCase();
  } catch {
    return "t:" + normTitle(title);
  }
}

export function domainOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, "").toLowerCase(); } catch { return ""; }
}

export function decodeEntities(s) {
  return String(s || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
}

export function stripTags(s) {
  return decodeEntities(String(s || "")).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

// ---------- time (store UTC ms, display IST) ----------
const IST_OFFSET = 330 * 60 * 1000;

export function istParts(ms) {
  const d = new Date(ms + IST_OFFSET);
  return { y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes() };
}
export function istDay(ms) {
  const p = istParts(ms);
  return `${p.y}-${String(p.mo).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;
}
export function istHHMM(ms) {
  const p = istParts(ms);
  return `${String(p.h).padStart(2, "0")}:${String(p.mi).padStart(2, "0")}`;
}
export function hhmmToMin(s) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || "").trim());
  return m ? (+m[1]) * 60 + (+m[2]) : null;
}
export function inQuietHours(ms, start, end) {
  const a = hhmmToMin(start), b = hhmmToMin(end);
  if (a === null || b === null || a === b) return false;
  const p = istParts(ms), now = p.h * 60 + p.mi;
  return a < b ? now >= a && now < b : now >= a || now < b;
}

export function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

export function clampWords(s, n) {
  const w = String(s || "").split(/\s+/).filter(Boolean);
  return w.length <= n ? w.join(" ") : w.slice(0, n).join(" ") + "…";
}
