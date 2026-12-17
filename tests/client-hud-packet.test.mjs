import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { createHudSender, createHudPlayer, replayHud } from '../tools/client/hud-packet.mjs';
import { createDirectRenderer } from '../tools/client/direct-renderer.mjs';
import { createPaintStack } from '../tools/client/paint-stack.mjs';

const oldCanvas = globalThis.OffscreenCanvas,
  oldPath = globalThis.Path2D;
after(() => {
  globalThis.OffscreenCanvas = oldCanvas;
  globalThis.Path2D = oldPath;
});
class Surface {
  constructor(width = 100, height = 60) {
    this.width = width;
    this.height = height;
    const log = (this.log = []);
    this.ctx = {
      canvas: this,
      globalAlpha: 1,
      fillStyle: 'red',
      strokeStyle: 'blue',
      lineWidth: 1,
      lineCap: 'round',
      lineJoin: 'round',
      textAlign: 'start',
      font: '12px Game',
      imageSmoothingEnabled: true,
      globalCompositeOperation: 'source-over',
      miterLimit: 10,
      lineDashOffset: 0,
      direction: 'ltr',
      textBaseline: 'alphabetic',
      filter: 'none',
      matrix: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
      getTransform() {
        return this.matrix;
      },
      setTransform(a, b, c, d, e, f) {
        this.matrix = { a, b, c, d, e, f };
      },
      beginPath() {},
      save() {
        log.push('save');
      },
      restore() {
        log.push('restore');
      },
      clearRect() {
        log.push('clear');
      },
      fillText(t, x, y) {
        log.push([t, x, y, this.fillStyle, this.globalAlpha, this.matrix.e]);
      },
      drawImage(image, ...args) {
        log.push([image, ...args]);
      },
      measureText(s) {
        log.push(s);
        return { width: 12 };
      },
      fill(p, rule) {
        log.push([p, rule]);
      },
      fillRect() {
        log.push('fill');
      },
    };
  }
  getContext() {
    return this.ctx;
  }
  transferToImageBitmap() {
    return {
      events: this.log.splice(0),
      close() {
        this.closed = true;
      },
    };
  }
}
globalThis.OffscreenCanvas = Surface;
globalThis.Path2D = class {
  calls = [];
  moveTo(x, y) {
    this.calls.push([x, y]);
  }
  arc(...args) {
    this.calls.push(args);
  }
  closePath() {
    this.calls.push('close');
  }
};
function fixture() {
  const stats = { directPaintSaves: 0, directPaintNativeSaves: 0 };
  const upper = new Surface(),
    lower = new Surface();
  const a = createPaintStack(upper.ctx, stats),
    b = createPaintStack(lower.ctx, stats);
  const sender = createHudSender(stats, replayHud),
    player = createHudPlayer(replayHud);
  function start(now = 0, clear = true) {
    a.begin();
    b.begin();
    sender.start(a, b, now);
    if (clear) b.clearRect(0, 0, 100, 60);
  }
  function end() {
    const packet = sender.end();
    a.releasePaint();
    b.releasePaint();
    return packet;
  }
  return { stats, upper, lower, a, b, sender, player, start, end };
}
test('ordered HUD uses native paint values, scratch pixels and the original text', () => {
  const { a, b, upper, lower, player, start, end, sender } = fixture();
  start();
  b.fillText('蝎子', 6, 4);
  a.save();
  a.globalAlpha = 0.5;
  a.fillStyle = 'yellow';
  a.setTransform(1, 0, 0, 1, 18, 3);
  a.fillText('123.4 FPS', 2.5, 7);
  a.restore();
  a.drawImage(lower, 1, 2, 3, 4);
  a.fillStyle = 'black';
  const packet = end();
  assert.deepEqual(upper.log, []);
  assert.deepEqual(lower.log, []);
  assert.equal(upper.ctx.fillStyle, 'black');
  assert.equal(upper.ctx.globalAlpha, 1);
  const image = player.render(100, 60, packet);
  assert.deepEqual(image.events[0], ['123.4 FPS', 2.5, 7, 'yellow', 0.5, 18]);
  assert.deepEqual(image.events[1][0].log, ['clear', ['蝎子', 6, 4, 'red', 1, 0]]);
  assert.deepEqual(image.events[1].slice(1), [1, 2, 3, 4]);
  sender.recycle(packet.v.buffer);
  start(12);
  assert.equal(end().v.buffer, packet.v.buffer);
  player.stop();
  sender.stop();
});
test('the clipped iris sends a fill only for a full opaque scratch pass', () => {
  const { a, upper, start, end, player, stats } = fixture();
  const id = 47,
    src = new Surface().ctx;
  upper.ctx.shadowColor = src.shadowColor = 'rgba(0, 0, 0, 0)';
  src.fillStyle = '#000000';
  stats.directTransitions = 0;
  const data = new DataView(new ArrayBuffer(190));
  const p = 6;
  const put = (at, code, handle) => {
    data.setUint8(p + at, code);
    data.setUint32(p + at + 1, handle, true);
  };
  for (const [at, code] of [
    [0, 17],
    [5, 3],
    [10, 17],
    [15, 21],
    [23, 6],
    [52, 19],
  ])
    put(at, code, id);
  for (const [at, code] of [
    [73, 14],
    [78, 6],
    [107, 16],
    [128, 31],
    [154, 12],
    [159, 35],
  ])
    put(at, code, 0);
  for (const [at, n] of [
    [28, 2],
    [40, 2],
    [65, 50],
    [69, 30],
  ])
    data.setFloat32(p + at, n, true);
  data.setUint32(p + 164, id, true);
  const draw = () => a.transition(data, 190, id, src, 50, 30);
  start();
  a.setTransform(2, 0, 0, 2, 0, 0);
  src.worldClipped = true;
  assert.equal(draw(), false);
  src.worldClipped = false;
  src.globalAlpha = 0.9;
  assert.equal(draw(), false);
  src.globalAlpha = 1;
  data.setFloat32(p + 65, 49, true);
  assert.equal(draw(), false);
  data.setFloat32(p + 65, 50, true);
  put(10, 17, id + 1);
  assert.equal(draw(), false);
  put(10, 17, id);
  assert.equal(a.transition(data, 189, id, src, 50, 30), false);
  assert.equal(draw(), true);
  assert.equal(a.fillStyle, 'red');
  a.fillText('after', 1, 2);
  const packet = end();
  assert.equal(stats.directTransitions, 1);
  assert.equal(packet.changes.length, 0);
  assert.deepEqual(player.render(100, 60, packet).events, ['fill', ['after', 1, 2, 'red', 1, 0]]);
  assert.equal(stats.hudReject, 0);
  assert.equal(draw(), false);
});

