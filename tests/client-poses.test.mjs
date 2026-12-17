import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { deriveDirectRenderer } from '../tools/client/direct-wasm.mjs';
import { createPoseCache } from '../tools/client/direct-poses.mjs';
import { createMobPrograms } from '../tools/client/mob-programs.mjs';

test('direct build preserves native module interfaces, refuses changed bytes', () => {
  const raw = readFileSync(new URL('../reference/52618cae/client.wasm', import.meta.url));
  const snapshot = Buffer.from(raw);
  const derived = new WebAssembly.Module(deriveDirectRenderer(raw)),
    base = new WebAssembly.Module(raw);
  assert.deepEqual(WebAssembly.Module.imports(derived), WebAssembly.Module.imports(base));
  assert.deepEqual(WebAssembly.Module.exports(derived), WebAssembly.Module.exports(base));
  assert.deepEqual(snapshot, raw);
  raw[100] ^= 1;
  assert.throws(() => deriveDirectRenderer(raw), /Unsupported/);
});

function harness() {
  const stats = { mode: 'direct' },
    sprites = {};
  const batch = { begin() {}, flush() {}, bodies: { threshold: Infinity } };
  const draws = [];
  const ctx = {
    canvas: { id: 'canvas', width: 320, height: 240 },
    globalAlpha: 1,
    save() {},
    restore() {},
    setTransform() {},
    beginPath() {},
    drawImage(source) {
      draws.push(source.id);
    },
    fillRect() {
      draws.push('particle');
    },
  };
  return { stats, sprites, draws, ctx, batch };
}
test('direct reuses just validated poses within the first native frame, preserving scope and handles', () => {
  const mem = new ArrayBuffer(5 * 1024 * 1024);
  const u = new Uint8Array(mem),
    w = new Uint32Array(mem),
    f = new Float32Array(mem),
    d = new Float64Array(mem);
  const runtime = { HEAPU8: u, HEAPU32: w, HEAPF32: f, HEAPF64: d };
  const cmd = 4648944 >>> 2,
    ctx = 1024,
    ent = 2048,
    mob = 3072,
    base = 8192;
  w[cmd + 1] = 2048;
  w[cmd + 2] = base;
  w[ent / 4 + 25] = mob;
  w[ent / 4 + 20] = 4096;
  w[mob / 4 + 8] = 5120;
  u[mob + 12] = 81;
  f[ctx / 4] = f[ctx / 4 + 3] = 0.5;
  d[(ctx + 168) / 8] = 1;
  const draws = [],
    stats = {},
    batch = {
      begin() {},
      flush() {},
      notePose() {},
      bodies: {
        add(tile, a, b, x, y, world, handle) {
          draws.push([tile, x, handle]);
        },
      },
    };
  const doc = { createElement: () => ({ getContext: () => ({ beginPath() {} }) }) };
  const scene = createPoseCache(runtime, doc, stats, {}, batch);
  Object.assign(stats, { mode: 'direct', motionState: 'ready' });
  const contexts = [
    {
      canvas: { id: 'canvas' },
      globalAlpha: 1,
      imageSmoothingEnabled: true,
      globalCompositeOperation: 'source-over',
      beginPath() {},
    },
  ];
  const bytes = 134;
  function nativeGroup(i) {
    const pos = base + i * bytes;
    w[cmd] = pos + 5 - base;
    w[ent / 4 + 7] = 22 + i;
    f[ctx / 4 + 4] = 70 + i;
    assert.equal(scene.enter(81, ctx, ent), 0);
    // Model the frozen 119-byte paint followed by beginPath / restore.
    u[pos] = 3;
    u[pos + 5] = 33;
    u[pos + 14] = 6;
    for (let j = 0; j < 9; j++) u[pos + 43 + j * 8] = 21;
    u[pos + 115] = 33;
    u[pos + 124] = 14;
    u[pos + 129] = 4;
  }
  scene.begin(1);
  nativeGroup(0);
  nativeGroup(1);
  scene.prepare(
    u,
    base,
    bytes * 2,
    [],
    contexts,
    () => {},
    () => ({ x: -2, y: -2, side: 4 }),
  );
  const read = (offset = 0, n = bytes) =>
    scene.step(3, new DataView(mem, base + offset, n), 0, contexts, null, { draw: () => 0 });
  assert.equal(stats.sceneSeeds, 1);
  assert.equal(read(0, bytes - 1), 0);
  contexts[0].globalAlpha = 0.5;
  assert.equal(read(), 0);
  contexts[0].globalAlpha = 1;
  assert.equal(read(), bytes);
  assert.equal(scene.step(33, new DataView(mem, base + bytes + 5, bytes - 5), 0, contexts), 119);
  assert.equal(stats.sceneSameFrame, 2);
  assert.equal(draws[0][0], draws[1][0]);
  assert.deepEqual(
    draws.map((x) => x.slice(1)),
    [
      [70, 22],
      [71, 23],
    ],
  );
  let saves = 0;
  contexts[0].save = () => saves++;
  u[base - 5] = 3;
  u[base + 1] = 1;
  assert.equal(read(-5, bytes + 5), 0);
  u[base + 1] = 0;
  assert.equal(read(-5, bytes + 4), 0);
  assert.equal(saves, 0);
  assert.equal(read(-5, bytes + 5), bytes + 5);
  assert.equal(saves, 1);
  assert.equal(stats.sceneSameFrame, 3);
  assert.deepEqual(draws[2], draws[0]);
  scene.end();
  assert.equal(read(), 0);
});

