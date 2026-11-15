# F1 Race Replay

Replay any Formula 1 race on its real circuit in about a minute. Pick a race or search a driver,
follow any car, see every overtake, pit stop and likely safety car, and save the replay as a video
for your feed (4:5) or for Reels and Shorts (9:16).

**Free for everyone.** No sign-up, no app, no server. The page is a single file hosted on GitHub Pages,
and visitors' browsers get race data straight from two free public sources.

## How it stays up to date

1. **In the browser.** When someone opens the page, it checks the race calendar. If a race has finished
   that the page doesn't have yet, it fetches it (at most three per visit) and keeps it in that browser.
2. **On GitHub.** A scheduled job (`.github/workflows/update.yml`) runs every morning and on Sunday evening,
   adds new races to `data/` and rebuilds the pages. This keeps first loads fast. When there's nothing new,
   the page makes no requests at all.

Right after a race, the official lap data can take a while to appear. In that gap the page builds the
race from OpenF1's timing feed and labels it **provisional**. It switches to the official version
automatically once that's published. `node scripts/check.js 2026 20` compares the two sources for any race.

## Where the data comes from

| Source | Used for |
|---|---|
| [Jolpica-F1](https://github.com/jolpica/jolpica-f1) | Official results, lap times, pit stops, standings |
| [OpenF1](https://openf1.org) | The same race from F1's timing feed, used until the official data is in |
| [bacinger/f1-circuits](https://github.com/bacinger/f1-circuits) (MIT) | Circuit outlines |

The outlines don't say where the timing line is or which way the cars go, so `tools/make-tracks.js` measures
both by laying one real lap of car positions (OpenF1) over each outline. Results are in `src/track-calibration.json`.

Car positions on track are estimated from real lap times: at any moment, a car's place on the outline is
how far through its current lap it is, by time. The order matches F1's official lap-by-lap positions;
where exactly on the lap a pass happened is approximate.

## Run it yourself

Needs Node 20 or newer. No packages to install.

```bash
node scripts/build.js            # add new races, rebuild index.html
node scripts/build.js --offline  # rebuild the pages from saved data only
node tools/make-tracks.js        # rebuild circuit outlines from the saved calibration
node scripts/check.js 2026 20    # compare the two data sources for one race
```

Optional, render an MP4 without a browser (needs `npm install` and ffmpeg):

```bash
node tools/render-video.js 2026 20 --driver max_verstappen --fmt 916 --champ
```

## Files

- `src/template.html` the page
- `src/track.js` draws a frame: circuit, cars, leaderboard, pop-ups (also used by the MP4 renderer)
- `src/datasource.js` fetches and packs race data (used by the page and by the build script)
- `src/tracks.json` circuit outlines
- `src/track-calibration.json` timing line and direction for each circuit
- `data/<season>.json` every race we have, one per line
- `index.html` the built page for the newest season, `<year>.html` for older ones (generated, don't edit by hand)

## Disclaimer

Unofficial fan project, free and non-commercial. Not associated in any way with the Formula 1 companies.
F1, FORMULA ONE, FORMULA 1, FIA FORMULA ONE WORLD CHAMPIONSHIP, GRAND PRIX and related marks are
trade marks of Formula One Licensing B.V.
