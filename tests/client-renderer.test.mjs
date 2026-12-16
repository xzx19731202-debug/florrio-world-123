import assert from 'node:assert/strict';
import test from 'node:test';
import { createSpriteBatch } from '../tools/client/sprite-batch.mjs';
import { createCanvasCache } from '../tools/client/canvas-cache.mjs';
import { createRetainedGrid } from '../tools/client/retained-grid.mjs';
import { createItemPages } from '../tools/client/item-pages.mjs';
import { createMobCache } from '../tools/client/mob-cache.mjs';
import { createTerrainCache } from '../tools/client/terrain-cache.mjs';

function buffer() {
  const b = Buffer.alloc(65536);
  let p = 3;
  return {
    command(op, id, ...args) {
      b[p++] = op;
      p = b.writeUInt32LE(id, p);
      if (op === 36 || op === 10) p = b.writeUInt32LE(args.shift(), p);
      for (const value of args) {
        if (typeof value === 'string') p += b.write(value + '\0', p);
        else if (typeof value === 'boolean' || [2, 10, 21, 22, 43, 44, 45, 52].includes(op))
          b[p++] = value;
        else p = b.writeFloatLE(value, p);
      }
    },
    view: () => new DataView(b.buffer, b.byteOffset, p),
    bytes: b,
  };
}
function icon(out, x, id = 7) {
  out.command(6, 0, 0.1, 0, 0, 0.1, x, 100);
  out.command(36, 0, id, 0, 0, 9.2, 8.1, -45, -40, 90, 80);
}

function canvases() {
  const fonts = new EventTarget();
  return {
    fonts,
    createElement() {
      const canvas = new EventTarget();
      canvas.getContext = () => ({ canvas, clearRect() {}, drawImage() {}, reset() {} });
      return canvas;
    },
  };
}
test('font warming is local, idle-only and bounded, and restarts when fonts change', () => {
  const doc = canvases();
  const jobs = [];
  doc.defaultView = {
    navigator: { language: 'zh-CN' },
    requestIdleCallback: (job) => jobs.push(job),
  };
  const names = Array.from({ length: 9 }, (_, i) => '花瓣' + i);
  const cache = createCanvasCache(doc, { zh_CN: names, en_US: ['other'] });
  const calls = [];
  const ctx = {
    measureText(text) {
      calls.push(text);
      return { width: 1 };
    },
  };
  cache.measure(ctx, 'title', 12);
  assert.deepEqual(calls, ['title']);
  jobs.shift()({ timeRemaining: () => 0 });
  assert.equal(calls.length, 1);
  const idle = () => jobs.shift()({ timeRemaining: () => 5 });
  idle();
  assert.ok(calls.length <= 7);
  while (jobs.length) idle();
  cache.measure(ctx, names[0], 12);
  assert.deepEqual(calls, ['title', ...names]);
  doc.fonts.dispatchEvent(new Event('loadingdone'));
  cache.measure(ctx, names[0], 12);
  assert.equal(calls.length, 11);
  assert.equal(jobs.length, 1);
});
test('inventory replays only an unchanged, clipped group and tracks source and font changes', () => {
  const { contexts, main, batch, draws } = scene();
  const doc = canvases();
  const grid = createRetainedGrid(doc, batch.stats);
  const cache = createCanvasCache(doc);
  let renders = 0;
  main.save = main.restore = () => {};
  const make = (count = 'x100', y = 67.5) => {
    const b = buffer();
    const op = (code, ...args) => b.command(code, 0, ...args);
    op(3);
    op(14);
    op(6, 1, 0, 0, 1, 42.25, y);
    op(16, 0, 0, 380, 449);
    op(12);
    b.command(42, 4, 16);
    for (let i = 0; i < 4; i++) icon(b, 125 + i);
    op(40, 20, 17, count);
    op(14);
    op(4);
    return b.view();
  };
  const run = (view = make()) =>
    grid.draw(
      view,
      3,
      contexts,
      (start, length, x, y) => {
        assert.equal(start, view.byteOffset + 3);
        assert.equal(length, view.byteLength - 3);
        assert.notEqual(contexts[0], main);
        assert.equal(x, 42);
        assert.equal(y, 67);
        renders++;
      },
      cache.font,
    );
  assert.equal(run(), 0);
  assert.equal(run(), make().byteLength - 3);
  grid.invalidate(99);
  assert.ok(run() > 0);
  assert.equal(renders, 1);
  assert.equal(draws.length, 2);
  assert.equal(contexts[0], main);
  grid.invalidate(7);
  assert.equal(run(), 0);
  assert.ok(run() > 0);
  assert.equal(run(make('x101')), 0);
  assert.equal(run(make('x101', 70)), 0);
  doc.fonts.dispatchEvent(new Event('loadingdone'));
  assert.equal(run(make('x101', 70)), 0);
  const packet = make();
  packet.setUint8(3 + 65, 1);
  assert.equal(run(packet), 0);
  assert.equal(run(packet), 0);
  assert.equal(renders, 2);
});

