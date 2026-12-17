import test from 'node:test';
import assert from 'node:assert/strict';
import { createPaintStack } from '../tools/client/paint-stack.mjs';
import { createDirectGpu } from '../tools/client/direct-gpu.mjs';
import { createMobPrograms } from '../tools/client/mob-programs.mjs';

function fixture() {
  const saves = [],
    events = [],
    stats = { directPaintSaves: 0, directPaintNativeSaves: 0 };
  const initial = { a: 1, b: 0, c: 0, d: 1, e: 5, f: 9 };
  const raw = {
    globalAlpha: 1,
    lineWidth: 2,
    fillStyle: 'red',
    strokeStyle: 'black',
    textAlign: 'left',
    font: '12px Game',
    matrix: initial,
    clipped: false,
    dash: [],
    getTransform() {
      return this.matrix;
    },
    setTransform(a, b, c, d, e, f) {
      this.matrix = { a, b, c, d, e, f };
      events.push(['transform', e, f]);
    },
    save() {
      saves.push({ ...this });
    },
    restore() {
      Object.assign(this, saves.pop());
    },
    clip() {
      this.clipped = true;
    },
    setLineDash(v) {
      this.dash = v;
    },
    beginPath() {
      events.push(['begin']);
    },
    moveTo(x, y) {
      events.push(['move', x + this.matrix.e, y + this.matrix.f]);
    },
    fill() {
      events.push(['fill', this.clipped, this.fillStyle, this.globalAlpha]);
    },
    stroke() {
      events.push(['stroke', this.clipped, this.lineWidth, this.dash]);
    },
    fillText(t) {
      events.push(['text', t, this.font, this.textAlign, this.fillStyle]);
    },
    drawImage(...args) {
      events.push(['image', args.length, this.globalAlpha, this.matrix.e]);
    },
  };
  const pen = createPaintStack(raw, stats).begin();
  return { pen, raw, stats, events, saves };
}
test('deferred restores skip overwritten Canvas state, preserving the path and paint order', () => {
  const { pen, raw, stats, events } = fixture();
  pen.save();
  pen.setTransform(1, 0, 0, 1, 12, 14);
  pen.beginPath();
  pen.moveTo(4, 9);
  pen.save();
  pen.setTransform(1, 0, 0, 1, 20, 30);
  pen.globalAlpha = 0.5;
  pen.fillStyle = 'blue';
  pen.fill();
  pen.restore();
  pen.setTransform(1, 0, 0, 1, 30, 40);
  pen.drawImage({}, 1, 2);
  pen.drawImage({}, 1, 2, 3, 4);
  pen.drawImage({}, 1, 2, 3, 4, 5, 6, 7, 8);
  pen.restore();
  assert.equal(pen.getTransform().e, 5);
  assert.equal(pen.releasePaint(), raw);
  assert.deepEqual(events, [
    ['begin'],
    ['transform', 12, 14],
    ['move', 16, 23],
    ['transform', 20, 30],
    ['fill', false, 'blue', 0.5],
    ['transform', 30, 40],
    ['image', 3, 1, 30],
    ['image', 5, 1, 30],
    ['image', 9, 1, 30],
    ['transform', 5, 9],
  ]);
  assert.equal(stats.directPaintSaves, 2);
  assert.equal(stats.directPaintNativeSaves, 0);
  assert.equal(raw.fillStyle, 'red');
});
test('nested clip and dash scopes restore the correct ancestor before text and stroke', () => {
  const { pen, raw, saves, stats, events } = fixture();
  pen.save();
  pen.fillStyle = 'green';
  pen.font = '18px Game';
  pen.textAlign = 'center';
  pen.save();
  pen.fillStyle = 'blue';
  pen.clip();
  pen.clip();
  assert.equal(saves.length, 2);
  pen.save();
  pen.lineWidth = 6;
  pen.setLineDash([4, 1]);
  pen.stroke();
  pen.restore();
  pen.stroke();
  pen.fill();
  pen.restore();
  pen.fillText('165 fps', 0, 0);
  pen.restore();
  pen.fillText('test', 0, 0);
  pen.releasePaint();
  assert.deepEqual(events, [
    ['stroke', true, 6, [4, 1]],
    ['stroke', true, 2, []],
    ['fill', true, 'blue', 1],
    ['text', '165 fps', '18px Game', 'center', 'green'],
    ['text', 'test', '12px Game', 'left', 'red'],
  ]);
  assert.equal(stats.directPaintNativeSaves, 3);
  assert.equal(saves.length, 0);
  assert.equal(raw.clipped, false);
});
test('a packet handoff keeps unmatched saves and reads the new native state on return', () => {
  const { pen, raw, saves, events } = fixture();
  pen.save();
  pen.setTransform({ a: 1, b: 0, c: 0, d: 1, e: 21, f: 22 });
  pen.fillStyle = 'green';
  pen.globalAlpha = 0.2;
  pen.globalAlpha = 2;
  pen.lineWidth = -1;
  pen.releasePaint();
  assert.equal(saves.length, 1);
  assert.equal(raw.matrix.e, 21);
  assert.equal(raw.globalAlpha, 0.2);
  assert.equal(raw.lineWidth, 2);
  raw.fillStyle = 'orange';
  pen.begin();
  pen.fill();
  pen.restore();
  pen.fill();
  pen.releasePaint();
  assert.equal(saves.length, 0);
  assert.deepEqual(events.slice(-2), [
    ['fill', false, 'orange', 0.2],
    ['fill', false, 'red', 1],
  ]);
  assert.equal(raw.matrix.e, 5);
});
function clipCommands(ops) {
  const v = new DataView(new ArrayBuffer(ops.reduce((n, [, length]) => n + length, 0)));
  let p = 0;
  for (const [code, length] of ops) {
    v.setUint8(p, code);
    v.setUint32(p + 1, 2, true);
    p += length;
  }
  return v;
}

