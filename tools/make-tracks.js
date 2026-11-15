#!/usr/bin/env node
// Circuit outlines for the page: src/tracks.json.
//
//   node tools/make-tracks.js               rebuild src/tracks.json from the outlines and the saved calibration
//   node tools/make-tracks.js --calibrate   measure the calibration again from real car positions (a few minutes)
//   node tools/make-tracks.js --calibrate monaco spa     ...for these circuits only
//
// The shapes come from https://github.com/bacinger/f1-circuits (MIT licence),
// which draws every circuit as a line of longitude/latitude points. That
// gives the shape, north up. It doesn't say two things the page needs:
// where the timing line is, and which way round the cars go.
// Calibration finds both by laying one real lap of car positions (from
// OpenF1) over the outline and keeping the fit that matches best.
// Results are saved in src/track-calibration.json so the rebuild needs no API.
// Needs Node 20 or newer. Nothing to install.
const fs = require("fs"), path = require("path");
const ROOT = path.join(__dirname, ".."), SRC = path.join(ROOT, "src");
const F1DATA = require(path.join(SRC, "datasource.js"));
const OUTLINES = "https://raw.githubusercontent.com/bacinger/f1-circuits/master/f1-circuits.geojson";
const CAL_FILE = path.join(SRC, "track-calibration.json");

// circuit id as Jolpica spells it -> id of the outline in f1-circuits
const IDS = {
  albert_park: "au-1953", bahrain: "bh-2002", shanghai: "cn-2004", catalunya: "es-1991", monaco: "mc-1929",
  villeneuve: "ca-1978", ricard: "fr-1969", red_bull_ring: "at-1969", silverstone: "gb-1948",
  hockenheimring: "de-1932", hungaroring: "hu-1986", spa: "be-1925", monza: "it-1922", marina_bay: "sg-2008",
  sochi: "ru-2014", suzuka: "jp-1962", americas: "us-2012", rodriguez: "mx-1962", interlagos: "br-1940",
  yas_marina: "ae-2009", imola: "it-1953", nurburgring: "de-1927", portimao: "pt-2008", mugello: "it-1914",
  sepang: "my-1999", istanbul: "tr-2005", zandvoort: "nl-1948", jeddah: "sa-2021", miami: "us-2022",
  losail: "qa-2004", madring: "es-2026", baku: "az-2016", vegas: "us-2023",
};
const POINTS = 400;   // points per outline in the page
const FIT = 720;      // points compared while fitting (one every ~7 m on a 5 km lap)

// n points evenly spaced along a closed line, starting at its first point
function resample(pts, n) {
  const loop = pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1] ? pts : [...pts, pts[0]];
  const seg = loop.slice(1).map((p, i) => Math.hypot(p[0] - loop[i][0], p[1] - loop[i][1]));
  const total = seg.reduce((a, b) => a + b, 0), out = [];
  let i = 0, acc = 0;
  for (let j = 0; j < n; j++) {
    const d = total * j / n;
    while (i < seg.length - 1 && acc + seg[i] < d) acc += seg[i++];
    const u = seg[i] ? (d - acc) / seg[i] : 0;
    out.push([loop[i][0] + (loop[i + 1][0] - loop[i][0]) * u, loop[i][1] + (loop[i + 1][1] - loop[i][1]) * u]);
  }
  return out;
}
// longitude/latitude -> flat x (east), y (north), same scale both ways
function flat(coords) {
  const lat0 = coords.reduce((a, c) => a + c[1], 0) / coords.length, k = Math.cos(lat0 * Math.PI / 180);
  return coords.map(c => [c[0] * k, c[1]]);
}

