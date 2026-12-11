// Past high-impact US releases (Dec 2025 → Dec 2026) used by the Impact Map.
// Time is UTC (release time), then title (ForexFactory style), actual, consensus.
// Source: published economic-calendar history (FXStreet/FXBlue consensus) cross-checked with BLS/BEA/Fed releases.
// New releases are picked up live from the calendar pipeline; this file only covers the past.
export const PAST_RELEASES = [
  // ---- CPI (BLS) ----
  ["2025-12-18 13:30", "CPI y/y", "2.7%", "3.1%"],
  ["2026-01-13 13:30", "CPI m/m", "0.3%", "0.3%"], ["2026-01-13 13:30", "Core CPI m/m", "0.2%", "0.3%"], ["2026-01-13 13:30", "CPI y/y", "2.7%", "2.7%"],
  ["2026-02-13 13:30", "CPI m/m", "0.2%", "0.3%"], ["2026-02-13 13:30", "Core CPI m/m", "0.3%", "0.3%"], ["2026-02-13 13:30", "CPI y/y", "2.4%", "2.5%"],
  ["2026-03-11 12:30", "CPI m/m", "0.3%", "0.3%"], ["2026-03-11 12:30", "Core CPI m/m", "0.2%", "0.2%"], ["2026-03-11 12:30", "CPI y/y", "2.4%", "2.4%"],
  ["2026-04-10 12:30", "CPI m/m", "0.9%", "0.9%"], ["2026-04-10 12:30", "Core CPI m/m", "0.2%", "0.3%"], ["2026-04-10 12:30", "CPI y/y", "3.3%", "3.3%"],
  ["2026-05-12 12:30", "CPI m/m", "0.6%", "0.6%"], ["2026-05-12 12:30", "Core CPI m/m", "0.4%", "0.3%"], ["2026-05-12 12:30", "CPI y/y", "3.8%", "3.7%"],
  ["2026-06-10 12:30", "CPI m/m", "0.5%", "0.5%"], ["2026-06-10 12:30", "Core CPI m/m", "0.2%", "0.3%"], ["2026-06-10 12:30", "CPI y/y", "4.2%", "4.2%"],
  ["2026-07-14 12:30", "CPI m/m", "-0.4%", "-0.1%"], ["2026-07-14 12:30", "Core CPI m/m", "0.0%", "0.2%"], ["2026-07-14 12:30", "CPI y/y", "3.5%", "3.8%"],
  ["2026-08-12 12:30", "CPI m/m", "0.1%", "0.1%"], ["2026-08-12 12:30", "Core CPI m/m", "0.2%", "0.2%"], ["2026-08-12 12:30", "CPI y/y", "3.4%", "3.4%"],
  ["2026-09-11 12:30", "CPI m/m", "0.4%", "0.4%"], ["2026-09-11 12:30", "Core CPI m/m", "0.3%", "0.2%"], ["2026-09-11 12:30", "CPI y/y", "3.4%", "3.4%"],
  ["2026-10-14 12:30", "CPI m/m", "0.6%", "0.6%"], ["2026-10-14 12:30", "Core CPI m/m", "0.3%", "0.2%"], ["2026-10-14 12:30", "CPI y/y", "3.7%", "3.6%"],
  ["2026-11-10 13:30", "CPI m/m", "0.4%", "0.3%"], ["2026-11-10 13:30", "Core CPI m/m", "0.3%", "0.2%"],
  ["2026-12-10 13:30", "CPI m/m", "-0.1%", "-0.1%"], ["2026-12-10 13:30", "CPI y/y", "3.7%", "3.7%"],
  // ---- PPI (BLS) ----
  ["2026-01-14 13:30", "PPI m/m", "0.2%", "0.2%"], ["2026-01-30 13:30", "PPI m/m", "0.5%", "0.2%"],
  ["2026-02-27 13:30", "PPI m/m", "0.5%", "0.3%"], ["2026-03-18 12:30", "PPI m/m", "0.7%", "0.3%"],
  ["2026-04-14 12:30", "PPI m/m", "0.5%", "1.2%"], ["2026-05-13 12:30", "PPI m/m", "1.4%", "0.5%"],
  ["2026-06-11 12:30", "PPI m/m", "1.1%", "0.7%"], ["2026-07-15 12:30", "PPI m/m", "-0.3%", "0.0%"],
  ["2026-08-13 12:30", "PPI m/m", "0.0%", "0.2%"], ["2026-09-10 12:30", "PPI m/m", "0.4%", "0.4%"],
  ["2026-10-15 12:30", "PPI m/m", "1.3%", "0.5%"], ["2026-11-13 13:30", "PPI m/m", "0.3%", "0.4%"],
  // ---- Jobs report (BLS) ----
  ["2025-12-16 13:30", "Non-Farm Employment Change", "64K", "50K"], ["2025-12-16 13:30", "Unemployment Rate", "4.6%", "4.4%"],
  ["2026-01-09 13:30", "Non-Farm Employment Change", "50K", "60K"], ["2026-01-09 13:30", "Unemployment Rate", "4.4%", "4.5%"],
  ["2026-02-11 13:30", "Non-Farm Employment Change", "130K", "70K"], ["2026-02-11 13:30", "Unemployment Rate", "4.3%", "4.4%"],
  ["2026-03-06 13:30", "Non-Farm Employment Change", "-92K", "59K"], ["2026-03-06 13:30", "Unemployment Rate", "4.4%", "4.3%"],
  ["2026-04-03 12:30", "Non-Farm Employment Change", "178K", "60K"], ["2026-04-03 12:30", "Unemployment Rate", "4.3%", "4.4%"],
  ["2026-05-08 12:30", "Non-Farm Employment Change", "115K", "62K"], ["2026-05-08 12:30", "Unemployment Rate", "4.3%", "4.3%"],
  ["2026-06-05 12:30", "Non-Farm Employment Change", "172K", "85K"], ["2026-06-05 12:30", "Unemployment Rate", "4.3%", "4.3%"],
  ["2026-07-02 12:30", "Non-Farm Employment Change", "57K", "110K"], ["2026-07-02 12:30", "Unemployment Rate", "4.2%", "4.3%"],
  ["2026-08-07 12:30", "Non-Farm Employment Change", "-23K", "80K"], ["2026-08-07 12:30", "Unemployment Rate", "4.1%", "4.2%"],
  ["2026-09-04 12:30", "Non-Farm Employment Change", "162K", "56K"], ["2026-09-04 12:30", "Unemployment Rate", "4.1%", "4.1%"],
  ["2026-10-02 12:30", "Non-Farm Employment Change", "29K", "90K"], ["2026-10-02 12:30", "Unemployment Rate", "4.2%", "4.1%"],
  ["2026-11-06 13:30", "Non-Farm Employment Change", "165K", "65K"], ["2026-11-06 13:30", "Unemployment Rate", "4.1%", "4.2%"],
  ["2026-12-04 13:30", "Non-Farm Employment Change", "-6K", "90K"], ["2026-12-04 13:30", "Unemployment Rate", "4.0%", "4.1%"],
  // ---- Fed decisions (upper bound) ----
  ["2025-12-10 19:00", "Federal Funds Rate", "3.75%", "3.75%", "4.00%"],
  ["2026-01-28 19:00", "Federal Funds Rate", "3.75%", "3.75%"], ["2026-03-18 18:00", "Federal Funds Rate", "3.75%", "3.75%"],
  ["2026-04-29 18:00", "Federal Funds Rate", "3.75%", "3.75%"], ["2026-06-17 18:00", "Federal Funds Rate", "3.75%", "3.75%"],
  ["2026-07-29 18:00", "Federal Funds Rate", "3.75%", "3.75%"], ["2026-09-16 18:00", "Federal Funds Rate", "4.00%", "4.00%"],
  ["2026-10-28 18:00", "Federal Funds Rate", "4.00%", "4.00%"], ["2026-12-09 19:00", "Federal Funds Rate", "4.25%", "4.25%"],
  // ---- Core PCE (BEA) ----
  ["2025-12-05 15:00", "Core PCE Price Index m/m", "0.2%", "0.2%"], ["2026-01-22 15:00", "Core PCE Price Index m/m", "0.2%", "0.2%"],
  ["2026-02-20 13:30", "Core PCE Price Index m/m", "0.4%", "0.3%"], ["2026-03-13 12:30", "Core PCE Price Index m/m", "0.4%", "0.4%"],
  ["2026-04-09 12:30", "Core PCE Price Index m/m", "0.4%", "0.4%"], ["2026-04-30 12:30", "Core PCE Price Index m/m", "0.3%", "0.3%"],
  ["2026-05-28 12:30", "Core PCE Price Index m/m", "0.2%", "0.3%"], ["2026-06-25 12:30", "Core PCE Price Index m/m", "0.3%", "0.3%"],
  ["2026-07-30 12:30", "Core PCE Price Index m/m", "0.1%", "0.2%"], ["2026-08-26 12:30", "Core PCE Price Index m/m", "0.2%", "0.2%"],
  ["2026-09-30 12:30", "Core PCE Price Index m/m", "0.2%", "0.3%"], ["2026-10-29 12:30", "Core PCE Price Index m/m", "0.3%", "0.3%"],
  ["2026-11-25 13:30", "Core PCE Price Index m/m", "0.3%", "0.3%"],
];

export function pastReleases() {
  const prevBy = {};
  return PAST_RELEASES.map(([t, title, actual, consensus, prev]) => {
    const ts = Date.parse(t.replace(" ", "T") + ":00Z");
    const previous = prev ?? prevBy[title] ?? null;
    prevBy[title] = actual;
    return { id: "hist-" + title + "-" + ts, title, country: "USD", ts, impact: "High", actual, consensus, forecast: consensus, previous };
  });
}