test('size churn reuses detached HUD staging surfaces and preserves outstanding snapshots', () => {
  const { a, start, end, stats, sender } = fixture();
  const sources = Array.from({ length: 36 }, (_, i) => new Surface(12 + i, 15));
  const images = [];
  for (let i = 0; i < sources.length; i++) {
    start(i);
    a.drawImage(sources[i], 0, 0);
    const packet = end();
    images.push(packet.changes[0].bitmap);
    sender.recycle(packet.v.buffer);
  }
  assert.equal(stats.hudScratchCreated, 24);
  assert.equal(stats.hudScratchResized, 12);
  for (let i = 0; i < images.length; i++) {
    assert.equal(images[i].events.length, 1);
    assert.equal(images[i].events[0][0], sources[i]);
  }
  start(40);
  a.drawImage(sources[0], 0, 0);
  assert.deepEqual(end().changes, []);
  start(41);
  a.drawImage(new Surface(47, 15), 0, 0);
  assert.ok(end());
  assert.equal(stats.hudScratchResized, 12);
});
test('a failed snapshot cannot leak stale pixels into the next HUD image', () => {
  const { a, start, end, stats } = fixture();
  const transfer = Surface.prototype.transferToImageBitmap;
  try {
    Surface.prototype.transferToImageBitmap = () => {
      throw Error('lost');
    };
    start();
    a.drawImage(new Surface(22, 22), 0, 0);
    assert.equal(end(), undefined);
  } finally {
    Surface.prototype.transferToImageBitmap = transfer;
  }
  const next = new Surface(22, 22);
  start(100);
  a.drawImage(next, 0, 0);
  const p = end();
  assert.equal(stats.hudScratchCreated, 2);
  assert.equal(p.changes[0].bitmap.events.length, 1);
  assert.equal(p.changes[0].bitmap.events[0][0], next);
});

