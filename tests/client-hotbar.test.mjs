import assert from 'node:assert/strict';
import test from 'node:test';
import { createCanvasCache } from '../tools/client/canvas-cache.mjs';
import { createHotbarCache } from '../tools/client/direct-hotbar.mjs';

function makeHud() {
  const buf = Buffer.alloc(8192);
  let offset = 21;
  const b = (k) => (offset = buf.writeUInt8(k, offset));
  const u = (n) => (offset = buf.writeUInt32LE(n, offset));
  const f = (n) => (offset = buf.writeFloatLE(n, offset));
  const op = (k, id = 2) => {
    b(k);
    u(id);
  };
  function matrix(x, y) {
    op(6);
    [1, 0, 0, 1, x, y].forEach(f);
  }
  const base = offset;
  op(3);
  op(45);
  b(1);
  for (let i = 0; i < 8; i++) {
    matrix(570 + i * 100, 1170);
    op(36);
    u(30);
    [0, 0, 82, 82, -41, -41, 82, 82].forEach(f);
  }
  const shortcut = offset;
  for (let i = 0; i < 4; i++) {
    op(42, 4);
    f(14);
    op(3);
    op(42, 4);
    f(14);
    matrix(570 + i * 100, 1250);
    op(42);
    f(14);
    op(44);
    b(1);
    op(43);
    b(1);
    op(42);
    f(14);
    op(33);
    f(14 * 0.12);
    op(22);
    b(0);
    b(0);
    b(0);
    op(21);
    b(255);
    b(255);
    b(255);
    for (const k of [41, 40]) {
      op(k);
      f(12);
      f(14);
      b(91);
      b(49 + i);
      b(93);
      b(0);
    }
    op(14);
    op(4);
  }
  const end = offset;
  op(25);
  f(0.5);
  op(14);
  matrix(0, 0);
  op(14);
  op(4);
  const view = new DataView(buf.buffer, 13, offset - 13);
  const frames = [],
    copies = [],
    events = {};
  const ctx = {
    canvas: { width: 2560, height: 1440 },
    textBaseline: 'alphabetic',
    imageSmoothingEnabled: true,
    globalCompositeOperation: 'source-over',
    globalAlpha: 1,
    save() {},
    restore() {},
    resetTransform() {},
    beginPath() {},
    setTransform(...args) {
      this.matrix = args;
    },
    drawImage(...args) {
      copies.push(args);
    },
  };
  const document = {
    fonts: {
      addEventListener(k, fn) {
        const previous = events[k];
        events[k] = () => {
          previous?.();
          fn();
        };
      },
    },
    createElement() {
      return {
        getContext() {
          return {
            canvas: this,
            measureText: () => ({ width: 24 }),
            save() {},
            restore() {},
            clearRect() {},
          };
        },
      };
    },
  };
  const stats = {},
    bar = createHotbarCache(document, stats),
    cache = createCanvasCache(document, {});
  const contexts = { 0: ctx, 2: ctx, 4: {}, 30: { canvas: { width: 82, height: 82 } } };
  const decode = (p, n) => buf.toString('utf8', p, p + n);
  function play(...args) {
    assert.notEqual(ctx, contexts[2]);
    assert.ok(bar.cropping());
    frames.push(args);
  }
  const draw = (v = view, replay = play) => bar.draw(v, base - 13, contexts, replay, cache, decode);
  return {
    bar,
    stats,
    events,
    buf,
    base,
    shortcut,
    end,
    view,
    draw,
    ctx,
    contexts,
    frames,
    copies,
  };
}
test('retain only the native slot backgrounds and key labels, including a nonzero heap offset', () => {
  const h = makeHud();
  assert.equal(h.draw(), 0);
  const n = h.end - h.base;
  assert.equal(h.draw(), n);
  h.buf.writeFloatLE(0.33, h.end + 5);
  h.bar.invalidate(31);
  assert.equal(h.draw(), n);
  assert.equal(h.frames.length, 1);
  assert.deepEqual(h.frames[0], [h.base + 11, n - 11, h.copies[0][1], h.copies[0][2]]);
  assert.deepEqual(h.ctx.matrix, [1, 0, 0, 1, 1270, 1170]);
  assert.equal(h.ctx.lineJoin, 'round');
  assert.match(h.contexts[4].font, /14px/);
  assert.equal(h.stats.hotbarHits, 1);
  assert.ok(h.stats.hotbarPixels < (2560 * 1440) / 10);
  h.bar.invalidate(30);
  assert.equal(h.draw(), 0);
});
test('native fallback on modified labels, geometry, truncation, font loads and context loss', () => {
  for (const mutate of [
    (h) => (h.buf[h.shortcut + 120] ^= 1),
    (h) => h.buf.writeFloatLE(2, h.base + 16),
    (h) => (h.ctx.globalAlpha = 0.9),
    (h) => (h.ctx.globalCompositeOperation = 'copy'),
    (h) => h.events.loadingdone(),
    (h) => h.copies[0][0].oncontextlost(),
  ]) {
    const h = makeHud();
    h.draw();
    assert.ok(h.draw() > 0);
    mutate(h);
    assert.equal(h.draw(), 0, String(mutate));
    assert.equal(h.copies.length, 1);
  }
  const h = makeHud();
  h.draw();
  h.draw();
  assert.equal(h.draw(new DataView(h.buf.buffer, 13, h.end - 14)), 0);
});
test('the equipment surface stays warm while used and retires once the HUD is idle', () => {
  const h = makeHud();
  h.bar.begin(100);
  h.draw();
  h.draw();
  const tile = h.copies[0][0];
  h.bar.begin(19999);
  assert.ok(h.draw() > 0);
  h.bar.begin(25000);
  assert.ok(h.stats.hotbarPixels > 0);
  h.bar.begin(40000);
  assert.equal(tile.width, 0);
  assert.equal(h.stats.hotbarPixels, 0);
  assert.equal(h.draw(), 0);
});
test('an interrupted native replay restores the live HUD target', () => {
  const h = makeHud();
  h.draw();
  assert.throws(
    () =>
      h.draw(h.view, () => {
        throw Error('replay');
      }),
    /replay/,
  );
  assert.equal(h.bar.cropping(), false);
  assert.equal(h.contexts[2], h.ctx);
});
