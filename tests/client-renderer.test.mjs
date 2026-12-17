import assert from 'node:assert/strict';
import test from 'node:test';
import { createSpriteBatch } from '../tools/client/sprite-batch.mjs';
import { createCanvasCache } from '../tools/client/canvas-cache.mjs';
import { createPlatePrograms } from '../tools/client/plate-programs.mjs';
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
test('direct drops keep the scratch surface and shared page GPU eligible on reuse', () => {
  for (const direct of [true, false]) {
    const doc = canvases();
    const create = doc.createElement;
    const options = [];
    doc.createElement = () => {
      const canvas = create();
      const get = canvas.getContext;
      canvas.getContext = (kind, config) => {
        options.push([canvas.width, config.willReadFrequently]);
        return get();
      };
      return canvas;
    };
    const sprites = createSpriteBatch(doc, () => null, direct ? 'direct' : 'auto');
    // Native allocations nested inside the item recipe cannot use a page.
    const tiny = sprites.acquire(2, 2, 3);
    assert.ok(sprites.release(tiny));
    assert.equal(sprites.acquire(2, 2, 3), tiny);
    const pages = createItemPages(doc, sprites, direct);
    const one = sprites.acquire(1, 1, 3);
    if (direct) {
      assert.ok(sprites.release(one));
      assert.equal(sprites.acquire(1, 1, 3), one);
    } else assert.equal(one, null);
    const contexts = [];
    for (const id of [4, 7, 8]) contexts[id] = create().getContext();
    for (let i = 0; i < 2; i++) {
      const recipe = itemPacket();
      if (direct && i) {
        recipe.setUint32(8, 1, true);
        recipe.setUint32(12, 1, true);
      }
      const size = pages.capture(
        recipe,
        3,
        contexts,
        () => {},
        () => {},
      );
      assert.equal(size, recipe.byteLength - 3);
      contexts[17].bake();
      contexts[17].release();
    }
    assert.equal(sprites.stats.baked, 2);
    assert.deepEqual(options, [
      [2, !direct],
      ...(direct ? [[1, false]] : []),
      [64, !direct],
      [256, !direct],
    ]);
  }
});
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

