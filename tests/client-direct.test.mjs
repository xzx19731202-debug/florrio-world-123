import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deriveDirectRenderer } from '../tools/client/direct-wasm.mjs';
import { createDirectRenderer } from '../tools/client/direct-renderer.mjs';
import { createDirectDevice } from '../tools/client/direct-device.mjs';
import { createDirectEntities } from '../tools/client/direct-entities.mjs';
import { createDirectParts } from '../tools/client/direct-parts.mjs';
import { createMobPrograms } from '../tools/client/mob-programs.mjs';
import { createDirectGpu } from '../tools/client/direct-gpu.mjs';

test('direct module is version-bound and preserves the archived interface', () => {
  const raw = readFileSync(new URL('../reference/52618cae/client.wasm', import.meta.url));
  const before = Buffer.from(raw);
  const mod = new WebAssembly.Module(deriveDirectRenderer(raw)),
    ref = new WebAssembly.Module(before);
  assert.deepEqual(WebAssembly.Module.imports(mod), WebAssembly.Module.imports(ref));
  assert.deepEqual(WebAssembly.Module.exports(mod), WebAssembly.Module.exports(ref));
  assert.deepEqual(raw, before);
  raw[0] ^= 1;
  assert.throws(() => deriveDirectRenderer(raw), /Unsupported/);
});

function setup() {
  const mem = new ArrayBuffer(5000000);
  const w = new Uint32Array(mem),
    f = new Float32Array(mem),
    d = new Float64Array(mem),
    u = new Uint8Array(mem);
  const runtime = { HEAPU32: w, HEAPF32: f, HEAPF64: d, HEAPU8: u };
  const stats = {},
    draws = [],
    layers = [];
  const canvas = () => ({
    width: 320,
    height: 240,
    dataset: {},
    events: {},
    addEventListener(k, cb) {
      this.events[k] = cb;
    },
    setAttribute() {},
    getContext() {
      return context(this);
    },
  });
  const hud = canvas();
  hud.before = (c) => layers.push(c);
  const context = (c) => ({
    canvas: c,
    getTransform() {
      return {};
    },
    setTransform() {},
    clearRect() {},
    save() {},
    restore() {},
    drawImage() {
      draws.push('tile');
    },
  });
  const doc = { getElementById: () => hud, createElement: canvas };
  const backend = {
    rectangles: {},
    web(t, side, alpha, x, y) {
      draws.push(['web', side, alpha, x, y, t.crop]);
    },
    ready: () => true,
    begin() {
      draws.push('begin');
    },
    body(t, a, b, x, y, world) {
      draws.push([a, b, x, y, world]);
    },
    flush() {
      draws.push('submit');
    },
  };
  const direct = createDirectRenderer(runtime, doc, stats, () => backend);
  const e = 8000,
    m = 9000,
    s = 10000,
    t = 11000,
    r = 12000,
    rid = 13000,
    ctx = 14000,
    root = 15000;
  const length = 4648944 / 4;
  w[length] = 32;
  w[length + 2] = 100;
  u[100] = 17;
  u[105] = u[110] = 3;
  f[ctx / 4] = f[ctx / 4 + 3] = 0.125;
  d[(ctx + 168) / 8] = 1;
  w[e / 4 + 25] = m;
  w[e / 4 + 20] = s;
  w[e / 4 + 21] = t;
  w[e / 4 + 19] = r;
  w[e / 4 + 7] = 32769;
  u[m + 12] = 52;
  w[m / 4 + 8] = rid;
  u[s + 12] = 12;
  f[s / 4 + 20] = 1;
  u[t + 352] = 1;
  f[r / 4 + 4] = 20;
  d[t / 8 + 45] = 100;
  d[t / 8 + 46] = 200;
  direct.bind({ extent: () => 68, lookup: () => ({ canvas: { width: 32 }, side: 32 }) });
  const open = () => {
    w[length] = 32;
    w[length + 2] = 100;
    direct.gate(-2, root, ctx);
  };
  const hit = (ms = 0) => direct.gate(-4, e, new Int32Array(Float32Array.of(ms).buffer)[0]);
  const advance = (n) => (w[length] = n);
  const render = () => {
    advance(70);
    direct.gate(-3);
    w[length + 2] = 0;
    direct.render(100, 100, [context(hud)], (a, b) => draws.push([a, b]));
  };
  return {
    open,
    hit,
    advance,
    render,
    draws,
    layers,
    direct,
    stats,
    u,
    w,
    d,
    f,
    ctx,
    s,
    e,
    m,
    rid,
    t,
    r,
    root,
    backend,
  };
}
test('no command is emitted on a retained leaf hit, original paints stay ordered', () => {
  const a = setup();
  a.open();
  assert.equal(a.hit(), 1);
  a.advance(42);
  assert.equal(a.hit(), 1);
  a.render();
  assert.deepEqual(a.draws, [
    [100, 32],
    'begin',
    [1, 0, 100, 200, true],
    [132, 10],
    [1, 0, 100, 200, true],
    [142, 28],
    'submit',
    [170, 30],
  ]);
  assert.equal(a.stats.directReused, 1);
  assert.equal(a.hit(), 0);
});
test('nested, tinted, stale, unsupported and cold poses retain the native path', () => {
  const a = setup();
  a.open();
  a.f[a.ctx / 4 + 4] = 44;
  assert.equal(a.hit(), 0);
  a.f[a.ctx / 4 + 4] = 0;
  a.w[a.s / 4 + 17] = 1;
  assert.equal(a.hit(), 0);
  a.w[a.s / 4 + 17] = 0;
  a.u[a.t + 352] = 0;
  assert.equal(a.hit(), 0);
  a.u[a.t + 352] = 1;
  a.u[a.m + 12] = 79;
  assert.equal(a.hit(), 0);
  a.u[a.m + 12] = 52;
  a.direct.bind({ extent: () => 68, lookup: () => null });
  a.open();
  assert.equal(a.hit(), 0);
});
test('a lost GPU suspends pending frames without Canvas replays and can recover', () => {
  const a = setup();
  a.open();
  a.hit();
  const surface = a.layers[1];
  surface.events.webglcontextlost({ preventDefault() {} });
  a.render();
  assert.deepEqual(a.draws, []);
  assert.equal(a.stats.gpu, 'lost');
  assert.equal(a.stats.directFrames, 0);
  surface.events.webglcontextrestored();
  a.open();
  a.hit();
  a.render();
  assert.equal(a.stats.directFrames, 1);
  assert.equal(surface.hidden, false);
});
// Folded handle 32769 has fingerprint zero. Simulate the same table
// after a slot has been reused, with the same fingerprint but a new ID.
function component(a, offset) {
  const base = 26000,
    ctrl = 28000,
    entries = 29000,
    ptr = 30000;
  a.w[a.e / 4] = base;
  a.w[(base + offset) / 4] = ctrl;
  a.w[(base + offset) / 4 + 1] = entries;
  a.w[entries / 4] = 32769;
  a.w[entries / 4 + 1] = ptr;
  a.w[ptr / 4] = a.e;
  return { ptr, entries };
}
test('bounds prepass retains the original tracks and rejects unverified dependencies', () => {
  const buffer = new ArrayBuffer(6400000);
  const u = new Uint8Array(buffer),
    w = new Uint32Array(buffer),
    d = new Float64Array(buffer),
    f = new Float32Array(buffer);
  const stats = {},
    batch = createDirectEntities({ HEAPU8: u, HEAPU32: w, HEAPF32: f, HEAPF64: d }, {}, stats);
  const map = 30500,
    root = 26000,
    system = 40000,
    e = 50000,
    r = 51000,
    t = 52000;
  const { ptr, entries } = component({ e: map, w }, 496);
  u[map + 58] = 4;
  w[(map + 28) / 4] = 32769;
  w[(root + 172) / 4] = 96;
  w[(root + 180) / 4] = 35000;
  w[35000 / 4] = r;
  w[(root + 520) / 4] = w[(root + 576) / 4] = 1;
  w[(root + 528) / 4] = 37000;
  w[37000 / 4] = ptr;
  w[(root + 584) / 4] = 38000;
  w[38000 / 4] = 39000;
  w[r / 4] = e;
  w[e / 4] = root;
  w[(e + 84) / 4] = t;
  w[t / 4] = e;
  w[(t + 292) / 4] = map;
  u[6236056] = 1;
  d[6236048 / 8] = 1000;
  d.set([20, 40, 940], (t + 64) / 8);
  u[t + 88] = 1;
  d[(t + 104) / 8] = 12;
  d.set([0, 1, 940], (t + 128) / 8);
  u[t + 152] = 1;
  f.set([16, 8], (r + 16) / 4);
  u[r + 32] = 1;
  d[(r + 24) / 8] = 940;
  f[(r + 92) / 4] = 2;
  batch.bounds(root, system);
  assert.equal(stats.directBounds, 1);
  assert.deepEqual([...d.slice((t + 360) / 8, (t + 384) / 8)], [30, 12, 0.5]);
  assert.deepEqual([...f.slice((r + 52) / 4, (r + 68) / 4)], [6, -12, 48, 48]);
  u[r + 48] = u[t + 352] = 0;
  for (const [array, pos, value] of [
    [u, 6236056, 0],
    [w, (39000 + 12) / 4, e],
    [w, entries / 4, 65538],
    [d, (t + 136) / 8, 4],
    [w, (system + 124) / 4, 1],
  ]) {
    const prev = array[pos];
    array[pos] = value;
    batch.bounds(root, system);
    assert.equal(u[r + 48] | u[t + 352], 0);
    array[pos] = prev;
  }
  u[e + 60] = 4;
  w[(e + 136) / 4] = map;
  batch.bounds(root, system);
  assert.equal(stats.directBounds, 1);
});