test('off-centre material, changed handle, hit tint, buffer growth and expiry', () => {
  const h = harness();
  const runtime = {};
  function heap(size) {
    const mem = new ArrayBuffer(size);
    const u = new Uint8Array(mem);
    if (runtime.HEAPU8) u.set(runtime.HEAPU8);
    Object.assign(runtime, {
      HEAPU8: u,
      HEAPF32: new Float32Array(mem),
      HEAPF64: new Float64Array(mem),
      HEAPU32: new Uint32Array(mem),
    });
  }
  heap(5 * 1024 * 1024);
  const { HEAPU32: w, HEAPU8: u, HEAPF32: f, HEAPF64: d } = runtime;
  const cmd = 4648944 >>> 2,
    ctx = 1024,
    ent = 2048,
    mob = 3072,
    style = 4096,
    base = 8192;
  w[cmd] = 5;
  w[cmd + 1] = 1000;
  w[cmd + 2] = base;
  w[(ent + 28) / 4] = 32772;
  w[(ent + 100) / 4] = mob;
  w[(ent + 80) / 4] = style;
  w[(mob + 32) / 4] = 5120;
  u[mob + 12] = 81;
  f[ctx / 4] = f[ctx / 4 + 3] = 0.1;
  f[ctx / 4 + 4] = 88;
  f[ctx / 4 + 5] = 55;
  d[(ctx + 168) / 8] = 1;
  const doc = {
    createElement() {
      return { id: 'tile', getContext: () => ({ beginPath() {} }) };
    },
  };
  const scene = createPoseCache(runtime, doc, h.stats, h.sprites, h.batch);
  scene.begin(1);
  assert.equal(scene.enter(81, ctx, ent), 0);
  // Native path fills. The art is centred 55 units from its origin.
  const v = new DataView(u.buffer, base);
  const paths = { 1: {} },
    prog = createMobPrograms();
  const box = new DataView(new ArrayBuffer(16));
  [30, 20, 50, 70].forEach((x, i) => box.setFloat32(4 * i, x, true));
  prog.edit(1, 61, box, 0);
  prog.edit(1, 65, box, 0);
  u[base] = 3;
  let p = 5;
  for (let j = 0; j < 5; j++) {
    u[base + p] = 21;
    p += 8;
    if (!j) {
      u[base + p] = 6;
      [0.1, 0, 0, 0.1, 82.5, 49.5].forEach((v0, k) => v.setFloat32(p + 5 + 4 * k, v0, true));
      p += 29;
    }
    u[base + p] = 10;
    v.setUint32(p + 5, 1, true);
    p += 10;
  }
  u[base + p] = 14;
  u[base + p + 5] = 4;
  const contexts = [h.ctx];
  scene.prepare(
    u,
    base,
    p + 10,
    paths,
    contexts,
    (offset, n, x, y, raw) => {
      const data = new DataView(raw.buffer);
      const a = data.getFloat32(18, true),
        tx = data.getFloat32(34, true);
      assert.ok(a * 30 + tx > 0 && a * 80 + tx < 32);
    },
    prog.bounds,
  );
  assert.equal(h.stats.sceneSeeds, 1);
  assert.equal(contexts[0], h.ctx);
  scene.end();
  heap(6 * 1024 * 1024);
  scene.begin(12);
  runtime.HEAPU32[(style + 68) / 4] = 1;
  assert.equal(scene.enter(81, ctx, ent), 0);
  runtime.HEAPU32[(style + 68) / 4] = 0;
  runtime.HEAPU32[(ent + 28) / 4] += 32768;
  assert.equal(scene.enter(81, ctx, ent), 1);
  assert.equal(h.stats.sceneChanges, 2);
  const a = runtime.HEAPU8;
  a.fill(0, base + 10, base + 20);
  a[base + 10] = 14;
  a[base + 15] = 4;
  assert.equal(scene.run(new DataView(a.buffer, base, 20), 0, h.ctx, h.batch.bodies), 20);
  scene.submit();
  scene.end();
  assert.deepEqual(h.draws, ['tile']);
  scene.begin(30020);
  assert.equal(h.stats.scenePixels, 0);
  assert.equal(scene.enter(81, ctx, ent), 0);
});