test('direct resize borrows only reset surplus surfaces and preserves exact matches', () => {
  const batch = createSpriteBatch(canvases(), null, 'direct');
  const busy = batch.acquire(2, 3, 3);
  const spare = Array.from({ length: 9 }, () => batch.acquire(2, 3, 3));
  const exact = batch.acquire(5, 4, 3);
  spare.at(-1).worldClipped = true;
  for (const c of [...spare, exact]) assert.ok(batch.release(c));
  assert.equal(batch.acquire(5, 4, 3), exact);
  const resized = batch.acquire(1, 6, 3);
  assert.equal(resized, spare.at(-1));
  assert.equal(resized.worldClipped, false);
  assert.equal(resized.canvas.width, 1);
  assert.equal(resized.canvas.height, 6);
  assert.equal(batch.stats.tinyResized, 1);
  assert.equal(batch.stats.tinyCreated, 11);
  assert.equal(busy.canvas.width, 2);
  assert.equal(busy.canvas.height, 3);
  spare.at(-2).isContextLost = () => true;
  const fresh = batch.acquire(7, 7, 3);
  assert.ok(!spare.includes(fresh));
  assert.equal(batch.stats.tinyCreated, 12);
  assert.equal(batch.acquire(2, 3, 3), spare.at(-3));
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

test('2K direct view and ET share one native plate while health endpoints remain live', () => {
  const { document, contexts, draws } = scene();
  const cache = createCanvasCache(document);
  const stats = { mode: 'direct', plates: 0 };
  const close = plate(50, 2 / 3);
  const far = plate(50, 2 / 15);
  const build = (p) =>
    cache.plate(p.view(), 3, p.bytes, contexts, (i, n) => p.bytes.toString('utf8', i, i + n), stats);
  const draw = (p, state = stats) => cache.plateRun(p.view(), 3, contexts, state);
  assert.equal(build(close), close.view().byteLength - 3);
  assert.equal(draw(far), far.view().byteLength - 3);
  assert.equal(draw(close), close.view().byteLength - 3);
  assert.equal(draws.length, 3);
  assert.equal(draws[0].args[0].height, 60);
  assert.equal(draws[0].args[0], draws[1].args[0]);
  assert.equal(draws[0].args[0], draws[2].args[0]);
  assert.equal(draw(plate(50, 0.71)), 0);
  assert.equal(draw(close, { mode: 'scene' }), 0);
  assert.equal(draw(plate(20, 2 / 15)), 0);
  draws[0].args[0].oncontextlost();
  assert.equal(draw(far), 0);
});

test('the game worker retains detached plate pixels and retires them on expiry or font changes', () => {
  const { document, contexts, draws } = scene();
  document.fonts = new EventTarget();
  let allocations = 0,
    closed = 0;
  document.createTileCanvas = () => {
    allocations++;
    const canvas = document.createElement('canvas');
    canvas.transferToImageBitmap = () => ({
      width: canvas.width,
      height: canvas.height,
      close() {
        assert(this.width);
        this.width = this.height = 0;
        closed++;
      },
    });
    return canvas;
  };
  const cache = createCanvasCache(document);
  const render = (scale) => {
    const p = plate(50, scale);
    return cache.plate(p.view(), 3, p.bytes, contexts, (i, n) =>
      p.bytes.toString('utf8', i, i + n),
    );
  };
  cache.begin(50);
  assert(render(0.125));
  assert(render(0.3));
  assert(render(0.125));
  assert.equal(allocations, 1);
  const first = draws[0].args[0],
    second = draws[1].args[0];
  assert.notEqual(first, second);
  assert.notEqual(first.height, second.height);
  assert.equal(first, draws[2].args[0]);
  cache.begin(30000);
  assert.equal(closed, 0);
  assert(render(0.3));
  cache.begin(31500);
  assert.equal(first.width, 0);
  assert(second.width);
  assert.equal(closed, 1);
  document.fonts.dispatchEvent(new Event('loadingdone'));
  assert.equal(second.width, 0);
  assert.equal(closed, 2);
  assert(render(0.3));
  assert.equal(allocations, 1);
});

test('a failed bitmap transfer returns the packet for native drawing and falls back to canvases', () => {
  const { document, contexts, draws } = scene();
  let attempts = 0;
  document.createTileCanvas = () => ({
    ...document.createElement('canvas'),
    transferToImageBitmap() {
      attempts++;
      throw Error('unavailable');
    },
  });
  const cache = createCanvasCache(document);
  const p = plate(50);
  const run = () =>
    cache.plate(p.view(), 3, p.bytes, contexts, (i, n) => p.bytes.toString('utf8', i, i + n));
  assert.equal(run(), 0);
  assert.equal(draws.length, 0);
  assert(run());
  assert(run());
  assert.equal(attempts, 1);
  assert.equal(draws[0].args[0], draws[1].args[0]);
  assert.equal(typeof draws[0].args[0].getContext, 'function');
});

test('worker counters share advances only with the loaded game face and exact formats', () => {
  const fonts = new EventTarget();
  const gameFont = { status: 'loaded' };
  fonts.size = 1;
  fonts.has = (face) => face === gameFont;
  const cache = createCanvasCache({ fonts, gameFont });
  const seen = [];
  const ctx = {
    measureText(text) {
      seen.push(text);
      return { width: text.length };
    },
  };
  function width(text, size = 12, c = cache) {
    const bytes = Buffer.from(text);
    assert.equal(c.width(ctx, size, bytes, 0, bytes.length, () => text), text.length);
    assert.equal(bytes.toString(), text);
  }
  const lines = [
    'entities 23/812/2/3/1732 new/chg/del/unk/total',
    '123 ctxs (23m pxls)',
    '23341 KB - 2560x1440 - 0.1/5.9/12.2 ms (min/avg/max) - 165.1 fps',
  ];
  for (const line of lines) {
    width(line);
    width(line.replace(/\d/g, '0'));
  }
  assert.deepEqual(seen, lines);
  width('1024 ctxs (23m pxls)');
  width('123 ctxs (23m pxls)', 14);
  width('444 ctxs (23m pxls)', 14);
  width('987 ctxs (23m pxls) extra');
  width('123 ctxs (23m pxls) extra');
  assert.equal(seen.length, 8);
  fonts.dispatchEvent(new Event('loading'));
  width('456 ctxs (23m pxls)');
  fonts.size = 2;
  fonts.dispatchEvent(new Event('loadingdone'));
  width('456 ctxs (23m pxls)');
  width('789 ctxs (23m pxls)');
  const page = createCanvasCache({});
  width('456 ctxs (23m pxls)', 12, page);
  width('789 ctxs (23m pxls)', 12, page);
  assert.equal(seen.length, 13);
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

test('a path run retains native paint order and winding without repeated writes', () => {
  const b = buffer();
  for (const [id, alpha, r] of [
    [1, 0.75, 202],
    [2, 0.75, 202],
    [3, 0.25, 80],
    [4, 2, 80],
  ]) {
    b.command(25, 0, 1);
    b.command(25, 0, alpha);
    b.command(21, 0, r, 1, 2);
    b.command(10, 0, id, id & 1);
  }
  const stats = {},
    cache = createMobCache({}, stats);
  let paints = [],
    changes = 0,
    alphas = 0,
    alpha,
    rgb;
  const ctx = {
    set fillStyle(value) {
      changes++;
      rgb = value;
    },
    set globalAlpha(value) {
      alphas++;
      alpha = value;
    },
    fill(path, rule) {
      paints.push([path, rule, alpha, rgb]);
    },
  };
  const draw = () =>
    cache.fills(b.view(), 3, ctx, [null, 1, 2, 3, 4], (r, g, b) => [r, g, b].join(' '));
  assert.equal(draw(), 108);
  assert.equal(stats.pathRunFills, 3);
  assert.equal(changes, 2);
  assert.equal(alphas, 2);
  assert.deepEqual(paints, [
    [1, 'nonzero', 0.75, '202 1 2'],
    [2, 'evenodd', 0.75, '202 1 2'],
    [3, 'nonzero', 0.25, '80 1 2'],
  ]);
  b.bytes[3 + 36 + 27] = 1;
  assert.equal(draw(), 36);
  b.bytes[3 + 31] = 5;
  assert.equal(draw(), 0);
});

test('new path construction keeps conservative bounds and stops at the next handle', () => {
  const stats = {},
    cache = createMobCache({}, stats);
  const calls = [];
  const path = {
    moveTo: (...p) => calls.push(['move', ...p]),
    lineTo: (...p) => calls.push(['line', ...p]),
    quadraticCurveTo: (...p) => calls.push(['curve', ...p]),
    closePath: () => calls.push(['close']),
  };
  const b = buffer();
  b.command(63, 11, 2, 3);
  b.command(64, 11, 4, 5);
  b.command(68, 11, 6, 7, 9, 8);
  b.command(70, 11);
  b.command(63, 11, -5, 2);
  cache.invalidate(11, 61);
  assert.equal(cache.append(b.view(), 3, 11, path), 52);
  assert.equal(stats.pathRunBytes, 52);
  assert.equal(cache.insideCell(11), true);
  assert.deepEqual(calls, [['move', 2, 3], ['line', 4, 5], ['curve', 6, 7, 9, 8], ['close']]);
  b.bytes.writeFloatLE(-0.5, 3 + 26 + 5);
  cache.invalidate(11, 61);
  cache.append(b.view(), 3, 11, path);
  assert.equal(cache.insideCell(11), false);
  b.bytes[3 + 13 + 1] = 12;
  cache.invalidate(11, 61);
  assert.equal(cache.append(b.view(), 3, 11, path), 13);
  assert.equal(
    cache.append(new DataView(b.view().buffer, b.view().byteOffset, 15), 3, 11, path),
    0,
  );
  cache.invalidate(11, 62);
  assert.equal(cache.append(b.view(), 3, 11, path), 0);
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
  // A repeated opaque number can share an image, the fading one must
  // keep its separate stroke/fill. A lost image must not flash blank.
  const stats = { hudTextBuilds: 0, hudTextHits: 0 };
  let tile;
  ctx.textBaseline = 'alphabetic';
  ctx.drawImage = (src) => {
    tile = src;
  };
  ctx.measureText = () => ({
    actualBoundingBoxLeft: 18,
    actualBoundingBoxRight: 18,
    actualBoundingBoxAscent: 24,
    actualBoundingBoxDescent: 6,
  });
  const run = (time) => {
    cache.begin(time);
    ctx.globalAlpha = 1;
    draws.length = 0;
    cache.hudRun(view, 3, new Uint8Array(view.buffer), contexts, 36, decode, null, stats);
  };
  run(1000);
  assert.equal(stats.hudTextHits, 0);
  run(1010);
  assert.equal(stats.hudTextHits, 1);
  assert.deepEqual(draws, [
    ['22', 0.5],
    ['22', 0.5],
  ]);
  run(1020);
  assert.equal(stats.hudTextBuilds, 1);
  // The same text at a different subpixel origin needs its own raster.
  const original = tile;
  const matrix = 3 + 5 + 9 + 5;
  const shift = (time, scale, x) => {
    view.setFloat32(matrix, scale, true);
    view.setFloat32(matrix + 12, scale, true);
    view.setFloat32(matrix + 16, x, true);
    run(time);
  };
  shift(1021, 1, 100.25);
  shift(1022, 1, 100.25);
  const quarter = tile;
  assert.notEqual(quarter, original);
  shift(1023, 1, 100.5);
  shift(1024, 1, 100.5);
  assert.notEqual(tile, quarter);
  shift(1025, 1, 100.25);
  assert.equal(tile, quarter);
  shift(1026, 0.15, 100);
  assert.equal(tile, original);
  tile.oncontextlost();
  assert.equal(tile.width, 0);
  run(1030);
  assert.equal(stats.hudTextBuilds, 4);
  cache.begin(17000);
  assert.equal(quarter.width, 0);
  // Only two expired labels are released per sweep.
  assert.notEqual(tile.width, 0);
  cache.begin(18000);
  assert.equal(tile.width, 0);

  // The boss name keeps the same 2x source as it grows past 42px.
  // Translation, scale and opacity still come from this frame's commands.
  const sample = [];
  stats.mode = 'direct';
  ctx.drawImage = (src, ...rect) => sample.push([src, ...rect]);
  function pulse(scale, time) {
    view.setFloat32(3 + 5 + 9 + 5, scale, true);
    view.setFloat32(3 + 5 + 9 + 17, scale, true);
    run(time);
  }
  pulse(1.2, 18100);
  assert.equal(sample.length, 0);
  pulse(1.25, 18120);
  pulse(1.5, 18140);
  assert.equal(sample.length, 2);
  const [first, second] = sample;
  assert.equal(first[0], second[0]);
  assert.equal(first[3], (first[0].width * 1.25) / 2);
  assert.equal(second[3], (first[0].width * 1.5) / 2);
  assert.equal(stats.hudTextBuilds, 5);
  pulse(2.1, 18160);
  assert.equal(sample.length, 2);
  assert.deepEqual(draws.slice(0, 2), [['36', 1], ['36', 1]]);
  cache.begin(35000);
  assert.equal(first[0].width, 0);
});

test('ET damage values share two alpha-correct planes across font sizes and expire together', () => {
  const { document, contexts, main } = scene();
  const cache = createCanvasCache(document, undefined, true);
  const stats = { mode: 'direct', hudTextHits: 0, hudTextBuilds: 0 };
  const images = [],
    paints = [];
  contexts[4] = {};
  const ctx = (contexts[2] = {
    ...main,
    textBaseline: 'alphabetic',
    save() {},
    restore() {},
    strokeText(t) {
      paints.push(t);
    },
    fillText(t) {
      paints.push(t);
    },
    drawImage(src, ...rect) {
      images.push({ src, rect, alpha: this.globalAlpha });
    },
    measureText() {
      return {
        actualBoundingBoxLeft: 54,
        actualBoundingBoxRight: 54,
        actualBoundingBoxAscent: 30,
        actualBoundingBoxDescent: 6,
      };
    },
  });
  let decodes = 0;
  function draw(time, size, alpha, text = '236196', red = 54) {
    const b = buffer();
    const op = (code, ...args) => b.command(code, 2, ...args);
    op(3);
    b.command(42, 4, size);
    op(6, 0.125, 0, 0, 0.125, 100, 150);
    op(42, size);
    op(45, 1);
    op(44, 1);
    op(43, 1);
    op(42, size);
    op(33, size * 0.12);
    op(22, 0, 0, 0);
    op(21, red, 255, 231);
    op(41, 0, 0, text);
    op(40, 0, 0, text);
    op(14);
    op(4);
    cache.begin(time);
    ctx.globalAlpha = alpha;
    const view = b.view();
    assert.equal(
      cache.hudRun(
        view,
        3,
        new Uint8Array(view.buffer),
        contexts,
        size,
        (p, n) => {
          decodes++;
          return Buffer.from(view.buffer, p, n).toString();
        },
        null,
        stats,
      ),
      view.byteLength - 3,
    );
  }
  draw(10, 48, 1);
  draw(20, 47, 0.75);
  const warmDecodes = decodes;
  draw(30, 36, 0.25);
  assert.equal(decodes, warmDecodes);
  assert.deepEqual(paints, ['236196', '236196']);
  assert.equal(stats.damageTextHits, 2);
  assert.equal(stats.hudTextBuilds, 1);
  assert.equal(images.length, 4);
  const src = images[0].src;
  assert.ok(images.every((x) => x.src === src));
  assert.deepEqual(
    images.map((x) => x.alpha),
    [0.75, 0.75, 0.25, 0.25],
  );
  assert.deepEqual(
    images.map((x) => x.rect[1]),
    [0, src.height / 2, 0, src.height / 2],
  );
  assert.deepEqual(images[0].rect.slice(4), images[1].rect.slice(4));
  assert.equal(images[2].rect[6], (src.width * 0.125 * 36) / 24);
  draw(40, 32, 0.5, 'Miss');
  assert.deepEqual(paints.slice(-2), ['Miss', 'Miss']);
  cache.begin(6000);
  assert.equal(src.width, 0);

  // On a cold HUD tile the recorder's synchronous measureText would
  // discard the whole command stream. Exercise the next cache insertion.
  let measured = 0;
  const raw = (ctx.hudSource = {
    saved: 0,
    save() {
      this.saved++;
    },
    restore() {
      this.saved--;
    },
    measureText(text) {
      assert.equal(this.saved, 1);
      assert.equal(this.font, ctx.font);
      assert.equal(this.textAlign, 'center');
      assert.equal(this.textBaseline, 'alphabetic');
      assert.equal(this.direction, 'rtl');
      assert.equal(text, '381');
      measured++;
      return metrics();
    },
  });
  const metrics = ctx.measureText;
  ctx.direction = 'rtl';
  ctx.measureText = () => assert.fail('HUD packet forced into synchronous replay');
  draw(6010, 36, 0.8, '381');
  draw(6020, 36, 0.8, '381');
  draw(6030, 36, 0.8, '381');
  assert.equal(measured, 1);
  assert.equal(raw.saved, 0);
  assert.equal(stats.hudTextBuilds, 2);
  delete ctx.hudSource;
  ctx.measureText = metrics;
  const original = images.at(-1).src;
  draw(6040, 36, 0.8, '0381');
  draw(6050, 36, 0.8, '0381');
  assert.notEqual(images.at(-1).src, original);
  draw(6060, 36, 0.8, '381', 13);
  draw(6070, 36, 0.8, '381', 13);
  assert.notEqual(images.at(-1).src, original);
  draw(6080, 36, 0.8, '381');
  assert.equal(images.at(-1).src, original);
  original.oncontextlost();
  draw(6090, 36, 0.8, '381');
  assert.notEqual(images.at(-1).src, original);
  assert.equal(original.width, 0);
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
  const submitted = [];
  main.save =
    main.restore =
    main.setTransform =
      () => assert.fail('GPU shadow changed the canvas state');
  const queue = {
    preservesState: true,
    threshold: 0,
    start: () => true,
    end() {},
    add(...args) {
      submitted.push([args[4], args[8]]);
    },
  };
  assert.equal(mobs.shadows(packet.view(), 3, contexts, queue), used);
  assert.deepEqual(submitted, [
    [10, 0.5],
    [60, 0.25],
  ]);
  assert.equal(main.globalAlpha, 1);
  packet.bytes.writeFloatLE(0.12, 3 + 23);
  assert.equal(mobs.shadows(packet.view(), 3, contexts), 0);
});

function vectorGroup(scale, path = 0, paint = 111, offset = 0) {
  const packet = buffer();
  const op = (code, ...args) => packet.command(code, 0, ...args);
  op(3);
  op(6, scale, 0, 0, scale, 150, 100);
  op(21, paint, 14, 33);
  if (path) op(10, path, 1);
  else {
    // A layout not in any species list. Its geometry is deliberately
    // offset from the pivot to catch centered/cropped raster shortcuts.
    op(14);
    op(26, offset, 0);
    op(27, offset + 36, 12);
    op(29, offset + 38, 14, offset + 9, 20, offset, 18);
    op(15);
    op(8);
  }
  op(14);
  op(4);
  return packet.view();
}

function mobScene(limit) {
  const { document, main, contexts, draws } = scene();
  main.save = main.restore = () => {};
  const stats = {},
    cache = createMobCache(document, stats, limit);
  const draw = (v, play = () => {}) => cache.draw(v, 3, contexts, play);
  return { cache, stats, draws, draw, main, contexts };
}

test('private worker pose surfaces reset on reuse and keep nested or clipped saves', () => {
  const { document, main, contexts } = scene();
  main.save = main.restore = () => {};
  document.createTileCanvas = () => {};
  const stats = {};
  const cache = createMobCache(document, stats, 64 * 64);
  let old;
  function play(p, length, x, y, data) {
    const ctx = contexts[0];
    assert.equal(data[p], 6);
    assert.equal(data[p + length - 5], 14);
    if (old) {
      assert.equal(ctx, old);
      assert.equal(ctx.globalAlpha, 1);
      assert.equal(ctx.lineJoin, 'miter');
      assert.equal(ctx.lineWidth, 1);
    }
    old = ctx;
    ctx.globalAlpha = 0.4;
    ctx.lineJoin = 'round';
    ctx.lineWidth = 22;
  }
  for (let i = 0; i < 2; i++) {
    const packet = vectorGroup(0.8, 0, 111 + i);
    cache.begin(true, i * 10000);
    assert.equal(cache.draw(packet, 3, contexts, play), 0);
    cache.begin(true, i * 10000 + 1);
    assert.ok(cache.draw(packet, 3, contexts, play) > 0);
  }
  assert.equal(stats.mobRecycled, 1);
  for (const nest of [false, true]) {
    const out = buffer(),
      op = (n, ...args) => out.command(n, 0, ...args);
    op(3);
    op(6, 1, 0, 0, 1, 0, 0);
    op(21, 50, 51, 52);
    op(14);
    op(26, 0, 0);
    op(27, 10, 10);
    if (nest) op(3);
    else op(12);
    op(8);
    if (nest) op(4);
    op(14);
    op(4);
    assert.equal(cache.discover(out.view(), 3).flat, false);
  }
});

test('a rigid close-up reuses its material under zoom, obeys path invalidation and ages out', () => {
  const { cache, stats, contexts } = mobScene();
  stats.motionState = 'ready';
  const box = new DataView(new ArrayBuffer(16));
  box.setFloat32(8, 108, true);
  box.setFloat32(12, 99, true);
  function render(scale, play = () => {}) {
    const v = vectorGroup(scale, 42);
    return cache.rigid(new DataView(v.buffer, v.byteOffset + 3, v.byteLength - 3), contexts, play);
  }
  cache.invalidate(42, 61);
  cache.invalidate(42, 65, box, 0);
  cache.begin(true, 0);
  const first = render(5.7).frame;
  assert.equal(first.width, 768);
  const version = first.canvas.sceneVersion;
  cache.begin(true, 500);
  assert.equal(render(4.2, assert.fail).frame, first);
  assert.equal(stats.mobPixels, 768 ** 2);
  cache.invalidate(42, 62);
  cache.begin(true, 1000);
  assert.equal(render(5.7, assert.fail), undefined);
  cache.invalidate(42, 61);
  cache.invalidate(42, 65, box, 0);
  cache.begin(true, 1100);
  const replacement = render(5.7).frame;
  assert.ok(replacement.canvas !== first.canvas || replacement.canvas.sceneVersion > version);
  cache.begin(false, 30000);
  assert.equal(replacement.canvas.width, 768);
  cache.begin(false, 31500);
  assert.equal(stats.mobPixels, 0);
});

test('new native vector programs learn on late frames, reuse zoom tiers and expire gradually', () => {
  const { cache, stats, draws, draw } = mobScene();
  const small = vectorGroup(0.45, 0, 111, 175);
  cache.begin(true, 0);
  assert.equal(draw(small), 0);
  assert.ok(draw(small) > 0);
  const image = draws[0].args[0];
  assert.ok(draws[0].args[1] > 165);
  for (const [i, scale] of [2.5, 0.47, 2.47, 0.45].entries()) {
    cache.begin(true, 1000 + i * 400);
    assert.ok(draw(vectorGroup(scale, 0, 111, 175)) > 0);
  }
  assert.equal(draws.at(-1).args[0], image);
  assert.notEqual(draws[1].args[0], image);
  assert.equal(stats.mobPrograms, 1);
  assert.equal(stats.mobBuilds, 2);
  assert.equal(stats.mobCreated, 2);
  assert.equal(stats.mobHits, 3);
  cache.begin(false, 24000);
  assert.ok(image.width);
  for (let i = 0; i < 8; i++) {
    cache.begin(false, 24000 + i);
    const v = vectorGroup(0.4, 0, 15 + i);
    draw(v);
    assert.ok(draw(v) > 0);
  }
  cache.begin(false, 60000);
  assert.equal(stats.mobEvicted, 4);
  cache.begin(false, 60001);
  assert.equal(stats.mobEvicted, 4);
  for (let i = 1; i <= 4; i++) cache.begin(false, 60000 + i * 250);
  assert.equal(stats.mobPixels, 0);
  assert.equal(stats.mobSurfaces, 0);
  assert.equal(image.width, 0);
});

test('path edits retire only dependent programs and never reuse old pixels', () => {
  const { cache, stats, draw, draws } = mobScene();
  const points = new DataView(new ArrayBuffer(16));
  points.setFloat32(8, 42, true);
  points.setFloat32(12, 23, true);
  for (const id of [11, 22]) {
    cache.invalidate(id, 61);
    cache.invalidate(id, 65, points, 0);
    cache.begin(false, 1);
    const v = vectorGroup(1, id);
    assert.equal(draw(v), 0);
    assert.ok(draw(v) > 0);
  }
  const preserved = draws.at(-1).args[0];
  cache.invalidate(11, 62);
  cache.begin(true, 5);
  assert.ok(draw(vectorGroup(1, 22), assert.fail) > 0);
  assert.equal(draws.at(-1).args[0], preserved);
  assert.equal(draw(vectorGroup(1, 11)), 0);
  assert.equal(stats.mobInvalidated, 1);
  assert.equal(stats.mobHits, 1);
});

test('saturated zoom cache pins the current tier and never overcommits or clears hot entries', () => {
  const { cache, stats, draw, draws } = mobScene(32 * 32);
  cache.begin(false, 0);
  const a = vectorGroup(0.4);
  draw(a);
  draw(a);
  const first = draws[0].args[0];
  cache.begin(false, 12000);
  assert.ok(draw(vectorGroup(0.09)) > 0);
  assert.equal(draws.at(-1).args[0], first);
  const b = vectorGroup(0.45, 0, 33);
  draw(b);
  assert.equal(draw(b), 0);
  assert.ok(first.width);
  assert.equal(stats.mobPeakPixels, 32 * 32);
  assert.equal(stats.mobCreated, 1);
});

test('discovery rejects incomplete, state-dependent and foreign-canvas instructions', () => {
  const { cache, draw, stats } = mobScene();
  cache.begin();
  const v = vectorGroup(1);
  const truncated = new DataView(v.buffer, v.byteOffset, v.byteLength - 1);
  assert.equal(draw(truncated, assert.fail), 0);
  v.setUint32(4, 3, true);
  assert.equal(draw(v, assert.fail), 0);
  v.setUint32(4, 0, true);
  v.setUint8(3 + 5 + 29, 22);
  assert.equal(draw(v, assert.fail), 0);
  assert.equal(stats.mobPrograms, 0);
});

test('an ordered run of shadows writes opacity once and restores state', () => {
  const { cache, main, contexts, stats, draws } = mobScene();
  const packet = buffer();
  for (let i = 0; i < 400; i++) {
    packet.command(3, 0);
    packet.command(25, 0, 0.5);
    packet.command(6, 0, 0.5, 0, 0, 0.5, i, 80);
    packet.command(36, 0, 7, 0, 0, 9, 9, -60, -60, 120, 120);
    packet.command(14, 0);
    packet.command(4, 0);
  }
  main.restore = () => {
    main.globalAlpha = 1;
  };
  assert.equal(cache.shadows(packet.view(), 3, contexts), 400 * 94);
  assert.equal(stats.shadowAlphaWrites, 1);
  assert.equal(stats.shadowRuns, 1);
  assert.equal(draws.length, 400);
  assert.equal(main.globalAlpha, 1);
});

test('dense plate and shadow queues preserve order including on GPU failure', () => {
  let fail = false;
  const seen = [];
  const { batch, main, jobs, contexts, draws } = scene('webgl2', () => ({
    rectangles(ctx, sources, ids, data, count) {
      if (fail) return false;
      seen.push([count, ids[0], data[4], data[15], data[10]]);
      return true;
    },
  }));
  const r = batch.rectangles;
  assert.equal(r.start(main, 1), false);
  jobs.shift()();
  for (const layer of [0, 1]) {
    assert.equal(r.start(main, layer), true);
    for (let j = 0; j < 100; j++) r.add(contexts[7].canvas, 7 * layer, 9, 9, j, 10, 90, 80, 1);
    r.end(main);
  }
  assert.deepEqual(seen, [
    [100, 0, 45, 46, 1],
    [100, 7, 45, 46, 1],
  ]);
  assert.equal(batch.stats.gpuPlates, 100);
  assert.equal(batch.stats.gpuShadows, 100);
  fail = true;
  r.start(main, 1);
  for (let j = 0; j < 80; j++) r.add(contexts[7].canvas, 7, 9, 9, j, 10, 90, 80, 0.5);
  r.end(main);
  assert.equal(draws.length, 80);
  assert.equal(draws[79].args[5], 79);
  assert.equal(draws[79].alpha, 0.5);
});

test('changing health reuses immutable text but preserves live red and green endpoints', () => {
  const { main, document, contexts, draws } = scene();
  const cache = createCanvasCache(document),
    stats = {};
  const ends = [];
  main.moveTo = main.stroke = () => {};
  main.lineTo = (x) => ends.push(x);
  for (const health of [37, 15, -5, 10, 50]) {
    const packet = plate(health);
    if (health !== 50) packet.bytes.writeFloatLE(42, 3 + 114);
    assert.ok(
      cache.plate(
        packet.view(),
        3,
        packet.bytes,
        contexts,
        (p, n) => packet.bytes.toString('utf8', p, p + n),
        stats,
      ) > 0,
    );
  }
  assert.deepEqual(ends, [50, 42, 37, 50, 42, 15, 50, 42, -5, 50, 42, 10]);
  assert.equal(stats.damagedPlates, 4);
  assert.equal(draws[0].args[0], draws[3].args[0]);
  assert.notEqual(draws[0].args[0], draws[4].args[0]);
  cache.begin(31000);
  assert.equal(draws[0].args[0].width, 0);
  assert.equal(cache.plateRun(plate(50).view(), 3, contexts, stats), 0);
});

test('many full plates share a single state scope and send only their dense tail to the GPU', () => {
  const { main, document, contexts, draws, jobs, batch } = scene('webgl2', () => ({
    rectangles(ctx, sources, ids, data, count) {
      assert.equal(count, 184);
      assert.equal(data[10], 1);
      assert.equal(ids[0], 0);
      return true;
    },
  }));
  const cache = createCanvasCache(document),
    p = plate(50),
    stats = batch.stats;
  cache.plate(p.view(), 3, p.bytes, contexts, (pos, n) => p.bytes.toString('utf8', pos, pos + n));
  const data = p.bytes.subarray(3, p.view().byteLength);
  const sep = Buffer.alloc(9);
  sep[0] = 25;
  sep.writeFloatLE(1, 5);
  const raw = Buffer.concat(Array.from({ length: 200 }, () => [data, sep]).flat());
  const view = new DataView(raw.buffer, raw.byteOffset, raw.length);
  batch.rectangles.start(main, 0);
  jobs.shift()();
  let transforms = 0;
  main.setTransform = () => transforms++;
  assert.equal(cache.plateRun(view, 0, contexts, stats, batch.rectangles), raw.length - 9);
  assert.equal(stats.gpuPlates, 184);
  assert.equal(draws.length, 17);
  assert.equal(stats.plates, 200);
  assert.equal(transforms, 2);
});

test('a larger fallback stays drawable under pressure when the smaller tier cannot fit', () => {
  const { cache, draws, draw, stats } = mobScene(96 * 96);
  cache.begin(false, 0);
  draw(vectorGroup(1.2));
  draw(vectorGroup(1.2));
  const image = draws.at(-1).args[0];
  assert.equal(image.width, 96);
  cache.begin(false, 13000);
  assert.ok(draw(vectorGroup(0.15)) > 0);
  assert.equal(draws.at(-1).args[0], image);
  assert.equal(image.width, 96);
  assert.equal(stats.mobEvicted, 0);
  assert.equal(stats.mobTierFallbacks, 1);
});

test('a geometry-key collision retains both designs, including at the same color and scale', () => {
  const { cache, draws, draw, stats } = mobScene();
  const a = vectorGroup(1),
    b = vectorGroup(1);
  b.setFloat32(3 + 5 + 29 + 8 + 5 + 13 + 13 + 5, 44, true);
  for (const v of [a, b]) {
    cache.begin();
    assert.equal(draw(v), 0);
    assert.ok(draw(v) > 0);
  }
  assert.notEqual(draws[0].args[0], draws[1].args[0]);
  for (const v of [a, b]) assert.ok(draw(v, assert.fail) > 0);
  assert.equal(stats.mobBuilds, 2);
  assert.equal(stats.mobHits, 2);
  cache.begin(false, performance.now() + 65000);
  cache.begin(false, performance.now() + 66000);
  assert.equal(stats.mobProgramBytes, 0);
});

test('a new body with animated translucent wing pairs shares its static raster across poses', () => {
  const { cache, draws, draw, stats } = mobScene();
  const packet = (angle) => {
    const stream = buffer();
    const op = (code, ...args) => stream.command(code, 0, ...args);
    op(3);
    op(21, 100, 80, 60);
    op(14);
    op(6, 1, 0, 0, 1, 40, 50);
    op(31, 0, 0, 15, 0, 2 * Math.PI, false);
    op(8);
    op(25, 0.5);
    op(21, 255, 255, 255);
    for (const sign of [-1, 1]) {
      const a = Math.cos(angle),
        b = sign * Math.sin(angle);
      op(14);
      op(6, a, b, -b, a, 40, 50);
      op(32, 0, sign * 8, 14, 4, 0, 0, 2 * Math.PI, false);
      op(8);
    }
    op(25, 1);
    op(14);
    op(4);
    return stream.view();
  };
  cache.begin();
  assert.equal(draw(packet(0)), 0);
  assert.ok(draw(packet(0)) > 0);
  cache.begin();
  assert.ok(draw(packet(0.5)) > 0);
  assert.equal(draws[0].args[0], draws[2].args[0]);
  assert.notEqual(draws[1].args[0], draws[3].args[0]);
  assert.equal(stats.mobBuilds, 3);
});

test('mixed plates reuse damaged layouts without reusing health values or reordering GPU tiles', () => {
  const { document, contexts, main } = scene();
  const cache = createCanvasCache(document);
  const stats = { plates: 0 },
    events = [];
  main.moveTo = main.stroke = () => {};
  main.lineTo = (x, y) => events.push([x, y]);
  for (const health of [50, 5]) {
    const p = plate(health);
    cache.plate(
      p.view(),
      3,
      p.bytes,
      contexts,
      (pos, n) => p.bytes.toString('utf8', pos, pos + n),
      stats,
    );
  }
  events.length = 0;
  main.drawImage = () => events.push('text');
  const rects = {
    threshold: 0,
    start: () => true,
    add() {
      events.push('tile');
    },
    end() {
      events.push('flush');
    },
  };
  const changed = plate(17);
  changed.bytes.writeFloatLE(29, 3 + 114);
  const sep = Buffer.alloc(9);
  sep[0] = 25;
  sep.writeFloatLE(1, 5);
  const data = (p) => p.bytes.subarray(3, p.view().byteLength);
  const raw = Buffer.concat([data(plate(50)), sep, data(changed)]);
  const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  assert.equal(cache.plateRun(v, 0, contexts, stats, rects), v.byteLength);
  assert.deepEqual(events, ['tile', 'flush', [156.25, 70], [153.625, 70], [152.125, 70], 'text']);
  assert.equal(stats.damagedPlates, 2);
  changed.bytes.writeFloatLE(60, 3 + 114);
  assert.equal(cache.plateRun(changed.view(), 3, contexts, stats), 0);
  changed.bytes.writeFloatLE(40, 3 + 114);
  changed.bytes[changed.bytes.indexOf('传说')] ^= 1;
  assert.equal(cache.plateRun(changed.view(), 3, contexts, stats), 0);
});

test('dense native groups batch in painter order and stop before an unknown command', () => {
  const calls = [];
  const { batch, contexts, main, draws, document, jobs } = scene('webgl2', () => ({
    bodies(ctx, frames, d, count) {
      calls.push({
        count,
        left: d[4],
        right: d[(count - 1) * 11 + 4],
        first: frames[0],
        last: frames[count - 1],
      });
      return true;
    },
  }));
  main.save = main.restore = () => {};
  const cache = createMobCache(document, batch.stats);
  const v = vectorGroup(0.5);
  cache.begin();
  const draw = (packet, start) => cache.draw(packet, start, contexts, () => {}, batch.bodies);
  assert.equal(draw(v, 3), 0);
  batch.bodies.start(main);
  jobs.shift()();
  const group = Buffer.from(v.buffer, v.byteOffset + 3, v.byteLength - 3);
  const raw = Buffer.concat([...Array(80).fill(group), Buffer.from([17, 0, 0, 0, 0])]);
  for (let j = 0; j < 80; j++) raw.writeFloatLE(50 + j, group.length * j + 26);
  assert.equal(draw(new DataView(raw.buffer, raw.byteOffset, raw.length), 0), 80 * group.length);
  assert.equal(batch.stats.gpuBodies, 64);
  assert.equal(draws.length, 16);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].count, 64);
  assert.equal(calls[0].right - calls[0].left, 63);
  assert.equal(calls[0].first, calls[0].last);
});

test('body batch failure restores off-centre rotations and overlay order through Canvas', () => {
  const { batch, main, jobs } = scene('webgl2', () => ({
    bodies() {
      throw Error('context lost');
    },
  }));
  const { bodies } = batch,
    calls = [];
  main.setTransform = (...m) => calls.push(m);
  main.drawImage = (img, ...r) => calls.push([img, ...r]);
  bodies.start(main);
  jobs.shift()();
  assert.ok(bodies.start(main));
  for (let i = 0; i < 8; i++)
    bodies.add({ width: 32, x: 10, y: -20, side: 40, canvas: i }, 0, 0.5, 90, 50);
  bodies.end(main);
  assert.equal(batch.stats.mobBatchFallbacks, 1);
  for (let i = 0; i < 8; i++) {
    const [a, b, c, d, x, y] = calls[i * 2];
    assert.ok(Math.abs(b - 0.5) < 1e-6 && Math.abs(c + 0.5) < 1e-6);
    assert.deepEqual([a, d, x, y], [0, 0, 90, 65]);
    assert.deepEqual(calls[i * 2 + 1], [i, -20, -20, 40, 40]);
  }
  assert.equal(bodies.start(main), false);
});

test('auto chooses by end-to-end frame time independently for two crowd sizes', () => {
  const { batch, main, jobs } = scene('auto', () => ({ bodies: () => true }));
  const { bodies } = batch;
  const f = { width: 32, x: -10, y: -10, side: 20 };
  let now = 0;
  bodies.note(main, 400);
  jobs.shift()();
  for (const size of [400, 900]) {
    bodies.note(main, size);
    batch.frame((now += 15));
    for (let i = 0; i < 48; i++) {
      const gpu = bodies.start(main);
      if (gpu) {
        for (let j = 0; j < 300; j++) bodies.add(f, 1, 0, 120, 120);
        bodies.end(main);
      }
      bodies.note(main, size);
      batch.frame((now += gpu === (size === 400) ? 11 : 18));
    }
    assert.equal(batch.stats.bodyBackend, size === 400 ? 'gpu' : 'canvas');
  }
  // A previously selected tier may cease to fit if the active poses change.
  bodies.note(main, 400);
  batch.frame((now += 15));
  assert.equal(batch.stats.bodyBackend, 'gpu');
  for (let i = 0; i < 32; i++) {
    bodies.note(main, 400);
    batch.frame((now += 15));
  }
  assert.equal(batch.stats.bodyBackend, 'canvas');
});

test('compact plates are scoped to one native submission and keep paint order', () => {
  const { document, contexts, draws } = scene();
  document.fonts = new EventTarget();
  const cache = createCanvasCache(document),
    stats = { plates: 0 };
  const heap = new ArrayBuffer(5 * 1024 * 1024);
  const f = new Float32Array(heap),
    w = new Uint32Array(heap),
    u = new Uint8Array(heap);
  const program = createPlatePrograms(
    { HEAPU8: u, HEAPU32: w, HEAPF32: f, HEAPF64: new Float64Array(heap) },
    stats,
    true,
    () => cache,
  );
  const ctx = 1024,
    owner = 2048,
    desc = 4096,
    base = 8192,
    header = 4648944 >>> 2;
  const a = ctx >>> 2,
    b = owner >>> 2,
    c = desc >>> 2;
  f[a] = f[a + 3] = 0.125;
  f[a + 4] = 150;
  f[a + 5] = 60;
  w[a + 12] = w[a + 13] = 1;
  f[a + 15] = 7;
  w[a + 16] = 0x75ffffff;
  w[a + 17] = 0x34dd;
  w[a + 43] = 0x3ff00000;
  f[b] = f[b + 1] = f[b + 3] = 1;
  w[b + 15] = w[b + 39] = w[c + 17] = 0xffffff;
  f[b + 18] = 16;
  f[b + 42] = 14;
  f[b + 17] = f[b + 41] = 0.12;
  u.set(Buffer.from('蜜蜂'), owner + 48);
  u.set(Buffer.from('传说'), owner + 144);
  u[owner + 59] = u[owner + 155] = 6;
  f[c] = 1;
  f[c + 2] = 10;
  f[c + 3] = 100;
  f[c + 4] = 80;
  w[c + 5] = 65537;
  w[c + 9] = w[c + 14] = 123;
  f[c + 18] = -4;
  u[desc + 44] = 1;
  u[desc + 64] = 2;
  u[desc + 84] = 1;
  const full = plate(50);
  const raw = full.bytes.subarray(3, full.view().byteLength);
  const separator = Buffer.alloc(9);
  separator[0] = 25;
  separator.writeFloatLE(1, 5);
  const seed = Buffer.concat([raw, separator]);
  assert.equal(seed.length, 538);
  assert.ok(
    cache.plate(
      full.view(),
      3,
      full.bytes,
      contexts,
      (p, n) => full.bytes.toString('utf8', p, p + n),
      stats,
    ),
  );
  w[header] = 7;
  w[header + 1] = 4096;
  w[header + 2] = base;
  const enter = () => program.enter(ctx, owner, desc);
  assert.equal(enter(), 0);
  program.begin();
  assert.equal(enter(), -1);
  u.set(seed, base + w[header]);
  w[header] += seed.length;
  program.leave(owner);
  assert.equal(stats.plateSeeds, 1);
  const start = w[header];
  for (const x of [250, 410]) {
    f[a + 4] = x;
    assert.equal(enter(), 1);
    assert.equal(f[a + 10], x);
  }
  assert.equal(w[header], start + 32);
  assert.equal(stats.plateBytesSaved, 2 * (seed.length - 16));
  const v = new DataView(heap, base, w[header]);
  assert.equal(cache.plateRun(v, 7, contexts, stats, null, program), w[header] - 7);
  assert.deepEqual(
    draws.slice(-3).map((d) => d.args[1] + d.args[3] / 2),
    [150, 250, 410],
  );
  for (const [index, value] of [
    [desc + 2, 0],
    [desc + 84, 0],
    [owner + 48, 0],
    [owner + 59, 128],
    [owner + 144, 0],
    [owner + 32, 1],
    [owner + 156, 0],
    [ctx + 228, 2],
  ]) {
    const old = u[index];
    u[index] = value;
    assert.equal(enter(), 0);
    assert.equal(w[header], start + 32);
    u[index] = old;
  }
  w[header + 1] = w[header] + 15;
  assert.equal(enter(), 0);
  const replay = [];
  program.replay(v, start, (pos, len, ox, oy, bytes) =>
    replay.push(new DataView(bytes.buffer).getFloat32(35, true)),
  );
  assert.deepEqual(replay, [250]);
  program.flush();
  assert.equal(enter(), -1);
  program.end();
  assert.equal(enter(), 0);
  // Re-use the validated first native template in the f2409 bulk pass.
  const frame = 32000,
    root = 34000,
    entity = 36000,
    t = 38000,
    r = 40000,
    m = 42000,
    s = 44000,
    list = 46000,
    hp = owner - 172;
  const d = new Float64Array(heap);
  w[frame / 4] = 31000;
  w[31000 / 4] = ctx;
  w[frame / 4 + 2] = 54936;
  w[30000 / 4] = root;
  w[frame / 4 + 3] = 33000;
  w[root / 4 + 82] = 2;
  w[root / 4 + 10] = 1;
  w[root / 4 + 12] = list;
  w[list / 4] = hp;
  w[hp / 4] = entity;
  w[entity / 4 + 16] = hp;
  w[entity / 4 + 19] = r;
  w[entity / 4 + 20] = s;
  w[entity / 4 + 21] = t;
  w[entity / 4 + 25] = m;
  u[entity + 57] = 65;
  u[hp + 12] = 255;
  u[hp + 14] = 2;
  w[t / 4 + 5] = 47000;
  u[t + 352] = 1;
  d[t / 8 + 45] = 80;
  d[t / 8 + 46] = 160;
  u[m + 12] = 21;
  u[m + 13] = 2;
  f[r / 4 + 4] = 50;
  f[r / 4 + 23] = 1;
  w[c + 9] = w[c + 14] = 21 | (2 << 8);
  w[header + 1] = 4096;
  program.begin();
  assert.equal(enter(), -1);
  u.set(seed, base + w[header]);
  w[header] += seed.length;
  program.leave(owner);
  const pos = w[header];
  u[hp + 12] = 254;
  assert.equal(program.batch(frame, 0), 0);
  u[hp + 12] = 255;
  u[owner + 32] = 1;
  assert.equal(program.batch(frame, 0), 0);
  u[owner + 32] = 0;
  assert.equal(w[header], pos);
  assert.equal(program.batch(frame, 0), 1);
  assert.equal(w[header], pos + 16);
  assert.equal(f[a + 10], 420);
  assert.equal(f[a + 11], 80);
  assert.equal(stats.plateBatchHits, 1);
  program.end();
  assert.equal(program.batch(frame, 0), 0);

  // A direct layout may outlive the buffer. Its old coordinates, heap
  // offset and atlas page cannot be used for a later submission.
  stats.mode = 'direct';
  const install = () => {
    assert.ok(
      cache.plate(
        full.view(),
        3,
        full.bytes,
        contexts,
        (p, n) => full.bytes.toString('utf8', p, p + n),
        stats,
      ),
    );
  };
  install();
  program.begin();
  assert.equal(enter(), -1);
  u.set(seed, base + w[header]);
  w[header] += seed.length;
  program.leave(owner);
  program.end();
  const l = cache.layoutAt(full.view(), 3, 0.125);
  assert.ok(l);
  u.fill(0, base, base + w[header]);
  w[header] = 7;
  f[a] = f[a + 3] = 0.15;
  f[a + 4] = 210;
  program.begin();
  assert.equal(enter(), 1);
  assert.equal(stats.plateRetained, 1);
  assert.equal(w[header], 23);
  const next = new DataView(heap, base, 23);
  assert.equal(program.get(next, 7).layout, l);
  assert.equal(program.get(next, 7).pageSerial, -1);
  assert.equal(cache.plateRun(next, 7, contexts, stats, null, program), 16);
  assert.equal(draws.at(-1).args[1] + draws.at(-1).args[3] / 2, 210);
  u[hp + 12] = 254;
  assert.equal(program.batch(frame, 0), 0);
  u[hp + 12] = 255;
  assert.equal(program.batch(frame, 0), 1);
  program.end();
  assert.equal(program.get(next, 7).layout, null);
  assert.equal(cache.retainedLayout(l.slot, l.serial), l);
  // A batch can bind the first layout of a fresh packet. Wrong text,
  // dirty labels and an invalidated generation must still take the native path.
  program.begin();
  u[s + 24] = 1;
  u[owner + 48] ^= 1;
  assert.equal(program.batch(frame, 0), 0);
  u[owner + 48] ^= 1;
  u[owner + 32] = 1;
  assert.equal(program.batch(frame, 0), 0);
  u[owner + 32] = 0;
  assert.equal(stats.plateRetained, 1);
  w[header] = 7;
  f[a + 4] = 220;
  assert.equal(program.batch(frame, 0), 1);
  assert.equal(program.get(next, 7).layout, l);
  assert.equal(next.getFloat32(15, true), 232);
  assert.equal(stats.plateRetained, 2);
  program.end();
  u[s + 24] = 0;
  document.fonts.dispatchEvent(new Event('loading'));
  assert.equal(cache.retainedLayout(l.slot, l.serial), undefined);
  document.fonts.dispatchEvent(new Event('loadingdone'));
  install();
  assert.equal(cache.retainedLayout(l.slot, l.serial), undefined);
  program.begin();
  assert.equal(program.batch(frame, 0), 0);
  f[a] = f[a + 3] = 0.125;
  assert.equal(enter(), -1);
  u.set(seed, base + w[header]);
  w[header] += seed.length;
  program.leave(owner);
  program.end();
  const newer = cache.layoutAt(full.view(), 3, 0.125);
  assert.notEqual(l.serial, newer.serial);
  program.begin();
  u[owner + 48] ^= 1;
  assert.equal(enter(), -1);
  u[owner + 48] ^= 1;
  program.end();
  newer.tile.canvas.oncontextlost();
  assert.equal(cache.retainedLayout(newer.slot, newer.serial), undefined);
  assert.equal(stats.plateRetained, 2);
  // Use the same live component and label handles at partial health.
  // The first ordinary submission must still establish the label-only tile.
  const hurt = plate(15);
  const lines = [];
  const rects = {
    threshold: 0,
    start: () => true,
    end() {},
    bar(x, y, scale, half, red, green) {
      lines.push([x, y, scale, half, red, green]);
    },
    add() {},
  };
  assert.ok(
    cache.plate(
      hurt.view(),
      3,
      hurt.bytes,
      contexts,
      (p, n) => hurt.bytes.toString('utf8', p, p + n),
      stats,
      rects,
    ),
  );
  lines.length = 0;
  const packet = Buffer.concat([hurt.bytes.subarray(3, hurt.view().byteLength), separator]);
  w[frame / 4 + 1] = 48000;
  d[48000 / 8] = 6;
  w[header] = 7;
  f[a + 4] = 150;
  f[c] = 128 / 255;
  u[hp + 12] = 128;
  f[b + 1] = 0.8;
  program.begin();
  assert.equal(enter(), -1);
  u.set(packet, base + 7);
  w[header] += packet.length;
  program.leave(owner);
  const at = w[header];
  const remaining = f[b + 1];
  for (const delta of [0, -1, 600]) {
    d[48000 / 8] = delta;
    assert.equal(program.batch(frame, 0), 0);
    assert.equal(f[b + 1], remaining);
  }
  d[48000 / 8] = 6;
  u[hp + 13] = 5;
  assert.equal(program.batch(frame, 0), 0);
  u[hp + 13] = 0;
  const step = 1 - Math.pow(0.8, 0.36);
  const expected = Math.fround(remaining + (f[c] - remaining) * step);
  assert.equal(program.batch(frame, 0), 1);
  assert.equal(f[b + 1], expected);
  assert.equal(f[b], 1);
  const green = Math.fround(Math.fround(expected * 100) - 50);
  assert.equal(program.health[1], green);
  f[b + 1] = f[c];
  assert.equal(program.batch(frame, 0), 1);
  assert.ok(f[b] < 1);
  assert.equal(program.health[1], green);
  assert.equal(w[header], at + 32);
  assert.equal(stats.plateDamageHits, 2);
  const bytes = new DataView(heap, base, w[header]);
  assert.equal(cache.plateRun(bytes, at, contexts, stats, rects, program), 32);
  assert.deepEqual(lines[0], [160, 90, 0.125, 6.25, 6.25, green * 0.125]);
  assert.ok(lines[1][4] < lines[0][4]);
  program.replay(bytes, at, (pos, len, ox, oy, pixels) => {
    const raw = new DataView(pixels.buffer, pixels.byteOffset);
    assert.equal(raw.getFloat32(114, true), 50);
    assert.equal(raw.getFloat32(176, true), green);
  });
  // The input cursor advances across hidden entries even when no
  // record is emitted for them. A later low-alpha item must go through
  // native code with the last submitted transform still intact.
  const nextEntity = 50000,
    other = 51000,
    nextTransform = 52000;
  w[root / 4 + 82] = 6;
  w[root / 4 + 10] = 5;
  for (let i = 1; i <= 3; i++) {
    const entry = 53000 + i * 512;
    w[list / 4 + i] = entry;
    w[entry / 4] = entry + 64;
    w[(entry + 64) / 4 + 16] = entry;
    u[entry + 64 + 57] = i === 1 ? 1 : 65;
    u[entry + 14] = i === 2 ? 0 : 2;
  }
  w[33000 / 4] = 56000;
  w[56000 / 4 + 3] = 53000 + 3 * 512 + 64;
  u.copyWithin(nextEntity, entity, entity + 160);
  u.copyWithin(other, hp, hp + 380);
  u.copyWithin(nextTransform, t, t + 392);
  w[list / 4 + 4] = other;
  w[other / 4] = nextEntity;
  w[nextEntity / 4 + 16] = other;
  w[nextEntity / 4 + 21] = nextTransform;
  d[nextTransform / 8 + 45] = 10000;
  u[other + 12] = 1;
  const y2 = (other + 172) / 4;
  f[y2 + 1] = 0.034;
  const previous = f[y2 + 1];
  assert.equal(program.batch(frame, 0), 4);
  assert.equal(stats.plateDamageHits, 3);
  assert.equal(w[header], at + 48);
  assert.equal(f[a + 10], 160);
  assert.equal(f[a + 11], 80);
  assert.equal(f[y2 + 1], previous);
  assert.equal(program.batch(frame, 4), 0);
  assert.equal(f[y2 + 1], previous);
  program.end();

  // With the instant flag both ends snap, even with a large red delay.
  program.begin();
  u[s + 24] = 1;
  f[b] = f[b + 1] = 1;
  u[hp + 12] = 1;
  assert.equal(program.batch(frame, 0), 0);
  assert.equal(f[b], 1);
  assert.equal(f[b + 1], 1);
  u[hp + 12] = 128;
  assert.equal(program.batch(frame, 0), 4);
  assert.equal(f[b], f[c]);
  assert.equal(f[b + 1], f[c]);
  assert.equal(program.health[0], program.health[1]);
  assert.equal(f[y2 + 1], previous);
  program.end();
});

test('live strokes and their label tiles share one submission with ordered loss fallback', () => {
  let success = true;
  const observed = [];
  const { batch, main, jobs } = scene('webgl2', () => ({
    rectangles(ctx, sources, ids, values, count) {
      observed.push([count, values[8], values[2], values[3], sources[0], sources[1]]);
      return success;
    },
  }));
  const q = batch.rectangles;
  q.start(main, 0);
  jobs.shift()();
  const fallback = [];
  main.drawImage = (src) => fallback.push(src);
  const tile = { width: 64, height: 40 };
  for (const draw of [true, false]) {
    success = draw;
    assert.ok(q.start(main, 0));
    for (let i = 0; i < 20; i++) {
      q.bar(150 + i, 200, 0.125, 6, 3.5, 1.5, (_, half, red, green, y, scale, x) =>
        fallback.push([x, y, half, red, green, scale]),
      );
      q.add(tile, 0, 64, 40, 142 + i, 195, 16, 10, 1);
    }
    q.end(main);
  }
  assert.deepEqual(observed, Array(2).fill([40, -1, 3.5, 1.5, null, tile]));
  assert.equal(batch.stats.gpuBars, 20);
  assert.equal(batch.stats.gpuPlates, 20);
  assert.equal(fallback.length, 40);
  for (let i = 0; i < 20; i++) {
    assert.deepEqual(fallback[i * 2], [150 + i, 200, 6, 3.5, 1.5, 0.125]);
    assert.equal(fallback[i * 2 + 1], tile);
  }
});
