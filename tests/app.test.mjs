// Browser tests for the trip panel and the iPhone-specific behaviour.
// Run: npm test (needs `npm install` once; Playwright's Chromium).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, launch, openApp } from './helpers.mjs';

let server, browser;
before(async () => { server = await startServer(); browser = await launch(); });
after(async () => { await browser.close(); server.close(); });

const FULL_TOP = 60;                  // the panel's top edge at 'full' (no safe area in the emulator)
const near = (a, b, tol = 3) => Math.abs(a - b) <= tol;

// a phone with Netanya -> Tel Aviv Savidor planned (there are trains in any 30-hour window)
async function withRoute(opts) {
  const app = await openApp(browser, server.url, opts);
  await app.choose('from', 'Netan', 'netanya');
  await app.choose('to', 'Savid', 'savidor');
  return app;
}

test('loads on a phone and a computer, in English and Hebrew, without errors', async () => {
  for (const opts of [{}, { lang: 'he' }, { phone: false }, { phone: false, lang: 'he' }]) {
    const app = await openApp(browser, server.url, opts);
    assert.equal(await app.page.locator('[data-locate]').count(), 1, 'location button');
    // the language button: the top right corner in both languages
    const lb = await app.page.locator('button', { hasText: /^(EN|עב)$/ }).boundingBox();
    const W = await app.page.evaluate(() => innerWidth);
    assert.ok(lb && lb.x + lb.width > W - 20, 'language button at the right ' + JSON.stringify(opts));
    assert.deepEqual(app.errors, [], JSON.stringify(opts));
    await app.close();
  }
});

test('panel positions: card, half, full; drags, flicks and handle taps', async () => {
  const app = await withRoute();
  const card = await app.panelTop();
  await app.drag(-240); const half = await app.panelTop();
  assert.ok(half < card - 100 && half > FULL_TOP + 100, `half ${half} between full and card ${card}`);
  await app.drag(-240);
  assert.ok(near(await app.panelTop(), FULL_TOP), 'slow drag up again reaches full');
  await app.drag(100, { from: 6 });
  assert.ok(near(await app.panelTop(), FULL_TOP), 'a short drag down springs back to full');
  await app.flick(80);
  assert.ok(near(await app.panelTop(), half), 'flick down: full -> half');
  await app.flick(80);
  assert.ok(near(await app.panelTop(), card), 'flick down: half -> card');
  await app.flick(60);
  assert.ok(near(await app.panelTop(), card), 'the card is the lowest: a flick down stays there');
  await app.drag(150);
  assert.ok(near(await app.panelTop(), card), 'and a drag down too');
  for (const [want, label] of [[half, 'card -> half'], [FULL_TOP, 'half -> full'], [card, 'full -> card']]) {
    await app.handle().click(); await app.wait(500);
    assert.ok(near(await app.panelTop(), want), 'tap handle: ' + label);
  }
  assert.deepEqual(app.errors, []);
  await app.close();
});

test('no route yet: opening the panel starts typing, no higher than half; closing the keyboard returns to the card', async () => {
  const app = await openApp(browser, server.url);
  const card = await app.panelTop();
  await app.drag(-500);
  assert.equal(await app.focused(), 'from', 'dragging up starts typing in From');
  const top = await app.panelTop();
  assert.ok(top > FULL_TOP + 100 && top < card, `no higher than half (top ${top})`);
  await app.blur(); await app.wait(500);
  assert.ok(near(await app.panelTop(), card), 'keyboard closed: back to the card');
  await app.choose('from', 'Netan', 'netanya');
  await app.handle().click(); await app.wait(500);
  assert.equal(await app.focused(), 'to', 'with From chosen, opening starts typing in To');
  await app.blur(); await app.wait(500);
  assert.deepEqual(app.errors, []);
  await app.close();
});

