// Ride mode: notices on its own that you are on the trip on screen, and follows you along it.
//
// Everything happens on the phone, from what the app already has: the selected trip (its
// stations and times, data/schedule.js), the stations' real coordinates (data/timetable.js),
// live delays when there are any (data/live.js), and the phone's position. Nothing is sent
// anywhere.
//
// A ride starts by itself when, around the trip's departure, the position is on the trip's
// route and moving like a train (two position updates in a row must agree, so one noisy
// reading doesn't start it). It ends by itself on arriving at the destination, after leaving
// the route, or well after the arrival time; or when the rider ends it.
//
//   RIDE.step(state, journey, rt, fix, nowAbs) -> state     (call on each position update,
//                                                           and now and then for the clock)
//   RIDE.view(state, journey, rt, nowAbs) -> what to show   (null unless riding / arrived)
//
// fix: { lat, lon, acc (m), speed (m/s or null), t (ms) }; nowAbs: Israel wall-clock minutes
// since 1970 (SCHEDULE.israelNow(): day * 1440 + min); rt: live data per leg, or null.

window.RIDE = (() => {
  const R = 6371000, RAD = Math.PI / 180;
  // Thresholds (metres, m/s, minutes)
  const NEAR_ROUTE = 1000;      // on the route: within this of the line between its stations...
  const BEND = 0.08;            // ...or this share of the segment's length (tracks curve)
  const OFF_ROUTE = 3000;       // clearly off it
  const MOVING = 6;             // ~22 km/h: faster than walking, slower than any train between stations
  const LEFT_START = 700;       // or this far along the route already
  const AT_END = 400;           // this close to the destination: arrived
  const AT_STOP = 200;          // this close to a station, slowly: standing at it
  const BEFORE = 5, AFTER = 20; // minutes before departure / after arrival when a ride can be on
  // (a position also has to fit the train's timetable: see step)
  const SHOW_ARRIVED = 3;       // minutes the "arrived" card stays
  const LATE_MAX = 15;          // minutes late a train can be and still be taken for yours

  const keyOf = (j) => j ? j.day + ':' + j.legs.map(l => l.train + '@' + l.depart).join(',') : '';

  function coordsOf(id) {
    const T = window.TIMETABLE; if (!T || !T.coords) return null;
    const i = T.stations.indexOf(id);
    return i >= 0 ? T.coords[i] : null;
  }
  // flat metres around a latitude: plenty accurate over a few hundred km
  const xy = (p, lat0) => [p[1] * RAD * R * Math.cos(lat0 * RAD), p[0] * RAD * R];
  const dist = (a, b) => { const A = xy(a, a[0]), B = xy(b, a[0]); return Math.hypot(A[0] - B[0], A[1] - B[1]); };

  // The trip's stops in order, with their times (moved by live delays) and coordinates. A
  // change of trains puts the same station twice: arriving on one leg, leaving on the next.
  function stopsOf(j, rt) {
    const base = Date.parse(j.day) / 864e5 * 1440, out = [];
    j.legs.forEach((leg, li) => {
      const L = rt && rt[li], last = leg.stationIds.length - 1;
      leg.stationIds.forEach((id, k) => {
        const d = !L ? 0 : k === 0 ? (L.dep || 0) : k === last ? (L.arr != null ? L.arr : (L.dep || 0)) : (L.dep != null ? L.dep : (L.arr || 0));
        out.push({ id, leg: li, k, t: base + leg.times[k] + d, at: coordsOf(id), legEnd: k === last, final: li === j.legs.length - 1 && k === last });
      });
    });
    return out;
  }

  // Where a position is along the trip: the nearest point on the lines between its stops.
  function project(stops, p) {
    let best = null, along = 0;
    for (let i = 0; i < stops.length - 1; i++) {
      const a = stops[i].at, b = stops[i + 1].at;
      if (!a || !b) continue;
      const A = xy(a, p[0]), B = xy(b, p[0]), P = xy(p, p[0]);
      const dx = B[0] - A[0], dy = B[1] - A[1], len = Math.hypot(dx, dy);
      const f = len ? Math.max(0, Math.min(1, ((P[0] - A[0]) * dx + (P[1] - A[1]) * dy) / (len * len))) : 0;
      const d = Math.hypot(A[0] + f * dx - P[0], A[1] + f * dy - P[1]);
      if (!best || d < best.d) best = { d, seg: i, f, len, along: along + f * len };
      along += len;
    }
    return best && { ...best, total: along };
  }

  const fresh = (key) => ({ key, status: 'idle', hits: 0, off: 0, pos: null, speed: null, last: null, since: null, told: {} });

  function step(state, j, rt, fix, nowAbs) {
    const key = keyOf(j);
    let s = !state || state.key !== key ? fresh(key) : { ...state };
    if (!j || s.status === 'done' || s.status === 'dismissed') return s;
    const stops = stopsOf(j, rt), first = stops[0], end = stops[stops.length - 1];
    const inWindow = nowAbs >= first.t - BEFORE && nowAbs <= end.t + AFTER;

    if (s.status === 'arrived') { if (nowAbs - s.since >= SHOW_ARRIVED) s.status = 'done'; return s; }
    if (s.status === 'riding' && nowAbs > end.t + AFTER) { s.status = 'done'; return s; }
    if (!fix) return s;
    if (s.last && fix.t === s.last.t) return s;           // the same reading again: it counts once

    const p = [fix.lat, fix.lon], pos = project(stops, p);
    if (!pos) return s;
    // speed: the phone's own when it has one, else from the last two positions
    let speed = fix.speed != null && fix.speed >= 0 ? fix.speed : null;
    if (speed == null && s.last && fix.t > s.last.t + 2000) speed = dist(s.last.p, p) / ((fix.t - s.last.t) / 1000);
    s.last = { p, t: fix.t }; s.pos = pos; s.speed = speed;
    const tol = Math.max(NEAR_ROUTE, (fix.acc || 0) * 1.5, pos.len * BEND);

    if (s.status === 'idle') {
      // this train could be here now: its timetable puts it at this point between 3 minutes
      // from now and 15 minutes ago (it may run late, hardly early). Tells apart trains a few
      // minutes apart on the same route; `late` lets the caller pick the best fit among them.
      const A = stops[pos.seg], B = stops[pos.seg + 1], tHere = A.t + pos.f * (B.t - A.t);
      s.late = nowAbs - tHere;
      const onTime = s.late >= -3 && s.late <= LATE_MAX;
      const looks = inWindow && onTime && nowAbs >= first.t - 2 && pos.d <= tol && ((speed || 0) >= MOVING || pos.along >= LEFT_START);
      s.hits = looks ? s.hits + 1 : 0;
      if (s.hits >= 2) { s.status = 'riding'; s.since = nowAbs; s.off = 0; }
      return s;
    }
    // riding
    if (pos.d > Math.max(OFF_ROUTE, tol * 2)) { if (++s.off >= 3) s.status = 'done'; return s; }
    s.off = 0;
    if (pos.total - pos.along <= AT_END && ((speed || 0) < 3 || nowAbs >= end.t - 1)) { s.status = 'arrived'; s.since = nowAbs; }
    return s;
  }

  // What the ride card shows
  function view(state, j, rt, nowAbs) {
    if (!state || !j || state.key !== keyOf(j) || !state.pos || (state.status !== 'riding' && state.status !== 'arrived')) return null;
    const stops = stopsOf(j, rt), pos = state.pos, end = stops[stops.length - 1], last = stops.length - 1;
    // standing at a station: slow, and close to one end of the current stretch
    const p = state.last && state.last.p;
    let here = -1;
    if (p && (state.speed || 0) < 2) {
      const a = stops[pos.seg], b = stops[pos.seg + 1];
      if (b && b.at && dist(p, b.at) < AT_STOP) here = pos.seg + 1;
      else if (a && a.at && dist(p, a.at) < AT_STOP) here = pos.seg;
    }
    // changing trains: at a station where one leg ends and the next begins
    const cur = here >= 0 ? here : pos.seg;
    const changing = stops[cur].legEnd && !stops[cur].final && (here >= 0 || pos.len < 1);
    // the next stop (when changing: the next train, leaving from this same station)
    const ni = Math.min(last, changing ? cur + 1 : here >= 0 ? here + 1 : pos.seg + 1);
    const next = stops[ni], leg = j.legs[next.leg];
    return {
      status: state.status,
      train: leg.train, line: leg.line, terminus: leg.terminus, leg: next.leg,
      next: next.id, nextIn: Math.max(0, Math.round(next.t - nowAbs)), nextAt: next.t, nextIndex: ni,
      at: here >= 0 ? stops[here].id : null,
      changing,                                            // at the change station, waiting for the next train
      getOff: !changing && next.legEnd,                    // get off at the next stop...
      change: !changing && next.legEnd && !next.final,     // ...to change trains there
      changeTo: changing ? leg : (next.legEnd && !next.final ? j.legs[next.leg + 1] : null),
      progress: pos.total ? Math.max(0, Math.min(1, pos.along / pos.total)) : 0,
      dest: end.id, arriveAt: end.t, arriveIn: Math.max(0, Math.round(end.t - nowAbs)),
      stops: stops.map(s => ({ id: s.id, leg: s.leg, k: s.k })),
    };
  }

  return { step, view, keyOf, stopsOf, project, coordsOf };
})();