function itemPacket() {
  const b = buffer();
  const op = (code, ...args) => b.command(code, 17, ...args);
  const raw = b.bytes;
  op(0);
  // Allocation has two integer dimensions and a flags byte.
  const body = buffer();
  const cmd = (code, ...args) => body.command(code, 17, ...args);
  cmd(2, 1);
  cmd(25, 1);
  cmd(33, 1);
  cmd(46, 10);
  cmd(42, 10);
  cmd(52, 1);
  cmd(17);
  cmd(3);
  cmd(25, 0.2);
  cmd(14);
  cmd(6, 0.1, 0, 0, 0.1, 4.5, 4);
  cmd(30, -39, -39, 78, 78, 3, 3, 3, 3);
  cmd(21, 0, 0, 0);
  cmd(8);
  cmd(25, 1);
  cmd(45, 1);
  cmd(36, 7, 0, 0, 8, 8, -41, -41, 82, 82);
  cmd(6, 0.1, 0, 0, 0.1, 4.5, 3.5);
  cmd(36, 8, 0, 0, 6, 6, -30, -25, 60, 60);
  body.command(42, 4, 13);
  cmd(3);
  cmd(40, 10, 10, '物品');
  cmd(14);
  cmd(4);
  cmd(14);
  cmd(4);
  raw.writeUInt32LE(9, 8);
  raw.writeUInt32LE(8, 12);
  raw[16] = 3;
  body.bytes.copy(raw, 17, 3, body.view().byteLength);
  return new DataView(raw.buffer, raw.byteOffset, 14 + body.view().byteLength);
}
test('drop recipes are independent of recycled Wasm memory and baked only on demand', () => {
  const doc = canvases();
  const sprites = createSpriteBatch(doc, () => null, 'auto');
  const pages = createItemPages(doc, sprites);
  const contexts = [];
  for (const id of [4, 7, 8]) contexts[id] = doc.createElement().getContext();
  const saved = contexts[4];
  const v = itemPacket();
  const run = () =>
    pages.capture(
      v,
      3,
      contexts,
      (p, n, x, y, bytes) => {
        assert.equal(bytes[0], 17);
        assert.equal(bytes[n - 5], 4);
      },
      () => {},
    );
  assert.equal(run(), v.byteLength - 3);
  contexts[17].release();
  assert.equal(sprites.stats.skippedItems, 1);
  assert.equal(sprites.stats.baked, 0);
  assert.ok(run() > 0);
  v.setUint8(3 + 62, 0);
  pages.invalidate(123);
  assert.equal(sprites.stats.baked, 0);
  pages.invalidate(7);
  assert.equal(sprites.stats.baked, 1);
  pages.invalidate(8);
  contexts[17].blit(contexts[7], 0, 0, 8, 8, 0, 0, 8, 8);
  assert.equal(sprites.stats.baked, 1);
  assert.equal(contexts[4], saved);
  contexts[17].release();
  assert.equal(run(), 0);
  v.setUint8(3 + 62, 17);
  assert.ok(run() > 0);
  const fallback = contexts[17].canvas;
  assert.equal(fallback.width, 9);
  assert.equal(contexts[17].canvas, fallback);
  assert.equal(sprites.stats.baked, 2);
});
function square(out, x, id = 0, width = 1) {
  out.command(25, id, 0.5);
  out.command(21, id, 83, 4, 17);
  out.command(22, id, 83, 4, 17);
  out.command(6, id, 1, 2, -2, 1, x, 40);
  out.command(19, id, -0.5, -0.5, width, 1);
  out.command(25, id, 1);
}
function scene(mode = 'canvas', createGpu = () => null) {
  const tiles = [],
    draws = [],
    jobs = [];
  const document = {
    defaultView: { requestIdleCallback: (job) => jobs.push(job) },
    createElement: () => ({
      addEventListener() {},
      getContext: () => ({
        drawImage(...args) {
          tiles.push(args);
        },
        clearRect() {},
        setTransform() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        stroke() {},
        strokeText() {},
        fillText() {},
        measureText: () => ({ width: 50 }),
      }),
    }),
  };
  const main = {
    canvas: { width: 800, height: 600, id: 'canvas' },
    globalAlpha: 1,
    lineCap: 'round',
    imageSmoothingEnabled: true,
    globalCompositeOperation: 'source-over',
    drawImage(...args) {
      draws.push({ args, x: main.x, alpha: main.globalAlpha });
    },
    setTransform(a, b, c, d, x) {
      main.x = x;
    },
    beginPath() {},
  };
  const contexts = [main];
  contexts[4] = {};
  contexts[7] = { canvas: { width: 10, height: 9 } };
  const batch = createSpriteBatch(document, createGpu, mode);
  batch.begin();
  return { batch, main, contexts, document, draws, tiles, jobs };
}