function sector(from, to) {
  const v = clipCommands([
    [3, 5],
    [14, 5],
    [26, 13],
    [31, 26],
    [12, 5],
    [21, 8],
    [19, 21],
    [14, 5],
    [4, 5],
  ]);
  for (const [offset, n] of [
    [19, -5],
    [32, -5],
    [36, 120],
    [40, from],
    [44, to],
    [67, -25],
    [71, -25],
    [75, 50],
    [79, 50],
  ])
    v.setFloat32(offset, n, true);
  v.setUint8(59, 18);
  v.setUint8(60, 52);
  v.setUint8(61, 86);
  return v;
}

function slot() {
  const { pen, raw, events, stats, saves } = fixture();
  const points = [];
  Object.assign(raw, {
    shadowColor: 'rgba(0, 0, 0, 0)',
    filter: 'none',
    globalCompositeOperation: 'source-over',
    lineTo(x, y) {
      points.push([Math.round(x) || 0, Math.round(y) || 0]);
    },
    fillRect(...bounds) {
      events.push(['rect', ...bounds]);
    },
  });
  stats.directCooldownMasks = 0;
  pen.begin();
  return { pen, raw, events, stats, points, saves };
}

test('cooldowns keep the exact sector rays and corners across angle wrap, under parent alpha', () => {
  const { pen, raw, events, stats, points, saves } = slot();
  pen.save();
  pen.globalAlpha = 0.375;
  const color = (r, g, b) => [r, g, b].join('/');
  assert.ok(pen.cooldown(sector(-Math.PI / 2, Math.PI), 0, color));
  assert.deepEqual(points, [
    [0, -25],
    [25, -25],
    [25, 25],
    [-25, 25],
    [-25, -5],
  ]);
  assert.deepEqual(
    events.filter((x) => x[0] === 'fill'),
    [['fill', false, '18/52/86', 0.375]],
  );
  assert.equal(pen.fillStyle, 'red');
  points.length = 0;
  assert.ok(pen.cooldown(sector(0, Math.PI * 2), 0, color));
  assert.deepEqual(points, []);
  assert.deepEqual(events.slice(-2), [['rect', -25, -25, 50, 50], ['begin']]);
  pen.restore();
  pen.releasePaint();
  assert.equal(stats.directCooldownMasks, 2);
  assert.equal(stats.directPaintNativeSaves, 0);
  assert.equal(saves.length, 0);
  assert.equal(raw.globalAlpha, 1);
  assert.equal(raw.fillStyle, 'red');
});

