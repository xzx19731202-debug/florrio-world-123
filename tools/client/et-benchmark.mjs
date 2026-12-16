// Run with Node 24, a Release world_host_dev and WORLD_BROWSER set to Chrome.
// The running local game and its account database are never opened here.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launchBrowser } from './browser.mjs';
import { startWorldHost } from './serve.mjs';
import { adaptClient } from './adapt.mjs';
import { runtimeLayout } from './runtime-layout.mjs';

const viewport = { width: 2559, height: 1306 };
const period = 1000 / 165;
const locale = process.argv.includes('--zh') ? 'zh-CN' : 'en-US';
const cactus = process.argv.includes('--cactus');
const laps = process.argv.includes('--long') ? 4 : 1;
const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const isolated = 'build/world/et/world_host_dev.exe';
const dir = await mkdtemp(path.join(tmpdir(), 'world-et-'));
const database = path.join(dir, 'bench.sqlite');
const nativeBinary = path.resolve(
  process.env.WORLD_DEV_BINARY ||
    (existsSync(isolated) ? isolated : 'build/world/native/world_host_dev'),
);
const output = path.resolve('reports/local/et-density');
const errors = [];
let browser, host;
function seed(db, a) {
  for (const [type, count] of [
    [11, 3],
    [17, 3],
    [45, 22],
    [13, 4],
  ])
    db.prepare('INSERT OR REPLACE INTO inventory(account,type,rarity,count) VALUES(?,?,8,?)').run(
      a.token,
      type,
      count,
    );
  for (let i = 0; i < 13; i++)
    db.prepare('INSERT OR REPLACE INTO equipment(account,slot,type,rarity) VALUES(?,?,?,8)').run(
      a.token,
      i,
      cactus && i < 2 ? 11 : i < 10 ? 45 : i === 12 ? 17 : 13,
    );
  for (const id of [
    7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36,
    37, 38, 61, 62, 65, 66, 69, 72, 86, 87, 88, 93,
  ])
    db.prepare('INSERT OR IGNORE INTO talents(account,id) VALUES(?,?)').run(a.token, id);
  for (const map of ['garden', 'desert', 'ocean', 'jungle'])
    db.prepare('INSERT OR IGNORE INTO visited_maps(account,map_id) VALUES(?,?)').run(a.token, map);
  db.prepare(
    "INSERT OR REPLACE INTO world_progress(account,map_id,checkpoint_map,checkpoint_id,tier,last_touched,death_count,eligible,selected_map) VALUES(?,'desert','desert','desert/7/439',6,1,0,1,'desert')",
  ).run(a.token);
  db.prepare(
    'UPDATE profiles SET version=version+1,experience=43191537545393,equipment_slots=10,starter_granted=1 WHERE account=?',
  ).run(a.token);
}

