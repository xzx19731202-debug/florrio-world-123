// Run with Node 24, a Release world_host_dev and WORLD_BROWSER set to Chrome.
// The running local game and its account database are never opened here.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launchBrowser } from './browser.mjs';
import { startWorldHost } from './serve.mjs';
import { adaptClient } from './adapt.mjs';
import { runtimeLayout } from './runtime-layout.mjs';
import {
  startPresentation,
  measureNetwork,
  measureGameFrames,
  measureThreadTime,
} from './et-presentation.mjs';

const threaded = !process.argv.includes('--game-page');
const headed = process.argv.includes('--headed');
const sewers = process.argv.includes('--sewers-2k');
const oneCore = process.argv.includes('--one-core');
assert(
  !oneCore || (process.platform === 'win32' && sewers),
  'Use --one-core with --sewers-2k on Windows',
);
const viz = process.argv.includes('--viz');
const network = process.argv.includes('--net-time');
const gapTime = process.argv.includes('--gap-time');
const threadTime = gapTime || process.argv.includes('--thread-time');
assert(!threadTime || sewers, 'Use --thread-time with --sewers-2k');
assert(!network || sewers, 'Use --net-time with --sewers-2k');
const rate = Number(process.argv.find((x) => x.startsWith('--cpu='))?.slice(6) ?? 1);
assert(
  Number.isFinite(rate) && rate >= 1 && (sewers || rate === 1),
  'Use --sewers-2k with --cpu=1 or higher',
);
const mapId = sewers ? 'sewers' : 'desert';
const height = Number(process.argv.find((x) => x.startsWith('--height='))?.slice(9) ?? 1440);
assert(Number.isInteger(height) && height >= 720 && height <= 2160 && (sewers || height === 1440));
const viewport = sewers ? { width: 2560, height } : { width: 2559, height: 1306 };
const midX = Math.floor(viewport.width / 2),
  midY = Math.floor(viewport.height / 2);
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
const output = path.resolve(
  sewers
    ? 'reports/local/et-sewers-2k/' +
        rate +
        (viz ? 'x-viz' : 'x') +
        (headed ? '-headed' : '') +
        (height !== 1440 ? '-' + height : '') +
        (network ? '-net' : '') +
        (threaded ? '-game' : '') +
        (oneCore ? '-one-core' : '') +
        (gapTime ? '-gap' : threadTime ? '-thread' : '')
    : 'reports/local/et-density',
);
const errors = [];
let browser, host;
// CDP CPU throttling applies only to the page. For an additional contention
// test, restrict the renderer children of this isolated Chrome launch to one
// logical processor. Never select processes by executable name alone.
async function shareCore(browser) {
  const session = await browser.newBrowserCDPSession();
  try {
    const { processInfo } = await session.send('SystemInfo.getProcessInfo');
    const parent = processInfo.find((p) => p.type === 'browser')?.id;
    const ids = processInfo.filter((p) => p.type === 'renderer').map((p) => p.id);
    assert(ids.length && [parent, ...ids].every((p) => Number.isSafeInteger(p) && p > 0));
    const cmd = `
      $ErrorActionPreference = 'Stop'
      $mask = [int64]::MaxValue
      $renderers = foreach ($processId in @(${ids.join(',')})) {
        $info = Get-CimInstance Win32_Process -Filter "ProcessId=$processId"
        if ($info.ParentProcessId -ne ${parent} -or $info.CommandLine -notmatch '--type=renderer') {
          throw 'Cannot verify renderer ownership'
        }
        $proc = Get-Process -Id $processId
        $mask = $mask -band $proc.ProcessorAffinity.ToInt64()
        $proc
      }
      if ($mask -eq 0) { throw 'No common processor' }
      $cpu = if ($mask -band 16) { 16 } else { $mask -band (-$mask) }
      foreach ($proc in $renderers) {
        $proc.ProcessorAffinity = [IntPtr]$cpu
        $proc.Refresh()
        if ($proc.ProcessorAffinity.ToInt64() -ne $cpu) { throw 'Affinity change failed' }
      }
      Write-Output $cpu`;
    const mask = execFileSync('powershell.exe', ['-NoProfile', '-Command', cmd], {
      windowsHide: true,
      encoding: 'utf8',
    }).trim();
    assert(/^[1-9]\d*$/.test(mask));
    return { mask, renderers: ids.length };
  } finally {
    await session.detach();
  }
}
function seed(db, a) {
  for (const [type, count] of [
    [11, 3],
    ...(sewers
      ? [
          [69, 20],
          [22, 10],
          [23, 10],
          [20, 10],
          [5, 10],
          [62, 10],
        ]
      : []),
    [17, 3],
    [45, 22],
    [13, 4],
  ])
    db.prepare('INSERT OR REPLACE INTO inventory(account,type,rarity,count) VALUES(?,?,8,?)').run(
      a.token,
      type,
      count,
    );
  const loadout = sewers
    ? [69, 69, 45, 69, 5, 22, 22, 20, 62, 20, 13, 13, 17]
    : [...Array(10).fill(45), 13, 13, 17];
  if (cactus && !sewers) loadout.fill(11, 0, 2);
  for (const [i, type] of loadout.entries())
    db.prepare('INSERT OR REPLACE INTO equipment(account,slot,type,rarity) VALUES(?,?,?,8)').run(
      a.token,
      i,
      type,
    );
  for (const id of [
    7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36,
    37, 38, 61, 62, 65, 66, 69, 72, 86, 87, 88, 93,
  ])
    db.prepare('INSERT OR IGNORE INTO talents(account,id) VALUES(?,?)').run(a.token, id);
  for (const map of ['garden', 'desert', 'ocean', 'jungle', ...(sewers ? ['sewers'] : [])])
    db.prepare('INSERT OR IGNORE INTO visited_maps(account,map_id) VALUES(?,?)').run(a.token, map);
  db.prepare(
    'INSERT OR REPLACE INTO world_progress(account,map_id,checkpoint_map,checkpoint_id,tier,last_touched,death_count,eligible,selected_map) VALUES(?,?,?,?,?,1,0,1,?)',
  ).run(a.token, mapId, mapId, sewers ? 'sewers/9/18' : 'desert/7/439', sewers ? 1 : 6, mapId);
  db.prepare(
    'UPDATE profiles SET version=version+1,experience=43191537545393,equipment_slots=10,starter_granted=1 WHERE account=?',
  ).run(a.token);
}

