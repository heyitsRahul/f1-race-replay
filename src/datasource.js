// datasource.js: where the race data comes from, and how it is packed.
//
// One file, used in two places, so there is only one version of the logic:
//   - in the web page: every visitor's browser calls the free APIs directly
//     (no server of ours in between, so nothing for anyone to pay for)
//   - in scripts/build.js: GitHub runs it after race weekends to refresh the
//     data that ships inside the page
//
// Two free sources:
//   Jolpica-F1  official results, lap times, pit stops and standings.
//               The record of truth, but it can take a while to appear.
//   OpenF1      the same race from F1's timing feed, free once the session is
//               over. Used only until Jolpica has the race; marked "openf1"
//               so the page can label it provisional. scripts/check.js compares
//               the two sources lap by lap.
const F1DATA = (() => {
  const JOLPICA = "https://api.jolpi.ca/ergast/f1";
  const OPENF1 = "https://api.openf1.org/v1";
  const NOT_STARTED = new Set(["Did not start", "Withdrew", "Did not qualify", "Did not prequalify",
    "Illness", "Injured", "Injury", "Driver unwell"]);
  const TEAM_COLORS = {   // names as Jolpica spells them
    "McLaren": "#FF8000", "Red Bull": "#3671C6", "Mercedes": "#27F4D2", "Ferrari": "#E8002D",
    "Aston Martin": "#229971", "Alpine F1 Team": "#FF87BC", "Williams": "#64C4FF", "RB F1 Team": "#6692FF",
    "AlphaTauri": "#5E8FAA", "Haas F1 Team": "#9A9EA3", "Audi": "#B0002A", "Sauber": "#52E252",
    "Alfa Romeo": "#C92D4B", "Cadillac F1 Team": "#F5F5F5", "Racing Point": "#F596C8", "Renault": "#FFF500",
    "Toro Rosso": "#469BFF", "Force India": "#F596C8",
  };
  const FALLBACK = ["#f4a261", "#2a9d8f", "#e76f51", "#8ab17d", "#e9c46a", "#b392f0", "#ff7aa2", "#5ec8e5", "#d4a373", "#a3e635"];

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const plain = s => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();
  const round2 = x => Math.round(x * 100) / 100;
  const secs = t => { const i = t.lastIndexOf(":"); return (i >= 0 ? +t.slice(0, i) * 60 : 0) + parseFloat(t.slice(i + 1)); };
  const finished = s => s === "Finished" || s === "Lapped" || s.startsWith("+");
  const codeOf = d => d.code || plain(d.familyName).slice(0, 3).toUpperCase();
  function teamColor(name) {
    if (TEAM_COLORS[name]) return TEAM_COLORS[name];
    let h = 0; for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return FALLBACK[h % FALLBACK.length];
  }

  // Standings after a race when the official table isn't published yet:
  // points before + points scored this weekend, re-ranked. Ties are split the
  // way the championship does it ("countback"): more wins first, then more
  // second places, and so on. `finishes` = {driverId: [classified finishing positions this season]}.
  function estimateAfter(before, gained, finishes = {}) {
    const pts = {}, rank = {}, nb = Object.keys(before).length;
    for (const [id, [pos, p]] of Object.entries(before)) { pts[id] = p; rank[id] = pos; }
    for (const [id, g] of Object.entries(gained)) { pts[id] = (pts[id] || 0) + g; rank[id] ??= nb + 1; }
    const count = (id, p) => (finishes[id] || []).filter(x => x === p).length;
    const countback = (a, b) => { for (let p = 1; p <= 30; p++) { const d = count(b, p) - count(a, p); if (d) return d; } return 0; };
    const out = {};
    Object.keys(pts).sort((a, b) => pts[b] - pts[a] || countback(a, b) || rank[a] - rank[b]).forEach((id, i) => out[id] = [i + 1, pts[id]]);
    return out;
  }
  // classified finishing positions so far, from the races we already hold
  function finishesOf(races, upToRound) {
    const f = {};
    for (const r of races) if (r.round < upToRound) for (const d of r.drivers) if (d.done) (f[d.id] ||= []).push(d.finish);
    return f;
  }

  // The shape the page draws from. `rows` are drivers in finishing order.
  function assemble(meta, rows, before, after, src) {
    const seen = new Set(), nb = Object.keys(before).length, na = Object.keys(after).length;
    const drivers = rows.map(r => {
      const d = { id: r.id, code: r.code, num: r.num, name: r.name, team: r.team, color: r.color,
        dash: seen.has(r.team), finish: r.finish, done: r.done, status: r.status,
        grid: r.grid, pos: r.pos, pits: r.pits, cum: r.cum, sb: before[r.id] || [nb + 1, 0], sa: after[r.id] || [na + 1, 0] };
      seen.add(r.team);
      return d;
    });
    return { round: meta.round, champBefore: Object.entries(before).map(([k, v]) => [k, ...v]),
      name: meta.name, circuit: meta.circuit, circuitId: meta.circuitId,
      short: meta.name.replace(" Grand Prix", ""), date: meta.date, laps: meta.laps, drivers, src };
  }

  // ---------- Jolpica: official data ----------
  function packJolpica(race, laps, stops, before, after, earlier = []) {
    const n = Math.max(...Object.keys(laps).map(Number));
    const res = race.Results.filter(r => !NOT_STARTED.has(r.status));
    const pos = {}, lt = {}, pits = {};
    res.forEach(r => pos[r.Driver.driverId] = {});
    // lap 0 = the grid, re-ranked 1..N among starters (grid 0 = pit-lane start, goes to the back)
    res.slice().sort((a, b) => (+a.grid || 99) - (+b.grid || 99)).forEach((r, i) => pos[r.Driver.driverId][0] = i + 1);
    for (const [lap, rows] of Object.entries(laps)) for (const row of rows) {
      if (pos[row.driverId]) pos[row.driverId][+lap] = +row.position;
      if (row.time) (lt[row.driverId] ||= {})[+lap] = secs(row.time);
    }
    for (const s of stops) (pits[s.driverId] ||= []).push(+s.lap);
    const rows = res.slice().sort((a, b) => +a.position - +b.position).map(r => {
      const id = r.Driver.driverId, team = r.Constructor.name, p = pos[id];
      const maxLap = Math.max(...Object.keys(p).map(Number)), arr = [];
      let last = p[0];
      for (let k = 0; k <= maxLap; k++) { if (p[k] !== undefined) last = p[k]; arr.push(last); }
      const cum = [0]; let run = 0;                      // race clock at the end of each lap
      for (let k = 1; k < arr.length; k++) {
        run += lt[id]?.[k] || (cum.length > 1 ? cum[cum.length - 1] - cum[cum.length - 2] : 100);
        cum.push(round2(run));
      }
      return { id, code: codeOf(r.Driver), num: r.number || "", name: `${r.Driver.givenName} ${r.Driver.familyName}`,
        team, color: teamColor(team), finish: +r.position, done: finished(r.status), status: r.status,
        grid: +r.grid, pos: arr, pits: pits[id] || [], cum };   // grid: official slot, 0 = pit lane
    });
    if (!Object.keys(after).length) {                    // official standings not out yet
      const gained = {}, fin = finishesOf(earlier, +race.round);
      race.Results.forEach(r => gained[r.Driver.driverId] = +r.points || 0);
      rows.forEach(r => { if (r.done) (fin[r.id] ||= []).push(r.finish); });
      after = estimateAfter(before, gained, fin);
    }
    return assemble({ round: +race.round, name: race.raceName, circuit: race.Circuit.circuitName,
      circuitId: race.Circuit.circuitId, date: race.date, laps: n }, rows, before, after, "jolpica");
  }

  // ---------- OpenF1: the same race from the timing feed ----------
  // OpenF1 gives each lap's official time, but no running race clock. It
  // also gives the moment every lap started, though those timestamps wobble
  // by a few tenths, by seconds on pit laps, and now and then by a minute.
  // So the lap times are the truth and the timestamps only anchor them:
  // add up the lap times, then slide each driver's whole race onto the
  // timestamps using the middle (median) fit. One bad timestamp can't move a median.
  // A lap with no time is a gap in that chain, filled from the timestamps.
  // If the lap after a gap then disagrees with its own timestamps by more
  // than ten seconds, the feed has miscounted that car's laps (it happens
  // during a red flag), and that lap is taken from the timestamps too.
  // Positions per lap then come from sorting the race clocks.
  function packOpenF1(sched, drivers, laps, result, position, known, before, extraPts, earlier = []) {
    const t = s => Date.parse(s) / 1000;
    const L = {}, res = {};
    for (const l of laps) (L[l.driver_number] ||= {})[l.lap_number] = l;
    for (const r of result) res[r.driver_number] = r;
    const starters = drivers.filter(d => res[d.driver_number] && !res[d.driver_number].dns && L[d.driver_number]?.[1]?.date_start);
    const t0 = Math.min(...starters.map(d => t(L[d.driver_number][1].date_start)));
    const raceLaps = Math.max(...result.map(r => r.number_of_laps || 0));   // the winner's lap count
    const first = {};                                   // first position message per car = the grid
    for (const p of position.slice().sort((a, b) => a.date < b.date ? -1 : 1)) first[p.driver_number] ??= p.position;
    const rows = starters.map(d => {
      const num = d.driver_number, r = res[num], mine = L[num];
      const run = [0], fits = [];                     // run[k] = time from the start to the end of lap k, before fitting
      let afterGap = false;
      for (let k = 1; k <= raceLaps && mine[k]; k++) {
        const a = mine[k].date_start, b = mine[k + 1]?.date_start, stamped = a && b ? t(b) - t(a) : null;
        let dur = mine[k].lap_duration;
        const gap = dur == null;
        if (gap || (afterGap && stamped != null && Math.abs(stamped - dur) > 10)) dur = stamped;
        if (dur == null) break;                         // lap never finished
        afterGap = gap;
        run[k] = run[k - 1] + dur;
        if (b) fits.push(t(b) - t0 - run[k]);
      }
      fits.sort((a, b) => a - b);
      const shift = fits.length ? fits[fits.length >> 1] : 0;      // median fit onto the timestamps
      const cum = [0, ...run.slice(1).map(x => round2(Math.max(0.01, x + shift)))];
      // a driver we haven't seen before borrows team name and colour from a known team-mate
      const k = known[d.name_acronym] || known["#" + num];
      const mate = k?.team ? null : starters.map(m => m.team_name === d.team_name && (known[m.name_acronym] || known["#" + m.driver_number])).find(x => x && x.team);
      const team = k?.team || (mate ? mate.team : d.team_name);
      return { num: String(num), code: d.name_acronym,
        id: k ? k.id : plain(d.last_name || d.name_acronym).replace(/\s+/g, "_"),
        name: k ? k.name : `${d.first_name || ""} ${d.last_name || d.name_acronym}`.trim(),
        team, color: k?.color || (mate ? mate.color : d.team_colour ? "#" + d.team_colour : teamColor(team)),
        // "done" = still running at the flag. A car many laps down has no position in
        // this feed but wasn't a retirement; the official result lists it as lapped.
        done: !r.dnf && !r.dns && !r.dsq, cls: r.position, dsq: r.dsq,
        // a lap flagged "pit out" means the stop was at the end of the lap before
        cum, grid: first[num] ?? 99,
        pits: Object.values(mine).filter(l => l.is_pit_out_lap && l.lap_number > 1 && l.lap_number - 1 < cum.length).map(l => l.lap_number - 1).sort((a, b) => a - b) };
    });
    const maxLap = Math.max(...rows.map(r => r.cum.length - 1));
    rows.slice().sort((a, b) => a.grid - b.grid).forEach((r, i) => r.pos = [i + 1]);
    for (let k = 1; k <= maxLap; k++)
      rows.filter(r => r.cum.length > k).sort((a, b) => a.cum[k] - b.cum[k]).forEach((r, i) => r.pos[k] = i + 1);
    // classified cars in official order, then the rest by distance covered
    rows.sort((a, b) => (a.cls ?? 999) - (b.cls ?? 999) || (b.cum.length - a.cum.length) || a.cum[a.cum.length - 1] - b.cum[b.cum.length - 1]);
    rows.forEach((r, i) => {
      r.finish = i + 1;
      r.status = r.done ? (r.cum.length - 1 === maxLap ? "Finished" : "Lapped") : r.dsq ? "Disqualified" : "Retired";
    });
    const gained = {}, fin = finishesOf(earlier, +sched.round);
    for (const r of rows) {
      gained[r.id] = (res[r.num].points || 0) + (extraPts[r.num] || 0);
      if (r.cls != null) (fin[r.id] ||= []).push(r.finish);
    }
    return assemble({ round: +sched.round, name: sched.raceName, circuit: sched.Circuit.circuitName,
      circuitId: sched.Circuit.circuitId, date: sched.date, laps: maxLap }, rows, before, estimateAfter(before, gained, fin), "openf1");
  }

  // code -> the driver as we already know them (keeps ids, names and colours stable).
  // `official` is Jolpica's driver list for the season; it supplies the id and name
  // for anyone we haven't seen race yet (round 1, or a driver's first race).
  function knownDrivers(races, official = []) {
    const k = {};
    for (const d of official) {
      const o = { id: d.driverId, name: `${d.givenName} ${d.familyName}` };
      if (d.code) k[d.code] = o;
      if (d.permanentNumber) k["#" + d.permanentNumber] ??= o;
    }
    for (const r of races.slice().sort((a, b) => a.round - b.round)) for (const d of r.drivers)
      k[d.code] = k["#" + d.num] = { id: d.id, name: d.name, team: d.team, color: d.color };
    return k;
  }

  // ---------- talking to the APIs ----------
  function make(fetchFn) {
    async function getJson(url) {
      for (let i = 0; i < 5; i++) {
        let r;
        try { r = await fetchFn(url); }
        catch { throw Object.assign(new Error("No connection to " + url), { offline: true }); }   // offline, or a sandboxed page
        if (r.status === 429) { await sleep(2500 * (i + 1)); continue; }   // "slow down": wait, try again
        if (r.status === 404) return null;                                // OpenF1's way of saying "nothing"
        if (!r.ok) throw new Error(`HTTP ${r.status} from ${url}`);
        return r.json();
      }
      throw new Error("Rate limited: " + url);
    }
    const qs = p => { const q = new URLSearchParams(p).toString(); return q ? "?" + q : ""; };
    async function jol(path, params = {}) {
      const j = await getJson(`${JOLPICA}/${path}${qs(params)}`);
      if (!j) throw new Error("Not found: " + path);
      return j.MRData;
    }
    async function jolAll(path, pick) {              // pagination: 100 rows per request
      const rows = [];
      for (let off = 0; ; off += 100) {
        const p = await jol(path, { limit: 100, offset: off });
        rows.push(...pick(p));
        if (off + 100 >= +p.total) return rows;
        await sleep(300);
      }
    }
    async function of1(path, params) {
      await sleep(400);                              // free tier: stay well under 3 requests a second
      return (await getJson(`${OPENF1}/${path}${qs(params)}`)) || [];
    }
    async function standings(season, rnd) {
      if (rnd < 1) return {};
      const lists = (await jol(`${season}/${rnd}/driverStandings.json`, { limit: 100 })).StandingsTable.StandingsLists;
      const out = {};
      for (const r of (lists[0]?.DriverStandings || [])) if (r.position) out[r.Driver.driverId] = [+r.position, +r.points];
      return out;
    }

    // Official race, or null if Jolpica doesn't have all of it yet.
    async function jolpicaRace(season, rnd, earlier = []) {
      const rs = (await jol(`${season}/${rnd}/results.json`, { limit: 100 })).RaceTable.Races;
      if (!rs.length) return null;
      const need = Math.max(...rs[0].Results.map(r => +r.laps));
      const laps = {};
      for (const lap of await jolAll(`${season}/${rnd}/laps.json`, p => p.RaceTable.Races[0]?.Laps || []))
        (laps[lap.number] ||= []).push(...lap.Timings);
      if (Math.max(0, ...Object.keys(laps).map(Number)) < need) return null;       // laps missing or partial
      const stops = await jolAll(`${season}/${rnd}/pitstops.json`, p => p.RaceTable.Races[0]?.PitStops || []);
      if (!stops.length && need >= 20) return null;   // a full race with no pit stop: that table isn't in yet
      return packJolpica(rs[0], laps, stops, await standings(season, rnd - 1), await standings(season, rnd), earlier);
    }

    // The race from OpenF1, or null if it isn't there (yet).
    async function openf1Race(season, sched, races) {
      const sessions = await of1("sessions", { year: season, session_name: "Race" });
      const day = Date.parse(sched.date);
      const ses = sessions.find(s => Math.abs(Date.parse(s.date_start.slice(0, 10)) - day) <= 864e5);
      if (!ses) return null;
      const result = await of1("session_result", { session_key: ses.session_key });
      if (!result.some(r => r.position === 1)) return null;                 // no result yet: race not over, or not processed
      const laps = await of1("laps", { session_key: ses.session_key });
      const winner = result.find(r => r.position === 1);
      if (laps.filter(l => l.driver_number === winner.driver_number).length < winner.number_of_laps) return null;
      const drivers = await of1("drivers", { session_key: ses.session_key });
      const position = await of1("position", { session_key: ses.session_key });
      const extra = {};                                                     // sprint points, same weekend
      const sprint = (await of1("sessions", { meeting_key: ses.meeting_key, session_name: "Sprint" }))[0];
      if (sprint) for (const r of await of1("session_result", { session_key: sprint.session_key })) extra[r.driver_number] = r.points || 0;
      const rnd = +sched.round;
      let before = await standings(season, rnd - 1).catch(() => ({}));
      const prev = races.find(r => r.round === rnd - 1);
      if (!Object.keys(before).length && prev) before = Object.fromEntries(prev.drivers.map(d => [d.id, d.sa]));
      const official = await jol(`${season}/drivers.json`, { limit: 100 }).then(m => m.DriverTable.Drivers).catch(() => []);
      return packOpenF1(sched, drivers, laps, result, position, knownDrivers(races, official), before, extra, races);
    }

    // Find races that should exist by now and that we don't have (or only have
    // provisionally), newest first, and fetch them. `onRace` gets each one as it lands.
    //   schedule   the season calendar, if the caller already has it (saves a request)
    //   max        most races to fetch in one go
    //   shouldTry  lets the caller skip a round it tried a moment ago
    // Returns { added, waiting, later }:
    //   waiting = races that are over but not in the free data yet
    //   later   = races left for next time because of `max`
    async function update(season, races, { schedule, max = Infinity, shouldTry = () => true, onStatus = () => {}, onRace = () => {} } = {}) {
      const sched = schedule && schedule.length ? schedule : await calendar(season);
      const have = new Map(races.map(r => [r.round, r])), added = [], waiting = [], later = [], todo = [];
      // "over" = two hours after the start: time for the race, plus the half hour OpenF1 keeps it behind its paid live service
      const over = sched.filter(r => Date.parse(`${r.date}T${r.time || "23:59:00Z"}`) + 2 * 3600e3 < Date.now());
      for (const r of over.reverse()) {
        const mine = have.get(+r.round);
        if (mine && mine.src !== "openf1") continue;            // already have the official race
        if (todo.length >= max) { if (!mine) later.push(r); }
        else if (shouldTry(+r.round)) todo.push(r);
        else if (!mine) waiting.push(r);
      }
      for (const s of todo) {
        const mine = have.get(+s.round);
        if (!mine) onStatus(`Looking for the ${s.raceName}…`);
        let race = null;                           // one source failing must not stop the other, or the next race
        try { race = await jolpicaRace(season, +s.round, races); } catch (e) { if (e.offline) throw e; }
        if (!race && !mine) try { race = await openf1Race(season, s, races); } catch (e) { if (e.offline) throw e; }
        if (race) { added.push(race); onRace(race); } else if (!mine) waiting.push(s);
      }
      onStatus("");
      return { added, waiting, later };
    }
    // the season calendar, trimmed to what we use
    const calendar = season => jol(`${season}.json`, { limit: 100 }).then(m => m.RaceTable.Races.map(r =>
      ({ round: r.round, raceName: r.raceName, date: r.date, time: r.time, Circuit: { circuitId: r.Circuit.circuitId, circuitName: r.Circuit.circuitName } })));

    return { update, jolpicaRace, openf1Race, standings, calendar,
             currentSeason: () => jol("current.json", { limit: 1 }).then(m => +m.RaceTable.season) };
  }

  return { make, packJolpica, packOpenF1, knownDrivers, estimateAfter, finishesOf, teamColor };
})();
if (typeof module !== "undefined") module.exports = F1DATA;