test('synchronous read drains preceding commands once, then resumes local painting', () => {
  const { a, upper, lower, stats, start, end } = fixture();
  start();
  a.fillStyle = 'green';
  a.fillText('A', 0, 0);
  assert.equal(a.measureText('B').width, 12);
  a.fillText('C', 1, 2);
  assert.equal(end(), undefined);
  assert.deepEqual(upper.log, [['A', 0, 0, 'green', 1, 0], 'B', ['C', 1, 2, 'green', 1, 0]]);
  assert.deepEqual(lower.log, ['clear']);
  assert.equal(stats.hudReject, 1);
  start(1);
  assert.ok(end());
});
test('asset uploads commit only on success, reuse until invalidation and release on idle or stop', () => {
  const { a, player, start, end, sender } = fixture();
  const image = new Surface(32, 32);
  function draw(t) {
    start(t);
    a.drawImage(image, 0, 0);
    const p = end();
    player.render(100, 60, p);
    return p;
  }
  start();
  a.drawImage(image, 0, 0);
  a.measureText('read');
  assert.equal(end(), undefined);
  const initial = draw(1).changes[0].bitmap;
  assert.equal(draw(10).changes.length, 0);
  image.hudVersion = 1;
  const next = draw(11).changes[0].bitmap;
  assert.ok(initial.closed);
  sender.invalidate(image);
  const last = draw(12).changes[0].bitmap;
  assert.ok(next.closed);
  assert.equal(draw(14999).changes.length, 0);
  assert.ok(!last.closed);
  const fresh = draw(31000).changes[0].bitmap;
  assert.ok(last.closed);
  player.stop();
  sender.stop();
  assert.ok(fresh.closed);
  assert.equal(draw(32000).changes.length, 1);
});
test('HUD and vector packets share one path copy and invalidate both uploads on edit', () => {
  let vector;
  const gpu = {
    ordered: true,
    setVectors(sender) {
      vector = sender;
    },
    invalidateVectorPath(path) {
      vector.invalidate(path);
    },
  };
  const doc = {
    getElementById: () => ({ before() {} }),
    createElement: () => ({ setAttribute() {}, addEventListener() {}, getContext: () => ({}) }),
  };
  const senders = [];
  const renderer = createDirectRenderer(
    {},
    doc,
    {},
    () => gpu,
    () => ({}),
    undefined,
    undefined,
    (stats, paths) => {
      const sender = createHudSender(stats, replayHud, paths);
      senders.push(sender);
      return sender;
    },
  );
  const src = new Path2D();
  const v = new DataView(new ArrayBuffer(13));
  v.setUint8(0, 63);
  v.setFloat32(5, 1.5, true);
  v.setFloat32(9, 3, true);
  renderer.pathData(src, v, 0, 13);
  function flush(sender) {
    const { a } = fixture();
    a.begin();
    sender.start(a, null, 0);
    a.fill(src);
    const packet = sender.end();
    a.releasePaint();
    return packet;
  }
  assert.equal(senders.length, 2);
  const old = senders.map(flush);
  const prefix = old[0].changes[0].path;
  assert.equal(prefix.buffer, old[1].changes[0].path.buffer);
  for (const sender of senders) assert.equal(flush(sender).changes.length, 0);
  v.setUint8(0, 70);
  renderer.pathData(src, v, 0);
  for (const sender of senders) {
    const update = flush(sender);
    assert.equal(update.changes.length, 1);
    const bytes = update.changes[0].path;
    assert.equal(bytes.length, 18);
    assert.equal(bytes[13], 70);
    assert.deepEqual(prefix, bytes.subarray(0, 13));
  }
  assert.equal(prefix.length, 13);
  assert.equal(prefix[0], 63);
});