test('wing oscillators resolve live ECS state, preserve time on misses and reject stale handles', () => {
  for (const kind of [42, 53]) {
    const a = setup(),
      { ptr, entries } = component(a, 428);
    a.u[a.m + 12] = kind;
    a.u[ptr + 12] = 1;
    const time = (a.rid + (kind === 42 ? 16 : 8)) / 8,
      mix = (a.rid + (kind === 42 ? 8 : 16)) / 4;
    a.d[time] = 91;
    a.open();
    a.w[entries / 4] = 1;
    assert.equal(a.hit(10), 0);
    assert.equal(a.d[time], 91);
    assert.equal(a.f[mix], 0);
    a.w[entries / 4] = 32769;
    assert.equal(a.hit(10), 1);
    assert.equal(a.d[time], 101);
    const previous = a.f[mix];
    assert.ok(Math.abs(previous + Math.expm1(-0.21400496636323946)) < 1e-6);
    a.u[ptr + 12] = 0;
    assert.equal(a.hit(10), 1);
    assert.ok(a.f[mix] < previous);
    a.direct.bind({ extent: () => 60, lookup: () => null });
    a.open();
    assert.equal(a.hit(10), 0);
    assert.equal(a.d[time], 111);
    assert.equal(a.stats.directWings, 2);
    assert.deepEqual(a.stats.directKinds[kind], { visits: 4, early: 2 });
  }
});
test('80 and its attached 81 commit together, with the rear drawn first', () => {
  const a = setup(),
    { w, u, f, d, root, e } = a;
  u[a.m + 12] = 80;
  u[a.rid + 24] = 1;
  f[a.r / 4 + 4] = 30;
  f[root / 4 + 10] = 320;
  f[root / 4 + 11] = 240;
  w[root / 4 + 29] = 1;
  w[root / 4 + 28] = 16000;
  w[16000 / 4] = 17000;
  w[17000 / 4] = 18000;
  const child = 19000,
    m = 20000,
    s = 21000,
    t = 22000,
    r = 23000;
  w[18000 / 4 + 2] = e;
  w[18000 / 4 + 3] = child;
  w[child / 4 + 25] = m;
  w[child / 4 + 20] = s;
  w[child / 4 + 21] = t;
  w[child / 4 + 19] = r;
  w[child / 4 + 7] = 32770;
  u[m + 12] = 81;
  w[m / 4 + 8] = 24000;
  u[s + 12] = 9;
  f[s / 4 + 20] = 1;
  u[t + 352] = 1;
  f[r / 4 + 4] = 50;
  u[r + 48] = 1;
  d[t / 8 + 45] = 80;
  d[t / 8 + 46] = 220;
  a.open();
  f[r / 4 + 13] = 500;
  assert.equal(a.hit(16), 0);
  f[r / 4 + 13] = 0;
  w[18000 / 4] = 18200;
  w[18200 / 4 + 2] = e;
  assert.equal(a.hit(16), 0);
  w[18000 / 4] = 0;
  a.direct.bind({ extent: () => 120, lookup: (k) => (k === 80 ? {} : null) });
  a.open();
  assert.equal(a.hit(16), 0);
  assert.equal(d[a.rid / 8 + 1], 0);
  assert.equal(a.stats.directLeaves, 0);
  a.direct.bind({ extent: () => 120, lookup: () => ({}) });
  a.open();
  assert.equal(a.hit(16), 1);
  assert.ok(d[a.rid / 8 + 1] > 0);
  a.render();
  assert.deepEqual(a.draws.slice(2, 4), [
    [1, 0, 80, 220, true],
    [1, 0, 100, 200, true],
  ]);
  assert.equal(a.stats.directPairs, 1);
  assert.equal(a.stats.directMobVisits, 5);
  assert.equal(a.stats.directMobGpu, 2);
});
test('direct web tiers bridge a zoom without stealing the seed or crossing styles', () => {
  const a = setup(),
    { w, u, f, d, e, ctx, root } = a,
    { ptr } = component(a, 732);
  w[e / 4 + 25] = 0;
  u[e + 58] = 128;
  u[a.s + 12] = 2;
  u[a.s + 13] = 8;
  f[ptr / 4 + 5] = 1;
  const stats = {},
    renderer = createDirectEntities(
      { HEAPU32: w, HEAPU8: u, HEAPF32: f, HEAPF64: d },
      { createElement: () => ({ getContext: () => ({ drawImage() {} }) }) },
      stats,
    );
  const second = 34000;
  w.copyWithin(second / 4, e / 4, e / 4 + 40);
  function visit(id, radius) {
    w[ptr / 4] = id;
    f[a.r / 4 + 4] = radius;
    return renderer.visit(id, 0);
  }
  function begin(remote = true) {
    renderer.reset();
    renderer.begin(root, ctx, null, remote);
  }
  function seed(crop, scale) {
    const gpu = { rectangles: {} };
    renderer.prepare(100, gpu);
    const view = new DataView(u.buffer, 132, 94);
    gpu.rectangles.capture(view, 0, { width: 20, height: 20 }, crop, 12.5, 25, scale, 0.5);
  }
  function drawn() {
    let args;
    renderer.draw(0, { web: (...values) => (args = values) });
    return args;
  }
  begin();
  assert.equal(visit(e, 50), 0);
  seed(16, 0.125);
  begin(false);
  assert.equal(visit(e, 40), 0);
  assert.equal(visit(second, 40), 0);
  begin();
  assert.equal(visit(e, 40), 0);
  assert.equal(visit(e, 40), 0);
  assert.equal(visit(second, 40), 1);
  const [older, side, alpha, x, y] = drawn();
  assert.deepEqual([older.crop, side, alpha, x, y], [16, 96, 0.5, 100, 200]);
  assert.equal(stats.directWebTierHits, 1);
  seed(12, 0.1);
  assert.equal(stats.directWebSeeds, 2);
  begin();
  assert.equal(visit(e, 40), 1);
  const [current] = drawn();
  assert.equal(current.crop, 12);
  assert.equal(stats.directWebTierHits, 1);
  for (const [radius, style] of [
    [12, 0],
    [60, 0],
    [40, 1],
  ]) {
    begin();
    u[ptr + 12] = style;
    assert.equal(visit(e, radius), 0);
    assert.equal(visit(second, radius), 0);
  }
  u[ptr + 12] = 0;
  older.canvas.oncontextlost();
  begin();
  assert.equal(visit(e, 50), 0);
  assert.equal(visit(e, 40), 1);
  assert.equal(drawn()[0], current);
  current.canvas.oncontextlost();
  begin();
  assert.equal(visit(e, 40), 0);
  assert.equal(visit(second, 40), 0);
});