test('particles clip against the live camera, preserve state and stop at non-square effects', () => {
  const { batch, main, document } = scene();
  const { color } = createCanvasCache(document);
  const draws = [];
  main.fillRect = (...args) => draws.push([main.x, main.globalAlpha, main.fillStyle, ...args]);
  const packet = buffer();
  square(packet, -1);
  square(packet, 240);
  square(packet, 880);
  const end = packet.view().byteLength;
  square(packet, 50, 0, 2);
  assert.equal(batch.particles(packet.view(), 3, main, color), end - 3);
  assert.deepEqual(draws, [
    [-1, 0.5, '#530411', -0.5, -0.5, 1, 1],
    [240, 0.5, '#530411', -0.5, -0.5, 1, 1],
  ]);
  assert.equal(main.x, 880);
  assert.equal(main.globalAlpha, 1);
  assert.equal(main.strokeStyle, '#530411');
  assert.equal(batch.stats.culled, 1);
  assert.equal(batch.particles(packet.view(), end, main, color), 0);
  const invalid = buffer();
  square(invalid, 10, 1);
  assert.equal(batch.particles(invalid.view(), 3, main, color), 0);
  assert.equal(
    batch.particles(new DataView(packet.bytes.buffer, packet.bytes.byteOffset, 86), 3, main, color),
    0,
  );
});

test('particle instancing needs no atlas and falls back in place on driver failure', () => {
  let failed = false,
    fallback = 0;
  const submits = [];
  const { batch, main, jobs, document } = scene('webgl2', () => ({
    draw(ctx, atlas, version, data, count) {
      if (failed) throw Error('lost');
      submits.push([atlas, count, data[9], data[10]]);
      return true;
    },
  }));
  const { color } = createCanvasCache(document);
  main.fillRect = () => fallback++;
  const packet = buffer();
  for (let i = 0; i < 140; i++) square(packet, 30 + i);
  const run = () => batch.particles(packet.view(), 3, main, color);
  run();
  jobs.shift()();
  run();
  assert.deepEqual(submits, [[null, 140, -1, 0.5]]);
  failed = true;
  run();
  assert.equal(fallback, 280);
  assert.equal(batch.stats.gpu, 'fallback');
  assert.equal(batch.stats.gpuParticles, 140);
});

test('only reset, matching discardable canvases are used for recycled item handles', () => {
  const { batch, document, main } = scene();
  let resets = 0;
  document.createElement = () => ({
    getContext() {
      return {
        canvas: this,
        reset() {
          resets++;
        },
      };
    },
  });
  assert.equal(batch.acquire(8, 8, 7), null);
  assert.equal(batch.acquire(8, 80, 3), null);
  assert.equal(batch.release(main), false);
  const a = batch.acquire(8, 8, 3);
  assert.ok(batch.release(a));
  assert.equal(resets, 1);
  assert.notEqual(batch.acquire(8, 9, 3), a);
  assert.equal(batch.acquire(8, 8, 3), a);
  assert.notEqual(batch.acquire(8, 8, 3), a);
  assert.equal(scene('legacy').batch.acquire(8, 8, 3), null);
});