function observe(l) {
  window.drawMs = 0;
  window.etFrames = [];
  window.addEventListener('load', () => {
    const before = Module.preMainLoop,
      after = Module.postMainLoop;
    let start, previous, refresh, lastRefresh;
    Module.preMainLoop = function (...args) {
      start = performance.now();
      refresh = document.timeline.currentTime;
      window.drawMs = 0;
      window.worldSubmissions = 0;
      return before?.apply(this, args);
    };
    Module.postMainLoop = function (...args) {
      const result = after?.apply(this, args);
      const o = Module.HEAPU32[(l.globals.world + l.world.rendererOwner) >> 2];
      const read = (offset) => (o ? Module.HEAPF32[(o + l.renderer.ownerOffset + offset) >> 2] : 0);
      const cam = {
        cx: read(l.renderer.cameraX),
        cy: read(l.renderer.cameraY),
        zoom: read(l.renderer.cameraZoom),
      };
      window.etCamera = cam;
      if (previous && window.etPhase)
        window.etFrames.push({
          phase: window.etPhase,
          dt: start - previous,
          refreshDt: refresh - lastRefresh,
          submissions: window.worldSubmissions,
          main: performance.now() - start,
          draw: window.drawMs,
          ...cam,
        });
      previous = start;
      lastRefresh = refresh;
      return result;
    };
  });
}
function summary(frames) {
  const ms = frames.reduce((n, f) => n + f.dt, 0);
  const refreshMs = frames.reduce((n, f) => n + f.refreshDt, 0);
  const submitted = frames.filter((f) => f.submissions > 0).length;
  const missed = frames.reduce((n, f) => n + Math.max(0, Math.round(f.refreshDt / period) - 1), 0);
  function times(field) {
    const xs = frames.map((f) => f[field]).sort((a, b) => a - b);
    const at = (q) => +xs[Math.ceil(xs.length * q) - 1].toFixed(2);
    return { p50: at(0.5), p95: at(0.95), p99: at(0.99), max: at(1) };
  }
  return {
    frames: frames.length,
    ms: +ms.toFixed(1),
    fps: (1000 * submitted) / ms,
    submitted,
    refreshMs,
    missed,
    // Check each display tick and the total time. A real 165 Hz display
    // may run at e.g. 164.994 Hz. Allow less than half a tick of drift
    // over the entire run, never a lost tick or a render-less iteration.
    sustained165:
      frames.every((f) => f.submissions === 1 && Math.round(f.refreshDt / period) === 1) &&
      Math.abs(refreshMs / period - frames.length) < 0.5,
    interval: times('dt'),
    main: times('main'),
    draw: times('draw'),
    overTwoIntervals: frames.filter((f) => f.dt > 2 * period).length,
  };
}
try {
  host = await startWorldHost({ database, nativeBinary });
  browser = await launchBrowser(
    process.env.WORLD_BROWSER || (existsSync(chrome) ? chrome : undefined),
  );
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, locale });
  page.on('pageerror', (e) => errors.push(e.message));
  const a = await (
    await fetch(host.url + 'world/accounts/register', {
      method: 'POST',
      body: JSON.stringify({ username: 'Bench200', password: 'benchpass' }),
      headers: { 'Content-Type': 'application/json' },
    })
  ).json();
  assert(a.token);
  const db = new DatabaseSync(database);
  try {
    seed(db, a);
  } finally {
    db.close();
  }
  // Time the real Emscripten main loop, including missed display intervals.
  // The renderer sees every byte. No synthetic replay or frame limiter.
  const hook = '4625431:(a,b)=>{Hd(a,b)}';
  const original = adaptClient().source;
  assert(original.includes(hook));
  const source = original.replace(
    hook,
    // A world pass opens with clear(0), save(0), save(0). Count it
    // only after completing Hd. Smaller UI uploads do not count.
    `4625431:(a,b)=>{
      const t=performance.now();
      Hd(a,b);
      window.drawMs+=performance.now()-t;
      if(b>=15&&P[a]===17&&P[a+5]===3&&P[a+10]===3&&
        !(P[a+1]|P[a+2]|P[a+3]|P[a+4]|P[a+6]|P[a+7]|P[a+8]|P[a+9]|P[a+11]|P[a+12]|P[a+13]|P[a+14]))
        window.worldSubmissions++
    }`,
  );
  await page.route('**/client.js', (r) =>
    r.fulfill({ body: source, contentType: 'text/javascript' }),
  );
  await page.addInitScript(observe, runtimeLayout);
  await page.goto(new URL(a.url, host.url).href);
  await page.waitForTimeout(1250);
  await page.mouse.click(800, 397);
  await page.waitForTimeout(1050);
  for (let i = 0; i < 4; i++) {
    await page.mouse.move(893, 440);
    await page.waitForTimeout(130);
    await page.mouse.click(893, 440, { delay: 80 });
    await page.waitForTimeout(480);
    if (await page.evaluate(() => window.etCamera?.zoom > 0)) break;
  }
  await page.mouse.move(800, 450);
  await page.waitForTimeout(1700);
  await page.setViewportSize(viewport);
  await page.mouse.move(1279, 653);
  await page.keyboard.press('m');
  await page.keyboard.press(';');
  const post = async (name) => {
    const resp = await fetch(host.url + 'world/test/fixture?name=' + name, { method: 'POST' });
    assert(resp.ok && (await resp.json()).queued, 'Rebuild world_host_dev for ' + name);
    await page.waitForTimeout(440);
  };
  await post('checkpoint&object=441');
  await post('et-density');
  const phase = (name) =>
    page.evaluate((n) => {
      window.etPhase = n;
    }, name);
  await phase('zoom');
  await page.keyboard.press('3');
  for (let i = 0; i < 50; i++) {
    if (await page.evaluate(() => Math.abs(window.etCamera?.zoom - 0.1) < 0.0001)) break;
    await page.waitForTimeout(100);
  }
  await page.waitForTimeout(450);
  const presentation = await page.evaluate(() =>
    document.getElementById('canvas').getContext('2d').getContextAttributes(),
  );
  assert.equal(presentation.desynchronized, false, 'The world may be presented before its HUD');
  const counts = [];
  async function sample() {
    const s = await (await fetch(host.url + 'world/test/state')).json();
    const w = s.worlds.find(
      (e) => e.mapId === 'desert' && e.entities.some((e) => e.kind === 'player'),
    );
    const player = w?.entities.find((e) => e.kind === 'player');
    assert(
      player?.health > 0,
      'Character died or left the desert after ' +
        counts.length +
        ' samples. Last camera ' +
        JSON.stringify(counts.at(-1)),
    );
    const cam = await page.evaluate(() => window.etCamera);
    const halfWidth = 960 / cam.zoom;
    const halfHeight = (halfWidth * viewport.height) / viewport.width;
    const tiers = [0, 0, 0];
    for (const e of w.entities) {
      if (
        e.kind === 'mob' &&
        e.rarity >= 6 &&
        Math.abs(e.x - cam.cx) < halfWidth &&
        Math.abs(e.y - cam.cy) < halfHeight
      )
        tiers[e.rarity - 6]++;
    }
    counts.push({
      tick: w.tick,
      x: Math.round(cam.cx),
      y: Math.round(cam.cy),
      ultra: tiers[0],
      super: tiers[1],
      eternal: tiers[2],
      total: tiers.reduce((a, b) => a + b, 0),
    });
  }
  await sample();
  const stats = () => page.evaluate(() => ({ ...window.__worldRender }));
  const initial = await stats();
  await phase('still');
  await page.waitForTimeout(2000);
  await sample();
  await phase('move');
  for (let lap = 0; lap < laps; lap++) {
    for (const [x, y] of [
      [1, 0],
      [0, -1],
      [-1, 0],
      [0, 1],
    ]) {
      await page.mouse.move(1279 + x * 480, 653 + y * 380);
      await page.waitForTimeout(2000);
      await sample();
      if (laps > 1 && counts.at(-1).total < 130 && counts.length < 2 + 4 * laps) {
        counts.at(-1).refill = true;
        await post('et-refill');
      }
    }
  }
  await phase('');
  const end = await stats();
  const frames = await page.evaluate(() => window.etFrames);
  const et = frames.filter((f) => f.phase !== 'zoom');
  assert(et.length && et.every((f) => Math.abs(f.zoom - 0.1) < 0.0001), 'Camera left ET zoom');
  assert.deepEqual(errors, []);
  const report = {
    viewport,
    locale,
    presentation,
    sticks: cactus ? 7 : 9,
    browser: browser.version(),
    counts,
    minimum: Math.min(...counts.map((c) => c.total)),
    cache: Object.fromEntries(
      Object.keys(end)
        .filter((k) => typeof end[k] === 'number')
        .map((k) => [k, end[k] - initial[k]]),
    ),
    afterZoom: initial,
    ...Object.fromEntries(
      ['zoom', 'still', 'move'].map((phase) => [
        phase,
        summary(frames.filter((f) => f.phase === phase)),
      ]),
    ),
    et: summary(et),
  };
  report.pass =
    report.minimum >= 100 &&
    report.et.sustained165 &&
    report.move.sustained165 &&
    report.et.main.p95 <= period;
  assert(
    counts.at(-1).tick > counts[0].tick &&
      counts.some((c) => Math.hypot(c.x - counts[0].x, c.y - counts[0].y) > 120),
    'No live camera movement',
  );
  await mkdir(output, { recursive: true });
  await writeFile(path.join(output, 'result.json'), JSON.stringify({ report, frames }, null, 2));
  console.log(JSON.stringify(report, null, 2));
  if (!report.pass) process.exitCode = 1;
} finally {
  await browser?.close();
  await host?.close();
  await rm(dir, { recursive: true, force: true });
}