test('web seeds require a matching crop, advance fade only on hit and expire on context loss', () => {
  const a = setup(),
    { w, u, f } = a,
    { ptr } = component(a, 732);
  w[a.e / 4 + 25] = 0;
  u[a.e + 58] = 128;
  u[a.s + 12] = 2;
  u[a.s + 13] = 8;
  f[a.s / 4 + 20] = 0;
  f[a.r / 4 + 4] = 50;
  const fade = ptr / 4 + 5;
  f[fade] = 0.5;
  const opacity = Math.fround(0.5 - 0.5 * Math.expm1(-0.021400496636323946 * 10));
  let source;
  a.open();
  assert.equal(a.hit(10), 0);
  assert.equal(f[fade], 0.5);
  a.advance(126);
  a.direct.gate(-3);
  const v = new DataView(u.buffer, 132, 94);
  const ctx = {
    getTransform: () => ({}),
    save() {},
    restore() {},
    setTransform() {},
    clearRect() {},
  };
  a.direct.render(100, 156, [ctx], (addr) => {
    if (addr !== 132) return;
    const capture = a.backend.rectangles.capture;
    const src = { width: 20, height: 20 };
    capture(v, 0, src, 16, 42, 25, opacity * 0.125, opacity / 2);
    assert.equal(a.stats.directWebSeeds, 0);
    capture(v, 0, src, 16, 12.5, 25, opacity * 0.125, opacity / 2);
  });
  assert.equal(a.stats.directWebSeeds, 1);
  a.backend.web = (tile, side, alpha, x, y) => {
    source = tile.canvas;
    assert.equal(side, Math.fround(opacity * 120));
    assert.equal(alpha, opacity / 2);
    assert.deepEqual([x, y], [100, 200]);
  };
  a.open();
  assert.equal(a.hit(10), 1);
  assert.equal(f[fade], opacity);
  a.render();
  assert.equal(a.stats.directWebGpu, 1);
  source.oncontextlost();
  a.open();
  f[fade] = 0.5;
  assert.equal(a.hit(10), 0);
  assert.equal(f[fade], 0.5);
  u[ptr + 12] = 2;
  assert.equal(a.hit(10), 0);
  assert.equal(a.stats.directMobVisits, 0);
  assert.equal(a.stats.directWebVisits, 4);
});
test('coverage separates bypass, native work, and fallback without counting an instance twice', () => {
  const a = setup();
  a.open();
  a.hit();
  a.render();
  const before = { ...a.stats };
  a.open();
  a.hit();
  a.u[a.m + 12] = 79;
  assert.equal(a.hit(), 0);
  a.w[a.e / 4 + 25] = 0;
  a.w[a.e / 4 + 18] = 26600;
  assert.equal(a.hit(), 0);
  a.render();
  const c = a.stats.directCoverage(before);
  assert.equal(c.mob.visits, 2);
  assert.equal(c.mob.directPct, 50);
  assert.equal(c.petal.original, 1);
  assert.equal(c.total.original, 2);
  assert.equal(c.total.directPct, 33.33);
  assert.equal(c.web.directPct, null);
  assert.equal(a.stats.directCoverage().total.visits, 4);
});
test('a fading bar has independent red and green alpha, with no full foreground transfer', () => {
  const ctx = {
    lineCap: 'round',
    globalCompositeOperation: 'source-over',
    globalAlpha: 1,
    beginPath() {},
    setTransform() {},
  };
  for (const [extra, fade] of [
    [0, 0],
    [0, 9],
    [9, 0],
    [9, 9],
  ]) {
    const a = fakeGpu(),
      shift = extra + fade,
      size = 206 + shift;
    const v = new DataView(new ArrayBuffer(size));
    const op = (p, k) => v.setUint8(p, k);
    const f = (p, x) => v.setFloat32(p, x, true);
    const alpha = (p, value) => {
      op(p, 25);
      f(p + 5, value);
    };
    const stroke = (p, start, width, end, color) => {
      op(p, 33);
      f(p + 5, width);
      op(p + 9, 14);
      op(start, 26);
      f(start + 5, -65);
      f(start + 9, 180);
      op(start + 13, 27);
      f(start + 18, end);
      f(start + 22, 180);
      op(start + 26, 22);
      v.setUint32(start + 31, color << 8, false);
      op(start + 34, 9);
    };
    op(14, 6);
    f(19, 0.1);
    f(31, 0.1);
    stroke(0, 43, 10, 65, 0x222222);
    if (extra) alpha(82, 0.75);
    stroke(82 + extra, 96 + extra, 6, 40, 0xdd3434);
    alpha(135 + extra, 1);
    if (fade) alpha(144 + extra, 0.25);
    stroke(144 + shift, 158 + shift, 7, 30, 0x75dd34);
    alpha(197 + shift, 1);
    a.begin();
    assert.equal(a.gpu.fadingBar(new DataView(v.buffer, 0, size - 1), 0, ctx), 0);
    assert.equal(a.gpu.fadingBar(v, 0, ctx), size);
    a.gpu.flush();
    assert.equal(a.vertices[6], extra ? 0.75 : 1);
    assert.equal(a.vertices[10], fade ? 0.25 : 1);
    assert.equal(a.stats.directTransfers, 0);
    if (extra) {
      alpha(82, 1.25);
      assert.equal(a.gpu.fadingBar(v, 0, ctx), 0);
    }
  }
});
test('sorted runs stop before an edge, a cold material or a different layer', () => {
  const a = setup(),
    { w, f, u, e, r, s, root } = a;
  const start = 32000,
    slot = start / 4;
  w[s / 4] = e;
  u[r + 48] = 1;
  f[root / 4 + 10] = 320;
  f[root / 4 + 11] = 240;
  w[slot] = s;
  w[slot + 1] = 35000;
  w[slot + 2] = s;
  w[35000 / 4] = 36000;
  w[36000 / 4 + 20] = 35000;
  u[35012] = 2;
  const run = () => a.direct.gate(-5, start, start + 12);
  assert.equal(run(), 0);
  a.open();
  f[r / 4 + 13] = 420;
  assert.equal(run(), 0);
  f[r / 4 + 13] = 0;
  u[r + 48] = 0;
  assert.equal(run(), 0);
  u[r + 48] = 1;
  assert.equal(run(), 4);
  assert.equal(a.stats.directMobVisits, 1);
  assert.equal(a.stats.directBatchVisits, 1);
  a.render();
  assert.equal(a.stats.directMobGpu, 1);
  a.direct.bind({ extent: () => 100, lookup: () => null });
  a.open();
  assert.equal(run(), 0);
  assert.equal(a.stats.directEntityVisits, 1);
  assert.equal(a.hit(), 0);
  assert.equal(a.stats.directEntityVisits, 2);
  assert.equal(a.stats.directSingleCalls, 1);
});
test('a dropped item skips its empty scope only, effects retain their native callback', () => {
  const a = setup(),
    { w, u, e, s, r } = a;
  w[s / 4] = e;
  u[r + 48] = 1;
  u[s + 12] = 10;
  w[e / 4 + 22] = 20000;
  w[e / 4 + 25] = 0;
  w[32000 / 4] = s;
  a.open();
  const run = () => a.direct.gate(-5, 32000, 32004);
  u[e + 59] = 8;
  assert.equal(run(), 0);
  u[e + 59] = 0;
  u[s + 24] = 1;
  assert.equal(run(), 0);
  u[s + 24] = 0;
  assert.equal(run(), 4);
  a.render();
  assert.equal(a.stats.directDropScopes, 1);
  assert.equal(a.stats.directCoverage().drop.original, 1);
  assert.equal(a.stats.directItems, 0);
});
test('offscreen batching defers to native for party entries and forced visibility', () => {
  const a = setup(),
    { w, f, u, e, s, r, m } = a;
  const system = 50000,
    root = 62000,
    group = 66000;
  w[(system - 24936) / 4] = root;
  w[s / 4] = e;
  u[r + 48] = 1;
  f[r / 4 + 13] = 8000;
  w[32000 / 4] = s;
  const run = () => a.direct.gate(-5, 32000, 32004);
  a.open();
  a.direct.gate(-2, system, a.ctx);
  assert.equal(run(), 4);
  assert.equal(a.stats.directBatchCulls, 1);
  assert.equal(a.stats.directEntityVisits, 0);
  w[root / 4 + 144] = 1;
  w[root / 4 + 146] = 64000;
  w[64000 / 4] = group;
  w[group / 4 + 3] = e;
  assert.equal(run(), 0);
  w[group / 4 + 3] = 71000;
  w[group / 4 + 20] = 1;
  w[group / 4 + 22] = 68000;
  w[68000 / 4] = e;
  assert.equal(run(), 0);
  w[68000 / 4] = 71000;
  assert.equal(run(), 4);
  u[m + 12] = 68;
  assert.equal(run(), 0);
  u[m + 12] = 52;
  f[r / 4 + 13] = 100;
  assert.equal(run(), 0);
  assert.equal(a.stats.directBatchCulls, 2);
  a.render();
  assert.equal(a.stats.directMobGpu, 0);
});
function fakeGpu() {
  const calls = [],
    vertices = [];
  const gl = new Proxy(
    {
      bufferSubData: (kind, p, v) => vertices.splice(0, 12, ...v.subarray(0, 12)),
      NO_ERROR: 0,
      getError: () => 0,
      getProgramParameter: () => true,
      drawArraysInstanced: (mode, first, n, count) => calls.push(count),
      texSubImage2D: () => calls.push('upload'),
      texImage2D: () => calls.push('transfer'),
    },
    { get: (t, k) => (k in t ? t[k] : () => ({})) },
  );
  const canvas = {
    width: 200,
    height: 100,
    getContext: () => gl,
    ownerDocument: { createElement: () => ({ getContext: () => ({}) }) },
  };
  const stats = {
    directDraws: 0,
    directInstances: 0,
    directHits: 0,
    directUploads: 0,
    directTransfers: 0,
    directLifts: 0,
    directEvictions: 0,
  };
  const gpu = createDirectGpu(canvas, stats);
  const ctx = {
    canvas,
    save() {},
    restore() {},
    resetTransform() {},
    clearRect() {
      calls.push('clear');
    },
  };
  const begin = () => gpu.begin(ctx, 0, 0, 1);
  const put = (src) => gpu.rectangles.add(src, 0, src.width, src.height, 10, 12, 40, 40, 0.5);
  return { stats, begin, put, calls, gpu, vertices, canvas, gl };
}
test('packed world transforms match the ordinary sprite path for bodies, webs and uploads', () => {
  const matrices = new Float32Array([7, 9, 2, 3, -0.325, 0.725, 14232.3, 345, 134, 0.45, 65, 95]);
  const sprites = [
    { canvas: { width: 64, height: 64 }, width: 64, x: -35.5, y: -22.25, side: 85 },
    { canvas: { width: 128, height: 128 }, crop: 90.375 },
    { canvas: { width: 832, height: 832 }, width: 832, x: -90, y: -28, side: 100 },
  ];
  function run(packed) {
    const { canvas, stats } = fakeGpu();
    const ops = [];
    Object.assign(stats, { directWebGpu: 0, directMobGpu: 0, directBodies: 0 });
    const gpu = createDirectGpu(canvas, stats, () => ({
      remote: true,
      ordered: true,
      dimensions: canvas,
      begin() {},
      upload(x, y, w, h) {
        ops.push(['upload', x, y, w, h]);
      },
      draw(v, count, src) {
        ops.push([src?.width, ...v.subarray(0, count * 12)]);
      },
    }));
    gpu.begin({}, 0, 0, 1);
    for (const t of [...sprites, sprites[0]]) {
      const i = t.crop ? 8 : 4;
      if (packed) gpu.leaf(t, matrices, i);
      else if (t.crop) gpu.web(t, ...matrices.subarray(i, i + 4));
      else gpu.body(t, ...matrices.subarray(i, i + 4), true);
    }
    gpu.flush();
    assert.equal(stats.directBodies, 3);
    if (packed) {
      assert.equal(stats.directMobGpu, 3);
      assert.equal(stats.directWebGpu, 1);
    }
    assert.equal(stats.directTransfers, 1);
    assert.equal(stats.directHits, 1);
    return ops;
  }
  assert.deepEqual(run(true), run(false));
});
test('scoped crops consume both alpha writes and keep the outer canvas state', () => {
  const { gpu, begin, vertices, stats } = fakeGpu();
  let paths = 0;
  const cx = {
    imageSmoothingEnabled: true,
    globalCompositeOperation: 'source-over',
    globalAlpha: 0.25,
    beginPath() {
      paths++;
    },
  };
  const contexts = [cx, { canvas: { width: 16, height: 16 } }];
  const v = new DataView(new ArrayBuffer(103));
  for (const [p, k] of [
    [0, 3],
    [5, 25],
    [14, 25],
    [23, 6],
    [52, 36],
    [93, 14],
    [98, 4],
  ])
    v.setUint8(p, k);
  v.setUint32(57, 1, true);
  for (const [p, k] of [
    [10, 1],
    [19, 0.75],
    [28, 0],
    [32, 2],
    [36, -2],
    [40, 0],
    [44, 50],
    [48, 20],
    [69, 16],
    [73, 16],
    [85, 8],
    [89, 12],
  ])
    v.setFloat32(p, k, true);
  begin();
  assert.equal(gpu.scopedCrop(v, 0, contexts), 103);
  gpu.flush();
  assert.deepEqual(vertices.slice(0, 6), [0, 16, -24, 0, 38, 28]);
  assert.equal(vertices[10], 0.75);
  assert.equal(cx.globalAlpha, 0.25);
  assert.equal(paths, 1);
  v.setUint8(99, 2);
  assert.equal(gpu.scopedCrop(v, 0, contexts), 0);
  v.setUint8(99, 0);
  v.setFloat32(19, NaN, true);
  assert.equal(gpu.scopedCrop(v, 0, contexts), 0);
  v.setFloat32(19, 1, true);
  v.setFloat32(32, 0, true);
  assert.equal(gpu.scopedCrop(v, 0, contexts), 0);
  assert.equal(paths, 1);
  assert.equal(stats.directScopedCrops, 1);
});