test('direct prepares only demanded ET poses, within the phase, pixel and per-frame limits', () => {
  const mem = new ArrayBuffer(5 * 1024 * 1024);
  const u = new Uint8Array(mem),
    w = new Uint32Array(mem),
    f = new Float32Array(mem),
    d = new Float64Array(mem);
  const cmd = 4648944 >>> 2,
    ctx = 1024,
    ent = 2048,
    mob = 3072,
    rid = 5120,
    base = 8192;
  w[cmd + 1] = 65536;
  w[cmd + 2] = base;
  w[ent / 4 + 25] = mob;
  w[ent / 4 + 20] = 4096;
  w[mob / 4 + 8] = rid;
  u[mob + 12] = 21;
  d[(ctx + 168) / 8] = 1;
  const stats = {};
  const scene = createPoseCache(
    { HEAPU8: u, HEAPU32: w, HEAPF32: f, HEAPF64: d },
    { createElement: () => ({ getContext: () => ({ beginPath() {} }) }) },
    stats,
    {},
    { begin() {} },
  );
  Object.assign(stats, { mode: 'direct', motionState: 'ready' });
  const clock = (i) => (i * Math.PI * 2) / (48 * 0.015);
  function prepare(first, count, projected) {
    f[ctx / 4] = f[ctx / 4 + 3] = projected / 84;
    const bytes = 507;
    for (let i = 0; i < count; i++) {
      const p = base + i * bytes;
      d[(rid + 8) / 8] = clock(first + i);
      w[ent / 4 + 7] = 100 + first + i;
      w[cmd] = p - base + 5;
      assert.equal(scene.enter(21, ctx, ent), 0);
      // A 492-byte local vector program and the native save / restore.
      u[p] = 3;
      u[p + 5] = 6;
      for (let j = 0; j < 50; j++) u[p + 34 + j * 9] = 33;
      u[p + 484] = 26;
      u[p + 497] = 14;
      u[p + 502] = 4;
    }
    scene.prepare(
      u,
      base,
      bytes * count,
      [],
      [{}],
      () => {},
      () => ({ x: -40, y: -40, side: 80 }),
    );
  }
  scene.begin(1);
  prepare(0, 29, 149.9);
  assert.equal(stats.sceneSeeds, 28);
  assert.equal(stats.scenePixels, 28 * 128 ** 2);
  const tile = scene.lookup(21, 100, 150, clock(0));
  assert.equal(tile.width, 128);
  assert.equal(scene.lookup(21, 404, 100, clock(0)), tile);
  assert.notEqual(scene.lookup(21, 101, 150, clock(1)), tile);
  assert.equal(scene.lookup(21, 128, 150, clock(28)), null);
  assert.equal(scene.lookup(21, 100, 151, clock(0)), null);
  scene.end();
  scene.begin(8);
  prepare(28, 1, 140);
  assert.equal(scene.lookup(21, 128, 140, clock(28)).width, 128);
  scene.end();
  scene.begin(15);
  prepare(29, 5, 151);
  assert.equal(stats.sceneSeeds, 33);
  assert.equal(scene.lookup(21, 129, 151, clock(29)).width, 256);
  scene.end();
  Object.assign(stats, { mode: 'scene', motionState: undefined });
  scene.begin(30);
  prepare(34, 1, 120);
  assert.equal(scene.lookup(21, 134, 120, clock(34)).width, 256);
  scene.end();
});