test('loot preserves native order, transforms and alpha and stops before unrelated commands', () => {
  const { batch, contexts, main, draws, tiles } = scene();
  const b = buffer();
  icon(b, 50);
  b.command(25, 0, 0.5);
  icon(b, 100);
  icon(b, -100);
  const end = b.view().byteLength;
  b.command(25, 0, 1);
  b.command(6, 0, 0.5, 0, 0, 0.5, 25, 40);
  b.command(36, 0, 7, 0, 0, 10, 9, 0, 0, 100, 100);
  assert.equal(batch.draw(b.view(), 3, contexts), end - 3);
  assert.deepEqual(
    draws.map((d) => [d.x, d.alpha]),
    [
      [50, 1],
      [100, 0.5],
    ],
  );
  assert.equal(tiles.length, 1);
  assert.equal(main.x, -100);
  assert.equal(main.globalAlpha, 0.5);
  assert.equal(batch.stats.culled, 1);
  batch.invalidate(7);
  contexts[7] = { canvas: { width: 12, height: 12 } };
  batch.begin();
  batch.draw(b.view(), 3, contexts);
  assert.equal(tiles[1][0], contexts[7].canvas);
});

test('invalid, short and close-up sprites remain in the original decoder', () => {
  const { batch, contexts, main, draws } = scene();
  const b = buffer();
  icon(b, 60);
  assert.equal(batch.draw(new DataView(b.bytes.buffer, 0, 72), 3, contexts), 0);
  main.globalCompositeOperation = 'lighter';
  assert.equal(batch.draw(b.view(), 3, contexts), 0);
  main.globalCompositeOperation = 'source-over';
  b.bytes.writeFloatLE(1, 8);
  assert.equal(batch.draw(b.view(), 3, contexts), 0);
  b.bytes.writeFloatLE(0.1, 8);
  contexts[7].canvas.width = 60;
  assert.equal(batch.draw(b.view(), 3, contexts), 0);
  assert.equal(draws.length, 0);
});

test('auto culls a new isolated item without allocating a tile during zoom', () => {
  const { batch, contexts, tiles, main } = scene('auto');
  const b = buffer();
  icon(b, -180);
  assert.equal(batch.draw(b.view(), 3, contexts), 70);
  assert.equal(tiles.length, 0);
  assert.equal(main.x, -180);
  assert.equal(batch.stats.culled, 1);
});

test('a saturated atlas stays hot and reuses a recycled cell without growing', () => {
  const { batch, contexts, tiles } = scene('canvas');
  function submit(id) {
    const b = buffer();
    contexts[id] ??= { canvas: { width: 10, height: 9 } };
    icon(b, 125, id);
    batch.begin();
    return batch.draw(b.view(), 3, contexts);
  }
  for (let i = 10; i < 1034; i++) assert.equal(submit(i), 70);
  assert.equal(submit(1034), 0);
  assert.equal(submit(10), 70);
  assert.equal(tiles.length, 1024);
  batch.invalidate(10);
  assert.equal(submit(1034), 70);
  assert.deepEqual(tiles.at(-1).slice(1), tiles[0].slice(1));
});