test('compact damage records submit a live bar below each cached label in packet order', () => {
  const { gpu, stats, begin, gl } = fakeGpu();
  const values = [];
  gl.bufferSubData = (kind, pos, v) => values.push(...v.subarray(0, 48));
  stats.directBars = stats.damagedPlates = stats.directRects = stats.directPlateInstances = 0;
  const record = {
    width: 100,
    scale: 0.125,
    layout: {
      damaged: true,
      y: 80,
      scratch: 4,
      tile: { radius: 80, canvas: { width: 120, height: 60 } },
    },
  };
  const view = new DataView(new ArrayBuffer(32));
  for (const p of [0, 16]) {
    view.setUint8(p, 254);
    view.setUint32(p + 4, (p === 0 ? 2 : 0) << 10, true);
    view.setFloat32(p + 8, 50 + p, true);
    view.setFloat32(p + 12, 25, true);
  }
  begin();
  const out = {};
  assert.equal(
    gpu.rectangles.records(
      view,
      0,
      { get: () => record, health: new Float32Array([30, 20, 40, 15]) },
      0.125,
      4,
      100,
      100,
      out,
    ),
    32,
  );
  gpu.flush();
  assert.equal(out.visible, 2);
  assert.equal(stats.damagedPlates, 2);
  assert.equal(stats.directBars, 2);
  assert.deepEqual([values[11], values[23], values[35], values[47]], [2, 0, 2, 0]);
  assert.deepEqual(values.slice(0, 6), [0.125, 6.25, 5, 1.875, 50, 35]);
  assert.deepEqual(values.slice(24, 30), [0.125, 6.25, 3.75, 2.5, 66, 35]);
});

