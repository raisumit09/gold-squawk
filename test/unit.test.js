import assert from "node:assert/strict";
import { classify, rulesDirection, sourceQuality, severityOf, confidenceScore, impactScore } from "../src/intel/rules.js";
import { assess, lookup, parseValue, spokenEvent, expectedBlsPeriod, parseBls, parseFred } from "../src/intel/calendar.js";
import { tokens, jaccard, urlKey, inQuietHours, istHHMM } from "../src/intel/text.js";
let n = 0; const t = (name, fn) => { fn(); n++; console.log("  ✓", name); };

t("gold story is relevant + gold category", () => {
  const c = classify("Gold hits record high as dollar slides on Fed rate cut bets", "");
  assert.ok(c.R >= 4, "R=" + c.R); assert.equal(rulesDirection("Gold hits record high as dollar slides", "", c.category).gold_bias, "BULLISH");
});
t("sports gold filtered out", () => assert.equal(classify("India wins gold medal at Olympic games", "").R, 0));
t("hawkish Fed -> bearish gold, bullish USD", () => {
  const c = classify("Fed's Waller signals higher for longer, hawkish on rate cuts", "");
  assert.equal(c.category, "fed");
  const d = rulesDirection("Fed's Waller signals higher for longer, hawkish", "", c.category);
  assert.equal(d.gold_bias, "BEARISH"); assert.equal(d.usd_bias, "BULLISH");
});
t("ceasefire -> bearish gold", () => assert.equal(rulesDirection("Ceasefire agreed, easing tensions", "", "geopolitics").gold_bias, "BEARISH"));
t("ambiguous always gives a side (never neutral)", () => assert.ok(["BULLISH","BEARISH"].includes(rulesDirection("Fed meeting next week", "", "fed").gold_bias)));
t("irrelevant story R=0", () => assert.equal(classify("Local bakery opens new store downtown", "").R, 0));
t("source quality", () => { assert.equal(sourceQuality("www.federalreserve.gov"), "OFFICIAL"); assert.equal(sourceQuality("reuters.com"), "ESTABLISHED"); assert.equal(sourceQuality("randomblog.xyz"), "UNVERIFIED"); });
t("single unverified source can never alert", () => assert.equal(severityOf(5, 5, confidenceScore("UNVERIFIED", 1, false), 5).severity, 3));
t("official high-impact fresh -> S1", () => assert.equal(severityOf(5, impactScore("HIGH","fed",true), confidenceScore("OFFICIAL",1,true), 5).severity, 1));

t("jobless claims example from brief (150K vs 120K) -> Gold bullish", () => {
  const r = assess({ title: "Unemployment Claims", impact: "High", actual: "150K", consensus: "120K", previous: "198K" });
  assert.equal(r.surprise, 30); assert.equal(r.gold_bias, "BULLISH"); assert.equal(r.usd_bias, "BEARISH");
  assert.match(r.verdict, /Weaker labour/); assert.match(r.explain, /counter-intuitive/);
});
t("claims 110K vs 120K -> Gold bearish", () => assert.equal(assess({ title: "Unemployment Claims", impact: "High", actual: "110K", consensus: "120K", previous: "198K" }).gold_bias, "BEARISH"));
t("hot CPI -> Gold bearish, HIGH conf on big miss", () => {
  const r = assess({ title: "CPI m/m", impact: "High", actual: "0.6%", consensus: "0.3%", previous: "0.2%" });
  assert.equal(r.gold_bias, "BEARISH"); assert.equal(r.conf, "HIGH"); assert.equal(r.verdict, "Hotter than expected");
});
t("in-line CPI -> neutral", () => assert.equal(assess({ title: "CPI m/m", impact: "High", actual: "0.3%", consensus: "0.3%" }).verdict, "In line"));
t("NFP surprise pct", () => { const r = assess({ title: "Non-Farm Employment Change", impact: "High", actual: "-92K", consensus: "60K" }); assert.equal(r.gold_bias, "BULLISH"); assert.equal(r.surprise, -152); });
t("revision noted", () => assert.match(assess({ title: "Non-Farm Employment Change", impact:"High", actual:"100K", consensus:"60K", previous:"50K", revisedPrev:"20K"}).explain, /revised from 50K to 20K/));
t("no consensus -> no fake surprise", () => { const r = assess({ title: "CPI m/m", actual: "0.3%" }); assert.equal(r.surprise, null); assert.equal(r.gold_bias, null); });
t("lookup ignores non-USD", () => assert.equal(lookup("CPI m/m", "EUR"), null));
t("parseValue", () => { assert.equal(parseValue("7.24M"), 7.24); assert.equal(parseValue("-0.1%"), -0.1); assert.equal(parseValue("1,234K"), 1234); });
t("spoken event", () => assert.match(spokenEvent("US CPI m/m", "0.4%", "0.3%", "Hotter than expected", "BEARISH", "BULLISH"), /0.4 percent versus 0.3 percent expected.*Gold bearish/));
t("expected BLS period", () => { assert.equal(expectedBlsPeriod(Date.UTC(2026, 11, 10)), "2026-M11"); assert.equal(expectedBlsPeriod(Date.UTC(2027, 0, 9)), "2026-M12"); });
t("parseBls", () => {
  const j = { Results: { series: [{ seriesID: "CUSR0000SA0", data: [
    { year: "2026", period: "M11", value: "330.1", calculations: { pct_changes: { "1": "0.4" } } },
    { year: "2026", period: "M10", value: "328.8", calculations: { pct_changes: { "1": "0.2" } } }] }] } };
  assert.deepEqual(parseBls(j, { CUSR0000SA0: { calc: "pct1" } }).CUSR0000SA0, { period: "2026-M11", value: 0.4, prevValue: 0.2 });
});
t("parseFred claims", () => assert.deepEqual(parseFred({ observations: [{ date: "2026-12-05", value: "229000" }, { date: "2026-11-28", value: "225000" }] }, { scale: 0.001, dp: 0 }), { period: "2026-12-05", value: 229, prevValue: 225 }));
t("dedupe tokens similar headlines", () => {
  const a = tokens("Fed cuts interest rates by 25 basis points, Powell signals pause");
  const b = tokens("Federal Reserve cuts interest rates by 25 basis points; Powell signals pause ahead");
  assert.ok(jaccard(a, b).j >= 0.45, String(jaccard(a, b).j));
});
t("urlKey strips utm", () => assert.equal(urlKey("https://www.reuters.com/x/y/?utm_source=a", "", ""), "reuters.com/x/y"));
t("quiet hours across midnight IST", () => { const ms = Date.UTC(2026, 0, 1, 18, 0); /* 23:30 IST */ assert.equal(istHHMM(ms), "23:30"); assert.ok(inQuietHours(ms, "23:00", "06:00")); assert.ok(!inQuietHours(ms, "08:00", "20:00")); });
console.log(`\n${n} tests passed`);