test('small rotated stack counts use their own glyph cache and retain the item transform', () => {
  const { document, contexts } = scene();
  const transforms = [],
    images = [];
  document.createElement = () => ({
    getContext: () => ({
      measureText: () => ({
        actualBoundingBoxLeft: 9,
        actualBoundingBoxRight: 9,
        actualBoundingBoxAscent: 10,
        actualBoundingBoxDescent: 2,
      }),
      strokeText() {},
      fillText() {},
    }),
  });
  const cache = createCanvasCache(document);
  const ctx = contexts[7];
  Object.assign(ctx, {
    lineJoin: 'round',
    globalCompositeOperation: 'source-over',
    globalAlpha: 1,
    imageSmoothingEnabled: true,
    save() {},
    restore() {},
    beginPath() {},
    setTransform(...args) {
      transforms.push(args);
    },
    drawImage(canvas) {
      images.push(canvas);
    },
  });
  const small = new WeakSet([ctx]);
  const b = buffer();
  b.command(3, 7);
  b.command(42, 4, 16);
  b.command(6, 7, 0.125, 0.0625, -0.0625, 0.125, 2, 1);
  b.command(42, 7, 16);
  b.command(44, 7, 1);
  b.command(43, 7, 1);
  b.command(42, 7, 16);
  b.command(33, 7, 1.92);
  b.command(22, 7, 0, 0, 0);
  b.command(21, 7, 255, 255, 255);
  b.command(41, 7, 12, 17, 'x4');
  b.command(40, 7, 12, 17, 'x4');
  b.command(14, 7);
  b.command(4, 7);
  const run = () =>
    cache.label(
      b.view(),
      3,
      b.bytes,
      contexts,
      4,
      16,
      (at, n) => b.bytes.toString('utf8', at, at + n),
      null,
      small,
    );
  assert.equal(run(), b.view().byteLength - 3);
  assert.equal(run(), b.view().byteLength - 3);
  assert.equal(images.length, 2);
  assert.equal(images[0], images[1]);
  assert.deepEqual(transforms[0], [0.125, 0.0625, -0.0625, 0.125, 2.4375, 3.875]);
  small.delete(ctx);
  assert.equal(run(), 0);
});

test('WebGL2 preserves painter order and falls back synchronously after context loss', () => {
  let lost;
  const submits = [];
  const { batch, contexts, jobs, draws } = scene('webgl2', (_doc, _w, _h, _size, fail) => {
    lost = fail;
    return {
      draw(ctx, atlas, version, data, count) {
        submits.push([data[4], data[15], count]);
        return true;
      },
    };
  });
  const b = buffer();
  for (let i = 0; i < 100; i++) icon(b, 50 + i);
  batch.draw(b.view(), 3, contexts);
  assert.equal(draws.length, 100);
  jobs[0]();
  batch.begin();
  batch.draw(b.view(), 3, contexts);
  assert.deepEqual(submits, [[50, 51, 100]]);
  assert.equal(batch.stats.gpuSprites, 100);
  lost();
  batch.draw(b.view(), 3, contexts);
  assert.equal(draws.length, 200);
  assert.equal(batch.stats.gpu, 'fallback');
});

function plate(health, scale = 0.125) {
  const b = buffer();
  const op = (code, ...args) => b.command(code, 0, ...args);
  for (const [width, r, g, blue] of [
    [10, 34, 34, 34],
    [6, 221, 52, 52],
    [7, 117, 221, 52],
  ]) {
    op(33, width);
    op(14);
    if (width === 10) op(6, scale, 0, 0, scale, 150, 60);
    op(26, -50, 80);
    op(27, width === 7 ? health : 50, 80);
    op(22, r, g, blue);
    op(9);
    if (width !== 10) op(25, 1);
  }
  b.command(42, 4, 16);
  for (const [size, y, str] of [
    [16, -9.25, '蜜蜂'],
    [14, 16.25, '传说'],
  ]) {
    b.command(42, 4, size);
    op(3);
    b.command(42, 4, size);
    op(6, scale, 0, 0, scale, 150 - scale * 20, 60 + scale * (80 + y - 15));
    op(42, size);
    op(45, 1);
    op(43, 1);
    op(42, size);
    op(33, size * Math.fround(0.12));
    op(22, 0, 0, 0);
    op(21, 255, 255, 255);
    op(41, 20, 15, str);
    op(40, 20, 15, str);
    op(14);
    op(4);
  }
  return b;
}

test('auto leaves sparse runs native and benchmarks each dense tier independently', () => {
  let submits = 0;
  const { batch, contexts, jobs } = scene('auto', () => ({
    draw() {
      submits++;
      return true;
    },
  }));
  const run = (length) => {
    const b = buffer();
    for (let i = 0; i < length; i++) icon(b, 50 + i);
    batch.begin();
    const used = batch.draw(b.view(), 3, contexts);
    batch.finish();
    return used;
  };
  assert.equal(run(64), 0);
  assert.equal(jobs.length, 0);
  assert.ok(run(250) > 0);
  jobs.shift()();
  for (let i = 0; i < 24; i++) run(250);
  assert.equal(submits, 12);
  for (let i = 0; i < 24; i++) run(500);
  assert.equal(submits, 24);
});