test('replayed immutable masks and both composites stay resident until idle or stopped', () => {
  const { canvas, gl, calls } = fakeGpu();
  canvas.width = 2560;
  canvas.height = 1440;
  let deleted = 0;
  gl.deleteTexture = () => deleted++;
  const device = createDirectDevice(canvas, 3072);
  const verts = new Float32Array(12);
  const begin = () => device.begin(canvas.width, canvas.height, 0, 0, 1);
  const screen = { width: canvas.width, height: canvas.height };
  const masks = Array.from({ length: 5 }, () => ({ width: 1024, height: 1024 }));
  const layers = [masks[0], screen, ...masks.slice(1), { ...screen }];
  const draw = (images) => {
    begin();
    for (const image of images) device.draw(verts, 1, image, true);
  };
  draw(layers);
  const expected = 4 * 1024 ** 2 + screen.width * screen.height;
  assert.equal(device.imageStats.motionExtraPixels, expected);
  draw(layers);
  assert.equal(calls.filter((x) => x === 'transfer').length, 7);
  assert.equal(calls.filter((x) => x === 'upload').length, 0);
  assert.equal(device.imageStats.motionImageHits, 7);
  layers[2] = { ...layers[2] };
  draw(layers);
  assert.equal(calls.filter((x) => x === 'upload').length, 1);
  assert.equal(device.imageStats.motionImageUploads, 8);
  for (let i = 0; i < 720; i++) begin();
  assert.equal(deleted, 0);
  for (let i = 0; i < 60; i++) begin();
  assert.equal(deleted, 1);
  assert.equal(device.imageStats.motionExtraPixels, 4 * 1024 ** 2);
  device.releaseImages();
  assert.equal(deleted, 5);
  assert.equal(device.imageStats.motionExtraPixels, 0);
  // Even a rejected oversized image must leave the next slot usable.
  draw([masks[0], { width: 4096, height: 4096 }, masks[1]]);
  assert.equal(device.imageStats.motionExtraPixels, 1024 ** 2);
  const count = device.imageStats.motionImageUploads;
  begin();
  device.draw(verts, 1, masks[0]);
  device.draw(verts, 1, masks[0]);
  assert.equal(device.imageStats.motionImageUploads, count + 2);
  device.releaseImages();
  assert.equal(deleted, 6);
});