// Lay the lap over the outline. Try every starting point, both directions
// and both mirror images; for each, the best rotation + scale + shift has a
// closed-form error (complex least squares). Keep the smallest error.
function fit(outline, lap) {
  const centre = p => { const cx = p.reduce((a, q) => a + q[0], 0) / p.length, cy = p.reduce((a, q) => a + q[1], 0) / p.length; return p.map(q => [q[0] - cx, q[1] - cy]); };
  const A = centre(outline), B = centre(lap), n = A.length;
  const ea = A.reduce((a, q) => a + q[0] * q[0] + q[1] * q[1], 0), eb = B.reduce((a, q) => a + q[0] * q[0] + q[1] * q[1], 0);
  const best = {};
  for (const reverse of [false, true]) for (const mirror of [false, true]) {
    const key = `${reverse ? "reverse" : "forward"}${mirror ? "+mirror" : ""}`;
    for (let s = 0; s < n; s++) {
      let re = 0, im = 0;
      for (let i = 0; i < n; i++) {
        const a = A[(((reverse ? -i : i) + s) % n + n) % n], bx = B[i][0], by = mirror ? -B[i][1] : B[i][1];
        re += a[0] * bx + a[1] * by; im += a[1] * bx - a[0] * by;
      }
      const err = 1 - (re * re + im * im) / (ea * eb);
      if (!best[key] || err < best[key].err) best[key] = { err, start: s / n, reverse, mirror };
    }
  }
  const ranked = Object.values(best).sort((a, b) => a.err - b.err);
  return { ...ranked[0], nextBest: ranked[1].err };
}

async function calibrate(outlines, only) {
  let last = 0;
  const get = async url => {                        // OpenF1's free tier: stay under 30 requests a minute
    const wait = last + 2200 - Date.now(); if (wait > 0) await new Promise(r => setTimeout(r, wait)); last = Date.now();
    for (let i = 0; i < 4; i++) {
      const r = await fetch(url);
      if (r.status === 429) { await new Promise(res => setTimeout(res, 15000)); continue; }
      if (r.status === 404) return [];
      if (!r.ok) throw new Error(`HTTP ${r.status} from ${url}`);
      return r.json();
    }
    throw new Error("Rate limited: " + url);
  };
  const api = F1DATA.make(url => fetch(url));
  const year = new Date().getUTCFullYear(), found = {};      // circuit -> most recent race there
  for (let y = year; y >= Math.max(2023, year - 3); y--) {    // OpenF1 starts in 2023
    for (const r of await api.calendar(y).catch(() => []))
      if (IDS[r.Circuit.circuitId] && !found[r.Circuit.circuitId] && Date.parse(r.date) + 2 * 864e5 < Date.now())
        found[r.Circuit.circuitId] = { year: y, date: r.date, name: `${y} ${r.raceName}` };
  }
  const sessions = {}, cal = fs.existsSync(CAL_FILE) ? JSON.parse(fs.readFileSync(CAL_FILE, "utf8")) : {};
  for (const [id, race] of Object.entries(found)) {
    if (only.length && !only.includes(id)) continue;
    try {
      sessions[race.year] ||= await get(`https://api.openf1.org/v1/sessions?year=${race.year}&session_name=Race`);
      const ses = sessions[race.year].find(s => Math.abs(Date.parse(s.date_start.slice(0, 10)) - Date.parse(race.date)) <= 864e5);
      if (!ses) { console.log(`${id.padEnd(15)} no OpenF1 session for the ${race.name}`); continue; }
      // One ordinary racing lap is enough. Try a few laps and cars until one fits the
      // outline closely: a lap can be unusable (no position data, or a trip through the pits).
      const target = resample(flat(outlines[IDS[id]]), FIT);
      let f = null;
      for (const n of [8, 12, 16, 20, 5]) {
        const laps = (await get(`https://api.openf1.org/v1/laps?session_key=${ses.session_key}&lap_number=${n}`))
          .filter(l => l.lap_duration && l.date_start && !l.is_pit_out_lap).sort((a, b) => a.lap_duration - b.lap_duration);
        for (const lap of laps.slice(0, 2)) {
          const t0 = new Date(lap.date_start), t1 = new Date(t0.getTime() + lap.lap_duration * 1000);
          const pos = (await get(`https://api.openf1.org/v1/location?session_key=${ses.session_key}&driver_number=${lap.driver_number}&date>=${t0.toISOString()}&date<=${t1.toISOString()}`))
            .filter(p => p.x || p.y).map(p => [p.x, p.y]);
          if (pos.length < 150) continue;
          const tryFit = fit(target, resample(pos, FIT));
          if (!f || tryFit.err < f.err) f = tryFit;
          if (f.err < 0.005) break;
        }
        if (f && f.err < 0.005) break;
      }
      if (!f || f.err >= 0.005) { console.log(`${id.padEnd(15)} no lap of the ${race.name} fits the outline${f ? ` (best error ${f.err.toFixed(3)})` : " (no car positions)"}; left as it was`); continue; }
      cal[id] = { start: +f.start.toFixed(4), reverse: f.reverse, mirror: f.mirror, error: +f.err.toFixed(5), nextBest: +f.nextBest.toFixed(5), from: race.name };
      console.log(`${id.padEnd(15)} timing line ${(f.start * 100).toFixed(1).padStart(5)}% along the outline, ${f.reverse ? "REVERSED" : "same way "}${f.mirror ? " MIRRORED" : ""} | fit error ${f.err.toFixed(5)} (next best ${f.nextBest.toFixed(3)}) | ${race.name}`);
    } catch (e) { console.log(`${id.padEnd(15)} failed: ${e.message}`); }
  }
  fs.writeFileSync(CAL_FILE, "{\n" + Object.keys(cal).sort().map(k => `${JSON.stringify(k)}: ${JSON.stringify(cal[k])}`).join(",\n") + "\n}\n");
  return cal;
}