test('incomplete, resized, reversed or cross-layer cooldowns leave the original decoder in charge', () => {
  const { pen, events, stats } = slot(),
    color = () => assert.fail();
  const v = sector(3, 4);
  for (let n = 0; n < v.byteLength; n++)
    assert.equal(pen.cooldown(new DataView(v.buffer, 0, n), 0, color), false);
  for (const i of [0, 5, 10, 23, 49, 54, 62, 83, 88]) {
    const u = sector(3, 4);
    u.setUint32(i + 1, 65538, true);
    assert.equal(pen.cooldown(u, 0, color), false);
  }
  for (const i of [15, 19, 28, 32, 36, 40, 44, 67, 71, 75, 79]) {
    const u = sector(3, 4);
    u.setFloat32(i, NaN, true);
    assert.equal(pen.cooldown(u, 0, color), false);
  }
  assert.equal(pen.cooldown(sector(4, 3), 0, color), false);
  v.setUint8(48, 1);
  assert.equal(pen.cooldown(v, 0, color), false);
  pen.globalCompositeOperation = 'copy';
  assert.equal(pen.cooldown(sector(3, 4), 0, color), false);
  assert.equal(stats.directPaintSaves, 0);
  assert.deepEqual(events, []);
});

test('the stack reads the real filter on handoff and uses scalar radii only for uniform corners', () => {
  const { pen, raw, events } = fixture();
  let n = 0;
  Object.defineProperty(raw, 'filter', { get: () => (++n === 1 ? 'none' : 'blur(1px)') });
  raw.roundRect = (x, y, w, h, r) => events.push(r);
  pen.begin();
  for (let i = 0; i < 10; i++) assert.equal(pen.filter, 'none');
  pen.roundRect(0, 0, 10, 20, [4, 4, 4, 4]);
  pen.roundRect(0, 0, 10, 20, [4, 4, 5, 4]);
  pen.roundRect(0, 0, 10, 20, 4);
  assert.deepEqual(events, [4, [4, 4, 5, 4], 4]);
  pen.releasePaint();
  assert.equal(pen.begin().filter, 'blur(1px)');
  assert.equal(n, 2);
});

test('short HUD clips protect only their own scope, including pending parent styles', () => {
  const { pen, saves, raw, events, stats } = fixture();
  const suffix = [
    [14, 5],
    [4, 5],
  ];
  const sector = clipCommands([[21, 8], [19, 21], ...suffix]);
  const pupil = clipCommands([[21, 8], [14, 5], [6, 29], [31, 26], [8, 5], ...suffix]);
  assert.equal(pen.shortClip(sector, 0, 2), false);
  pen.save();
  pen.globalAlpha = 0.5;
  pen.save();
  pen.lineWidth = 7;
  for (const stream of [sector, pupil]) {
    pen.save();
    pen.setTransform(1, 0, 0, 1, 12, 21);
    assert.equal(pen.shortClip(stream, 0, 2), true);
    assert.equal(saves.length, 1);
    assert.equal(raw.matrix.e, 12);
    pen.fillStyle = 'blue';
    pen.fill();
    pen.beginPath();
    pen.restore();
    assert.equal(raw.clipped, false);
    assert.equal(saves.length, 0);
    pen.fill();
  }
  assert.equal(pen.shortClip(clipCommands(suffix), 0, 2), true);
  assert.equal(saves.length, 0);
  pen.beginPath();
  pen.restore();
  pen.restore();
  pen.releasePaint();
  assert.equal(raw.globalAlpha, 1);
  assert.equal(raw.lineWidth, 2);
  assert.equal(stats.directPaintNativeSaves, 2);
  assert.deepEqual(
    events.filter((e) => e[0] === 'fill'),
    [
      ['fill', true, 'blue', 0.5],
      ['fill', false, 'red', 0.5],
      ['fill', true, 'blue', 0.5],
      ['fill', false, 'red', 0.5],
    ],
  );
});

