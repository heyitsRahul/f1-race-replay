// track.js: draws one frame of a race on its real circuit.
// Shared by the web page (browser canvas) and node/render.js (MP4 export),
// so what you preview is exactly what gets saved.
//
// How a car gets its spot on the track:
//   1. Each driver has `cum`: race clock (seconds) at the end of every lap.
//   2. At race time T we find the lap they're on and how far through it
//      they are (time-wise). That's "progress", e.g. 34.62 laps.
//   3. The fractional part (.62) is a point 62% of the way round the outline.
// Real lap times in, so gaps, pit stops and overtakes come out by themselves.
const TR = (() => {
  // INTRO: the grid, then five red lights. The race clock starts when they go out.
  const W = 1080, INTRO = 3.6, LIGHTS_OUT = 3.6, OUTRO = 6;
  const BG = "#0f1115", FG = "#e8e8ea", LINE = "#262a33", DIM = "#7d8290", RED = "#e10600";

  function ink(hex) {
    const n = parseInt(hex.slice(1), 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255;
    return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? "#111" : "#fff";
  }

  // fmt "45" = 1080x1350 (feed posts), "916" = 1080x1920 (Reels / Shorts / Stories)
  function prepare(race, allRaces, fmt = "45") {
    const cars = race.drivers.map(d => ({ ...d, gridIdx: d.pos[0] - 1, last: d.cum.length - 1 }));
    const tEnd = Math.max(...cars.filter(c => c.done).map(c => c.cum[c.last]));
    const rows = cars.length, tr = race.track, half = Math.ceil(rows / 2);
    const tall = tr && tr.h > tr.w * 1.1, vertical = fmt === "916";
    const H = vertical ? 1920 : 1350;
    // Layout: tall circuits get a side board, wide ones a board underneath.
    // Vertical video always stacks: track on top, two-column board below.
    const L = vertical
      ? { box: { x: 40, y: 230, w: 1000, h: 820 }, board: { x: 50, y: 1110, cols: 2, colW: 495, rowH: Math.min(64, 740 / half) } }
      : tall
      ? { box: { x: 30, y: 200, w: 660, h: 1050 }, board: { x: 700, y: 215, cols: 1, colW: 350, rowH: Math.min(48, 1030 / rows) } }
      : { box: { x: 40, y: 195, w: 1000, h: 600 }, board: { x: 50, y: 830, cols: 2, colW: 495, rowH: Math.min(44, 440 / half) } };
    let pts = [];
    if (tr) {
      const sc = Math.min(L.box.w / tr.w, L.box.h / tr.h) * 0.9;
      const ox = L.box.x + (L.box.w - tr.w * sc) / 2, oy = L.box.y + (L.box.h - tr.h * sc) / 2;
      pts = tr.pts.map(([x, y]) => [ox + x * sc, oy + y * sc]);
    }
    // The starting grid: official slot (gaps left where a car didn't start), pit-lane
    // starters behind everyone. Real slots are 8 m apart, far too tight to see at this
    // scale, so cars are spread 17 px apart along the track and staggered left/right.
    let perim = 0;
    for (let i = 0; i < pts.length; i++) { const a = pts[i], b = pts[(i + 1) % pts.length]; perim += Math.hypot(b[0] - a[0], b[1] - a[1]); }
    const lastSlot = Math.max(...cars.map(c => c.grid || 0), cars.length);
    for (const c of cars) {
      c.slot = c.grid > 0 ? c.grid : lastSlot + 1 + c.gridIdx * 0.01;
      c.gridOff = perim ? (8 + (c.slot - 1) * 17) / perim : c.slot * 0.0022;
      c.side = c.slot % 2 ? -1 : 1;
    }
    const carLen = Math.max(22, Math.min(32, perim / 95 || 30));
    const st = { race, cars, tEnd, L, pts, allRaces, rowPos: {}, prevIdx: {}, flash: {}, H, perim, carLen,
      outroY: vertical ? 760 : 560 };
    findEvents(st);
    return st;
  }

  // ---------- what happened (the story the TV feed often misses) ----------
  // Positions are only known at the end of each lap, so a "pass" here means:
  // A was behind B at the end of lap k-1 and ahead at the end of lap k,
  // and neither of them was on an in-lap or out-lap (pit stops shuffle the
  // order without anyone overtaking anyone). Retired cars drop out of the check.
  function findEvents(st) {
    const n = st.race.laps, cars = st.cars, ev = [];
    const pitOn = (c, k) => c.pits.some(p => p === k || p === k - 1);
    const lt = (c, k) => c.cum[k] - c.cum[k - 1];
    // How slow was each lap for the whole field? slow[k] is
    //   "red" when the typical lap took over three times as long as normal (the race was stopped)
    //   "sc"  when it was 20%+ slower than normal (likely safety car or VSC)
    // Pit laps are left out of the safety-car test, because a stop makes any lap slow.
    // They stay in the red-flag test: when the race stops, every car is in the pit lane.
    const med = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; };
    const typical = (k, clean) => med(cars.filter(c => k <= c.last && !(clean && pitOn(c, k))).map(c => lt(c, k)));
    const base = med(Array.from({ length: n - 1 }, (_, i) => typical(i + 2, true)).filter(x => x > 0)), slow = [];
    for (let k = 1; k <= n; k++) slow[k] = typical(k, false) > base * 3 ? "red" : k > 1 && typical(k, true) > base * 1.2 ? "sc" : undefined;
    // Nobody overtakes while the race is stopped. The two laps after a stop are
    // the formation lap and the restart, which count like a race start, not as overtakes.
    const restart = k => slow[k] === "red" || slow[k - 1] === "red" || slow[k - 2] === "red";
    for (let k = 2; k <= n; k++) {
      if (restart(k)) continue;
      const live = cars.filter(c => k <= c.last);
      for (const a of live) for (const b of live)
        if (a !== b && a.pos[k - 1] > b.pos[k - 1] && a.pos[k] < b.pos[k] && !pitOn(a, k) && !pitOn(b, k))
          ev.push({ type: "pass", lap: k, t: a.cum[k], a, b, pos: a.pos[k] });
    }
    // fastest lap of the race (lap 1 excluded: standing start)
    let fl = null;
    for (const c of cars) for (let k = 2; k <= c.last; k++)
      if (!pitOn(c, k) && (!fl || lt(c, k) < fl.time)) fl = { type: "fl", lap: k, t: c.cum[k], a: c, time: lt(c, k) };
    if (fl) ev.push(fl);
    const win0 = cars.find(c => c.done && c.finish === 1) || cars[0];
    for (let k = 1; k <= n; k++) {
      const who = cars.filter(c => c.pits.includes(k) && k <= c.last).sort((a, b) => a.pos[k - 1] - b.pos[k - 1]);
      if (who.length) ev.push({ type: "pit", lap: k, t: win0.cum[Math.min(k, win0.last)], a: who[0], who, pos: who[0].pos[k - 1] });
    }
    // results that changed after the flag: order they crossed the line vs official classification
    const road = cars.filter(c => c.done).sort((a, b) => b.last - a.last || a.cum[a.last] - b.cum[b.last]);
    // keep the drivers who dropped (others moving up one place is just the knock-on)
    st.changes = road.map((c, i) => ({ c, road: i + 1, finish: c.finish }))
      .filter(x => x.finish > x.road).sort((a, b) => (b.finish - b.road) - (a.finish - a.road));
    st.allChanges = road.map((c, i) => ({ c, road: i + 1, finish: c.finish })).filter(x => x.road !== x.finish);
    st.events = ev.sort((x, y) => x.t - y.t);
    st.slow = slow;
    st.lapAvg = st.tEnd / n;
  }
  const fmtLap = s => `${Math.floor(s / 60)}:${(s % 60).toFixed(3).padStart(6, "0")}`;

  function drawFeed(ctx, st, T, focus, paint = true) {
    const pre = st.lapAvg * 0.3, post = st.lapAvg * 0.4;   // late in the lap it happened, into the next
    const live = st.events.filter(e => e.t - pre <= T && T < e.t + post);
    const inv = e => e.a.id === focus || e.b?.id === focus || (e.who || []).some(c => c.id === focus);
    const rank = { fl: 0, pass: 1, pit: 2 };
    live.sort((x, y) => (inv(y) - inv(x)) || rank[x.type] - rank[y.type] || x.pos - y.pos);
    const show = live.slice(0, 3), x0 = st.L.box.x + 8;
    if (paint) show.forEach((e, i) => {
      const age = (T - e.t + pre) / (pre + post), a = Math.min(1, age * 10, (1 - age) * 8);
      const y = st.L.box.y + 4 + i * 48;
      ctx.save(); ctx.globalAlpha = Math.max(0, a); ctx.textBaseline = "middle"; ctx.textAlign = "left";
      ctx.font = "700 20px Inter";
      if (e.type === "pit") {
        const names = e.who.slice(0, 4).map(c => c.code).join(" · ") + (e.who.length > 4 ? ` +${e.who.length - 4}` : "");
        const txt = `PIT  ${names}`, w = ctx.measureText(txt).width + 32;
        ctx.fillStyle = "rgba(15,17,21,.9)"; ctx.strokeStyle = RED; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.roundRect(x0, y, w, 40, 10); ctx.fill(); ctx.stroke();
        ctx.fillStyle = FG; ctx.fillText(txt, x0 + 16, y + 21);
      } else if (e.type === "fl") {
        const txt = `FASTEST LAP  ${e.a.code}  ${fmtLap(e.time)}`, w = ctx.measureText(txt).width + 32;
        ctx.fillStyle = "#8e44ef"; ctx.beginPath(); ctx.roundRect(x0, y, w, 40, 10); ctx.fill();
        ctx.fillStyle = "#fff"; ctx.fillText(txt, x0 + 16, y + 21);
      } else {
        const t1 = e.a.code, t2 = " passes ", t3 = e.b.code, t4 = `  ·  now P${e.pos}`;
        const w1 = ctx.measureText(t1).width; ctx.font = "500 20px Inter";
        const w2 = ctx.measureText(t2).width, w4 = ctx.measureText(t4).width; ctx.font = "700 20px Inter";
        const w3 = ctx.measureText(t3).width, w = 26 + w1 + w2 + w3 + w4 + 16;
        const hot = e.a.id === focus || e.b.id === focus;
        ctx.fillStyle = "rgba(15,17,21,.9)"; ctx.strokeStyle = hot ? "#fff" : "#3a3f4b"; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.roundRect(x0, y, w, 40, 10); ctx.fill(); ctx.stroke();
        ctx.fillStyle = e.a.color; ctx.fillRect(x0 + 10, y + 9, 5, 22);
        let x = x0 + 24;
        ctx.fillStyle = FG; ctx.fillText(t1, x, y + 21); x += w1;
        ctx.font = "500 20px Inter"; ctx.fillStyle = DIM; ctx.fillText(t2, x, y + 21); x += w2;
        ctx.font = "700 20px Inter"; ctx.fillStyle = e.b.color === "#F5F5F5" ? FG : e.b.color; ctx.fillText(t3, x, y + 21); x += w3;
        ctx.font = "500 20px Inter"; ctx.fillStyle = DIM; ctx.fillText(t4, x, y + 21);
      }
      ctx.restore();
    });
    const passing = new Map();                 // car -> 0..1 through its pass moment (drives the pulse ring)
    for (const e of show) if (e.type === "pass") passing.set(e.a.id, (T - e.t + pre) / (pre + post));
    return { passing, rows: show.length };
  }

  // ---------- car shape (generic top-down open-wheel car, drawn here, team colour) ----------
  function drawCar(ctx, x, y, ang, len, color, outline, outW = 2) {
    const k = len / 30;                          // designed 30 units long, about 17 wide
    ctx.save(); ctx.translate(x, y); ctx.rotate(ang); ctx.scale(k, k);
    ctx.fillStyle = "#08090b";                   // tyres
    for (const [wx, wy] of [[8.5, -6.6], [8.5, 6.6], [-8.5, -6.8], [-8.5, 6.8]]) { ctx.beginPath(); ctx.roundRect(wx - 3.2, wy - 2.3, 6.4, 4.6, 1.3); ctx.fill(); }
    ctx.beginPath();                             // body: nose, sidepods, engine cover
    ctx.moveTo(15.5, 0); ctx.lineTo(10, -1.9); ctx.lineTo(4, -2.6); ctx.lineTo(1.5, -5); ctx.lineTo(-6, -5.2);
    ctx.lineTo(-11.5, -3); ctx.lineTo(-12.5, 0); ctx.lineTo(-11.5, 3); ctx.lineTo(-6, 5.2); ctx.lineTo(1.5, 5);
    ctx.lineTo(4, 2.6); ctx.lineTo(10, 1.9); ctx.closePath();
    ctx.rect(12.2, -6.4, 2.6, 12.8);             // front wing
    ctx.rect(-15, -5.6, 2.8, 11.2);              // rear wing
    if (outline) { ctx.lineJoin = "round"; ctx.lineWidth = outW * 2 / k; ctx.strokeStyle = outline; ctx.stroke(); }
    ctx.fillStyle = color; ctx.fill();
    ctx.fillStyle = "rgba(0,0,0,.55)";           // cockpit
    ctx.beginPath(); ctx.ellipse(-0.5, 0, 2.8, 1.8, 0, 0, 7); ctx.fill();
    ctx.restore();
  }
  function heading(st, p) {
    const a = at(st, p - 0.002), b = at(st, p + 0.002);
    return Math.atan2(b[1] - a[1], b[0] - a[0]);
  }

  // ---------- the five red lights ----------
  function drawLights(ctx, st, s) {
    const { box } = st.L, cx = box.x + box.w / 2, y = box.y + 40;
    if (s < LIGHTS_OUT) {
      const lit = Math.max(0, Math.min(5, Math.floor((s - 0.5) / 0.5) + 1));
      const pw = 54, gap = 12, w0 = 5 * pw + 4 * gap;
      ctx.save();
      ctx.fillStyle = "rgba(10,11,14,.92)"; ctx.beginPath(); ctx.roundRect(cx - w0 / 2 - 18, y - 12, w0 + 36, 136, 18); ctx.fill();
      for (let i = 0; i < 5; i++) {
        const x = cx - w0 / 2 + i * (pw + gap);
        ctx.fillStyle = "#16181d"; ctx.beginPath(); ctx.roundRect(x, y, pw, 112, 12); ctx.fill();
        for (let j = 0; j < 2; j++) {
          const on = i < lit, ly = y + 30 + j * 52;
          if (on) { ctx.shadowColor = "#ff1a1a"; ctx.shadowBlur = 26; }
          ctx.fillStyle = on ? "#ff2020" : "#2a0d0d";
          ctx.beginPath(); ctx.arc(x + pw / 2, ly, 18, 0, 7); ctx.fill();
          ctx.shadowBlur = 0;
        }
      }
      ctx.restore();
    } else if (s < LIGHTS_OUT + 1.1) {           // "lights out": a quick white flash of text
      const a = 1 - (s - LIGHTS_OUT) / 1.1, grow = 1 + (s - LIGHTS_OUT) * 0.15;
      ctx.save(); ctx.globalAlpha = a; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.font = `800 ${Math.round(64 * grow)}px Inter`; ctx.lineWidth = 10; ctx.strokeStyle = BG;
      ctx.strokeText("LIGHTS OUT", cx, y + 56); ctx.fillStyle = "#fff"; ctx.fillText("LIGHTS OUT", cx, y + 56);
      ctx.restore();
    }
  }

  // ---------- chequered flag, waving ----------
  function drawFlag(ctx, x, y, s, size = 9) {
    ctx.save();
    ctx.fillStyle = "#c9ccd3"; ctx.fillRect(x - 3, y - 4, 3, size * 7);        // pole
    for (let c = 0; c < 7; c++) for (let r = 0; r < 5; r++) {
      const dy = Math.sin(s * 7 - c * 0.75) * size * 0.45 * (c / 6);
      ctx.fillStyle = (c + r) % 2 ? "#111" : "#fff";
      ctx.fillRect(x + c * size, y + r * size + dy, size + 0.5, size + 0.5);
    }
    ctx.restore();
  }

  // ---------- name tags that never sit on top of each other or under a car ----------
  // Most important first (followed driver, then race order). Each tag tries spots
  // around its car, then further out with a thin line back to the car. A car
  // that can't fit a tag in a tight pack goes without; the leaderboard still names it.
  function placeLabels(ctx, st, items, blocked) {
    const hit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    const { box } = st.L, placed = [];
    const inside = r => r.x >= box.x - 20 && r.x + r.w <= box.x + box.w + 20 && r.y >= box.y - 10 && r.y + r.h <= box.y + box.h + 10;
    for (const it of items) {
      const { x, y, w, h } = it, d1 = it.r + 5, d2 = it.r + 34;
      const spots = [];
      for (const d of [d1, d2]) spots.push(
        [x + d, y - h / 2], [x - d - w, y - h / 2], [x - w / 2, y - d - h], [x - w / 2, y + d],
        [x + d * 0.75, y - d * 0.75 - h], [x - d * 0.75 - w, y - d * 0.75 - h], [x + d * 0.75, y + d * 0.75], [x - d * 0.75 - w, y + d * 0.75]);
      let got = null;
      for (let i = 0; i < spots.length && !got; i++) {
        const r = { x: spots[i][0], y: spots[i][1], w, h };
        if (inside(r) && !placed.some(p => hit(r, p)) && !blocked.some(b => b.id !== it.id && hit(r, b))) got = { ...r, far: i >= 8 };
      }
      if (!got && it.must) got = { x: x + d1, y: y - h / 2, w, h, far: false };
      if (!got) continue;
      placed.push(got);
      it.draw(got);
    }
  }

  // ---------- pacing ----------
  // A full race in a minute = 0.7 s per lap: unwatchable. So we score every
  // lap for "action" (position changes, weighted to the top 10, extra for a
  // new leader or the followed driver), play the best laps at watch speed and
  // fast-forward the quiet stretches between them.
  // lapSec = seconds of video per watched lap (8 = ~11x real speed, 60 = ~1.5x)
  // budget = target seconds of racing; laps that don't fit are skipped
  const PLANS = { hl60: { budget: 58 }, hl180: { budget: 175 }, full: {} };

  function lapScores(st, focus) {
    const n = st.race.laps, sc = [0];
    for (let k = 1; k <= n; k++) {
      let v = 0;
      for (const c of st.cars) {
        if (k >= c.pos.length) continue;
        const d = Math.abs(c.pos[k] - c.pos[k - 1]);
        v += 0.25 * d * (c.pos[k - 1] <= 10 ? 1 : 0.35) * (c.id === focus ? 5 : 1);   // any position change (incl. pit shuffles)
        if (c.pos[k] === 1 && c.pos[k - 1] !== 1) v += 8;
      }
      for (const e of st.events) if (e.type === "pass" && e.lap === k)
        v += 3 * (e.pos <= 10 ? 1 : 0.5) * (e.a.id === focus || e.b.id === focus ? 4 : 1);
      sc.push(v);
    }
    return sc;
  }

  function plan(st, opt = {}) {
    const watch = opt.lapSec || 8;
    const key = (opt.plan || "hl60") + "|" + (opt.focus || "") + "|" + watch;
    if (st.planKey === key) return st.plan;
    const P = PLANS[opt.plan] || PLANS.hl60, n = st.race.laps;
    const win = st.cars.find(c => c.done && c.finish === 1) || st.cars[0];
    const b = k => win.cum[Math.min(k, win.last)];
    const pick = new Set([1]);                               // the start is always shown
    if (!P.budget) for (let k = 1; k <= n; k++) pick.add(k);
    else {
      const cap = P.budget * 0.9, fits = m => (pick.size + m) * watch <= cap;
      if (n > 1 && fits(1)) pick.add(n);                      // and the finish
      // then the busiest windows of consecutive laps (1-3 laps, smaller when laps are slow)
      const size = watch >= 15 ? 1 : P.budget > 100 ? 3 : 2;
      const sc = lapScores(st, opt.focus), wins = [];
      for (let k = 2; k + size - 1 <= n - 1; k++) {
        let v = 0; for (let j = 0; j < size; j++) v += sc[k + j];
        wins.push([k, v]);
      }
      wins.sort((x, y) => y[1] - x[1]);
      for (const [k] of wins) {
        const laps = [...Array(size).keys()].map(j => k + j);
        if (laps.some(x => pick.has(x)) || !fits(size)) continue;
        laps.forEach(x => pick.add(x));
      }
      for (const k of [2, n - 1]) if (k > 1 && k < n && !pick.has(k) && fits(1)) pick.add(k);   // leftovers
    }
    const segs = [];
    let ffStart = null;
    const flush = end => {
      if (ffStart === null) return;
      const len = end - ffStart + 1;
      segs.push({ t0: b(ffStart - 1), t1: b(end), dur: 1.8, ff: [ffStart, end] });
      ffStart = null;
    };
    for (let k = 1; k <= n; k++) {
      if (pick.has(k)) { flush(k - 1); segs.push({ t0: b(k - 1), t1: b(k), dur: watch }); }
      else if (ffStart === null) ffStart = k;
    }
    flush(n);
    if (st.tEnd > b(n)) segs.push({ t0: b(n), t1: st.tEnd, dur: 1.5 });   // lapped cars cross the line
    st.plan = { segs, main: segs.reduce((a, x) => a + x.dur, 0) };
    st.planKey = key;
    return st.plan;
  }

  function raceTime(st, s, opt) {          // video second -> race clock + fast-forward info
    const pl = plan(st, opt);
    if (s < INTRO) return { T: 0, ff: null };
    let v = s - INTRO;
    for (const g of pl.segs) {
      // skipped stretch: jump straight to where it ends, so the board
      // slides once into the new order instead of shuffling through 12 laps
      if (v <= g.dur) return g.ff ? { T: g.t1, ff: g.ff } : { T: g.t0 + (g.t1 - g.t0) * (v / g.dur), ff: null };
      v -= g.dur;
    }
    return { T: st.tEnd, ff: null };
  }

  function progress(c, T) {
    const cum = c.cum;
    if (T >= cum[c.last]) return c.last;
    let lo = 0, hi = c.last;                       // binary search: lap we're on
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= T) lo = m; else hi = m; }
    const f = (T - cum[lo]) / (cum[lo + 1] - cum[lo]);
    if (lo === 0) { const off = c.gridOff; return f * (1 + off) - off; }   // from the grid slot, catching up over lap 1
    return lo + f;
  }
  function timeAt(c, p) {                           // inverse: when did car c reach progress p
    p = Math.max(0, Math.min(p, c.last));
    const k = Math.min(Math.floor(p), c.last - 1);
    return c.cum[k] + (p - k) * (c.cum[k + 1] - c.cum[k]);
  }
  function at(st, p) {
    const pts = st.pts, n = pts.length, f = ((p % 1) + 1) % 1, x = f * n;
    const i = Math.floor(x) % n, j = (i + 1) % n, u = x - Math.floor(x);
    return [pts[i][0] + (pts[j][0] - pts[i][0]) * u, pts[i][1] + (pts[j][1] - pts[i][1]) * u];
  }

  function order(st, T) {
    return st.cars.map(c => {
      const p = progress(c, T), ended = T >= c.cum[c.last];
      const state = !ended ? "run" : c.done ? "fin" : "out";
      const key = state === "run" ? p : state === "fin" ? c.last + 1 - c.finish * 1e-3 : -1e4 + p;
      return { c, p, state, key };
    }).sort((a, b) => b.key - a.key);
  }

  // ---------- season ranking ----------
  // Before the flag: championship points going into this race + the points
  // each driver would score if the race ended right now (25-18-15-...).
  // At the flag: the official standings after this round (these also
  // include sprint points from the same weekend).
  const PTS = [25, 18, 15, 12, 10, 8, 6, 4, 2, 1];
  function champ(st, ord, T) {
    const out = {};
    if (T >= st.tEnd) { for (const c of st.cars) out[c.id] = c.sa[0]; return out; }
    const pts = {}, before = {};
    for (const [id, pos, p] of st.race.champBefore) { pts[id] = p; before[id] = pos; }
    ord.forEach((o, i) => {
      before[o.c.id] ??= o.c.sb[0];
      pts[o.c.id] = (pts[o.c.id] || 0) + (o.state === "out" ? 0 : PTS[i] || 0);
    });
    Object.keys(pts).sort((a, b) => pts[b] - pts[a] || before[a] - before[b]).forEach((id, i) => out[id] = i + 1);
    return out;
  }
  function arrow(ctx, x, y, up, color) {
    ctx.fillStyle = color; ctx.beginPath();
    if (up) { ctx.moveTo(x, y + 5); ctx.lineTo(x + 6, y - 5); ctx.lineTo(x + 12, y + 5); }
    else { ctx.moveTo(x, y - 5); ctx.lineTo(x + 6, y + 5); ctx.lineTo(x + 12, y - 5); }
    ctx.fill();
  }

  function frame(ctx, st, s, opt = {}) {
    const main = plan(st, opt).main, total = INTRO + main + OUTRO;
    const { T, ff } = raceTime(st, s, opt);
    const outroA = s < INTRO + main ? 0 : Math.min(1, (s - INTRO - main) / 0.6);
    const { race, L } = st, n = race.laps, focus = opt.focus, mode = opt.mode || "both";
    const ord = order(st, T), lead = ord[0];
    const lapNow = T <= 0 ? 0 : Math.min(n, Math.floor(lead.p) + 1);

    ctx.fillStyle = BG; ctx.fillRect(0, 0, W, st.H);
    // header
    ctx.textBaseline = "alphabetic"; ctx.textAlign = "left"; ctx.fillStyle = FG;
    const title = `${race.name} ${opt.year || ""}`.trim();
    ctx.font = `700 ${title.length > 28 ? 36 : 44}px Inter`; ctx.fillText(title, 50, 92);
    ctx.fillStyle = DIM; ctx.font = "400 22px Inter";
    const fd = focus && race.drivers.find(d => d.id === focus);
    ctx.fillText(fd ? `${race.circuit}  ·  following ${fd.name} #${fd.num}` : race.circuit, 50, 134);
    ctx.textAlign = "right"; ctx.fillStyle = FG; ctx.font = "700 44px Inter";
    ctx.fillText(T <= 0 ? "GRID" : T >= st.tEnd ? "FINISH" : `LAP ${lapNow}/${n}`, 1030, 92);
    const flag = !ff && T > 0 && T < st.tEnd && st.slow[lapNow];
    if (flag) {                                  // guessed from lap times, so it says "likely"
      const txt = flag === "red" ? "RED FLAG (likely)" : "SAFETY CAR / VSC (likely)";
      ctx.font = "700 20px Inter"; const w = ctx.measureText(txt).width + 32;
      ctx.fillStyle = flag === "red" ? RED : "#f5c518"; ctx.beginPath(); ctx.roundRect(1030 - w, 112, w, 34, 17); ctx.fill();
      ctx.fillStyle = flag === "red" ? "#fff" : "#111"; ctx.textAlign = "left"; ctx.textBaseline = "middle"; ctx.fillText(txt, 1030 - w + 16, 130);
      ctx.textBaseline = "alphabetic";
    }
    ctx.fillStyle = LINE; ctx.fillRect(50, 158, 980, 7);
    ctx.fillStyle = RED; ctx.fillRect(50, 158, 980 * T / st.tEnd, 7);
    if (T > 0) drawCar(ctx, 50 + 980 * T / st.tEnd, 161.5, 0, 28, lead.c.color, BG, 1.5);

    // circuit
    if (st.pts.length) {
      ctx.lineJoin = ctx.lineCap = "round";
      for (const [w, c] of [[30, "#1d2029"], [18, "#353a47"]]) {
        ctx.strokeStyle = c; ctx.lineWidth = w; ctx.beginPath();
        st.pts.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
        ctx.closePath(); ctx.stroke();
      }
      // start/finish line, drawn across the track
      const [x0, y0] = st.pts[0], [x1, y1] = st.pts[3];
      const a = Math.atan2(y1 - y0, x1 - x0) + Math.PI / 2;
      for (let k = -2; k < 2; k++) {
        ctx.fillStyle = k % 2 ? "#fff" : "#111";
        ctx.save(); ctx.translate(x0, y0); ctx.rotate(a);
        ctx.fillRect(k * 5 - 0, -2, 5, 4); ctx.fillRect(k * 5, -2 - 4, 5, 4); ctx.restore();
      }
      ctx.save(); ctx.translate(x0, y0); ctx.rotate(a);
      ctx.strokeStyle = "#fff"; ctx.lineWidth = 4; ctx.beginPath(); ctx.moveTo(-17, 0); ctx.lineTo(17, 0); ctx.stroke();
      ctx.restore();

      // cars: back of the field first so leaders draw on top, the followed car last.
      // During a skipped stretch the cars are hidden: zipping dots are noise.
      const draw = ff ? [] : ord.slice().reverse().sort((a, b) => (a.c.id === focus) - (b.c.id === focus));
      const racing = !ff && T > 0 && T < st.tEnd;
      const feed = racing ? drawFeed(ctx, st, T, focus, false) : { passing: new Map(), rows: 0 };
      const fl = st.events.find(e => e.type === "fl"), flHolder = fl && T >= fl.t ? fl.a.id : null;
      const shown = [];
      for (const o of draw) {
        const c = o.c, big = c.id === focus;
        let alpha = focus && !big ? 0.75 : 1;
        if (o.state === "fin") alpha *= 0.5;
        if (o.state === "out") alpha *= Math.max(0, 1 - (T - c.cum[c.last]) / 90);
        if (alpha <= 0.01) continue;
        let [x, y] = at(st, o.p);
        const ang = heading(st, o.p);
        // on the grid and through the first metres, staggered left/right like the real grid
        const stagger = o.p < 0 ? 1 : Math.max(0, 1 - o.p / 0.03);
        if (stagger > 0) { x += Math.cos(ang + Math.PI / 2) * 9 * c.side * stagger; y += Math.sin(ang + Math.PI / 2) * 9 * c.side * stagger; }
        const len = big ? st.carLen * 1.45 : st.carLen;
        ctx.save(); ctx.globalAlpha = alpha;
        if (racing && o.state === "run") {          // a short fading trail in team colour
          const tail = 0.022, steps = 7;
          ctx.lineCap = "round"; ctx.strokeStyle = c.color;
          for (let i = 0; i < steps; i++) {
            const p0 = o.p - tail * (1 - i / steps), p1 = o.p - tail * (1 - (i + 1) / steps);
            if (p0 < 0) continue;
            const q0 = at(st, p0), q1 = at(st, p1);
            ctx.globalAlpha = alpha * 0.45 * (i + 1) / steps; ctx.lineWidth = (big ? 9 : 6) * (0.5 + 0.5 * (i + 1) / steps);
            ctx.beginPath(); ctx.moveTo(q0[0], q0[1]); ctx.lineTo(q1[0], q1[1]); ctx.stroke();
          }
          ctx.globalAlpha = alpha;
        }
        const pu = feed.passing.get(c.id);
        if (pu !== undefined) {                       // expanding ring: this car just made a pass
          for (const k of [0, 0.5]) {
            const u = (pu * 2.5 + k) % 1;
            ctx.globalAlpha = alpha * (1 - u) * 0.9; ctx.strokeStyle = "#fff"; ctx.lineWidth = 3;
            ctx.beginPath(); ctx.arc(x, y, len * 0.6 + u * 34, 0, 7); ctx.stroke();
          }
          ctx.globalAlpha = alpha;
        }
        if (o === lead && racing) {                   // the leader glows gold
          ctx.shadowColor = "#f2c94c"; ctx.shadowBlur = 18;
        }
        drawCar(ctx, x, y, ang, len, c.color, big ? "#fff" : o === lead && racing ? "#f2c94c" : BG, big ? 2.5 : 1.6);
        ctx.shadowBlur = 0;
        ctx.restore();
        shown.push({ o, x, y, len, alpha, big });
      }
      // name tags, all drawn after every car so no car ever covers a name
      const blocked = shown.map(v => ({ id: v.o.c.id, x: v.x - v.len * 0.42, y: v.y - v.len * 0.42, w: v.len * 0.84, h: v.len * 0.84 }));
      if (feed.rows) blocked.push({ id: "_feed", x: L.box.x, y: L.box.y, w: 470, h: 8 + feed.rows * 48 });
      if (s < LIGHTS_OUT + 1.1) blocked.push({ id: "_lights", x: L.box.x + L.box.w / 2 - 190, y: L.box.y + 20, w: 380, h: 150 });
      const rank = new Map(ord.map((o, i) => [o.c.id, i]));
      const items = shown.filter(v => v.o.state !== "out" || v.alpha > 0.3)
        .sort((a, b) => (b.big - a.big) || rank.get(a.o.c.id) - rank.get(b.o.c.id))
        .map(v => {
          const c = v.o.c, P1 = v.o === lead && racing;
          const txt = mode === "num" ? c.num : c.code, num = mode === "both" ? c.num : "";
          const fs = v.big ? 24 : 15;
          ctx.font = `700 ${fs}px Inter`;
          const tw = ctx.measureText(txt).width;
          ctx.font = `600 ${fs * 0.8}px Inter`;
          const nw = num ? ctx.measureText(num).width + 8 : 0;
          const w = tw + nw + (v.big ? 22 : 16), h = v.big ? 36 : 24;
          return { id: c.id, x: v.x, y: v.y, w, h, r: v.len * 0.45, must: v.big || P1, draw: g => {
            ctx.save(); ctx.globalAlpha = v.alpha;
            if (g.far) {                                // a thin line back to the car
              ctx.strokeStyle = c.color; ctx.lineWidth = 1.5;
              ctx.beginPath(); ctx.moveTo(v.x, v.y); ctx.lineTo(Math.max(g.x, Math.min(v.x, g.x + g.w)), Math.max(g.y, Math.min(v.y, g.y + g.h))); ctx.stroke();
            }
            const fill = v.big ? c.color : "rgba(12,13,17,.88)";
            ctx.fillStyle = fill; ctx.beginPath(); ctx.roundRect(g.x, g.y, g.w, g.h, 7); ctx.fill();
            ctx.lineWidth = P1 ? 2 : 1.5; ctx.strokeStyle = P1 ? "#f2c94c" : c.id === flHolder ? "#8e44ef" : v.big ? "#fff" : c.color;
            ctx.stroke();
            ctx.textBaseline = "middle"; ctx.textAlign = "left";
            let tx = g.x + (v.big ? 11 : 8);
            if (num) { ctx.font = `600 ${fs * 0.8}px Inter`; ctx.fillStyle = v.big ? ink(c.color) : c.color === "#F5F5F5" ? "#cfd2d8" : c.color; ctx.fillText(num, tx, g.y + g.h / 2 + 1); tx += nw; }
            ctx.font = `700 ${fs}px Inter`; ctx.fillStyle = v.big ? ink(c.color) : FG; ctx.fillText(txt, tx, g.y + g.h / 2 + 1);
            ctx.restore();
          } };
        });
      placeLabels(ctx, st, items, blocked);
      // the winner takes the flag
      const win = st.cars.find(c => c.done && c.finish === 1);
      if (!ff && win && T >= win.cum[win.last]) drawFlag(ctx, L.box.x + L.box.w - 90, L.box.y + 10, s);
      if (s < LIGHTS_OUT + 1.1) drawLights(ctx, st, s);
      if (!ff && T > 0 && T < st.tEnd) drawFeed(ctx, st, T, focus);   // drawn last, on top of the cars
    } else {
      ctx.fillStyle = DIM; ctx.font = "400 24px Inter"; ctx.textAlign = "center";
      ctx.fillText("No outline for this circuit yet", L.box.x + L.box.w / 2, L.box.y + L.box.h / 2);
    }

    // live order board
    const B = L.board, perCol = Math.ceil(ord.length / B.cols), dt = opt.dt ?? 1 / 30;
    if (opt.snap) st.flash = {};
    ord.forEach((o, i) => {
      const cur = st.rowPos[o.c.id], was = st.prevIdx[o.c.id];
      st.rowPos[o.c.id] = cur === undefined || opt.snap ? i : cur + (i - cur) * Math.min(1, dt * (ff ? 3.5 : 9));
      // flash a gained/lost place, but not on lap 1, where the whole field reshuffles at once
      if (!opt.snap && was !== undefined && was !== i && lead.p >= 1 && o.state !== "out") st.flash[o.c.id] = { s, up: i < was };
      st.prevIdx[o.c.id] = i;
    });
    const ch = opt.champ ? champ(st, ord, T) : null;
    const seasonX = B.cols === 2 ? 0.47 : 0.54;
    if (ch) {
      ctx.save(); ctx.fillStyle = DIM; ctx.font = "600 13px Inter"; ctx.textBaseline = "alphabetic";
      for (let k = 0; k < B.cols; k++) {
        const x = B.x + k * B.colW;
        ctx.textAlign = "right"; ctx.fillText(T <= 0 ? "GRID" : "RACE", x + 34, B.y - 8);
        ctx.textAlign = "left"; ctx.fillText("SEASON", x + B.colW * seasonX, B.y - 8);
        ctx.textAlign = "right"; ctx.fillText(opt.gap === "ahead" ? "TO CAR AHEAD" : "GAP", x + B.colW - 20, B.y - 8);
      }
      ctx.restore();
    }
    for (const o of ord) {
      const c = o.c, ri = st.rowPos[c.id], col = Math.min(B.cols - 1, Math.floor((Math.round(ri)) / perCol));
      const rr = ri - col * perCol, x = B.x + col * B.colW, y = B.y + rr * B.rowH, mid = y + B.rowH / 2;
      const w = B.colW - 20, big = c.id === focus;
      ctx.save();
      if (big) { ctx.fillStyle = c.color; ctx.globalAlpha = 0.25; ctx.beginPath(); ctx.roundRect(x - 6, y + 2, w + 12, B.rowH - 4, 8); ctx.fill(); ctx.globalAlpha = 1; }
      const fl = st.flash[c.id], fa = fl ? 1 - (s - fl.s) / 1.1 : 0;
      if (fa > 0) {                               // green flash for a place gained, red for a place lost
        ctx.globalAlpha = fa * 0.4; ctx.fillStyle = fl.up ? "#3ecf6e" : "#ff5a5a";
        ctx.beginPath(); ctx.roundRect(x - 6, y + 2, w + 12, B.rowH - 4, 8); ctx.fill(); ctx.globalAlpha = 1;
      }
      if (o.state === "out") ctx.globalAlpha = 0.45;
      ctx.textBaseline = "middle";
      const fs = Math.min(21, B.rowH * 0.48);
      ctx.fillStyle = DIM; ctx.font = `600 ${fs}px Inter`; ctx.textAlign = "right";
      // at the start: the official grid slot (it can skip a number when a car didn't start)
      ctx.fillText(T <= 0 ? (c.grid > 0 ? c.grid : "PL") : ord.indexOf(o) + 1, x + 30, mid);
      ctx.fillStyle = c.color; ctx.fillRect(x + 40, y + B.rowH * 0.2, 5, B.rowH * 0.6);
      drawCar(ctx, x + 70, mid, 0, Math.min(32, B.rowH * 0.8), c.color, BG, 1.2);
      ctx.fillStyle = FG; ctx.font = `${big ? 700 : 600} ${fs}px Inter`; ctx.textAlign = "left";
      ctx.fillText(c.code, x + 96, mid + 1);
      const cw = ctx.measureText(c.code).width;
      ctx.fillStyle = DIM; ctx.font = `500 ${fs * 0.72}px Inter`; ctx.fillText(c.num, x + 102 + cw, mid + 1);
      // gap to the leader
      let gap, gc = DIM;
      const pitting = o.state === "run" && c.pits.some(k => o.p >= k - 0.03 && o.p <= k + 0.12);
      if (o.state === "out") gap = "OUT";
      else if (pitting) { gap = "PIT"; gc = RED; }
      else if (o === lead) gap = T <= 0 ? "" : "Leader";
      else if (opt.gap === "ahead") {           // interval to the car directly ahead
        const ah = ord[ord.indexOf(o) - 1];
        if (o.state === "fin" && ah.state === "fin") {
          const laps = ah.c.last - c.last;
          gap = laps > 0 ? `+${laps} lap${laps > 1 ? "s" : ""}` : `+${Math.max(0, c.cum[c.last] - ah.c.cum[ah.c.last]).toFixed(1)}`;
        } else if (ah.state === "out") gap = "";
        else {
          const behind = Math.floor(ah.p - o.p + 1e-6);
          gap = T <= 0 ? "" : behind >= 1 ? `+${behind} lap${behind > 1 ? "s" : ""}` : `+${Math.max(0, T - timeAt(ah.c, o.p)).toFixed(1)}`;
        }
      }
      else {
        const behind = Math.floor(lead.p - o.p + 1e-6);
        if (o.state === "fin" && lead.state === "fin") {
          const laps = lead.c.last - c.last;
          gap = laps > 0 ? `+${laps} lap${laps > 1 ? "s" : ""}` : `+${(c.cum[c.last] - lead.c.cum[lead.c.last]).toFixed(1)}`;
        } else if (behind >= 1 && o.state === "run") gap = `+${behind} lap${behind > 1 ? "s" : ""}`;
        else gap = T <= 0 ? "" : `+${Math.max(0, T - timeAt(lead.c, o.p)).toFixed(1)}`;
      }
      ctx.fillStyle = gc; ctx.font = `600 ${fs * 0.9}px Inter`; ctx.textAlign = "right";
      ctx.fillText(gap, x + w, mid + 1);
      if (ch) {                                   // season ranking + change vs before the race
        const now = ch[c.id], was = c.sb[0], sx = x + B.colW * seasonX;
        ctx.fillStyle = "#f2c94c"; ctx.font = `700 ${fs * 0.9}px Inter`; ctx.textAlign = "left";
        ctx.fillText(`P${now}`, sx, mid + 1);
        const d = was - now, ax = sx + ctx.measureText(`P${now}`).width + 8;
        if (T > 0 && d !== 0) {
          arrow(ctx, ax, mid, d > 0, d > 0 ? "#3ecf6e" : "#ff5a5a");
          ctx.fillStyle = d > 0 ? "#3ecf6e" : "#ff5a5a"; ctx.font = `600 ${fs * 0.75}px Inter`;
          ctx.fillText(Math.abs(d), ax + 15, mid + 1);
        }
      }
      ctx.restore();
    }

    if (ff && st.pts.length) {
      const cx = L.box.x + L.box.w / 2, cy = L.box.y + L.box.h / 2;
      const l1 = "SKIPPING AHEAD", l2 = `LAP ${ff[0]}  →  ${ff[1] + 1}`;
      const np = st.events.filter(e => e.type === "pass" && e.lap >= ff[0] && e.lap <= ff[1]).length;
      const ps = st.cars.reduce((a, c) => a + c.pits.filter(k => k >= ff[0] && k <= ff[1]).length, 0);
      const flags = st.slow.slice(ff[0], ff[1] + 1);
      const l3 = `${np} overtake${np === 1 ? "" : "s"}  ·  ${ps} pit stop${ps === 1 ? "" : "s"}${flags.includes("red") ? "  ·  red flag" : flags.includes("sc") ? "  ·  safety car" : ""}`;
      ctx.save(); ctx.font = "700 52px Inter";
      const w = Math.max(ctx.measureText(l2).width, 420) + 90;
      ctx.fillStyle = "rgba(15,17,21,.92)"; ctx.strokeStyle = RED; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.roundRect(cx - w / 2, cy - 100, w, 210, 24); ctx.fill(); ctx.stroke();
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillStyle = RED; ctx.font = "700 22px Inter"; ctx.fillText(l1, cx, cy - 55);
      ctx.fillStyle = FG; ctx.font = "700 52px Inter"; ctx.fillText(l2, cx, cy + 2);
      ctx.fillStyle = DIM; ctx.font = "600 22px Inter"; ctx.fillText(l3, cx, cy + 60);
      ctx.restore();
    }
    ctx.fillStyle = DIM; ctx.font = "400 16px Inter"; ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
    const source = race.src === "openf1" ? "Provisional result  ·  Data: OpenF1" : "Data: Jolpica-F1 API";
    ctx.fillText(`${source}  ·  Circuit outlines: bacinger/f1-circuits`, 50, st.H - 25);

    if (outroA > 0) drawOutro(ctx, st, focus, s - INTRO - main, !!opt.champ);
    return { T, total };
  }

  function outroLines(st, focus, champOn) {
    const race = st.race, res = x => (x.done ? `P${x.finish}` : "DNF");
    if (focus) {
      const d = race.drivers.find(x => x.id === focus);
      const led = d.pos.slice(1).filter(p => p === 1).length;
      const form = st.allRaces.filter(r => r.round <= race.round).slice(-6).map(r => {
        const x = r.drivers.find(y => y.id === focus); return x ? res(x) : "—";
      }).join(" ");
      const lines = [d.name, `Started ${d.grid > 0 ? "P" + d.grid : d.grid === 0 ? "from the pit lane" : "P" + d.pos[0]}  →  ${res(d)}`,
        `Best P${Math.min(...d.pos)}  ·  Led ${led} laps  ·  ${d.pits.length} stops`, `Last 6 races: ${form}`];
      const made = st.events.filter(e => e.type === "pass" && e.a.id === focus).length;
      lines[2] = `Best P${Math.min(...d.pos)}  ·  ${made} overtake${made === 1 ? "" : "s"}  ·  ${d.pits.length} stops`;
      const ch = st.allChanges.find(x => x.c.id === focus);
      if (ch) lines.push(`Crossed the line P${ch.road}  ·  classified P${ch.finish}`);
      if (champOn) lines.push(`Championship  P${d.sb[0]}  →  P${d.sa[0]}  ·  ${d.sa[1]} pts`);
      return lines;
    }
    const cls = race.drivers.filter(d => d.done);
    const g = d => d.grid > 0 ? d.grid : d.grid === 0 ? race.drivers.length + 1 : d.pos[0];
    const best = cls.reduce((a, b) => (g(b) - b.finish > g(a) - a.finish ? b : a));
    const np = st.events.filter(e => e.type === "pass").length;
    const lines = [`WINNER  ${cls[0].code}`, `PODIUM  ${cls.slice(0, 3).map(d => d.code).join(" · ")}`,
      `BIGGEST CLIMB  ${best.code}  ${best.grid === 0 ? "PIT LANE" : "P" + g(best)} → P${best.finish}`, `${np} ON-TRACK OVERTAKES`];
    if (st.changes.length)
      lines.push("CHANGED AFTER THE FLAG  " + st.changes.slice(0, 2).map(x => `${x.c.code} P${x.road}→P${x.finish}`).join("  "));
    if (champOn) {
      const lead = race.drivers.find(d => d.sa[0] === 1);
      if (lead) lines.push(`CHAMPIONSHIP LEADER  ${lead.code}  ${lead.sa[1]} pts`);
    }
    return lines;
  }
  function drawOutro(ctx, st, focus, t, champOn) {     // t = seconds since the outro began
    const lines = outroLines(st, focus, champOn), lh = 68, h = lines.length * lh + 70;
    const a = Math.min(1, t / 0.4), ease = u => 1 - Math.pow(1 - Math.max(0, Math.min(1, u)), 3);
    ctx.save(); ctx.font = "700 38px Inter";
    const w = Math.max(...lines.map(l => ctx.measureText(l).width)) + 110, x = (W - w) / 2, y = st.outroY - h / 2;
    ctx.globalAlpha = a; ctx.fillStyle = "rgba(15,17,21,.95)"; ctx.strokeStyle = RED; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.roundRect(x, y + (1 - ease(t / 0.4)) * 30, w, h, 28); ctx.fill(); ctx.stroke();
    ctx.fillStyle = FG; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    lines.forEach((l, i) => {                     // lines arrive one after another
      const u = ease((t - 0.3 - i * 0.22) / 0.4);
      ctx.globalAlpha = u; ctx.fillStyle = i === 0 ? "#fff" : FG;
      ctx.fillText(l, W / 2 + (1 - u) * 60, y + 35 + lh / 2 + i * lh);
    });
    ctx.restore();
  }

  return { W, INTRO, OUTRO, prepare, frame, ink, plan,
           total: (st, opt) => INTRO + plan(st, opt).main + OUTRO };
})();
if (typeof module !== "undefined") module.exports = TR;