test('a rejected or unavailable WebGL context keeps the Canvas batch usable', () => {
  for (const init of [
    () => null,
    () => {
      throw Error('Unavailable');
    },
  ]) {
    const { batch, contexts, draws, jobs } = scene('webgl2', init);
    const b = buffer();
    for (let i = 0; i < 50; i++) icon(b, i);
    batch.draw(b.view(), 3, contexts);
    jobs.shift()();
    batch.begin();
    batch.draw(b.view(), 3, contexts);
    assert.equal(batch.stats.gpu, 'fallback');
    assert.equal(draws.length, 100);
  }
});

test('only complete opaque full-health status groups are cached, with bounded zoom tiers', () => {
  const { document, contexts, main, draws } = scene();
  const cache = createCanvasCache(document);
  const run = (b) =>
    cache.plate(b.view(), 3, b.bytes, contexts, (off, len) =>
      b.bytes.toString('utf8', off, off + len),
    );
  for (const scale of [0.125, 0.15, 0.3]) {
    const packet = plate(50, scale);
    assert.equal(run(packet), packet.view().byteLength - 3);
  }
  assert.equal(draws[0].args[0], draws[1].args[0]);
  assert.notEqual(draws[0].args[0], draws[2].args[0]);
  assert.equal(run(plate(49)), 0);
  assert.equal(run(plate(50, 1)), 0);
  main.globalAlpha = 0.5;
  assert.equal(run(plate(50)), 0);
  assert.equal(draws.length, 3);
});

test('width and plate programs validate reused memory, per-label transforms and damage', () => {
  const { document, contexts, draws } = scene();
  const cache = createCanvasCache(document);
  const ctx = { measureText: (s) => ({ width: s.charCodeAt(1) }) },
    raw = Buffer.from('Bee!');
  const width = () => cache.width(ctx, 14, raw, 0, 4, (i, n) => raw.toString('utf8', i, i + n));
  assert.equal(width(), 101);
  raw[1] = 111;
  assert.equal(width(), 111);
  const full = plate(50),
    stats = { plates: 0 };
  const run = (packet) => cache.plateRun(packet.view(), 3, contexts, stats);
  assert.equal(run(full), 0);
  cache.plate(full.view(), 3, full.bytes, contexts, (p, n) =>
    full.bytes.toString('utf8', p, p + n),
  );
  assert.equal(run(full), full.view().byteLength - 3);
  assert.equal(run(plate(49)), 0);
  const changed = plate(50);
  changed.bytes.writeFloatLE(163, 3 + 259);
  assert.equal(run(changed), 0);
  full.bytes[full.bytes.indexOf('传说')] ^= 1;
  assert.equal(run(full), 0);
  assert.equal(stats.plates, 1);
  assert.equal(draws.length, 2);
});