test('route view: no form, no swap; the X above the panel clears the trip back to the form', async () => {
  const app = await withRoute();
  const { page } = app;
  const card = await app.panelTop();
  assert.ok(card > 400, 'the trip card, folded');
  // the X rides just above the panel's top edge at every position, and while dragged
  const xGap = async () => { const xb = await page.locator('[data-clear-trip]').boundingBox(); return (await app.panelTop()) - (xb.y + xb.height); };
  const gap0 = await xGap();
  assert.ok(gap0 > 0 && gap0 < 20, `X just above the card (${gap0})`);
  await app.handle().click(); await app.wait(500);                                   // half
  assert.ok(near(await xGap(), gap0), 'X follows the panel up to half');
  await app.handle().click(); await app.wait(500);                                   // full
  assert.ok(near(await xGap(), gap0), 'X follows the panel up to full');
  assert.equal(await app.input('from').count(), 0, 'no form in the route view');
  assert.equal(await page.locator('[data-trip-card]').evaluate(el => getComputedStyle(el).opacity), '1');
  assert.equal(await page.locator('[data-swap]').count(), 0, 'no swap button on the trip card');
  // the X: back to the form, nothing planned
  await app.handle().click(); await app.wait(600);                                   // back to the card
  const x = page.locator('[data-clear-trip]');
  const xb = await x.boundingBox(), lb = await page.locator('[data-locate]').boundingBox();
  assert.ok(xb.x < 60 && lb.x > 300 && near(xb.y, lb.y), 'at the card: the X on the left, level with the location button');
  await x.click(); await app.wait(700);
  assert.equal(await page.locator('[data-trip-card]').count(), 0, 'no trip');
  assert.equal(await x.count(), 0, 'the X goes away with the trip');
  assert.equal(await app.input('from').count(), 1, 'the form is back');
  assert.equal(await app.input('to').inputValue(), '', 'no destination');
  assert.deepEqual(app.errors, []);
  await app.close();
});
test('keyboard (iPhone): the panel fits above it, the map does not move, all is restored after', async () => {
  const app = await openApp(browser, server.url, { keyboard: true });
  const { page } = app;
  const map0 = await app.mapTop(), scroll0 = await page.evaluate(() => scrollY);
  await app.input('from').tap();
  await page.evaluate(() => window.__kb(200, 330));        // visible part of the page: 200..530
  await app.wait(500);
  const r = await app.panel();
  assert.ok(r.y >= 200 && r.y + r.height <= 530 + 1, `panel ${Math.round(r.y)}-${Math.round(r.y + r.height)} inside the visible area`);
  await page.evaluate(() => window.scrollBy(0, 400));     // what Safari does to reveal the field
  await app.wait(200);
  assert.equal(await app.mapTop(), map0, 'the map stays put while typing');
  // the page is not pinned as a fixed layer (Safari wouldn't draw it behind its bars)
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).position), 'static', 'body not fixed');
  await page.keyboard.type('Netan');
  await page.locator('[data-suggestion="netanya"]').dispatchEvent('mousedown');
  await app.blur();
  await app.wait(150);
  await page.evaluate(() => window.__kb(0, innerHeight));  // keyboard gone
  await app.wait(700);
  assert.equal(await app.mapTop(), map0, 'the map is where it was');
  assert.equal(await page.evaluate(() => scrollY), scroll0, 'page scroll restored');
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('page-held')), false, 'page released');
  assert.deepEqual(app.errors, []);
  await app.close();
});

test('tapping a suggestion picks the station (the tap reaches the row, not the panel behind it)', async () => {
  const app = await openApp(browser, server.url, { keyboard: true });
  const { page } = app;
  await app.input('from').tap();
  await page.evaluate(() => window.__kb(200, 330)); await app.wait(500);
  await page.keyboard.type('Netan'); await app.wait(400);
  const r = await page.locator('[data-suggestion="netanya"]').boundingBox();
  await page.touchscreen.tap(r.x + r.width / 2, r.y + r.height - 10);   // a real tap, hit-tested by the browser
  await app.wait(400);
  assert.equal(await app.input('from').inputValue(), 'Netanya');
  assert.deepEqual(app.errors, []);
  await app.close();
});

