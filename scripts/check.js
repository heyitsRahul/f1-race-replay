#!/usr/bin/env node
// Check the data instead of trusting it.
//
//   node scripts/check.js 2026 20
//
// Rebuilds one race from each free source and compares:
//   1. the saved race (data/<season>.json) against a fresh copy of the official data (Jolpica)
//   2. the same race rebuilt from the timing feed (OpenF1) against the official one
// If the two sources agree lap by lap, the "provisional" race the page shows
// right after a Grand Prix can be trusted until the official data arrives.
const fs = require("fs"), path = require("path");
const F1DATA = require(path.join(__dirname, "..", "src", "datasource.js"));
const [season, round] = process.argv.slice(2).map(Number);
if (!season || !round) { console.log("Usage: node scripts/check.js <season> <round>"); process.exit(1); }

// differences between two packed races; key order doesn't matter, race clocks may differ by rounding
function diff(a, b, where = "", out = []) {
  if (typeof a === "number" && typeof b === "number") { if (Math.abs(a - b) > (where.includes(".cum[") ? 0.011 : 0)) out.push(`${where}: ${a} vs ${b}`); return out; }
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") { if (a !== b) out.push(`${where}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`); return out; }
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) diff(a[k], b[k], Array.isArray(a) ? `${where}[${k}]` : `${where}.${k}`, out);
  return out;
}

(async () => {
  const api = F1DATA.make(url => fetch(url, { headers: { "User-Agent": "f1-race-replay check script" } }));
  const file = path.join(__dirname, "..", "data", `${season}.json`);
  const saved = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")).races : [];
  const mine = saved.find(r => r.round === round);
  const official = await api.jolpicaRace(season, round);
  if (!official) return console.log("Jolpica doesn't have this race (fully) yet.");
  console.log(`${official.name} ${season}: ${official.drivers.length} starters, ${official.laps} laps`);

  if (mine) {
    const d = diff(mine, official);
    console.log(`\n1. Saved race vs official data today: ${d.length ? d.length + " differences" : "identical"}`);
    d.slice(0, 10).forEach(x => console.log("   " + x));
  }

  const sched = (await api.calendar(season)).find(r => +r.round === round);
  const feed = await api.openf1Race(season, sched, saved.filter(r => r.round < round));
  if (!feed) return console.log("\n2. OpenF1 doesn't have this race.");
  const J = Object.fromEntries(official.drivers.map(d => [d.code, d]));
  let cells = 0, wrong = 0, offs = [], notes = [];
  for (const d of feed.drivers) {
    const j = J[d.code];
    if (!j) { notes.push(`${d.code}: not in the official result`); continue; }
    if (d.id !== j.id) notes.push(`${d.code}: id guessed as "${d.id}", official is "${j.id}" (first race for this driver)`);
    if (d.finish !== j.finish || d.done !== j.done) notes.push(`${d.code}: finish P${d.finish} vs official P${j.finish}`);
    if (String(d.pits) !== String(j.pits)) notes.push(`${d.code}: pit laps ${d.pits} vs official ${j.pits}`);
    if (String(d.sa) !== String(j.sa)) notes.push(`${d.code}: championship after, estimated ${d.sa} vs official ${j.sa}`);
    j.pos.forEach((p, k) => { cells++; if (d.pos[k] !== p) wrong++; });
    j.cum.forEach((c, k) => { if (k && d.cum[k] != null) offs.push(d.cum[k] - c); });
  }
  offs.sort((a, b) => a - b);
  const mid = offs[offs.length >> 1];
  console.log(`\n2. Rebuilt from OpenF1 vs official:`);
  console.log(`   lap-by-lap positions that differ: ${wrong} of ${cells}`);
  console.log(`   race clock: OpenF1 runs ${mid.toFixed(2)} s off for everyone (harmless), gaps between cars agree within ${Math.max(mid - offs[0], offs[offs.length - 1] - mid).toFixed(2)} s`);
  console.log(notes.length ? "   " + notes.join("\n   ") : "   finishing order, pit stops and championship all agree");
})().catch(e => { console.error("Check failed:", e.message); process.exit(1); });
