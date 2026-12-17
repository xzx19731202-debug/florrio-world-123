import test from 'node:test';
import assert from 'node:assert/strict';
import { createDirectGpu } from '../tools/client/direct-gpu.mjs';

function makeGpu(ordered = true) {
  const stats = {};
  const draws = [];
  const canvas = { ownerDocument: { createElement: () => ({ getContext: () => ({}) }) } };
  const gpu = createDirectGpu(canvas, stats, () => ({
    ordered,
    begin() {},
    terrain() {},
    draw(v, n) {
      draws.push(Array.from(v.subarray(0, 12 * n)));
    },
  }));
  return { gpu, stats, draws };
}

// Construct native screen operations at an unaligned offset. The first
// save covers the effects. A separate save scopes the arrow's style.
function program() {
  const bytes = new Uint8Array(330).subarray(3);
  const v = new DataView(bytes.buffer, bytes.byteOffset + 1);
  let p = 0;
  function op(code, ...args) {
    v.setUint8(p, code);
    p += 5;
    for (const f of args) {
      v.setFloat32(p, f, true);
      p += 4;
    }
  }
  const matrix = () => op(6, 0.25, 0, 0, 0.25, 100, 200);
  op(3);
  op(3);
  op(25, 0.5);
  op(44);
  v.setUint8(p++, 1);
  op(45);
  v.setUint8(p++, 1);
  op(33, 4);
  op(14);
  matrix();
  op(26, 16, 20);
  op(27, 32, 20);
  op(27, 28, 16);
  op(27, 32, 20);
  op(27, 28, 24);
  op(22);
  for (let k = 0; k < 3; k++) v.setUint8(p++, 51);
  op(9);
  op(14);
  op(4);
  const arrow = p;
  op(21);
  for (let k = 0; k < 3; k++) v.setUint8(p++, 255);
  function disk(x, first) {
    op(25, 0.75);
    op(14);
    if (first) matrix();
    op(31, x, 16, 2, 0, 2 * Math.PI);
    p++;
    op(8);
    op(25, 1);
  }
  disk(12, true);
  const one = p;
  disk(16, false);
  return { bytes, v, arrow, one, length: p };
}

test('ordered ground pass shares the world batch and preserves the retraced tip and tiny disks', () => {
  const { gpu, stats, draws } = makeGpu();
  const { bytes, arrow, length } = program();
  assert.equal(gpu.planGround(bytes, 1, arrow).n, 1);
  const plan = gpu.planGround(bytes, 1, length);
  assert.deepEqual(plan, { n: 3, disks: 2, z: 0.25, x: 100, y: 200 });
  assert.equal(draws.length, 0);
  gpu.begin({}, 0, 0, 0.25);
  gpu.terrain({ blit: 15, sw: 512, sh: 512, width: 96, height: 64 }, {}, null, false, null, plan);
  assert.equal(gpu.planGround(bytes, 1, arrow), null);
  gpu.flush();
  assert.deepEqual(draws, [
    [
      104, 205, 107, 204, 108, 205, 107, 206, 0.5, 0, 0.5, 8, 0.5, 0, 0, 0.5, 103, 204, 1, 1, 1, 1,
      0.75, 7, 0.5, 0, 0, 0.5, 104, 204, 1, 1, 1, 1, 0.75, 7,
    ],
  ]);
  assert.equal(stats.directGroundDisks, 2);
  assert.equal(stats.directGroundSkippedPixels, 96 * 64);
  assert.equal(stats.terrainPixels, 512 * 512);
  assert.equal(makeGpu(false).gpu.planGround, null);
});

test('an incomplete ground stream cannot publish partial instances', () => {
  const { gpu, draws } = makeGpu();
  const { bytes, arrow, one, length } = program();
  for (let i = 0; i < length; i++) {
    if (i === arrow || i === one) continue;
    assert.equal(gpu.planGround(bytes, 1, i), null, 'length ' + i);
  }
  assert.equal(gpu.planGround(bytes, -1, length), null);
  assert.equal(gpu.planGround(bytes, 1, bytes.length), null);
  gpu.flush();
  assert.deepEqual(draws, []);
});

test('other styles, contexts, transforms, partial arcs and new effects retain the Canvas path', () => {
  const { gpu, draws } = makeGpu();
  for (const [pos, num, float] of [
    [1, 1],
    [24, 0],
    [30, 0],
    [15, 2, true],
    [36, NaN, true],
    [54, 1, true],
    [118, 22, true],
    [144, 52],
    [167, 0],
    [189, 0.5, true],
    [226, -1, true],
    [234, 3, true],
    [238, 1],
    [249, 0, true],
    [267, 43],
    [272, Infinity, true],
  ]) {
    const { bytes, v, length } = program();
    if (float) v.setFloat32(pos, num, true);
    else v.setUint8(pos, num);
    assert.equal(gpu.planGround(bytes, 1, length), null, 'offset ' + pos);
  }
  gpu.flush();
  assert.deepEqual(draws, []);
});

test('a fully faded arrow leaves the first disk and its transform intact', () => {
  const { gpu, draws } = makeGpu();
  const { bytes, v, length } = program();
  bytes.copyWithin(55, 46, length + 1);
  bytes.fill(0, 46, 55);
  v.setUint8(45, 25);
  v.setFloat32(88, 32, true);
  const plan = gpu.planGround(bytes, 1, length + 9);
  assert.deepEqual(plan, { n: 2, disks: 2, z: 0.25, x: 100, y: 200 });
  gpu.begin({}, 0, 0, 0.25);
  gpu.terrain({ blit: 380, sw: 512, sh: 512, width: 96, height: 64 }, {}, null, false, null, plan);
  gpu.flush();
  assert.equal(draws[0].length, 24);
  assert.deepEqual(draws[0].slice(4, 6), [103, 204]);
  v.setFloat32(50, 0.5, true);
  assert.equal(gpu.planGround(bytes, 1, length + 9), null);
  v.setFloat32(88, 16, true);
  assert.equal(gpu.planGround(bytes, 1, length + 9).n, 3);
  v.setFloat32(50, NaN, true);
  assert.equal(gpu.planGround(bytes, 1, length + 9), null);
});