test('closing the keyboard moves the panel down in one movement (no jumps back up)', async () => {
  const app = await openApp(browser, server.url, { keyboard: true });
  const { page } = app;
  await app.input('from').tap();
  await page.evaluate(() => window.__kb(200, 330)); await app.wait(500);
  await page.keyboard.type('Netan');
  await page.evaluate(() => { window.__tops = []; const t0 = performance.now(); const tick = () => { window.__tops.push(document.querySelector('[data-sheet]').getBoundingClientRect().top); if (performance.now() - t0 < 900) setTimeout(tick, 30); }; tick(); });
  await page.locator('[data-suggestion="netanya"]').dispatchEvent('mousedown');
  await app.blur(); await app.wait(150);
  await page.evaluate(() => window.__kb(0, innerHeight)); await app.wait(900);
  const tops = await page.evaluate(() => window.__tops);
  for (let i = 1; i < tops.length; i++) assert.ok(tops[i] >= tops[i - 1] - 0.5, `moved back up at sample ${i}: ${tops.map(Math.round).join(' ')}`);
  await app.close();
});

test('swipes on the panel never scroll the page (the map)', async () => {
  const app = await withRoute();
  await app.handle().click(); await app.handle().click(); await app.wait(500);   // full
  const before = await app.page.evaluate(() => scrollY);
  for (let k = 0; k < 3; k++) await app.drag(-250, { from: 300, steps: 10, pause: 16 });
  assert.equal(await app.page.evaluate(() => scrollY), before);
  await app.close();
});

test('station suggestions: fill the panel down to its edge, the rest scrolls', async () => {
  const app = await openApp(browser, server.url);
  await app.input('from').tap(); await app.page.keyboard.type('a'); await app.wait(600);
  const [h, sh, gap] = await app.page.locator('[data-suggestions]').evaluate(el => [el.clientHeight, el.scrollHeight,
    Math.round(document.querySelector('[data-sheet]').getBoundingClientRect().bottom - el.getBoundingClientRect().bottom)]);
  assert.ok(gap >= 8 && gap <= 24, `the list ends just above the panel's bottom edge (gap ${gap})`);
  assert.ok(sh > h + 100, `more matches than fit: it scrolls (${h} of ${sh})`);
  await app.close();
});

test('picking the second station closes the keyboard and the map shows the route', async () => {
  const app = await openApp(browser, server.url, { keyboard: true });
  const { page } = app;
  // a trip far from where the map opens (Tel Aviv), so the map has to move to show it
  for (const [which, text, id] of [['from', 'Nahar', 'nahariya'], ['to', 'Akk', 'akko']]) {
    await app.input(which).tap();
    await page.evaluate(() => window.__kb(200, 330));
    await page.keyboard.type(text);
    await page.locator(`[data-suggestion="${id}"]`).dispatchEvent('mousedown');
    await app.wait(400);
  }
  assert.equal(await app.focused(), null, 'no station field focused: the keyboard closes');
  await page.evaluate(() => window.__kb(0, innerHeight));     // the keyboard goes away
  await app.wait(1500);
  const panelTop = await app.panelTop();
  const inView = await page.evaluate((panelTop) => ['Nahariya', 'Akko'].map(n => {
    const t = [...document.querySelectorAll('svg text')].find(x => x.textContent === n);
    const r = t.getBoundingClientRect(); return r.top >= 0 && r.bottom <= panelTop;
  }), panelTop);
  assert.deepEqual(inView, [true, true], 'both stations on screen, above the panel');
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('page-held')), false, 'page free again');
  assert.deepEqual(app.errors, []);
  await app.close();
});

