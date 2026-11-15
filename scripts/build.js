#!/usr/bin/env node
// Build the site. Run by hand, or by GitHub after race weekends (.github/workflows/update.yml).
//
//   node scripts/build.js            add any new race for the current season, then rebuild the pages
//   node scripts/build.js 2025       do the same for another season
//   node scripts/build.js --offline  don't call any API, just rebuild the pages from saved data
//
// What it does:
//   1. loads data/<season>.json (every race we already have: the history)
//   2. asks the free APIs for races that are missing (the same code the page uses)
//   3. saves the data file, then writes one self-contained page per season:
//      index.html for the newest season, <year>.html for older ones
// Needs Node 20 or newer. Nothing to install.
const fs = require("fs"), path = require("path");
const ROOT = path.join(__dirname, ".."), DATA_DIR = path.join(ROOT, "data"), SRC = path.join(ROOT, "src");
const F1DATA = require(path.join(SRC, "datasource.js"));

const args = process.argv.slice(2), offline = args.includes("--offline");
const wanted = args.find(a => /^\d{4}$/.test(a));
const fileOf = season => path.join(DATA_DIR, `${season}.json`);
const load = season => fs.existsSync(fileOf(season)) ? JSON.parse(fs.readFileSync(fileOf(season), "utf8")) : { season: +season, calendar: [], races: [] };
const savedSeasons = () => fs.readdirSync(DATA_DIR).filter(f => /^\d{4}\.json$/.test(f)).map(f => +f.slice(0, 4)).sort((a, b) => b - a);

// One race per line, so adding a race is a one-line change in the file's history.
const lines = list => list.length ? `[\n${list.map(x => JSON.stringify(x)).join(",\n")}\n]` : "[]";
function save(data) {
  data.races.sort((a, b) => a.round - b.round);
  fs.writeFileSync(fileOf(data.season),
    `{"season":${data.season},\n"calendar":${JSON.stringify(data.calendar || [])},\n"races":${lines(data.races)}}\n`);
}

function writePages() {
  const read = f => fs.readFileSync(path.join(SRC, f), "utf8");
  const template = read("template.html"), trackJs = read("track.js"), sourceJs = read("datasource.js");
  const allTracks = JSON.parse(read("tracks.json"));
  const seasons = savedSeasons().map(load).filter(d => d.races.length);          // newest first
  if (!seasons.length) { console.error("No saved race data to build from."); process.exit(1); }
  const links = seasons.map((d, i) => ({ season: d.season, href: i === 0 ? "./" : `${d.season}.html` }));
  seasons.forEach((d, i) => {
    // only the circuit outlines this season can need
    const ids = new Set([...d.races.map(r => r.circuitId), ...(d.calendar || []).map(r => r.Circuit.circuitId)]);
    const tracks = Object.fromEntries([...ids].filter(id => allTracks[id]).map(id => [id, allTracks[id]]));
    const json = `{"season":${d.season},"seasons":${JSON.stringify(links)},"calendar":${JSON.stringify(d.calendar || [])},\n` +
      `"races":${lines(d.races)},\n"tracks":${JSON.stringify(tracks)}}`;
    const html = template
      .replace("/*__TRACKJS__*/", () => trackJs)
      .replace("/*__DATASOURCE__*/", () => sourceJs)
      .replace("/*__DATA__*/null", () => json.replace(/</g, "\\u003c"));         // safe inside a <script> tag
    const file = i === 0 ? "index.html" : `${d.season}.html`;
    fs.writeFileSync(path.join(ROOT, file), html);
    console.log(`${file}: season ${d.season}, ${d.races.length} races, ${Math.round(html.length / 1024)} KB`);
    const missing = [...ids].filter(id => !allTracks[id]);
    if (missing.length) console.log(`  no circuit outline for: ${missing.join(", ")} (see tools/make-tracks.js)`);
  });
}

(async () => {
  if (!offline) {
    const api = F1DATA.make(url => fetch(url, { headers: { "User-Agent": "f1-race-replay build script" } }));
    try {
      const season = wanted ? +wanted : await api.currentSeason();
      const data = load(season), before = JSON.stringify(data.calendar || []);
      data.calendar = await api.calendar(season);
      const { added, waiting } = await api.update(season, data.races, {
        schedule: data.calendar,
        onStatus: text => text && console.log(text),
        onRace: race => {
          const i = data.races.findIndex(r => r.round === race.round);
          if (i >= 0) data.races[i] = race; else data.races.push(race);
          console.log(`  round ${race.round}: ${race.name} (${race.src === "openf1" ? "provisional, from OpenF1" : "official, from Jolpica"})`);
        },
      });
      for (const r of waiting) console.log(`  round ${r.round}: ${r.raceName} is over but not in the free data yet`);
      if (!added.length) console.log("No new race data.");
      // Save when there is something to keep. A new season with no race run yet has nothing worth a file.
      if (added.length || (data.races.length && JSON.stringify(data.calendar) !== before)) save(data);
    } catch (e) {
      console.log("Could not reach the data source, building from saved data instead:", e.message);
    }
  }
  writePages();
})();