(async () => {
  const geo = await (await fetch(OUTLINES)).json();
  const outlines = Object.fromEntries(geo.features.map(f => [f.properties.id, f.geometry.coordinates]));
  const at = process.argv.indexOf("--calibrate");
  const cal = at > -1 ? await calibrate(outlines, process.argv.slice(at + 1))
    : fs.existsSync(CAL_FILE) ? JSON.parse(fs.readFileSync(CAL_FILE, "utf8")) : {};
  const tracks = {};
  for (const [id, outlineId] of Object.entries(IDS)) {
    if (!outlines[outlineId]) { console.log("no outline for", id); continue; }
    const c = cal[id] || { start: 0, reverse: false };
    // walk the outline from the timing line, in the direction the cars drive
    const dense = resample(flat(outlines[outlineId]), 2400), s = Math.round(c.start * 2400);
    const walked = dense.map((_, i) => dense[(((c.reverse ? -i : i) + s) % 2400 + 2400) % 2400]);
    const pts = resample(walked, POINTS).map(([x, y]) => [x, -y]);             // screen: y grows downwards
    const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
    const x0 = Math.min(...xs), y0 = Math.min(...ys), w = Math.max(...xs) - x0, h = Math.max(...ys) - y0, k = Math.max(w, h);
    const r4 = v => Math.round(v * 1e4) / 1e4;
    tracks[id] = { w: r4(w / k), h: r4(h / k), pts: pts.map(([x, y]) => [r4((x - x0) / k), r4((y - y0) / k)]) };
  }
  fs.writeFileSync(path.join(SRC, "tracks.json"), "{\n" + Object.keys(tracks).map(k => `${JSON.stringify(k)}:${JSON.stringify(tracks[k])}`).join(",\n") + "\n}\n");
  const without = Object.keys(tracks).filter(id => !cal[id]);
  console.log(`src/tracks.json: ${Object.keys(tracks).length} circuits, ${Object.keys(tracks).length - without.length} calibrated`);
  if (without.length) console.log("not calibrated (no race there in OpenF1's years):", without.join(", "));
})().catch(e => { console.error(e.message); process.exit(1); });