function observe({ layout: l, network, threadTime }) {
  if (network) window.socketLog = [];
  window.drawMs = 0;
  window.etFrames = [];
  const install = () => {
    const before = Module.preMainLoop,
      after = Module.postMainLoop;
    let start, previous, refresh, lastRefresh;
    Module.preMainLoop = function (...args) {
      if (threadTime && previous && window.etPhase) {
        window.etInLoop = true;
        performance.mark('et-loop-start');
      }
      start = performance.now();
      refresh = document.timeline?.currentTime ?? start;
      window.drawMs = 0;
      window.worldSubmissions = 0;
      window.etHudFps = undefined;
      return before?.apply(this, args);
    };
    Module.postMainLoop = function (...args) {
      const result = after?.apply(this, args);
      if (threadTime && window.etInLoop) {
        performance.mark('et-loop-end');
        window.etInLoop = false;
        // Tracing already owns these events. Keep the observer's local
        // User Timing buffer from retaining tens of thousands of marks
        // during the very GC pauses we are measuring.
        if ((window.etFrames.length & 63) === 63) {
          performance.clearMarks('et-loop-start');
          performance.clearMarks('et-loop-draw');
          performance.clearMarks('et-loop-painted');
          performance.clearMarks('et-loop-end');
        }
      }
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
          hudFps: window.etHudFps,
          main: performance.now() - start,
          draw: window.drawMs,
          socket: window.socketLog,
          ...cam,
        });
      if (network) window.socketLog = [];
      previous = start;
      lastRefresh = refresh;
      return result;
    };
  };
  if (typeof WorkerGlobalScope !== 'undefined') install();
  else window.addEventListener('load', install);
}
function summary(frames) {
  const ms = frames.reduce((n, f) => n + f.dt, 0);
  const game = measureGameFrames(frames);
  const submitted = frames.filter((f) => f.submissions > 0).length;

  function times(field) {
    const xs = frames.map((f) => f[field]).sort((a, b) => a - b);
    const at = (q) => +xs[Math.ceil(xs.length * q) - 1].toFixed(2);
    return { p50: at(0.5), p95: at(0.95), p99: at(0.99), max: at(1) };
  }
  return {
    frames: frames.length,
    ms: +ms.toFixed(1),
    ...game,
    fps: (1000 * submitted) / ms,
    submitted,
    missed: game.misses,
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
    { headless: !headed },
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
  let source = original.replace(
    hook,
    // A world pass opens with clear(0), save(0), save(0). Count it
    // only after completing Hd. Smaller UI uploads do not count.
    `4625431:(a,b)=>{
      const t=performance.now();
      ${threadTime ? 'if(window.etInLoop)performance.mark("et-loop-draw");' : ''}
      Hd(a,b);
      ${threadTime ? 'if(window.etInLoop)performance.mark("et-loop-painted");' : ''}
      window.drawMs+=performance.now()-t;
      if(b>=15&&P[a]===17&&P[a+5]===3&&P[a+10]===3&&
        !(P[a+1]|P[a+2]|P[a+3]|P[a+4]|P[a+6]|P[a+7]|P[a+8]|P[a+9]|P[a+11]|P[a+12]|P[a+13]|P[a+14]))
        window.worldSubmissions++
    }`,
  );
  // Observe the unmodified native string at the fillText call in this
  // isolated page. A missing HUD cannot pass on display statistics alone.
  const fill = 'x[hg].fillText(kg,ig,jg);';
  assert.equal(source.split(fill).length, 2);
  source = source.replace(
    fill,
    fill +
      `if(kg.endsWith(" fps")&&kg.includes("(min/avg/max)"))window.etHudFps=parseFloat(kg.slice(kg.lastIndexOf(" - ")+3));`,
  );
  if (network) {
    // Probe only the benchmark page. Keep the original data, queue, call
    // order and dispatch. Do not record any message contents.
    // Keep the post-dispatch release outside the measured prefix.
    const receive =
      'b.onmessage=function(c){c=new Uint8Array(c.data);var d=ba(c.length);X.set(c,d);b.zh.push([1,d,c.length]);Xa()';
    assert.equal(source.split(receive).length, 2);
    source = source.replace(
      receive,
      `b.onmessage=function(c){
      const begin=performance.now();
      c=new Uint8Array(c.data);var d=ba(c.length);X.set(c,d);b.zh.push([1,d,c.length]);
      const before=performance.now();
      Xa();
      const after=performance.now();
      window.socketLog?.push([c.length,before-begin,after-before,after-begin])`,
    );
  }
  await page
    .context()
    .route('**/client.js', (r) => r.fulfill({ body: source, contentType: 'text/javascript' }));
  if (!threaded) {
    await page.addInitScript(() => history.replaceState({ worldPage: true }, ''));
    await page.addInitScript(observe, { layout: runtimeLayout, network, threadTime });
  }
  const url = new URL(a.url, host.url);
  const threadReady =
    threaded && page.waitForEvent('worker', (w) => w.url().includes('/game-thread.js'));
  await page.goto(url.href);
  const game = threaded ? await threadReady : page;
  await page.waitForTimeout(1250);
  if (threaded) {
    await page.waitForFunction(
      () => window.__worldRender?.gameThread && window.__worldRender.motionState === 'ready',
    );
    await game.evaluate(observe, { layout: runtimeLayout, network, threadTime });
  }
  const rendererAffinity = oneCore ? await shareCore(browser) : undefined;
  const guestY = !threaded && sewers && locale === 'zh-CN' ? 397 : 416;
  await page.mouse.move(800, guestY);
  await page.waitForTimeout(120);
  await page.mouse.click(800, guestY, { delay: 85 });
  await page.waitForTimeout(1050);
  for (let i = 0; i < 4; i++) {
    await page.mouse.move(893, 440);
    await page.waitForTimeout(130);
    await page.mouse.click(893, 440, { delay: 80 });
    await page.waitForTimeout(480);
    if (
      await game.evaluate(
        (direct) => (direct ? window.__worldRender?.directFrames > 0 : window.etCamera?.zoom > 0),
        sewers && !threaded,
      )
    )
      break;
  }
  await page.mouse.move(800, 450);
  await page.waitForTimeout(1700);
  await page.setViewportSize(viewport);
  await page.mouse.move(midX, midY);
  await page.keyboard.press('m');
  await page.keyboard.press(';');
  const post = async (name) => {
    const resp = await fetch(host.url + 'world/test/fixture?name=' + name, { method: 'POST' });
    assert(resp.ok && (await resp.json()).queued, 'Rebuild world_host_dev for ' + name);
    await page.waitForTimeout(440);
  };
  if (sewers) {
    const arrival = await fetch(host.url + 'world/test/transfer?map=sewers&operation=testSewers', {
      method: 'POST',
    });
    assert(arrival.ok, 'Cannot reach Sewers');
    await page.waitForTimeout(600);
  } else await post('checkpoint&object=441');
  await post('et-density');
  if (sewers) await page.waitForTimeout(1700);
  if (sewers) {
    const startZoom = await game.evaluate(() => window.etCamera?.zoom);
    assert(startZoom > 0.45, 'The run must start outside ET');
  }
  // Record the resolved mode. A failed worker can retry on the page.
  // Keep account tokens and the temporary server's address out of the report.
  const entry = await page.evaluate(() => {
    return {
      renderer: window.__worldRender?.mode,
      game: window.__worldRender?.gameThread ? 'worker' : 'page',
      gameThread: !!window.__worldRender?.gameThread,
      visible: document.visibilityState === 'visible',
      focused: document.hasFocus(),
    };
  });
  assert.equal(entry.gameThread, threaded, 'Unexpected game thread');
  const probe = sewers ? await startPresentation(page, rate, viz, game, gapTime) : null;
  const phase =
    probe?.mark ??
    ((name) =>
      game.evaluate((n) => {
        window.etPhase = n;
      }, name));
  await phase('zoom');
  await page.keyboard.press('3');
  for (let i = 0; i < 50; i++) {
    if (await game.evaluate(() => Math.abs(window.etCamera?.zoom - 0.1) < 0.0001)) break;
    await page.waitForTimeout(100);
  }
  await page.waitForTimeout(450);
  const presentation = await game.evaluate(() =>
    document.getElementById('canvas').getContext('2d').getContextAttributes(),
  );
  assert.equal(presentation.desynchronized, false, 'The world may be presented before its HUD');
  const counts = [];
  async function sample() {
    const s = await (await fetch(host.url + 'world/test/state')).json();
    const w = s.worlds.find(
      (e) => e.mapId === mapId && e.entities.some((e) => e.kind === 'player'),
    );
    const player = w?.entities.find((e) => e.kind === 'player');
    assert(
      player?.health > 0,
      'Character died or left ' +
        mapId +
        ' after ' +
        counts.length +
        ' samples. Last camera ' +
        JSON.stringify(counts.at(-1)),
    );
    const cam = await game.evaluate(() => window.etCamera);
    const scale = sewers
      ? await game.evaluate(() => window.__worldRender.directScale)
      : (viewport.width * cam.zoom) / 1920;
    assert(scale > 0);
    const halfWidth = viewport.width / (2 * scale);
    const halfHeight = (halfWidth * viewport.height) / viewport.width;
    const tiers = [0, 0, 0];
    let mobs = 0;
    for (const e of w.entities) {
      if (
        e.kind === 'mob' &&
        Math.abs(e.x - cam.cx) < halfWidth &&
        Math.abs(e.y - cam.cy) < halfHeight
      ) {
        mobs++;
        if (e.rarity >= 6) tiers[e.rarity - 6]++;
      }
    }
    counts.push({
      tick: w.tick,
      scale,
      mobs,
      x: Math.round(cam.cx),
      y: Math.round(cam.cy),
      ultra: tiers[0],
      super: tiers[1],
      eternal: tiers[2],
      total: tiers.reduce((a, b) => a + b, 0),
    });
  }
  await sample();
  const stats = () => game.evaluate(() => ({ ...window.__worldRender }));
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
      await page.mouse.move(midX + x * (sewers ? 640 : 480), midY + y * (sewers ? 600 : 380));
      await page.waitForTimeout(2000);
      await sample();
      if (!sewers && laps > 1 && counts.at(-1).total < 130 && counts.length < 2 + 4 * laps) {
        counts.at(-1).refill = true;
        await post('et-refill');
      }
    }
  }
  await phase('');
  const end = await stats();
  const trace = await probe?.finish();
  const tasks = trace?.tasks;
  if (trace) delete trace.tasks;
  if (trace)
    assert(
      trace.snapshots.every((f) => f.width === viewport.width && f.height === viewport.height),
      'Expected ' + viewport.width + 'x' + viewport.height + ' canvas',
    );
  const frames = await game.evaluate(() => window.etFrames);
  const et = frames.filter((f) => f.phase !== 'zoom');
  assert(et.length && et.every((f) => Math.abs(f.zoom - 0.1) < 0.0001), 'Camera left ET zoom');
  assert.deepEqual(errors, []);
  const report = {
    viewport,
    locale,
    presentation,
    mapId,
    entry,
    clientSha256: createHash('sha256').update(original).digest('hex'),
    cpuThrottle: rate,
    cpuThrottleScope: 'page',
    headed,
    rendererAffinity,
    threaded,
    display: trace?.results,
    network: network ? measureNetwork(frames) : undefined,
    threadTime: threadTime ? measureThreadTime(trace.loopMarks ?? [], frames, tasks) : undefined,
    ...(sewers ? {} : { sticks: cactus ? 7 : 9 }),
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
  // Chrome can still present at 165 Hz when the game is updating at half rate.
  report.passTarget = 'game';
  report.pass =
    (!(threaded || initial.motionOrdered) ||
      (report.cache.motionDropped === 0 &&
        report.cache.motionInterpolated === 0 &&
        report.cache.motionCompleted > 0 &&
        (!trace || (trace.results.all.dropped === 0 && trace.results.all.interpolated === 0)))) &&
    report.minimum >= 100 &&
    report.zoom.sustained165 &&
    report.et.sustained165 &&
    report.still.sustained165 &&
    report.move.sustained165;
  assert(
    counts.at(-1).tick > counts[0].tick &&
      counts.some((c) => Math.hypot(c.x - counts[0].x, c.y - counts[0].y) > 120),
    'No live camera movement',
  );
  await mkdir(output, { recursive: true });
  await writeFile(
    path.join(output, 'result.json'),
    JSON.stringify({ report, frames, trace }, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
  if (trace)
    console.table(
      ['zoom', 'still', 'move'].map((phase) => ({
        phase,
        mainLoopFps: +report[phase].mainLoopFps.toFixed(2),
        nativeMedian: report[phase].hudMedian,
        nativeP05: report[phase].hudP05,
        nativeMin: report[phase].hudMin,
        missed: report[phase].missed,
        pacedSubmissions: report.display[phase].pacedSubmissions,
        displayFps: +report.display[phase].displayFps.toFixed(2),
      })),
    );
  if (!report.pass) process.exitCode = 1;
} finally {
  await browser?.close();
  await host?.close();
  await rm(dir, { recursive: true, force: true });
}
