#!/usr/bin/env node
// Optional: render a replay straight to an MP4, without a browser.
// Uses the same drawing code as the page (src/track.js), so the video matches the page exactly.
//
//   npm install @napi-rs/canvas        (once; also needs ffmpeg on your PATH)
//   node tools/render-video.js 2026 20
//   node tools/render-video.js 2026 20 --driver max_verstappen --fmt 916 --champ
//
// Options: --driver <id>  --mode num|code|both  --plan hl60|hl180|full  --lapsec 15
//          --fmt 45|916   --gap leader|ahead    --champ   --still <second> (one PNG instead of a video)
const fs = require("fs"), path = require("path"), { spawn } = require("child_process");
const { createCanvas, GlobalFonts } = require("@napi-rs/canvas");
const ROOT = path.join(__dirname, ".."), TR = require(path.join(ROOT, "src", "track.js"));
for (const dir of ["/usr/share/fonts/opentype/inter", "/usr/share/fonts/truetype/inter", path.join(ROOT, "fonts")])
  for (const w of ["Regular", "SemiBold", "Bold"])
    for (const ext of ["otf", "ttf"]) { const f = path.join(dir, `Inter-${w}.${ext}`); if (fs.existsSync(f)) GlobalFonts.registerFromPath(f, "Inter"); }

const args = process.argv.slice(2), opt = k => { const i = args.indexOf("--" + k); return i > -1 ? args[i + 1] : null; };
const [season, round] = args;
const data = JSON.parse(fs.readFileSync(path.join(ROOT, "data", `${season}.json`), "utf8"));
const tracks = JSON.parse(fs.readFileSync(path.join(ROOT, "src", "tracks.json"), "utf8"));
data.races.forEach(r => r.track = tracks[r.circuitId] || null);
const race = data.races.find(r => r.round === +round);
if (!race) { console.error(`No round ${round} in data/${season}.json`); process.exit(1); }
const fmt = opt("fmt") || "45", st = TR.prepare(race, data.races, fmt);
const o = { focus: opt("driver"), mode: opt("mode") || "both", plan: opt("plan") || "hl60", lapSec: +(opt("lapsec") || 15),
  year: data.season, champ: args.includes("--champ"), gap: opt("gap") || "leader" };
const cv = createCanvas(TR.W, st.H), ctx = cv.getContext("2d");
const outDir = path.join(ROOT, "out"); fs.mkdirSync(outDir, { recursive: true });
const stem = `${data.season}-r${String(race.round).padStart(2, "0")}-${race.short.toLowerCase().replace(/\s+/g, "-")}${o.focus ? "-" + o.focus : ""}${fmt === "916" ? "-vertical" : ""}`;

if (opt("still")) {
  const s = +opt("still");
  for (let t = 0; t <= s; t += 1 / 30) TR.frame(ctx, st, t, { ...o, dt: 1 / 30 });   // let the leaderboard settle
  const f = path.join(outDir, `${stem}-${s}s.png`);
  fs.writeFileSync(f, cv.toBuffer("image/png")); console.log("wrote", f);
} else {
  const tmp = path.join(outDir, stem + ".tmp.mp4"), fin = path.join(outDir, stem + ".mp4");
  const ff = spawn("ffmpeg", ["-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${TR.W}x${st.H}`,
    "-r", "30", "-i", "-", "-c:v", "libx264", "-crf", "18", "-preset", "veryfast", "-pix_fmt", "yuv420p",
    "-movflags", "+faststart", tmp], { stdio: ["pipe", "inherit", "inherit"] });
  const frames = Math.round(TR.total(st, o) * 30);
  (async () => {
    for (let f = 0; f < frames; f++) {
      TR.frame(ctx, st, f / 30, { ...o, dt: 1 / 30 });
      const buf = Buffer.from(ctx.getImageData(0, 0, TR.W, st.H).data.buffer);
      if (!ff.stdin.write(buf)) await new Promise(r => ff.stdin.once("drain", r));
    }
    ff.stdin.end();
    ff.on("close", code => { if (code === 0) { fs.renameSync(tmp, fin); console.log("wrote", fin); } else { console.error("ffmpeg failed"); process.exit(1); } });
  })();
}