test('reuse body poses across location and facing, but not changed geometry, paint or alpha', () => {
  const { document, contexts, main, draws } = scene();
  main.save = main.restore = () => {};
  const stats = {},
    mobs = createMobCache(document, stats);
  const ant = (x, angle, red = 80, limb = 3) => {
    const packet = buffer(),
      op = (code, ...args) => packet.command(code, 0, ...args);
    op(3);
    op(33, 7);
    op(45, 1);
    op(22, 41, 41, 41);
    op(14);
    const a = Math.cos(angle),
      b = Math.sin(angle);
    op(6, a, b, -b, a, x, 150);
    for (const sign of [1, -1]) {
      op(26, 0, sign * 7);
      op(28, 11, sign * 9, 22, sign * limb);
      op(9);
      if (sign === 1) op(14);
    }
    for (const radius of [17, 10]) {
      op(21, red, 70, 70);
      op(14);
      op(31, 0, 0, radius, 0, Math.PI * 2, false);
      op(8);
    }
    op(14);
    op(4);
    return packet.view();
  };
  let bakes = 0;
  const draw = (packet) => {
    mobs.begin();
    return mobs.draw(packet, 3, contexts, () => {
      bakes++;
      assert.notEqual(contexts[0], main);
    });
  };
  assert.equal(draw(ant(100, 0)), 0);
  assert.ok(draw(ant(100, 0)) > 0);
  assert.ok(draw(ant(200, 1.3)) > 0);
  assert.equal(draws.at(-1).x, 200);
  assert.equal(draws[0].args[0], draws[1].args[0]);
  assert.equal(draw(ant(100, 0, 128)), 0);
  assert.ok(draw(ant(100, 0, 80, 8)) > 0);
  assert.equal(bakes, 2);
  main.globalAlpha = 0.3;
  assert.equal(draw(ant(100, 0)), 0);
  assert.equal(contexts[0], main);
  main.globalAlpha = 1;
  const bounded = createMobCache(document, stats, 99 * 99);
  function replace(limb) {
    bounded.begin();
    return bounded.draw(ant(100, 0, 80, limb), 3, contexts, () => {});
  }
  assert.equal(replace(3), 0);
  assert.ok(replace(3) > 0);
  const first = draws.at(-1).args[0];
  assert.ok(replace(8) > 0);
  assert.ok(replace(3) > 0);
  assert.equal(draws.at(-1).args[0], first);
  assert.equal(stats.mobCreated, 1);
  assert.equal(stats.mobRecycled, 2);
  bounded.begin(true);
  assert.ok(bounded.draw(ant(100, 0), 3, contexts, assert.fail) > 0);
  assert.equal(bounded.draw(ant(100, 0, 80, 8), 3, contexts, assert.fail), 0);
  assert.equal(stats.mobRecycled, 2);
  assert.equal(stats.deferredBatches, 1);
  first.oncontextlost();
  assert.ok(replace(3) > 0);
  assert.notEqual(draws.at(-1).args[0], first);
  assert.equal(stats.mobCreated, 2);
});

test('multiple native path pairs share state and stop before a different context', () => {
  const { document, main } = scene();
  const stats = {},
    cache = createMobCache(document, stats),
    packet = buffer();
  let saves = 0,
    restores = 0;
  const paints = [];
  main.save = () => saves++;
  main.restore = () => restores++;
  main.fill = (path, rule) => paints.push([path, rule, main.x, main.fillStyle]);
  for (const x of [80, 160, 240]) {
    packet.command(3, 0);
    packet.command(3, 0);
    packet.command(21, 0, 101, 74, 25);
    packet.command(6, 0, 1, 0, 0, 1, x, 0);
    packet.command(10, 0, 1, 1);
    packet.command(21, 0, 125, 91, 31);
    packet.command(10, x === 240 ? 2 : 0, 2, 0);
    for (let i = 0; i < 2; i++) {
      packet.command(14, 0);
      packet.command(4, 0);
    }
  }
  assert.equal(
    cache.pairs(packet.view(), 3, main, [null, 'a', 'b'], (r) => r),
    190,
  );
  assert.equal(saves, 1);
  assert.equal(restores, 1);
  assert.deepEqual(paints, [
    ['a', 'nonzero', 80, 101],
    ['b', 'evenodd', 80, 125],
    ['a', 'nonzero', 160, 101],
    ['b', 'evenodd', 160, 125],
  ]);
});

test('HUD text shares a scope, keeps both paint operations and defers only the scratch font', () => {
  const { document, contexts, main } = scene();
  const packet = buffer(),
    cache = createCanvasCache(document, undefined, true);
  const writes = [],
    draws = [];
  contexts[4] = {
    set font(value) {
      writes.push(value);
    },
  };
  let saves = 0,
    restores = 0;
  const text = (s) => draws.push([s, ctx.globalAlpha]);
  const ctx = (contexts[2] = {
    ...main,
    save() {
      saves++;
    },
    restore() {
      restores++;
    },
    strokeText: text,
    fillText: text,
  });
  const op = (code, ...args) => packet.command(code, 2, ...args);
  for (const size of [36, 22]) {
    if (size === 22) {
      op(25, 0.5);
      packet.command(42, 4, size);
    }
    op(3);
    packet.command(42, 4, size);
    op(6, 0.15, 0, 0, 0.15, 100, 150);
    op(42, size);
    op(45, 1);
    op(44, 1);
    op(43, 1);
    op(42, size);
    op(33, size * 0.12);
    op(22, 0, 0, 0);
    op(21, 255, 0, 0);
    op(41, 2, 4, String(size));
    op(40, 2, 4, String(size));
    op(14);
    op(4);
  }
  const size = packet.view().byteLength;
  op(25, 0.25);
  op(3);
  const view = packet.view();
  const decode = (pos, n) => Buffer.from(view.buffer, pos, n).toString();
  cache.setFont(contexts, 4, 36);
  assert.equal(cache.hudRun(view, 3, new Uint8Array(view.buffer), contexts, 36, decode), size - 3);
  assert.deepEqual(draws, [
    ['36', 1],
    ['36', 1],
    ['22', 0.5],
    ['22', 0.5],
  ]);
  assert.equal(ctx.globalAlpha, 0.5);
  assert.equal(saves, 1);
  assert.equal(restores, 1);
  assert.deepEqual(writes, []);
  cache.flush();
  cache.flush();
  assert.deepEqual(writes, [cache.font(22)]);
});