test('a short, wide window (no touch): the panel is a full-height column on the left, the map beside it', async () => {
  for (const lang of ['en', 'he']) {
    const app = await openApp(browser, server.url, { phone: false, viewport: { width: 750, height: 342 }, lang });
    const { page } = app;
    const W = await page.evaluate(() => innerWidth), H = await page.evaluate(() => innerHeight);
    const p = await app.panel();
    assert.ok(p.x < 20 && p.width < W / 2 && p.y < 20 && p.y + p.height > H - 20, `a full-height column on the left ${JSON.stringify(p)}`);
    assert.equal(await page.locator('[data-handle]').isVisible(), false, 'no handle: nothing to drag');
    assert.equal(await page.locator('[aria-label="Zoom in"], [aria-label="הגדלה"]').count(), 0, 'no zoom buttons (pinch)');
    const lb = await page.locator('[data-locate]').boundingBox();
    assert.ok(lb.x > W - 70 && lb.y > H - 80, 'the location button in the bottom right corner');
    await page.locator('[data-station-input="to"]').click(); await page.keyboard.type(lang === 'he' ? 'סביד' : 'Savid'); await page.locator('[data-suggestion="savidor"]').dispatchEvent('mousedown'); await app.blur(); await app.wait(500);
    await page.locator('[data-station-input="from"]').click(); await page.keyboard.type(lang === 'he' ? 'נהרי' : 'Nahar'); await page.locator('[data-suggestion="nahariya"]').dispatchEvent('mousedown'); await app.blur(); await app.wait(500);
    await app.wait(1200);
    const xb = await page.locator('[data-clear-trip]').boundingBox();
    assert.ok(xb.x > p.x + p.width && xb.x < p.x + p.width + 30 && xb.y < 30, 'the X at the top of the map, beside the panel');
    // the trip is fitted beside the panel, not under it
    const names = lang === 'he' ? ['נהריה', 'סבידור מרכז'] : ['Nahariya', 'Savidor Center'];
    const xs = await page.evaluate((names) => names.map(n => { const t = [...document.querySelectorAll('svg text')].find(x => x.textContent === n); return t ? Math.round(t.getBoundingClientRect().left) : null; }), names);
    assert.ok(xs.every(x => x !== null && x > p.x + p.width), `both ends of the trip right of the panel ${xs}`);
    assert.deepEqual(app.errors, []);
    await app.close();
  }
});

test('phone held sideways: a full-screen notice to turn it upright; the app is kept underneath', async () => {
  for (const lang of ['en', 'he']) {
    const app = await openApp(browser, server.url, { landscape: true, lang });
    const { page } = app;
    const n = page.locator('.rotate-notice');
    assert.ok(await n.isVisible(), 'the notice shows');
    const b = await n.boundingBox(), W = await page.evaluate(() => innerWidth), H = await page.evaluate(() => innerHeight);
    assert.ok(b.x <= 0 && b.y <= 0 && b.width >= W && b.height >= H, 'full screen');
    assert.equal(await page.locator('#root').evaluate(el => getComputedStyle(el).visibility), 'hidden', 'the app hidden underneath');
    const text = await n.textContent();
    assert.ok(text.includes(await page.evaluate(() => window.I18N.t('rotateTitle'))), 'headline in the app language');
    // turned upright: the app is back as it was
    await page.setViewportSize({ width: 390, height: 664 }); await app.wait(300);
    assert.equal(await n.isVisible(), false, 'gone in portrait');
    assert.equal(await page.locator('#root').evaluate(el => getComputedStyle(el).visibility), 'visible');
    assert.deepEqual(app.errors, []);
    await app.close();
  }
  // a computer's short window never gets it
  const app = await openApp(browser, server.url, { phone: false, viewport: { width: 750, height: 342 } });
  assert.equal(await app.page.locator('.rotate-notice').isVisible(), false, 'not on a computer');
  await app.close();
});

test('tapping a station name on the map picks the station, like its marker', async () => {
  for (const lang of ['en', 'he']) {
    const app = await openApp(browser, server.url, { lang });
    const { page } = app;
    // a label's far end, away from its marker: the end of the text furthest from the line
    const pt = await page.evaluate(() => {
      const panelTop = document.querySelector('[data-sheet]').getBoundingClientRect().top;
      const t = [...document.querySelectorAll('text[data-label-id]')].find(x => { const r = x.getBoundingClientRect(); return r.width > 80 && r.top > 80 && r.bottom < panelTop - 20; });
      const r = t.getBoundingClientRect(), mid = r.left + r.width / 2;
      // the marker is at the anchor side; tap the other end
      const a = t.getAttribute('text-anchor'), x = a === 'end' ? r.left + 6 : a === 'start' ? r.right - 6 : mid;
      return { id: t.getAttribute('data-label-id'), name: t.textContent, x, y: r.top + r.height / 2 };
    });
    await page.touchscreen.tap(pt.x, pt.y); await app.wait(500);
    const full = await page.evaluate((id) => window.I18N.station(id), pt.id);
    assert.equal(await app.input('from').inputValue(), full, `${lang}: tapping "${pt.name}" sets From`);
    assert.deepEqual(app.errors, []);
    await app.close();
  }
});