test('skip transparent pure paints without skipping draw state or blend modes', () => {
  const { direct, stats } = setup();
  const ctx = { globalAlpha: 0, globalCompositeOperation: 'source-over', filter: 'none' };
  for (const [op, n] of [
    [8, 5],
    [9, 5],
    [10, 10],
    [11, 9],
  ]) {
    const v = new DataView(new ArrayBuffer(n));
    v.setUint8(0, op);
    assert.equal(direct.paint(op, v, 0, [ctx]), n);
    assert.equal(direct.paint(op, v, 0, [{ ...ctx, globalAlpha: 0.001 }]), 0);
    assert.equal(direct.paint(op, v, 0, [{ ...ctx, globalCompositeOperation: 'copy' }]), 0);
    assert.equal(direct.paint(op, v, 0, [{ ...ctx, filter: 'url(#paint)' }]), 0);
    assert.equal(direct.paint(op, new DataView(v.buffer, 0, n - 1), 0, [ctx]), 0);
  }
  assert.equal(stats.directInvisiblePaths, 4);
});

test('a transient large web keeps the native path and uses the worker atlas only while visible', () => {
  const a = setup();
  const v = new DataView(new ArrayBuffer(199));
  for (const [offset, op] of [
    [0, 0],
    [62, 17],
    [67, 3],
    [72, 21],
    [80, 6],
    [109, 10],
    [119, 14],
    [124, 4],
    [129, 6],
    [158, 36],
  ]) {
    v.setUint8(offset, op);
    v.setUint32(offset + 1, offset < 129 ? 136 : 0, true);
  }
  v.setUint32(5, 352, true);
  v.setUint32(9, 352, true);
  v.setUint8(13, 3);
  v.setUint32(163, 136, true);
  [0, 0, 352, 352, -60, -60, 120, 120].forEach((x, i) => v.setFloat32(167 + i * 4, x, true));
  assert.equal(a.direct.pathTile(v, 0, 136), false);
  a.backend.body = () => {
    a.backend.remote = true;
    try {
      assert.ok(a.direct.pathTile(v, 0, 136));
      assert.equal(a.direct.pathTile(v, 0, 137), false);
      assert.equal(a.direct.pathTile(new DataView(v.buffer, 0, 198), 0, 136), false);
      v.setUint8(109, 11);
      assert.equal(a.direct.pathTile(v, 0, 136), false);
      v.setUint8(109, 10);
    } finally {
      a.backend.remote = false;
    }
  };
  a.open();
  assert.equal(a.hit(), 1);
  a.render();
  assert.equal(a.stats.directPathTiles, 1);
  const canvas = {
    width: 2560,
    height: 1440,
    ownerDocument: { createElement: () => ({ getContext: () => ({}) }) },
  };
  const ops = [];
  const gpu = createDirectGpu(canvas, a.stats, () => ({
    dimensions: canvas,
    remote: true,
    begin() {},
    upload(x, y, w, h) {
      ops.push([x, y, w, h]);
    },
    draw(v, n) {
      ops.push([n, v[10]]);
    },
  }));
  const ctx = {
    imageSmoothingEnabled: true,
    globalCompositeOperation: 'source-over',
    globalAlpha: 0,
    getTransform: () => ({ a: 2, b: 0, c: 0, d: 2, e: 200, f: 300 }),
  };
  const contexts = { 0: ctx, 136: { canvas: { width: 352, height: 352 } } };
  gpu.begin(ctx, 0, 0, 1);
  assert.equal(gpu.crop(v, 158, contexts), 41);
  gpu.flush();
  assert.deepEqual(ops, []);
  ctx.globalAlpha = 0.125;
  assert.equal(gpu.crop(v, 158, contexts), 41);
  gpu.flush();
  assert.deepEqual(ops, [
    [2048, 0, 352, 352],
    [1, 0.125],
  ]);
  assert.equal(a.stats.directLifts, 0);
  ctx.globalAlpha = 0;
  ctx.globalCompositeOperation = 'copy';
  assert.equal(gpu.crop(v, 158, contexts), 0);
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 0.5;
  contexts[136].canvas.width = 513;
  assert.equal(gpu.crop(v, 158, contexts), 0);
});