test('terrain cells are reused across translation and reflection, never after a path edit', () => {
  const { document, main, draws } = scene();
  const stats = {},
    cache = createTerrainCache(document, stats, (r, g, b) => [r, g, b].join(','));
  const create = document.createElement;
  let fills = 0;
  document.createElement = () => {
    const obj = create(),
      ctx = obj.getContext();
    ctx.fill = () => fills++;
    obj.getContext = () => ctx;
    return obj;
  };
  const paths = Array.from({ length: 160 }, () => ({}));
  const header = new Uint8Array(60);
  header.set([17, 0, 0, 0, 0, 3, 0, 0, 0, 0, 3, 0, 0, 0, 0, 50, 8, 0, 0, 0, 7]);
  const packet = (x, s, red = 10) => {
    const stream = buffer();
    for (let i = 0; i < 5; i++) {
      stream.command(21, 8, red, 20, 30);
      if (!i) stream.command(6, 8, s, 0, 0, Math.abs(s), x, 0);
      stream.command(10, 8, 77 + i, 1);
    }
    return stream.view();
  };
  const draw = (x, s, red) => cache.draw(packet(x, s, red), 3, main, 8, paths);
  assert.equal(draw(0, 0.5), 0);
  cache.begin(header, 0, header.length);
  assert.ok(draw(0, 0.5) > 0);
  assert.ok(draw(256, -0.5) > 0);
  assert.equal(fills, 5);
  assert.equal(draws[0].args[0], draws[1].args[0]);
  cache.invalidate(79);
  assert.ok(draw(256, 0.5) > 0);
  assert.ok(draw(256, 0.5, 29) > 0);
  assert.ok(draw(256, 0.25, 29) > 0);
  assert.equal(fills, 20);
  assert.equal(stats.tileHits, 1);
  assert.equal(draw(256.25, 0.5), 0);
  cache.begin(header, 0, header.length, true);
  assert.ok(draw(256, 0.25, 29) > 0);
  assert.equal(draw(256, 0.25, 30), 0);
  assert.equal(fills, 20);
});

test('shadow runs preserve order, opacity and native state at a command boundary', () => {
  const { document, main, contexts, draws } = scene();
  const stats = {};
  const mobs = createMobCache(document, stats);
  let saved;
  main.save = () => {
    saved = main.globalAlpha;
  };
  main.restore = () => {
    main.globalAlpha = saved;
  };
  const packet = buffer();
  for (const [x, opacity] of [
    [40, 0.5],
    [90, 0.25],
    [2000, 0.125],
  ]) {
    packet.command(3, 0);
    packet.command(25, 0, opacity);
    packet.command(6, 0, 0.5, 0, 0, 0.5, x, 120);
    packet.command(36, 0, 7, 0, 0, 9, 9, -60, -60, 120, 120);
    packet.command(14, 0);
    packet.command(4, 0);
  }
  const used = packet.view().byteLength - 3;
  packet.command(17, 0);
  assert.equal(mobs.shadows(packet.view(), 3, contexts), used);
  assert.deepEqual(
    draws.map((d) => [d.args[5], d.alpha]),
    [
      [10, 0.5],
      [60, 0.25],
    ],
  );
  assert.equal(main.globalAlpha, 1);
  packet.bytes.writeFloatLE(0.12, 3 + 23);
  assert.equal(mobs.shadows(packet.view(), 3, contexts), 0);
});