test('no trains: a thin message just above the panel, at any panel height', async () => {
  const app = await openApp(browser, server.url);
  const { page } = app;
  // no trains (whatever the timetable holds today): the planner finds none
  await page.evaluate(() => { window.__plan = window.SCHEDULE.alternatives; window.SCHEDULE.alternatives = () => ({ list: [], index: 0 }); });
  await app.choose('from', 'Nahar', 'nahariya');
  await app.choose('to', 'Sapir', 'sapir');
  const msg = page.locator('[data-no-trains]');
  assert.equal(await msg.count(), 1, 'the message shows');
  const gap = async () => { const m = await msg.locator('div').boundingBox(); return (await app.panelTop()) - (m.y + m.height); };
  const g0 = await gap();
  assert.ok(g0 > 0 && g0 < 30, `just above the panel (${g0})`);
  await app.drag(-300); await app.wait(400);                 // pull the panel up
  const g1 = await gap();
  assert.ok(near(g1, g0), `still just above it (${g1})`);
  await page.evaluate(() => { window.SCHEDULE.alternatives = window.__plan; });   // trains again
  await app.choose('to', 'Savid', 'savidor');                // a trip: the message goes
  assert.equal(await msg.count(), 0, 'gone with a trip');
  assert.deepEqual(app.errors, []);
  await app.close();
});

test('turning the phone sideways and back leaves the map as it was (no zoom, same place)', async () => {
  const app = await openApp(browser, server.url);
  const { page } = app;
  const portrait = page.viewportSize();
  await page.evaluate(() => window.scrollBy(0, 300)); await app.wait(300);
  const snap = () => page.evaluate(() => {
    const svg = document.querySelector('[data-screen-label="Mesila Map"] svg'), r = svg.getBoundingClientRect();
    const t = [...document.querySelectorAll('text[data-label-id]')].find(x => x.getBoundingClientRect().top > 100);
    const tr = t.getBoundingClientRect();
    return { w: Math.round(r.width), h: Math.round(r.height), y: Math.round(scrollY), label: t.textContent, lx: Math.round(tr.left), ly: Math.round(tr.top), fs: getComputedStyle(t).fontSize };
  });
  const before = await snap();
  await page.setViewportSize({ width: portrait.height, height: portrait.width }); await app.wait(600);   // sideways
  assert.ok(await page.locator('.rotate-notice').isVisible(), 'the notice while sideways');
  await page.setViewportSize(portrait); await app.wait(600);                                             // upright again
  const after = await snap();
  // the same map (size, zoom, labels); the page scroll may round by a pixel
  assert.deepEqual({ ...after, y: 0, ly: 0 }, { ...before, y: 0, ly: 0 }, 'the map as it was (same size and zoom)');
  assert.ok(Math.abs(after.y - before.y) <= 2 && Math.abs(after.ly - before.ly) <= 2, `the same place (${before.y} -> ${after.y})`);
  assert.deepEqual(app.errors, []);
  await app.close();
  // opened sideways, then turned upright: the same map as opened upright
  const fresh = await openApp(browser, server.url);
  const want = await fresh.page.evaluate(() => { const r = document.querySelector('[data-screen-label="Mesila Map"] svg').getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; });
  await fresh.close();
  const side = await openApp(browser, server.url, { landscape: true });
  await side.page.setViewportSize(portrait); await side.wait(800);
  const got = await side.page.evaluate(() => { const r = document.querySelector('[data-screen-label="Mesila Map"] svg').getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; });
  assert.deepEqual(got, want, 'opened sideways, then upright: the portrait map');
  await side.close();
});