test('truncated or cross-surface clip groups do not bypass native state', () => {
  const { pen, raw, saves } = fixture();
  const group = clipCommands([
    [21, 8],
    [19, 21],
    [14, 5],
    [4, 5],
  ]);
  pen.save();
  pen.save();
  for (let i = 0; i < group.byteLength; i++)
    assert.equal(pen.shortClip(new DataView(group.buffer, 0, i), 0, 2), false);
  for (let i of [0, 8, 29, 34]) {
    group.setUint32(i + 1, 65538, true);
    assert.equal(pen.shortClip(group, 0, 2), false);
    group.setUint32(i + 1, 2, true);
  }
  group.setUint8(34, 3);
  assert.equal(pen.shortClip(group, 0, 2), false);
  assert.equal(saves.length, 0);
  pen.clip();
  assert.equal(saves.length, 2);
  pen.restore();
  pen.restore();
  assert.equal(raw.clipped, false);
});

test('balanced portrait clips on the strip restore the parent without saving the whole body', () => {
  const { pen, saves, stats, raw } = fixture();
  const group = clipCommands([
    [21, 8],
    [14, 5],
    [6, 29],
    [31, 26],
    [8, 5],
    [14, 5],
    [4, 5],
  ]);
  for (const offset of [0, 8, 13, 42, 68, 73, 78]) group.setUint32(offset + 1, 0, true);
  pen.save();
  pen.save();
  pen.globalAlpha = 0.35;
  pen.save();
  group.setUint32(43, 2, true);
  assert.equal(pen.shortClip(group, 0, 0), false);
  group.setUint32(43, 0, true);
  assert.equal(pen.shortClip(group, 0, 0), true);
  assert.equal(saves.length, 1);
  pen.fill();
  pen.beginPath();
  pen.restore();
  assert.equal(raw.clipped, false);
  assert.equal(pen.globalAlpha, 0.35);
  pen.restore();
  pen.restore();
  pen.releasePaint();
  assert.equal(saves.length, 0);
  assert.equal(stats.directPaintNativeSaves, 1);
  assert.equal(raw.globalAlpha, 1);
});

test('only balanced, clip-free native vector programs can drop the outer strip save', () => {
  const calls = [];
  const strip = {
    beginPath() {},
    resetTransform() {
      calls.push('reset');
    },
    save() {
      calls.push('save');
    },
    restore() {
      calls.push('restore');
    },
  };
  const canvas = {
    width: 256,
    height: 256,
    ownerDocument: { createElement: () => ({ getContext: () => strip }) },
  };
  const stats = { directStamps: 0 };
  const gpu = createDirectGpu(canvas, stats, () => ({ ordered: true, begin() {} }));
  const main = { globalAlpha: 0.625, globalCompositeOperation: 'source-over', beginPath() {} },
    contexts = [main];
  const mobs = {
    discover: createMobPrograms().discover,
    bounds: () => ({ x: 10, y: 10, side: 30 }),
  };
  gpu.begin(main, 0, 0, 1);
  function draw(tail, clip) {
    const v = new DataView(new ArrayBuffer(110));
    let p = 0;
    function op(code, n = 5) {
      v.setUint8(p, code);
      p += n;
    }
    if (!tail) op(3);
    op(14);
    op(6, 29);
    op(31, 26);
    op(21, 8);
    if (clip) op(12);
    op(8);
    op(14);
    op(4);
    const n = gpu.stamp(
      v,
      0,
      contexts,
      (a, b, ox, oy, data) => {
        assert.equal(contexts[0], strip);
        assert.equal(strip.globalAlpha, 0.625);
        assert.equal(data[a], !clip || tail ? 14 : 3);
        assert.equal(data[a + b - 5], !clip || tail ? 14 : 4);
        calls.push([a, b]);
      },
      mobs,
      tail,
    );
    assert.equal(n, p - (tail ? 5 : 0));
    assert.equal(contexts[0], main);
  }
  draw(false, false);
  draw(true, false);
  draw(false, true);
  draw(true, true);
  assert.deepEqual(calls, [
    [5, 78],
    'reset',
    [0, 78],
    'reset',
    [0, 93],
    'save',
    [0, 83],
    'restore',
  ]);
  assert.equal(stats.directFlatStamps, 2);
});