test('validated quadratic strokes are emitted ahead of a reusable body and reject a bad last leg atomically', () => {
  const data = new Uint8Array(256),
    v = new DataView(data.buffer);
  let p = 0;
  function op(code, ...args) {
    data[p] = code;
    p += 5;
    if ([21, 22, 45].includes(code)) {
      data.set(args, p);
      p += args.length;
    } else
      for (const val of args) {
        v.setFloat32(p, val, true);
        p += 4;
      }
  }
  op(3);
  op(33, 4);
  op(45, 1);
  op(22, 51, 51, 51);
  op(14);
  op(6, 4, 0, 0, 4, 80, 90);
  op(26, 0, 0);
  op(28, 20, 4, 32, 0);
  op(9);
  op(14);
  op(26, 0, 0);
  const last = p + 5;
  op(28, 20, -4, 32, 0);
  op(9);
  op(21, 120, 80, 40);
  op(14);
  op(31, 0, 0, 12, 0, Math.PI * 2);
  p++;
  op(8);
  op(14);
  op(4);
  const prog = createMobPrograms(),
    result = [],
    stats = {};
  const draw = createDirectParts(
    stats,
    (...a) => result.push(a),
    () => result.push('body'),
    () => result.push('order'),
  );
  const mobs = {
    rigid(body) {
      const s = prog.discover(body, 0);
      assert.deepEqual([...s.codes], [3, 6, 21, 14, 31, 8, 14, 4]);
      return { frame: {}, a: 4, b: 0, x: 80, y: 90 };
    },
  };
  function render() {
    const ops = prog.discover(v, 0);
    ops.data.set(data.subarray(0, ops.size));
    return draw(ops, [{ lineCap: 'round' }], null, mobs, false);
  }
  assert.ok(render());
  assert.deepEqual(result, [
    'order',
    [128, 0, 0.625, 0.125, 80, 90, 8, 0.2, 0.2, 0.2, 1, 6],
    [128, 0, 0.625, -0.125, 80, 90, 8, 0.2, 0.2, 0.2, 1, 6],
    'body',
  ]);
  result.length = 0;
  v.setFloat32(last, 100, true);
  assert.equal(render(), false);
  assert.deepEqual(result, []);
  assert.equal(stats.directLegs, 2);
});

test('paired wings retain both transforms and original alpha with full fallback for partial arcs', () => {
  const data = new Uint8Array(270),
    v = new DataView(data.buffer);
  let p = 0;
  function op(code, ...args) {
    data[p] = code;
    p += 5;
    if (code === 21) {
      data.set(args, p);
      p += args.length;
    } else
      for (const val of args) {
        v.setFloat32(p, val, true);
        p += 4;
      }
  }
  op(3);
  op(21, 42, 42, 42);
  op(14);
  op(6, 4, 0, 0, 4, 80, 90);
  op(31, 0, 0, 12, 0, Math.PI * 2);
  p++;
  op(8);
  op(25, 0.5);
  op(21, 255, 255, 255);
  let end;
  for (const y of [-4, 4]) {
    op(14);
    op(6, 0, 2, -2, 0, 80, 90);
    op(32, 2, y, 12, 9, 0, 0, Math.PI * 2);
    end = p - 4;
    p++;
    op(8);
  }
  op(25, 1);
  op(14);
  op(4);
  const prog = createMobPrograms(),
    result = [],
    stats = {};
  const draw = createDirectParts(
    stats,
    (...a) => result.push(a),
    () => result.push('body'),
    () => result.push('order'),
  );
  function render() {
    const ops = prog.discover(v, 0);
    ops.data.set(data.subarray(0, ops.size));
    return draw(ops, [{ lineCap: 'round' }], null, { rigid: () => ({ frame: {} }) }, false);
  }
  assert.ok(render());
  assert.deepEqual(result.slice(0, 2), ['order', 'body']);
  assert.deepEqual(result[2], [0, 24, -18, 0, 88, 94, 1, 1, 1, 0, 0.5, 7]);
  assert.deepEqual(result[3], [0, 24, -18, 0, 72, 94, 1, 1, 1, 0, 0.5, 7]);
  result.length = 0;
  v.setFloat32(end, Math.PI, true);
  assert.equal(render(), false);
  assert.deepEqual(result, []);
  assert.equal(stats.directWingsDrawn, 2);
});

function directGroupFixture() {
  const a = setup(),
    drawn = [];
  const pen = { save() {}, restore() {}, beginPath() {}, clearRect() {} };
  const canvas = {
    width: 2560,
    height: 1305,
    ownerDocument: { createElement: () => ({ getContext: () => pen }) },
  };
  const gpu = createDirectGpu(canvas, a.stats, () => ({
    dimensions: canvas,
    remote: true,
    begin() {},
    upload() {},
    draw(v, n) {
      drawn.push([...v.subarray(0, n * 12)]);
    },
  }));
  Object.assign(a.backend, { stamp: gpu.stamp, shadow: gpu.shadow });
  const ctx = { globalAlpha: 1, globalCompositeOperation: 'source-over', beginPath() {} };
  gpu.begin(ctx, 0, 0, 1);
  return { ...a, gpu, drawn, ctx };
}

test('a second stroke width after an attachment stays in the atlas and leaves the outer restore', () => {
  const { direct, gpu, ctx, drawn } = directGroupFixture();
  const mobs = createMobPrograms(),
    contexts = [ctx],
    calls = [];
  const v = new DataView(new ArrayBuffer(107));
  for (let [p, op] of [
    [0, 33],
    [9, 45],
    [15, 33],
    [24, 22],
    [32, 14],
    [37, 6],
    [66, 26],
    [79, 27],
    [92, 9],
    [97, 14],
    [102, 4],
  ])
    v.setUint8(p, op);
  v.setFloat32(5, 5, true);
  v.setUint8(14, 1);
  v.setFloat32(20, 7, true);
  v.setFloat32(42, 1, true);
  v.setFloat32(54, 1, true);
  v.setFloat32(84, 24, true);
  const paint = (view) => direct.paint(33, view, 0, contexts, (p, n) => calls.push([p, n]), mobs);
  assert.equal(paint(new DataView(v.buffer, 0, 106)), 0);
  v.setUint32(93, 1, true);
  assert.equal(paint(v), 0);
  v.setUint32(93, 0, true);
  assert.equal(paint(v), 102);
  assert.equal(contexts[0], ctx);
  assert.deepEqual(calls, [[0, 102]]);
  gpu.flush();
  assert.equal(drawn.length, 1);
});