test('native paths survive overwrites of WASM bytes and late arc or close commands', () => {
  const { a, sender, start, player, end } = fixture(),
    src = new Path2D();
  const view = new DataView(new ArrayBuffer(64), 3);
  view.setUint8(0, 63);
  view.setFloat32(5, 4, true);
  view.setFloat32(9, 9, true);
  sender.path(src, view, 0, 13);
  view.setUint8(0, 66);
  for (let j = 0; j < 5; j++) view.setFloat32(5 + 4 * j, j + 1, true);
  view.setUint8(25, 1);
  sender.path(src, view, 0);
  view.setUint8(0, 70);
  function draw() {
    start();
    a.fill(src, 'evenodd');
    const p = end();
    return player.render(100, 60, p).events[0];
  }
  const [first, rule] = draw();
  assert.equal(rule, 'evenodd');
  assert.deepEqual(first.calls, [
    [4, 9],
    [1, 2, 3, 4, 5, true],
  ]);
  assert.equal(draw()[0], first);
  sender.path(src, view, 0);
  assert.deepEqual(draw()[0].calls, [...first.calls, 'close']);
  start();
  a.fill(src);
  sender.path(src, view, 0);
  assert.equal(end(), undefined);
});

test('unbounded scenes, partially cleared scratch, resizing and repeated failures stay local', () => {
  const { start, end, a, b, upper, lower, stats } = fixture();
  start(0, false);
  a.drawImage(lower, 0, 0);
  assert.equal(end(), undefined);
  start(1);
  a.drawImage(new Surface(2000, 1200), 0, 0);
  assert.equal(end(), undefined);
  start(2);
  a.fillRect(0, 0, 10, 10);
  assert.equal(end(), undefined);
  assert.equal(stats.hudDeferred, 1);
  assert.equal(stats.hudReject, 2);
  start(201);
  assert.ok(end());
  start(220);
  for (let j = 0; j < 4096; j++) a.fillRect(0, 0, 2, 3);
  assert.equal(end(), undefined);
  assert.equal(upper.log.filter((v) => v === 'fill').length, 4097);
  start(230);
  b.releasePaint();
  assert.equal(end(), undefined);
  lower.width = 101;
  start(500);
  assert.equal(end(), undefined);
});
test('working set fits two megapixels, and an in-use bitmap cannot be evicted', () => {
  const { a, start, end, stats } = fixture(),
    imgs = Array.from({ length: 3 }, () => new Surface(1024, 1024));
  start();
  for (const img of imgs) a.drawImage(img, 0, 0);
  assert.equal(end(), undefined);
  assert.equal(stats.hudPixels, 2 * 1024 * 1024);
  start(1);
  a.drawImage(imgs[0], 0, 0);
  a.drawImage(imgs[2], 0, 0);
  assert.equal(end().changes.length, 2);
  start(2);
  a.drawImage(imgs[0], 0, 0);
  assert.equal(end().changes.length, 0);
});

test('paired damage draws share the source rectangle size and retain both alpha blends', () => {
  const { a, b, lower, player, start, end, stats } = fixture();
  const asset = new Surface(44, 32);
  start();
  b.globalAlpha = 0.375;
  assert.equal(b.damagePair(asset, 44, 16, 30.25, 12.125, 13.75, 5), true);
  b.fillText('after', 1, 2);
  a.drawImage(lower, 0, 0);
  const packet = end();
  assert.equal(stats.hudDamagePairs, 1);
  assert.equal(stats.hudSources, 1);
  const image = player.render(100, 60, packet),
    ops = image.events[0][0].log;
  assert.equal(ops[0], 'clear');
  assert.equal(ops[1][0], ops[2][0]);
  assert.deepEqual(ops[1].slice(1), [0, 0, 44, 16, 30.25, 12.125, 13.75, 5]);
  assert.deepEqual(ops[2].slice(1), [0, 16, 44, 16, 30.25, 12.125, 13.75, 5]);
  assert.deepEqual(ops[3], ['after', 1, 2, 'red', 0.375, 0]);
});
test('paired text drains once on readback and rejects unavailable sources before recording', () => {
  const { a, b, lower, upper, start, end, stats } = fixture();
  const asset = new Surface(42, 34);
  start();
  assert.equal(a.damagePair(asset, 42, 17, 1, 2, 3, 4), true);
  a.measureText('read');
  assert.deepEqual(upper.log, [
    [asset, 0, 0, 42, 17, 1, 2, 3, 4],
    [asset, 0, 17, 42, 17, 1, 2, 3, 4],
    'read',
  ]);
  assert.ok(!a.damagePair(asset, 42, 17, 1, 2, 3, 4));
  assert.equal(end(), undefined);
  start(20, false);
  assert.equal(b.damagePair(asset, 42, 17, 1, 2, 3, 4), false);
  b.clearRect(0, 0, 100, 60);
  assert.equal(b.damagePair(new Surface(2000, 1200), 42, 17, 1, 2, 3, 4), false);
  assert.equal(end(), undefined);
  assert.equal(stats.hudDamagePairs, 1);
  assert.deepEqual(lower.log, ['clear', 'clear']);
});