test('ride mode: starts by itself when moving along the trip, follows it, ends on arrival', async () => {
  // a weekday morning in the timetable, standing at Netanya station
  const day = await (async () => { const a = await openApp(browser, server.url); const d = await a.page.evaluate(() => window.TIMETABLE.start); await a.close(); return d; })();
  const at = (hhmm) => new Date(new Date(`${day}T00:00:00Z`).getTime() + 3 * 864e5 + (Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)) - 120) * 60e3);   // Israel winter = UTC+2
  const netanya = { latitude: 32.32, longitude: 34.869, accuracy: 20 };
  const app = await openApp(browser, server.url, { geo: netanya, time: at('08:00') });
  const { page, ctx } = app;
  const N = await page.evaluate(() => { const i = window.TIMETABLE.stations.indexOf('netanya'); return window.TIMETABLE.coords[i]; });
  await ctx.setGeolocation({ latitude: N[0], longitude: N[1], accuracy: 20 });
  await app.choose('from', 'Netan', 'netanya');
  await app.choose('to', 'Savid', 'savidor');
  // the trip the app shows, and where its train is at a given minute
  const trip = await page.evaluate(() => {
    const lines = new Set(window.MESILA.LINES.map(l => l.id));
    const n = window.SCHEDULE.israelNow(), alt = window.SCHEDULE.alternatives('netanya', 'savidor', lines, n), j = alt.list[alt.index];
    return { stops: window.RIDE.stopsOf(j, null).map(s => ({ id: s.id, t: s.t, at: s.at })), base: Date.parse(j.day) / 864e5 * 1440, train: j.legs[0].train };
  });
  const where = (m) => {
    const s = trip.stops; let i = 0; while (i < s.length - 1 && s[i + 1].t <= m) i++;
    const a = s[i], b = s[Math.min(i + 1, s.length - 1)], f = b.t > a.t ? Math.min(1, Math.max(0, (m - a.t) / (b.t - a.t))) : 1;
    return { latitude: a.at[0] + (b.at[0] - a.at[0]) * f, longitude: a.at[1] + (b.at[1] - a.at[1]) * f, accuracy: 20 };
  };
  const goTo = async (m) => {   // the clock at minute m of the trip's day, the phone where the train is then
    const ms = (m - trip.base) * 60e3 - 120 * 60e3 + new Date(`${day}T00:00:00Z`).getTime() + 3 * 864e5;
    await page.clock.setFixedTime(new Date(ms)); await ctx.setGeolocation(where(m)); await app.wait(350);
  };
  const dep = trip.stops[0].t, arr = trip.stops[trip.stops.length - 1].t;
  // waiting at the station before the train leaves: still the ordinary trip card
  await goTo(dep - 3); await goTo(dep - 2);
  assert.equal(await page.locator('[data-ride]').count(), 0, 'not riding while waiting on the platform');
  // the train leaves: after two position updates on the route, the ride starts
  await goTo(dep + 1.5); await goTo(dep + 2.5); await goTo(dep + 3);
  assert.equal(await page.locator('[data-ride]').getAttribute('data-ride'), 'riding', 'riding');
  // several trains run on this route within minutes: it's the one that fits where you are
  assert.ok((await page.locator('[data-ride]').textContent()).includes(`train ${trip.train} `), `on train ${trip.train}`);
  const next = await page.locator('[data-ride-next]').textContent();
  assert.ok(next && next.length > 2, `the next stop is shown (${next})`);
  assert.equal(await page.locator('[data-trip-card] button[aria-label="Later"]').count(), 0, 'no earlier/later while riding');
  // the timeline (panel opened) marks the stops behind and the next one
  await app.handle().click(); await app.handle().click(); await app.wait(500);
  assert.ok(await page.locator('[data-ride-stop="next"]').count() + await page.locator('[data-ride-stop="passed"]').count() > 0, 'the timeline shows progress');
  await app.handle().click(); await app.wait(500);
  // nearly there: "your stop is next"
  await goTo(arr - 3);
  assert.ok((await page.locator('[data-ride]').textContent()).includes('Your stop is next'), 'your stop is next');
  // at the destination: arrived
  await goTo(arr); await goTo(arr + 0.5);
  assert.equal(await page.locator('[data-ride]').getAttribute('data-ride'), 'arrived', 'arrived');
  assert.deepEqual(app.errors, []);
  await app.close();
});