test('only full unfiltered circular shadow fills become ordered ellipses', () => {
  const { direct, gpu, ctx, drawn, stats } = directGroupFixture();
  const v = new DataView(new ArrayBuffer(91));
  for (let [p, op] of [
    [0, 25],
    [9, 21],
    [17, 14],
    [22, 6],
    [51, 31],
    [77, 8],
    [82, 25],
  ])
    v.setUint8(p, op);
  ctx.globalAlpha = 0.2;
  for (let [p, n] of [
    [5, 0.2],
    [27, 0.125],
    [39, 0.125],
    [43, 200],
    [47, 100],
    [64, 175],
    [72, Math.PI * 2],
    [87, 1],
  ])
    v.setFloat32(p, n, true);
  const paint = (view) => direct.paint(8, view, 77, [ctx]);
  assert.equal(paint(new DataView(v.buffer, 0, 90)), 0);
  ctx.filter = 'blur(2px)';
  assert.equal(paint(v), 0);
  ctx.filter = 'none';
  v.setFloat32(72, Math.PI, true);
  assert.equal(paint(v), 0);
  v.setFloat32(72, Math.PI * 2, true);
  v.setUint32(52, 1, true);
  assert.equal(paint(v), 0);
  v.setUint32(52, 0, true);
  assert.equal(paint(v), 5);
  gpu.flush();
  assert.equal(stats.directShadowFills, 1);
  assert.deepEqual(drawn, [[21.875, 0, 0, 21.875, 200, 100, 0, 0, 0, 0, Math.fround(0.2), 7]]);
});

test('repeated radial decorations fit a shared pose with a bounded matrix count', () => {
  const mobs = createMobPrograms(),
    v = new DataView(new ArrayBuffer(7000));
  mobs.edit(42, 61);
  function ring(n) {
    v.setUint8(0, 3);
    let p = 5;
    for (let i = 0; i < n; i++) {
      v.setUint8(p, 21);
      p += 8;
      v.setUint8(p, 6);
      v.setFloat32(p + 5, 1, true);
      v.setFloat32(p + 17, 1, true);
      p += 29;
      v.setUint8(p, 10);
      v.setUint32(p + 5, 42, true);
      p += 10;
    }
    v.setUint8(p, 14);
    v.setUint8(p + 5, 4);
    return mobs.discover(v, 0);
  }
  assert.equal(ring(37).matrices.length, 37);
  new Uint8Array(v.buffer).fill(0);
  assert.equal(ring(69).matrices.length, 69);
  new Uint8Array(v.buffer).fill(0);
  assert.equal(ring(128), undefined);
});

test('transient stamps reuse only validated layouts and keep retained pose bytes private', () => {
  const programs = createMobPrograms();
  const bytes = new Uint8Array(96);
  const v = new DataView(bytes.buffer);
  function emit(p, op) {
    v.setUint8(p, op);
  }
  emit(0, 3);
  emit(5, 21);
  emit(13, 6);
  v.setFloat32(18, 1, true);
  v.setFloat32(30, 1, true);
  emit(42, 25);
  v.setFloat32(47, 0.25, true);
  emit(51, 10);
  v.setUint32(56, 27, true);
  emit(61, 14);
  emit(66, 4);
  programs.edit(27, 61);
  const point = new DataView(new ArrayBuffer(8));
  programs.edit(27, 63, point, 0);
  function sample(transient = true) {
    const ops = programs.discover(v, 0, false, transient);
    if (ops) ops.data.set(bytes.subarray(0, ops.size));
    return ops;
  }
  const cached = sample(),
    retained = sample(false);
  assert.notEqual(cached, retained);
  assert.equal(programs.bounds(cached, 0, cached.size).x, -2);
  v.setFloat32(34, 300, true);
  assert.equal(sample(), cached);
  assert.equal(programs.bounds(cached, 0, cached.size).x, 298);
  assert.equal(programs.bounds(retained, 0, retained.size).x, -2);
  v.setFloat32(47, 2, true);
  assert.equal(sample(), undefined);
  v.setFloat32(47, 0.25, true);
  v.setUint32(52, 1, true);
  assert.equal(sample(), undefined);
  v.setUint32(52, 0, true);
  programs.edit(27, 62);
  assert.equal(sample(), undefined);
  programs.edit(27, 61);
  // Both styles use nine bytes. Matching size and operation count is
  // insufficient even when all references are still valid.
  emit(42, 33);
  assert.notEqual(sample(), cached);
  emit(42, 25);
  assert.equal(sample().codes[3], 25);
});
test('bounds restore all parent transforms and stroke widths after nested groups', () => {
  const m = createMobPrograms();
  const stream = [];
  function op(code, ...args) {
    const b = new Uint8Array(5 + args.length * 4),
      d = new DataView(b.buffer);
    b[0] = code;
    args.forEach((x, i) => d.setFloat32(5 + i * 4, x, true));
    stream.push(...b);
  }
  op(3);
  op(33, 2);
  op(6, 1, 0, 0, 1, 20, 40);
  op(22);
  stream.push(20, 30, 40);
  for (let i = 0; i < 5; i++) {
    op(3);
    op(6, 2, 0, 0, 3, 320, 600);
    op(33, 90);
  }
  for (let i = 0; i < 5; i++) op(4);
  op(14);
  op(26, 0, 0);
  op(27, 6, 8);
  op(9);
  op(14);
  op(4);
  const raw = Uint8Array.from(stream);
  const ttl = m.discover(new DataView(raw.buffer), 0, false, true);
  ttl.data.set(raw);
  assert.deepEqual(m.bounds(ttl, 0, ttl.size), { side: 14, x: 16, y: 37 });
});

test('direct batches include single sprites, reuse textures and split at capacity', () => {
  const a = fakeGpu(),
    src = { width: 32, height: 32 };
  a.begin();
  for (let i = 0; i < 8193; i++) a.put(src);
  a.gpu.flush();
  assert.deepEqual(a.calls, ['upload', 8192, 1]);
  assert.equal(a.stats.directHits, 8192);
  a.begin();
  a.gpu.invalidate(src);
  a.put(src);
  a.gpu.flush();
  assert.equal(a.stats.directUploads, 2);
});
test('resident pages cannot be overwritten by other sprites in the same frame', () => {
  const a = fakeGpu(),
    src = { width: 256, height: 256 };
  a.begin();
  a.put(src);
  for (let i = 0; i < 56; i++) a.put({ ...src });
  a.put(src);
  a.gpu.flush();
  assert.equal(a.stats.directHits, 1);
  assert.equal(a.stats.directTransfers, 1);
  assert.equal(a.stats.directEvictions, 0);
  a.begin();
  a.put({ ...src });
  a.put(src);
  a.gpu.flush();
  assert.equal(a.stats.directUploads, 58);
});
test('only a native foreground followed by another GPU paint requires an ordered transfer', () => {
  const a = fakeGpu(),
    src = { width: 16, height: 16 };
  a.begin();
  a.put(src);
  a.gpu.mark();
  a.gpu.mark();
  a.put(src);
  a.gpu.mark();
  a.gpu.flush();
  assert.deepEqual(a.calls, ['upload', 1, 'transfer', 1, 'clear', 1]);
  assert.equal(a.stats.directLifts, 1);
});