test('vector strips keep separate path and paint lists across flushes and scene resets', () => {
  const { a, sender, player } = fixture();
  const src = new Path2D();
  const v = new DataView(new ArrayBuffer(13));
  v.setUint8(0, 63);
  v.setFloat32(5, 3, true);
  v.setFloat32(9, -2, true);
  sender.path(src, v, 0, 13);
  function packet(t, color) {
    a.begin();
    sender.start(a, null, t);
    a.fillStyle = color;
    a.fill(src, 'evenodd');
    a.fillText(color, 2, 4);
    const data = sender.end();
    a.releasePaint();
    return data;
  }
  const first = packet(10, 'red'),
    next = packet(10, 'green');
  assert.equal(first.changes.length, 1);
  assert.equal(next.changes.length, 0);
  const one = player.renderStrip(128, 32, first).events,
    two = player.renderStrip(256, 64, next).events;
  assert.deepEqual(one[0][0].calls, [[3, -2]]);
  assert.equal(one[0][0], two[0][0]);
  assert.equal(one[1][0], 'red');
  assert.equal(two[1][0], 'green');
  assert.equal(one[1][3], 'red');
  assert.equal(two[1][3], 'green');
  sender.stop();
  player.stop();
  const fresh = packet(30, 'yellow');
  assert.equal(fresh.changes.length, 1);
  const three = player.renderStrip(128, 32, fresh).events;
  assert.notEqual(three[0][0], one[0][0]);
  assert.deepEqual(three[0][0].calls, [[3, -2]]);
});
test('a strip that needs an unregistered source drains in order before continuing locally', () => {
  const { a, sender, upper, stats } = fixture();
  const missing = new Path2D();
  a.begin();
  sender.start(a, null, 0);
  a.fillText('before', 2, 5);
  a.fill(missing, 'evenodd');
  a.fillText('after', 2, 8);
  assert.equal(sender.end(), undefined);
  a.releasePaint();
  assert.deepEqual(upper.log, [
    ['before', 2, 5, 'red', 1, 0],
    [missing, 'evenodd'],
    ['after', 2, 8, 'red', 1, 0],
  ]);
  assert.equal(stats.hudReject, 1);
});
test('strip replay keeps native ellipse parameters and releases least-recently used canvases', () => {
  const { a, sender, player } = fixture();
  const old = globalThis.OffscreenCanvas,
    all = [];
  try {
    globalThis.OffscreenCanvas = class extends Surface {
      constructor(w, h) {
        super(w, h);
        all.push(this);
        this.ctx.ellipse = (...args) => this.log.push(args);
      }
    };
    function render(w) {
      a.begin();
      sender.start(a, null, 1);
      a.ellipse(1, 2, 3, 4, 0, 0, 6.28, true);
      const data = sender.end();
      a.releasePaint();
      return player.renderStrip(w, 32, data).events;
    }
    for (let i = 1; i <= 8; i++)
      assert.deepEqual(render(i * 128), [[1, 2, 3, 4, 0, 0, 6.28, true]]);
    render(128);
    render(1152);
    assert.equal(all.length, 9);
    assert.equal(all[0].width, 128);
    assert.equal(all[1].width, 0);
    player.stop();
    assert.ok(all.every((c) => c.width === 0));
  } finally {
    globalThis.OffscreenCanvas = old;
  }
});