test('ride mode: a wrong guess can be ended, and standing still never starts a ride', async () => {
  const day = await (async () => { const a = await openApp(browser, server.url); const d = await a.page.evaluate(() => window.TIMETABLE.start); await a.close(); return d; })();
  const base = new Date(`${day}T00:00:00Z`).getTime() + 3 * 864e5;
  const app = await openApp(browser, server.url, { geo: { latitude: 32.32, longitude: 34.869, accuracy: 20 }, time: new Date(base + (8 * 60 - 120) * 60e3) });
  const { page, ctx } = app;
  await app.choose('from', 'Netan', 'netanya');
  await app.choose('to', 'Savid', 'savidor');
  const trip = await page.evaluate(() => {
    const lines = new Set(window.MESILA.LINES.map(l => l.id)), n = window.SCHEDULE.israelNow();
    const alt = window.SCHEDULE.alternatives('netanya', 'savidor', lines, n), j = alt.list[alt.index], s = window.RIDE.stopsOf(j, null);
    return { dep: s[0].t, base: Date.parse(j.day) / 864e5 * 1440, a: s[0].at, b: s[1].at };
  });
  const clockAt = (m) => page.clock.setFixedTime(new Date(base + (m - trip.base - 120) * 60e3));
  // standing on the platform well after departure time: no ride
  for (const m of [trip.dep + 1, trip.dep + 2, trip.dep + 3]) { await clockAt(m); await ctx.setGeolocation({ latitude: trip.a[0], longitude: trip.a[1], accuracy: 20 }); await app.wait(300); }
  assert.equal(await page.locator('[data-ride]').count(), 0, 'standing still: no ride');
  // moving along: a ride; "End ride" goes back to the trip card and it doesn't come back
  for (const [m, f] of [[trip.dep + 4, 0.5], [trip.dep + 5, 0.8]]) {
    await clockAt(m); await ctx.setGeolocation({ latitude: trip.a[0] + (trip.b[0] - trip.a[0]) * f, longitude: trip.a[1] + (trip.b[1] - trip.a[1]) * f, accuracy: 20 }); await app.wait(300);
  }
  assert.equal(await page.locator('[data-ride]').count(), 1, 'riding');
  await page.locator('[data-ride-end]').click(); await app.wait(300);
  assert.equal(await page.locator('[data-ride]').count(), 0, 'ended: the trip card again');
  await clockAt(trip.dep + 6); await ctx.setGeolocation({ latitude: trip.b[0], longitude: trip.b[1], accuracy: 20 }); await app.wait(300);
  assert.equal(await page.locator('[data-ride]').count(), 0, 'stays ended for this trip');
  assert.deepEqual(app.errors, []);
  await app.close();
});

test('ride mode: "Start ride" by hand, followed by the timetable when there is no position', async () => {
  const a0 = await openApp(browser, server.url); const day = await a0.page.evaluate(() => window.TIMETABLE.start); await a0.close();
  const base = new Date(`${day}T00:00:00Z`).getTime() + 3 * 864e5;
  const israel = (min) => new Date(base + (min - 120) * 60e3);      // Israel wall-clock minute of that day (winter: UTC+2)
  // well before the train: no button
  let app = await openApp(browser, server.url, { time: israel(8 * 60) });
  await app.choose('from', 'Netan', 'netanya'); await app.choose('to', 'Savid', 'savidor');
  const dep = await app.page.evaluate(() => { const lines = new Set(window.MESILA.LINES.map(l => l.id)), n = window.SCHEDULE.israelNow();
    const alt = window.SCHEDULE.alternatives('netanya', 'savidor', lines, n), j = alt.list[alt.index]; return { min: j.depart, arr: j.arrive }; });
  if (dep.min - 8 * 60 > 10) assert.equal(await app.page.locator('[data-ride-start]').count(), 0, 'no button long before departure');
  await app.close();
  // 5 minutes before departure, location off: the button; a tap starts the ride card, by timetable
  app = await openApp(browser, server.url, { time: israel(dep.min - 5) });
  const { page } = app;
  await app.choose('from', 'Netan', 'netanya'); await app.choose('to', 'Savid', 'savidor');
  assert.equal(await page.locator('[data-ride-start]').count(), 1, 'the Start ride button');
  await page.locator('[data-ride-start]').click(); await app.wait(300);
  assert.equal(await page.locator('[data-ride]').getAttribute('data-ride'), 'riding', 'riding at once');
  assert.equal(await page.locator('[data-ride-bytime]').count(), 1, 'followed by the timetable');
  // after the arrival time: arrived (the ride's clock ticks every 15 s)
  await page.clock.setFixedTime(israel(dep.arr + 1));
  await page.waitForSelector('[data-ride="arrived"]', { timeout: 20000 });
  assert.deepEqual(app.errors, []);
  await app.close();
});
