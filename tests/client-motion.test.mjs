import assert from 'node:assert/strict';
import test from 'node:test';
import { createPaintStack } from '../tools/client/paint-stack.mjs';
import { directTerrainPatch } from '../tools/client/direct-terrain.mjs';
import { createMotionPresenter, runDirectWorker } from '../tools/client/direct-presenter.mjs';
import { createDirectGpu } from '../tools/client/direct-gpu.mjs';
import { createDirectEntities } from '../tools/client/direct-entities.mjs';

function rig(clock, extensions) {
  const ticks = [],
    events = [],
    renders = [],
    uploads = [],
    staged = [],
    projections = [];
  const scope = {
    performance,
    ...clock,
    requestAnimationFrame(fn) {
      ticks.push(fn);
    },
    postMessage(data) {
      events.push(data);
    },
  };
  const device = {
    upload(x, y, w, h, map) {
      uploads.push(map);
    },
    background(bitmap, w, h, hud) {
      if (bitmap) staged.push([bitmap, hud]);
    },
    begin(...params) {
      projections.push(params);
    },
    draw(v) {
      renders.push(Array.from(v));
    },
    ...extensions,
  };
  runDirectWorker(scope, () => device);
  const send = (data) => scope.onmessage({ data });
  send({ canvas: { width: 200, height: 100, addEventListener() {} } });
  function bitmap() {
    return {
      closed: 0,
      close() {
        this.closed++;
      },
    };
  }
  function packet(serial, at, x, handle = 70, z = 0.5) {
    const verts = new Float32Array(24);
    verts[4] = x;
    verts[11] = 1;
    verts[16] = x * z;
    return {
      serial,
      w: 200,
      h: 100,
      x: 0,
      y: 0,
      z,
      at: performance.timeOrigin + at,
      ground: bitmap(),
      overlay: bitmap(),
      ops: [{ verts, ids: Uint32Array.of(handle, (handle & 32767) + 1), n: 2 }],
    };
  }
  return {
    tick(t) {
      assert.equal(ticks.length, 1);
      ticks.shift()(t);
    },
    renders,
    staged,
    events,
    uploads,
    ticks,
    projections,
    send,
    packet,
    bitmap,
  };
}
test('ordered page frames use the worker directly without refresh pulses or extrapolation', () => {
  const r = rig({ performance: { now: () => 6 } });
  for (const serial of [1, 2]) {
    const packet = r.packet(serial, serial * 6, serial * 40);
    delete packet.ops[0].ids;
    r.send(packet);
  }
  assert.deepEqual(
    r.renders.map((v) => v[4]),
    [40, 80],
  );
  assert.deepEqual(
    r.events.filter((e) => e.done).map((e) => e.done),
    [1, 2],
  );
  assert.equal(
    r.events.some((e) => e.pulse),
    false,
  );
  assert.equal(r.ticks.length, 0);
  r.send({ stop: true });
});

test('a linked game worker submits each actual world in port order with no extrapolation', () => {
  let now = 0;
  const r = rig({ performance: { now: () => now } });
  const done = [];
  const link = {
    postMessage(data) {
      if (data.done) done.push(data.done);
    },
  };
  r.send({ link });
  const submit = (packet) => link.onmessage({ data: packet });
  const a = r.packet(1, 0, 12),
    b = r.packet(2, 12, 47),
    c = r.packet(3, 34, 250);
  const ground = a.ground;
  for (const packet of [a, b, c]) {
    now += 12;
    delete packet.ops[0].ids;
    submit(packet);
  }
  assert.equal(ground.closed, 1);
  assert.deepEqual(done, [1, 2, 3]);
  assert.deepEqual(
    r.renders.map((v) => v[4]),
    [12, 47, 250],
  );
  assert.equal(r.ticks.length, 0);
  submit({ stop: true });
});

test('linked presentation limits completed images and clears pending images on stop', (t) => {
  let now = 0;
  const frames = [],
    closed = [];
  class Offscreen {
    addEventListener() {}
    transferToImageBitmap() {
      const id = now;
      return {
        width: 200,
        height: 100,
        id,
        close() {
          closed.push(id);
        },
      };
    }
  }
  const old = Object.getOwnPropertyDescriptor(globalThis, 'OffscreenCanvas');
  Object.defineProperty(globalThis, 'OffscreenCanvas', { value: Offscreen, configurable: true });
  t.after(() => {
    if (old) Object.defineProperty(globalThis, 'OffscreenCanvas', old);
    else delete globalThis.OffscreenCanvas;
  });
  const r = rig({ performance: { now: () => now } });
  const link = { postMessage() {} };
  r.send({ link });
  const send = (data) => link.onmessage({ data });
  send({
    canvas: {
      width: 200,
      height: 100,
      getContext: () => ({ transferFromImageBitmap: (img) => frames.push(img.id) }),
    },
  });
  for (now = 1; now <= 3; now++) send(r.packet(now, now, now));
  assert.equal(r.renders.length, 3);
  assert.deepEqual(closed, [1]);
  r.tick(6);
  assert.deepEqual(frames, [2]);
  send({ stop: true });
  assert.deepEqual(closed, [1, 3]);
  r.tick(12);
  assert.deepEqual(frames, [2]);
});

test('large sprites stay resident and respect the in-flight page limit', () => {
  const uploads = [],
    draws = [],
    stats = { directUploads: 0, directEvictions: 0, directTransfers: 0 };
  const canvas = {
    width: 800,
    height: 400,
    ownerDocument: {
      createElement() {
        return {
          getContext() {
            return {};
          },
        };
      },
    },
  };
  const gpu = createDirectGpu(canvas, stats, () => ({
    dimensions: canvas,
    remote: true,
    begin() {},
    draw(v, n, src) {
      draws.push({ n, src });
    },
    upload(x, y) {
      uploads.push([x, y]);
    },
  }));
  const sprites = Array.from({ length: 21 }, () => ({ width: 384, height: 384 }));
  const add = (s) => gpu.body({ canvas: s, width: 384, side: 380, x: -190, y: -190 }, 1, 0, 0, 0);
  gpu.begin({}, 0, 0, 1);
  for (const sprite of sprites) add(sprite);
  gpu.flush();
  assert.equal(uploads.length, 20);
  assert.equal(new Set(uploads.map(String)).size, 20);
  for (const [x, y] of uploads)
    assert.ok((x >= 2048 || y >= 2048) && x + 512 <= 3072 && y + 512 <= 3072);
  assert.equal(draws.at(-1).src, sprites[20]);
  gpu.begin({}, 0, 0, 1);
  add(sprites[0]);
  add(sprites[20]);
  add(sprites[0]);
  gpu.flush();
  assert.equal(stats.directEvictions, 1);
  assert.equal(stats.directLargeHits, 2);
  sprites[0].sceneVersion = 1;
  add(sprites[0]);
  assert.equal(uploads.length, 22);
});
test('dynamic strips and large clips transfer whole bitmaps but sample only their bounds', () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'OffscreenCanvas');
  const cleared = [],
    standalone = [],
    surfaces = [],
    uploads = [];
  class Surface {
    constructor(width, height) {
      this.width = width;
      this.height = height;
      surfaces.push(this);
    }
    getContext() {
      return {
        canvas: this,
        beginPath() {},
        clearRect(...args) {
          cleared.push(args);
        },
      };
    }
  }
  Object.defineProperty(globalThis, 'OffscreenCanvas', { value: Surface, configurable: true });
  try {
    const canvas = { width: 2560, height: 1440 };
    const stats = { directSampleTime: 1, directStamps: 0, directStampPixels: 0 };
    const gpu = createDirectGpu(canvas, stats, () => ({
      remote: true,
      consumeStrip: true,
      dimensions: canvas,
      begin() {},
      draw(v, n, src, keys, consume) {
        if (!src) return;
        assert.equal(n, 1);
        assert.equal(consume, true);
        standalone.push([src.width, src.height, ...v.slice(6, 10)]);
      },
      upload(x, y, w, h, source, left, top, consume) {
        if (x >= 2048) {
          assert.equal(consume, true);
          assert.deepEqual([w, h], [source.width, source.height]);
          uploads.push([x, y, w, h]);
          return;
        }
        assert.equal(y, 1792);
        if (consume) assert.deepEqual([w, h], [source.width, source.height]);
        uploads.push([w, h, consume]);
      },
    }));
    const v = new DataView(new ArrayBuffer(10));
    const contexts = [{ globalCompositeOperation: 'source-over', globalAlpha: 1, beginPath() {} }];
    function submit(side, n) {
      gpu.begin(contexts[0], 0, 0, 1);
      const mobs = {
        discover: () => ({ size: 10, data: new Uint8Array(10) }),
        bounds: () => ({ x: 4, y: 8, side: side - 3 }),
      };
      for (let i = 0; i < n; i++)
        assert.equal(
          gpu.stamp(v, 0, contexts, () => {}, mobs),
          10,
        );
      gpu.flush();
    }
    submit(35, 3);
    submit(256, 6);
    assert.deepEqual(uploads, [
      [128, 64, false],
      [2048, 256, true],
    ]);
    assert.deepEqual(cleared, [[0, 0, 105, 35]]);
    gpu.begin(contexts[0], 0, 0, 1);
    const edge = {
      discover: () => ({ size: 10, data: new Uint8Array(10) }),
      bounds: () => ({ x: 2440, y: -495, side: 597 }),
    };
    let origin;
    const play = (_, n, x, y) => {
      origin = [x, y];
    };
    assert.equal(gpu.stamp(v, 0, contexts, play, edge), 10);
    assert.deepEqual(origin, [2439, -32]);
    assert.deepEqual(uploads.at(-1), [2048, 0, 256, 256]);
    edge.bounds = () => ({ x: 400, y: 400, side: 597 });
    for (let i = 0; i < 4; i++) assert.equal(gpu.stamp(v, 0, contexts, play, edge), 10);
    assert.equal(gpu.stamp(v, 0, contexts, play, edge), 0);
    assert.equal(uploads.length, 3);
    assert.deepEqual(standalone, Array(4).fill([768, 768, 0, 0, 600, 600]));
    gpu.begin(contexts[0], 0, 0, 1);
    assert.equal(gpu.stamp(v, 0, contexts, play, edge), 10);
    edge.bounds = () => ({ x: 400, y: 400, side: 1200 });
    assert.equal(gpu.stamp(v, 0, contexts, play, edge), 0);
    for (const [time, widths] of [
      [19500, [2048, 256, 768]],
      [20001, [2048, 256, 0]],
      [20400, [2048, 256, 0]],
      [20501, [2048, 0, 0]],
    ]) {
      stats.directSampleTime = time;
      gpu.begin(contexts[0], 0, 0, 1);
      assert.deepEqual(
        surfaces.map((c) => c.width),
        widths,
      );
    }
  } finally {
    if (previous) Object.defineProperty(globalThis, 'OffscreenCanvas', previous);
    else delete globalThis.OffscreenCanvas;
  }
});

function uploadContext(t) {
  const packets = [];
  class Surface {
    constructor(width, height) {
      this.width = width;
      this.height = height;
      this.ops = [];
    }
    getContext() {
      return {
        canvas: this,
        depth: 0,
        save() {
          this.depth++;
        },
        restore() {
          this.depth--;
        },
        drawImage: (image, ...args) => this.ops.push([image.value, ...args]),
      };
    }
    transferToImageBitmap() {
      return { width: this.width, height: this.height, ops: this.ops.splice(0) };
    }
  }
  const setup = {};
  class Worker {
    postMessage(data, transfer) {
      if (data.canvas) Object.assign(setup, { worker: this, data });
      if (!data.ops) return;
      for (const op of data.ops) {
        if (op.map) assert.ok(transfer.includes(op.map));
      }
      packets.push(data);
    }
  }
  for (const [key, value] of Object.entries({
    OffscreenCanvas: Surface,
    Worker,
    location: { href: 'http://localhost/' },
  })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (old) Object.defineProperty(globalThis, key, old);
      else delete globalThis[key];
    });
  }
  const canvas = { width: 2560, height: 1440, transferControlToOffscreen: () => ({}) };
  const stats = { directUploads: 0, directHits: 0, directBodies: 0 };
  return { canvas, stats, packets, setup };
}

test('explicit page mode schedules actual updates without waiting for a graphics pulse', (t) => {
  const { canvas, stats, setup } = uploadContext(t);
  const frames = [];
  for (const [key, value] of Object.entries({
    document: { hidden: false },
    requestAnimationFrame: (f) => frames.push(f),
  })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (old) Object.defineProperty(globalThis, key, old);
      else delete globalThis[key];
    });
  }
  const d = createMotionPresenter(canvas, stats, () => assert.fail());
  assert.equal(stats.motionOrdered, true);
  assert.equal(d.ordered, true);
  setup.worker.onmessage({ data: { ready: true } });
  const times = [];
  assert.equal(
    d.schedule((time) => times.push(time)),
    true,
  );
  frames.shift()(6);
  frames.shift()(12);
  assert.deepEqual(times, [6]);
  assert.equal(frames.length, 0);
});

test('worker rAF books early but never drives an unrequested game update', (t) => {
  const { canvas, stats } = uploadContext(t);
  const callbacks = [];
  for (const [key, value] of Object.entries({
    document: { hidden: false },
    requestAnimationFrame: (f) => callbacks.push(f),
  })) {
    const desc = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete globalThis[key];
    });
  }
  const link = (canvas.gameLink = { postMessage() {}, close() {} });
  const d = createMotionPresenter(canvas, stats, () => assert.fail());
  const times = [];
  link.onmessage({ data: { ready: true } });
  function tick(time) {
    times.push(time);
    assert.equal(callbacks.length, 1);
    if (times.length === 1) assert.equal(d.schedule(tick), true);
  }
  assert.equal(d.schedule(tick), true);
  assert.equal(callbacks.length, 1);
  callbacks.shift()(5);
  callbacks.shift()(18);
  callbacks.shift()(24);
  assert.deepEqual(times, [5, 18]);
  assert.equal(callbacks.length, 0);
  document.hidden = true;
  assert.equal(d.schedule(tick), false);
  document.hidden = false;
  assert.equal(d.schedule(tick), true);
  callbacks.shift()(96);
  assert.deepEqual(times, [5, 18, 96]);
  callbacks.shift()(110);
  assert.equal(callbacks.length, 0);
});

test('a late zoom refresh can consume one real game request and ignores the matching rAF', (t) => {
  const { canvas, stats } = uploadContext(t);
  const callbacks = [],
    timers = new Map();
  let now = 100,
    index = 0;
  const period = 1000 / 165;
  for (const [key, value] of Object.entries({
    document: { hidden: false },
    requestAnimationFrame: (f) => callbacks.push(f),
    performance: { now: () => now, timeOrigin: 0 },
    setTimeout(fn, ms) {
      timers.set(++index, { fn, at: now + ms });
      return index;
    },
    clearTimeout: (k) => timers.delete(k),
  })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (old) Object.defineProperty(globalThis, key, old);
      else delete globalThis[key];
    });
  }
  const link = (canvas.gameLink = { postMessage() {}, close() {} });
  const d = createMotionPresenter(canvas, stats, () => assert.fail());
  link.onmessage({ data: { ready: true } });
  let updates = 0,
    running = true;
  let last = 0;
  function update(time) {
    updates++;
    assert(time > last && time <= now);
    last = time;
    d.begin(2560, 1440, 0, 0, 1 - updates * 0.01);
    d.finish();
    link.onmessage({ data: { done: updates } });
    if (running) assert.equal(d.schedule(update), true);
  }
  function raf(stamp) {
    now = Math.max(now, stamp);
    assert.equal(callbacks.length, 1);
    callbacks.shift()(stamp);
  }
  function timeout() {
    assert.equal(timers.size, 1);
    const [id, timer] = timers.entries().next().value;
    timers.delete(id);
    now = timer.at;
    timer.fn();
  }
  d.schedule(update);
  for (let i = 0; i < 8; i++) raf(100 + i * period);
  assert.equal(updates, 8);
  timeout();
  assert.equal(last, now);
  assert.equal(updates, 9);
  assert.equal(timers.size, 0);
  raf(100 + 8 * period);
  assert.equal(updates, 9);
  raf(100 + 9 * period);
  assert.equal(updates, 10);
  document.hidden = true;
  timeout();
  assert.equal(updates, 10);
  document.hidden = false;
  running = false;
  raf(100 + 10 * period);
  timeout();
  assert.equal(updates, 11);
  raf(100 + 11 * period);
  assert.equal(callbacks.length, 0);
  assert.equal(stats.motionGameDeadlines, 1);
  running = true;
  d.schedule(update);
  for (let i = 0; i < 10; i++) raf(300 + (i * 1000) / 144);
  assert.equal(timers.size, 0);
});

test('restoring the device waits for both the producer and a fresh WebGL context', () => {
  for (const ackFirst of [true, false]) {
    const listeners = {},
      sent = [];
    let calls = 0;
    const scope = { postMessage: (m) => sent.push(m), performance, requestAnimationFrame() {} };
    runDirectWorker(scope, () => {
      calls++;
      return { gl: {} };
    });
    const send = (data) => scope.onmessage({ data });
    send({
      canvas: { width: 20, height: 10, addEventListener: (key, fn) => (listeners[key] = fn) },
    });
    assert.equal(sent[0].ready, true);
    listeners.webglcontextlost({ preventDefault() {} });
    assert.equal(sent.at(-1).suspended, true);
    const resume = () => send({ resume: true, epoch: 2 });
    const restore = () => listeners.webglcontextrestored();
    (ackFirst ? resume : restore)();
    assert.equal(calls, 1);
    (ackFirst ? restore : resume)();
    assert.equal(calls, 2);
    assert.equal(sent.at(-1).restored, true);
    resume();
    assert.equal(calls, 2);
  }
});
test('retained batches transfer only changed ranges and reset with their world', (t) => {
  const { canvas, stats, packets } = uploadContext(t);
  const link = (canvas.gameLink = {
    postMessage(data, transfer) {
      if (data.ops || data.stop) packets.push(structuredClone(data, { transfer }));
    },
  });
  const d = createMotionPresenter(canvas, stats, () => assert.fail());
  link.onmessage({ data: { ready: true, retained: true } });
  const v = Float32Array.from({ length: 64 * 12 }, (_, i) => i / 4);
  const gpu = new Float32Array(v.length);
  const r = rig(undefined, {
    draw(values, count, src, immutable, consume, offset) {
      if (values) gpu.set(values, offset);
    },
  });
  function send(n) {
    d.begin(100, 90, 1, 0, 1);
    d.draw(v, n);
    d.finish();
    const f = packets.shift();
    r.send(f);
    assert.deepEqual(gpu.subarray(0, n * 12), v.subarray(0, n * 12));
    return f.ops[0];
  }
  assert.equal(send(50).baseSerial, 0);
  v[17] = -5;
  const patch = send(50);
  assert.equal(patch.baseSerial, 1);
  assert.equal(patch.offset, 17);
  assert.equal(patch.verts.length, 1);
  assert.equal(send(50).verts, undefined);
  assert.equal(send(45).verts, undefined);
  assert.equal(send(64).offset, 45 * 12);
  assert.ok(stats.motionDeltaSaved > 5000);
  d.stop();
  r.send(packets.shift());
  gpu.fill(0);
  const first = send(64);
  assert.equal(first.offset, 0);
  assert.equal(first.baseSerial, 0);
  const old = r.packet(7, 0, 1);
  old.epoch = 1;
  r.send(old);
  assert.equal(old.ground.closed, 1);
  assert.deepEqual(gpu, v);
  const broken = r.packet(8, 0, 1);
  Object.assign(broken.ops[0], { offset: 0, baseSerial: 1 });
  r.send(broken);
  assert.match(r.events.at(-1).error, /Missing WebGL instance base/);
});
test('a full pool of tiny batches retains a returned dense stream for the next frame', (t) => {
  const { canvas, stats, packets } = uploadContext(t);
  const link = (canvas.gameLink = {
    postMessage(data, transfer) {
      if (data.ops) packets.push(structuredClone(data, { transfer }));
    },
  });
  const d = createMotionPresenter(canvas, stats, () => assert.fail());
  const source = new Float32Array(3200 * 12);
  function send(...counts) {
    d.begin(2560, 1440, 0, 0, 1);
    for (const n of counts) {
      source[0] = n;
      d.draw(source, n);
    }
    d.finish();
    const p = packets.pop();
    assert.deepEqual(
      p.ops.map((op) => op.verts[0]),
      counts,
    );
    return p.ops.map((op) => op.verts.buffer);
  }
  function release(buffers) {
    link.onmessage({ data: structuredClone({ recycle: buffers }, { transfer: buffers }) });
    assert.ok(buffers.every((buf) => buf.byteLength === 0));
  }
  release(send(...Array(12).fill(1)));
  const first = send(3200);
  const second = send(3100);
  release(second);
  release(first);
  assert.equal(stats.motionStreamRetiredBytes, 1024);
  const bytes = stats.motionStreamBytes;
  for (let i = 0; i < 32; i++) {
    const streams = send(1, 3200, 2900);
    assert.deepEqual(
      streams.map((s) => s.byteLength),
      [512, 262144, 262144],
    );
    release(streams);
  }
  assert.equal(stats.motionStreamReuses, 96);
  assert.equal(stats.motionStreamBytes, bytes);
  assert.equal(stats.motionStreamAllocations, 14);
});

test('scorpion parts keep their distinct native crop offsets without motion buffers', (t) => {
  const { canvas, stats, packets } = uploadContext(t);
  const gpu = createDirectGpu(canvas, stats, (c) =>
    createMotionPresenter(c, stats, () => assert.fail()),
  );
  const image = { width: 128, height: 128, value: 1 };
  gpu.begin({}, 0, 0, 1);
  for (const x of [-45, 28])
    gpu.body({ canvas: image, side: 16, width: 128, x, y: 2 }, 0, 1, 20, 31, true, 73);
  gpu.flush();
  gpu.finish();
  const batch = packets.at(-1).ops.find((o) => o.n);
  assert.notEqual(batch.verts[5], batch.verts[17]);
  assert.equal(batch.ids, undefined);
  assert.equal(batch.origins, undefined);
});

test('steady 2K foreground uploads cannot hold the game loop at half refresh', (t) => {
  const { canvas, stats, packets } = uploadContext(t);
  let now = 1000;
  t.mock.method(performance, 'now', () => now);
  const presenter = createMotionPresenter(canvas, stats, () => assert.fail());
  function submit(layers = 2, zoom = 0.1) {
    now += 1000 / 165;
    presenter.begin(2560, 1305, 0, 0, zoom);
    for (let i = 0; i < layers; i++)
      presenter.draw(new Float32Array(12), 1, { width: 2560, height: 1305 }, new Uint32Array(1));
    presenter.finish();
    return packets.at(-1);
  }
  submit();
  assert.equal(stats.motionUploadPixels, 2 * 2560 * 1305);
  for (let i = 0; i < 60; i++) {
    const packet = submit(2, i % 2 ? 0.1 : 0.2);
    assert.equal(packet.paced, undefined);
    assert.equal(packet.requestOnArrival, undefined);
  }
  assert.equal(stats.motionPaced, 0);
  presenter.stop();
});

test('atlas uploads pack only new cells, snapshot mutable sources and split unaligned rows', (t) => {
  const { canvas, stats, packets } = uploadContext(t);
  const gpu = createDirectGpu(canvas, stats, (c) =>
    createMotionPresenter(c, stats, () => assert.fail()),
  );
  const put = (image) =>
    gpu.body({ canvas: image, side: 16, width: image.width, x: 0, y: 0 }, 1, 0, 0, 0);
  const send = () => {
    gpu.flush();
    gpu.finish();
    return packets.at(-1).ops.filter((o) => o.map);
  };
  const tile = { width: 128, height: 128, value: 1 };
  gpu.begin({}, 0, 0, 1);
  put(tile);
  tile.value = 2;
  assert.equal(send()[0].map.ops[0][0], 1);
  gpu.begin({}, 0, 0, 1);
  put(tile);
  for (let i = 2; i <= 8; i++) put({ ...tile, value: i });
  const ops = send();
  assert.equal(stats.directJoinedUploads, 4);
  assert.deepEqual(
    ops.map((o) => [o.x, o.y, o.w, o.h]),
    [
      [128, 0, 128, 128],
      [0, 128, 256, 128],
      [256, 0, 256, 256],
    ],
  );
  assert.deepEqual(
    ops.map((o) => o.map.ops.map((e) => [e[0], e[5], e[6]])),
    [
      [[2, 0, 0]],
      [
        [3, 0, 0],
        [4, 128, 0],
      ],
      [
        [5, 0, 0],
        [6, 128, 0],
        [7, 0, 128],
        [8, 128, 128],
      ],
    ],
  );
  gpu.begin({}, 0, 0, 1);
  for (let i = 0; i < 17; i++) put({ width: 7, height: 5, value: i });
  const small = send();
  assert.equal(small.length, 2);
  assert.equal(small[0].h, 16);
  assert.deepEqual(small[0].map.ops[15], [15, 0, 0, 7, 5, 240, 0, 7, 5]);
  assert.deepEqual(small[1].map.ops[0], [16, 0, 0, 7, 5, 0, 0, 7, 5]);
  assert.equal(stats.directUploads, 25);
  assert.equal(stats.directHits, 1);
  assert.equal(stats.directJoinedUploads, 19);
});

test('staging pools cap idle pixels independently and release cold surfaces gradually', (t) => {
  const { canvas, stats } = uploadContext(t);
  let now = 1000;
  t.mock.method(performance, 'now', () => now);
  const presenter = createMotionPresenter(canvas, stats, () => assert.fail());
  function send(widths) {
    presenter.begin(2560, 1440, 0, 0, 0.1);
    for (const width of widths) presenter.upload(0, 0, width, 1024, { value: width });
    presenter.finish();
  }
  const small = Array.from({ length: 13 }, (_, i) => 1000 + i);
  send(small);
  assert.equal(stats.motionSheetEvictions, 1);
  send([2048, 2049, 2050]);
  assert.equal(stats.motionSheetEvictions, 2);
  send([1012, 2050]);
  assert.equal(stats.motionSheetHits, 2);
  now += 14999;
  send([]);
  assert.equal(stats.motionSheetEvictions, 2);
  now += 500;
  send([]);
  assert.equal(stats.motionSheetEvictions, 4);
  now += 100;
  send([]);
  assert.equal(stats.motionSheetEvictions, 4);
  now += 400;
  send([]);
  assert.equal(stats.motionSheetEvictions, 6);
});

test('an ordered ground sheet restores its actual paint before returning to the upload pool', (t) => {
  const { canvas, stats, packets } = uploadContext(t);
  const presenter = createMotionPresenter(canvas, stats, () => assert.fail());
  let raw;
  stats.directPaintSaves = stats.directPaintNativeSaves = 0;
  function paint(sheet, counters) {
    raw = sheet;
    sheet.globalAlpha = 1;
    sheet.getTransform = () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
    return createPaintStack(sheet, counters);
  }
  for (let i = 0; i < 2; i++) {
    const fx = presenter.effects(128, 128, paint);
    fx.save();
    fx.globalAlpha = 0.375;
    fx.drawImage({ value: 'particles' }, 0, 0);
    assert.equal(raw.globalAlpha, 0.375);
    fx.restore();
    presenter.begin(2560, 1440, 0, 0, 0.1);
    presenter.draw(new Float32Array(12), 1, fx.canvas, new Uint32Array(1), true);
    presenter.finish();
    assert.equal(raw.globalAlpha, 1);
    assert.equal(raw.depth, 0);
    assert.equal(packets.at(-1).ops[0].src.ops[0][0], 'particles');
  }
  assert.equal(stats.directPaintSaves, 4);
  assert.equal(stats.directPaintNativeSaves, 0);
  assert.equal(stats.motionSheetBuilds, 1);
  assert.equal(stats.motionSheetHits, 1);
});

test('concurrent effects and equal sized atlas pages lease separate sheets until transfer', (t) => {
  const { canvas, stats, packets } = uploadContext(t);
  const presenter = createMotionPresenter(canvas, stats, () => assert.fail());
  const begin = () => presenter.begin(2560, 1440, 0, 0, 0.1);
  // The native effect commands run before begin. An edge update can have
  // identical dimensions and must use another backing until capture.
  const fx = presenter.effects(128, 128);
  fx.drawImage({ value: 'effect' }, 0, 0);
  begin();
  presenter.terrain(
    { region: { x: 0, y: 0, w: 512, h: 512 } },
    { value: 'edge' },
    { x: 0, y: 0, w: 128, h: 128 },
  );
  presenter.draw(new Float32Array(12), 1, fx.canvas, new Uint32Array(1), true);
  presenter.finish();
  assert.equal(fx.depth, 0);
  const packet = packets.at(-1);
  assert.deepEqual(
    packet.terrain.updates[0].map.ops.map((e) => e[0]),
    ['edge'],
  );
  assert.deepEqual(
    packet.ops[0].src.ops.map((e) => e[0]),
    ['effect'],
  );
  assert.equal(stats.motionSheetBuilds, 2);

  function pages(count) {
    begin();
    for (let i = 0; i < count; i++) {
      const page = { x: i * 256, y: 0, sw: 128, sh: 128 };
      presenter.upload(page.x, 0, 128, 128, { value: i }, 0, 0, false, page);
    }
    presenter.finish();
    for (const [i, op] of packets.at(-1).ops.entries())
      assert.deepEqual(
        op.map.ops.map((draw) => draw[0]),
        [i],
      );
  }
  pages(8);
  pages(8);
  assert.equal(stats.motionSheetBuilds, 10);
  assert.equal(stats.motionSheetHits, 8);
  pages(80);
  assert.equal(stats.motionSheetEvictions, 10);
  pages(72);
  assert.equal(stats.motionSheetBuilds, 82);
  presenter.stop();
  pages(1);
  assert.equal(stats.motionSheetBuilds, 83);
});

test('ET can borrow large cells and a later close-up cannot overwrite sprites in flight', () => {
  const uploads = [],
    standalone = [];
  const stats = { directEvictions: 0, directUploads: 0 };
  const canvas = {
    width: 2560,
    height: 1440,
    ownerDocument: { createElement: () => ({ getContext: () => ({}) }) },
  };
  const gpu = createDirectGpu(canvas, stats, () => ({
    remote: true,
    dimensions: canvas,
    begin() {},
    upload(x, y, w, h, src) {
      uploads.push([x, y, w, h, src]);
    },
    draw(v, n, src) {
      if (src) standalone.push(src);
    },
  }));
  const put = (src) =>
    gpu.body({ canvas: src, width: src.width, side: src.width, x: 0, y: 0 }, 1, 0, 0, 0);
  const medium = Array.from({ length: 120 }, () => ({ width: 192, height: 192 }));
  const large = Array.from({ length: 20 }, () => ({ width: 384, height: 384 }));
  gpu.begin({}, 0, 0, 1);
  for (const src of medium) put(src);
  gpu.flush();
  assert.equal(uploads.length, 120);
  assert.equal(new Set(uploads.map(([x, y]) => x + ',' + y)).size, 120);
  assert.equal(stats.directBorrowedPages, 64);
  assert.equal(stats.directEvictions, 0);
  for (const [x, y] of uploads.slice(56)) assert.ok(x >= 2048 || y >= 2048);
  gpu.begin({}, 0, 0, 1);
  put(medium[56]);
  for (const src of large) put(src);
  gpu.flush();
  assert.equal(stats.directBorrowedPages, 4);
  assert.deepEqual(standalone, [large.at(-1)]);
  const [sx, sy] = uploads[56];
  for (const [x, y, w, h] of uploads.slice(120))
    assert.ok(x + w <= sx || x >= sx + 192 || y + h <= sy || y >= sy + 192);
  gpu.begin({}, 0, 0, 1);
  put(medium[56]);
  assert.equal(uploads.length, 139);
  put(medium[60]);
  assert.equal(uploads.length, 140);
  assert.equal(uploads.at(-1)[4], medium[60]);
  assert.equal(stats.directAtlasBytes, 3072 * 3072 * 4);
});

test('close-up groups occupy four contiguous cells, pin every cell and detect partial eviction', () => {
  const uploads = [],
    standalone = [];
  const stats = { directUploads: 0, directEvictions: 0 };
  const canvas = {
    width: 2560,
    height: 1440,
    ownerDocument: { createElement: () => ({ getContext: () => ({}) }) },
  };
  const gpu = createDirectGpu(canvas, stats, () => ({
    remote: true,
    dimensions: canvas,
    begin() {},
    upload(x, y, w, h, src) {
      uploads.push({ x, y, w, h, src });
    },
    draw(v, n, src) {
      if (src) standalone.push(src);
    },
  }));
  const put = (src) =>
    gpu.body({ canvas: src, width: src.width, side: src.width, x: 0, y: 0 }, 1, 0, 0, 0);
  const wide = Array.from({ length: 5 }, () => ({ width: 768, height: 768 }));
  const small = { width: 512, height: 512 };
  function frame(list) {
    gpu.begin({}, 0, 0, 1);
    list.forEach(put);
    gpu.flush();
  }
  frame(wide);
  assert.equal(uploads.length, 5);
  for (let i = 0; i < 5; i++) {
    const { x, y, w, h } = uploads[i];
    assert.ok(x + w <= 3072 && y + h <= 3072 && (x >= 2048 || y >= 2048));
    for (const q of uploads.slice(i + 1))
      assert.ok(x + w <= q.x || y + h <= q.y || x >= q.x + q.w || y >= q.y + q.h);
  }
  frame([...wide, small]);
  assert.equal(uploads.length, 5);
  assert.deepEqual(standalone, [small]);
  frame([...wide.slice(1), small]);
  assert.equal(uploads.length, 6);
  assert.equal(uploads[5].x, uploads[0].x);
  frame(wide);
  assert.equal(uploads.length, 7);
  assert.equal(uploads[6].src, wide[0]);
  assert.equal(stats.directAtlasBytes, 3072 ** 2 * 4);
});

test('new draw keys and large Y changes merge without crossing the native suffix', () => {
  const mem = new ArrayBuffer(1 << 20),
    u = new Uint8Array(mem),
    w = new Uint32Array(mem),
    d = new Float64Array(mem),
    stats = {};
  const engine = createDirectEntities({ HEAPU32: w, HEAPU8: u, HEAPF64: d }, {}, stats);
  const sys = 800,
    first = 4096;
  w[(sys >> 2) + 40] = first;
  const slots = Array.from({ length: 768 }, (_, id) => id);
  function fill(generation, count) {
    const ordinary = [],
      special = [];
    w[(sys >> 2) + 38] = count;
    for (let i = 0; i < count; i++) {
      const id = slots[(i * 41 + generation * 71) % count],
        s = 12000 + id * 16,
        e = 30000 + id * 128,
        t = 140000 + id * 512;
      w[(first >> 2) + i] = s;
      w[s >> 2] = e;
      w[(e >> 2) + 7] = id | (generation << 15);
      w[(e >> 2) + 21] = t;
      const layer = (u[s + 12] = id % 19 === 0 ? 16 : 1 + (id % 3));
      u[t + 352] = 1;
      const y = (d[(t + 368) >> 3] = generation === 1 ? -(id % 17) : id % 17);
      if (layer >= 15) special.push(s);
      else ordinary.push({ id, s, layer, y });
    }
    ordinary.sort((a, b) => a.layer - b.layer || a.y - b.y || a.id - b.id);
    return { sorted: [...ordinary.map((a) => a.s), ...special], cut: first + 4 * ordinary.length };
  }
  const init = fill(0, 320);
  w.set(init.sorted, first >> 2);
  engine.seedOrder(sys);
  for (const [generation, n] of [
    [1, 320],
    [2, 768],
    [3, 201],
    [4, 670],
  ]) {
    const { sorted, cut } = fill(generation, n);
    assert.equal(engine.sort(sys), cut);
    assert.deepEqual(Array.from(w.subarray(first >> 2, (first >> 2) + n)), sorted);
  }
  assert.ok(stats.directSortMerges >= 3);
  assert.equal(stats.directSortNative, 0);
});

test('direct sorting reuses only the permutation, respects live Y and leaves special layers to the native sort', () => {
  const mem = new ArrayBuffer(200000),
    u = new Uint8Array(mem),
    w = new Uint32Array(mem),
    d = new Float64Array(mem);
  const r = createDirectEntities({ HEAPU32: w, HEAPU8: u, HEAPF64: d }, {}, {});
  const n = 100,
    list = 4096,
    system = 800;
  w[(system >>> 2) + 38] = n;
  w[(system >>> 2) + 40] = list;
  for (let i = 0; i < n; i++) {
    const s = 8000 + i * 16,
      e = 20000 + i * 128,
      t = 50000 + i * 512;
    w[(list >>> 2) + i] = s;
    w[s >>> 2] = e;
    w[(e >>> 2) + 7] = i;
    w[(e >>> 2) + 21] = t;
    u[s + 12] = i === 99 ? 15 : 9;
    u[t + 352] = 1;
    d[(t + 368) >>> 3] = i;
  }
  assert.equal(r.sort(system), 0);
  r.seedOrder(system);
  d[(50000 + 368) >>> 3] = 2;
  assert.equal(r.sort(system), list + 99 * 4);
  assert.deepEqual(Array.from(w.slice(list >>> 2, (list >>> 2) + 3)), [8016, 8000, 8032]);
  assert.equal(w[(list >>> 2) + 99], 8000 + 99 * 16);
  u[50000 + 352] = 0;
  const before = w.slice(list >>> 2, (list >>> 2) + n);
  assert.equal(r.sort(system), 0);
  assert.deepEqual(w.slice(list >>> 2, (list >>> 2) + n), before);
});

function terrainStream() {
  const bytes = new Uint8Array(240);
  const data = new DataView(bytes.buffer);
  const op = (p, id) => (bytes[p] = id);
  const f = (p, n) => data.setFloat32(p, n, true);
  op(0, 17);
  op(5, 3);
  op(10, 3);
  op(15, 36);
  data.setUint32(20, 7, true);
  f(32, 1088);
  f(36, 672);
  f(40, -15);
  f(44, -10);
  f(48, 1088);
  f(52, 672);
  op(56, 3);
  op(61, 6);
  f(66, 2);
  f(78, 2);
  f(82, 100);
  f(86, 42);
  op(90, 14);
  op(95, 31);
  f(100, 20);
  f(104, 10);
  f(108, 5);
  op(121, 8);
  return { bytes, f, op, parse: (n = 126) => directTerrainPatch(bytes, 0, n, 1024, 640) };
}
test('ground only separates a verified native map and bounds the entire effects pass', () => {
  const { parse, op, f } = terrainStream();
  assert.deepEqual(parse(), {
    blit: 15,
    id: 7,
    sw: 1088,
    sh: 672,
    dx: -15,
    dy: -10,
    dw: 1088,
    dh: 672,
    left: 128,
    top: 32,
    width: 32,
    height: 64,
  });
  f(82, -35);
  f(86, -18);
  const edge = parse();
  assert.equal(edge.left, 0);
  assert.equal(edge.top, 0);
  assert.equal(edge.width, 32);
  assert.equal(edge.height, 32);
  f(82, 2500);
  assert.equal(parse().width, 0);
  op(121, 9);
  assert.equal(parse(), null);
});
test('unsupported, truncated, transformed or uncovered terrain uses the native path', () => {
  for (const n of [0, 15, 55, 68, 120, 124, 241]) assert.equal(terrainStream().parse(n), null);
  for (const [at, x] of [
    [32, 0],
    [32, NaN],
    [48, 1010],
    [70, 1],
    [82, Infinity],
    [104, NaN],
  ]) {
    const { f, parse } = terrainStream();
    f(at, x);
    assert.equal(parse(), null);
  }
  for (const [at, x] of [
    [0, 42],
    [6, 1],
    [95, 11],
    [121, 13],
    [121, 55],
  ]) {
    const { op, parse } = terrainStream();
    op(at, x);
    assert.equal(parse(), null);
  }
});
test('a pre-cropped ground pass consumes the whole backing image, sampling only the original bounds', () => {
  const draws = [],
    canvas = {
      width: 1024,
      height: 640,
      ownerDocument: { createElement: () => ({ getContext: () => ({}) }) },
    };
  const gpu = createDirectGpu(canvas, {}, () => ({
    remote: true,
    dimensions: canvas,
    begin() {},
    terrain() {},
    draw(v, n, src, keys, consume) {
      draws.push({ quad: Array.from(v.slice(0, 12)), n, src, consume });
    },
  }));
  const patch = terrainStream().parse(),
    image = { width: 128, height: 128 };
  gpu.begin({}, 0, 0, 1);
  gpu.terrain(patch, {}, image, true);
  assert.deepEqual(draws, [
    { quad: [32, 0, 0, 64, 144, 64, 0, 0, 32, 64, 1, 0], n: 1, src: image, consume: true },
  ]);
  gpu.terrain(patch, {}, canvas);
  assert.equal(draws[1].consume, false);
  assert.equal(draws[1].src.region, canvas);
  assert.deepEqual(draws[1].quad, draws[0].quad);
});
test('terrain uploads depend on the source and its mutations, never on camera translation alone', () => {
  const canvas = {
    width: 1024,
    height: 640,
    ownerDocument: {
      createElement() {
        return {
          getContext() {
            return {};
          },
        };
      },
    },
  };
  const uploads = [],
    src = {},
    other = {},
    stats = {};
  const gpu = createDirectGpu(canvas, stats, () => ({
    dimensions: canvas,
    remote: true,
    terrain(patch, image) {
      uploads.push(image);
    },
    background() {},
  }));
  const patch = { ...terrainStream().parse(), width: 0, height: 0 };
  gpu.terrain(patch, src);
  gpu.terrain({ ...patch, dx: -40 }, src);
  gpu.terrain({ ...patch, blit: 35 }, src);
  gpu.invalidate(src);
  gpu.terrain(patch, src);
  gpu.terrain(patch, other);
  gpu.background(canvas);
  gpu.terrain(patch, other);
  assert.deepEqual(uploads, [src, null, src, src, other, other]);
  assert.equal(stats.terrainHits, 1);
  assert.equal(stats.terrainUploads, 5);
  assert.equal(stats.terrainFull, 1);
});

test('only unscaled copy-mode terrain contractions can reuse the previous texture', () => {
  for (const identity of [false, true]) {
    const offset = identity ? 50 : 21;
    const blit = offset + 47;
    const a = new Uint8Array(blit + 111);
    const v = new DataView(a.buffer);
    const native = terrainStream().bytes;
    a.set(native.subarray(0, 15));
    a.set(native.subarray(15, 126), blit);
    const f = (p, value) => v.setFloat32(p, value, true);
    const parse = () => directTerrainPatch(a, 0, a.length, 1024, 640);
    a.set([50, 7, 0, 0, 0, 7], 15);
    if (identity) {
      a.set([6, 7], 21);
      f(26, 1);
      f(38, 1);
    }
    a.set([36, 7, 0, 0, 0, 7], offset);
    [72, 0, 1088, 672, 0, 0, 1088, 672].forEach((n, i) => f(offset + 9 + i * 4, n));
    a.set([50, 7], blit - 6);
    assert.deepEqual(parse().scroll, { x: 72, y: 0 });
    for (const [p, value] of [
      [20, 0],
      [offset + 5, 9],
      [blit - 1, 7],
    ]) {
      const byte = a[p];
      a[p] = value;
      assert.equal(parse().scroll, undefined);
      a[p] = byte;
    }
    for (const [p, value] of [
      [offset + 9, 0.5],
      [offset + 13, -1],
      [offset + 17, 1089],
      [offset + 25, 1],
      [offset + 37, 680],
      ...(identity
        ? [
            [30, NaN],
            [38, 2],
            [42, 0.25],
          ]
        : []),
    ]) {
      const old = v.getFloat32(p, true);
      f(p, value);
      assert.equal(parse().scroll, undefined);
      f(p, old);
    }
  }
});

test('terrain edge detection accepts only one new strip with bounded native path fills', () => {
  const native = terrainStream().bytes;
  for (const identity of [false, true])
    for (const horizontal of [false, true])
      for (const before of [false, true]) {
        const i = identity ? 50 : 21,
          p = i + 47,
          blit = p + 47;
        const bytes = new Uint8Array(blit + 111);
        bytes.set(native.subarray(0, 15));
        bytes.set(native.subarray(15, 126), blit);
        const v = new DataView(bytes.buffer),
          f = (k, n) => v.setFloat32(k, n, true);
        const write = (at, values) => values.forEach((n, k) => f(at + 5 + k * 4, n));
        const x = horizontal ? 0 : 64,
          y = horizontal ? 64 : 0,
          cw = 1088 - x,
          ch = 672 - y,
          tx = before ? x : 0,
          ty = before ? y : 0;
        const edge = { x: x && !tx ? cw : 0, y: y && !ty ? ch : 0, w: x || 1088, h: y || 672 };
        bytes.set([50, 7, 0, 0, 0, 7], 15);
        if (identity) {
          bytes.set([6, 7], 21);
          write(21, [1, 0, 0, 1, 0, 0]);
        }
        bytes.set([36, 7, 0, 0, 0, 7], i);
        write(i + 4, [0, 0, cw, ch, tx, ty, cw, ch]);
        bytes.set([50, 7], i + 41);
        bytes.set([21, 7, 0, 0, 0, 102, 102, 51, 6, 7], p);
        write(p + 8, [0.25, 0, 0, 0.25, edge.x, edge.y]);
        bytes.set([10, 7, 0, 0, 0, 229, 0, 0, 0, 1], p + 37);
        const parse = (inside = (id) => id === 229) =>
          directTerrainPatch(bytes, 0, bytes.length, 1024, 640, inside);
        assert.deepEqual(parse().scroll, { x: 0, y: 0, cw, ch, tx, ty, identity, edge });
        assert.equal(parse(() => false).scroll, undefined);
        assert.equal(parse(null).scroll, undefined);
        for (const [pos, value] of [
          [i + 9, -1],
          [i + 21, ch - 1],
          [i + 33, cw + 0.25],
          [i + 25, 3],
          [p + 13, 0.3],
          [p + 17, 1],
          [p + 29, edge.x - 0.5],
          [p + 33, edge.y - 0.5],
          [horizontal ? p + 33 : p + 29, before ? 64 : 0],
        ]) {
          const old = v.getFloat32(pos, true);
          f(pos, value);
          assert.equal(parse().scroll, undefined);
          f(pos, old);
        }
        bytes[p + 38] = 8;
        assert.equal(parse().scroll, undefined);
      }
});

test('a clipped sewer cell only uploads the exposed edge under a verified pixel clip', () => {
  const native = terrainStream().bytes;
  const group = 68,
    blit = group + 102;
  const bytes = new Uint8Array(blit + 111);
  bytes.set(native.subarray(0, 15));
  bytes.set(native.subarray(15, 126), blit);
  const v = new DataView(bytes.buffer);
  const floats = (at, ...values) => values.forEach((n, k) => v.setFloat32(at + 4 * k, n, true));
  bytes.set([50, 7, 0, 0, 0, 7, 36, 7, 0, 0, 0, 7], 15);
  floats(30, 0, 0, 1024, 672, 0, 0, 1024, 672);
  bytes.set([50, 7], 62);
  for (const [i, code] of [
    [0, 3],
    [5, 14],
    [10, 6],
    [39, 16],
    [60, 12],
    [65, 25],
    [74, 21],
    [82, 10],
    [92, 14],
    [97, 4],
  ])
    bytes.set([code, 7], group + i);
  floats(group + 15, 0, 0.25, -0.25, 0, 1088, 0);
  floats(group + 44, 0, 0, 256, 256);
  floats(group + 70, 0.1);
  bytes[group + 87] = 88;
  const parse = () => directTerrainPatch(bytes, 0, bytes.length, 1024, 640, () => false);
  assert.deepEqual(parse().scroll.edge, { x: 1024, y: 0, w: 64, h: 672 });
  floats(group + 31, 1087);
  assert.equal(parse().scroll, undefined);
  floats(group + 31, 1088);
  for (const [offset, value] of [
    [5, 3],
    [60, 14],
    [83, 2],
    [97, 3],
    [52, 1],
    [65, 36],
  ]) {
    const old = bytes[group + offset];
    bytes[group + offset] = value;
    assert.equal(parse(), null);
    bytes[group + offset] = old;
  }
  assert.equal(
    directTerrainPatch(bytes, 0, blit - 1, 1024, 640, () => true),
    null,
  );

  // In the next tile the same matrix can precede the clip. Outside
  // the scope the native client also changes alpha between layers.
  const inherited = bytes.slice();
  inherited.copyWithin(group, group + 10, group + 39);
  inherited.set([3, 7, 0, 0, 0, 14, 7, 0, 0, 0], group + 29);
  const withAlpha = new Uint8Array(inherited.length + 9);
  withAlpha.set(inherited.subarray(0, group));
  withAlpha.set([25, 7, 0, 0, 0, 0, 0, 0, 63], group);
  withAlpha.set(inherited.subarray(group), group + 9);
  const parseAlpha = () =>
    directTerrainPatch(withAlpha, 0, withAlpha.length, 1024, 640, () => false);
  assert.deepEqual(parseAlpha().scroll.edge, { x: 1024, y: 0, w: 64, h: 672 });
  new DataView(withAlpha.buffer).setFloat32(group + 9 + 21, 1088.5, true);
  assert.equal(parseAlpha().scroll, undefined);
  const noMatrix = new Uint8Array(inherited.length - 29);
  noMatrix.set(inherited.subarray(0, group));
  noMatrix.set(inherited.subarray(group + 29), group);
  assert.equal(
    directTerrainPatch(noMatrix, 0, noMatrix.length, 1024, 640, () => true).scroll,
    undefined,
  );
});

test('incremental terrain paints track only proven cells in the current resident map', () => {
  const src = {};
  const stats = {},
    sent = [];
  const canvas = {
    width: 1024,
    height: 640,
    ownerDocument: { createElement: () => ({ getContext: () => ({}) }) },
  };
  const gpu = createDirectGpu(canvas, stats, () => ({
    dimensions: canvas,
    remote: true,
    wrap: true,
    terrain(patch, image, edge) {
      sent.push({ region: patch.region, image, edge });
    },
  }));
  const context = {
    canvas: src,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    filter: 'none',
    shadowColor: 'rgba(0, 0, 0, 0)',
  };
  const native = terrainStream().bytes,
    blit = 15 + 2 * 47;
  const bytes = new Uint8Array(blit + 111);
  bytes.set(native.subarray(0, 15));
  bytes.set(native.subarray(15, 126), blit);
  const v = new DataView(bytes.buffer);
  function cell(at, a, d, x, y) {
    bytes.set([21, 7, 0, 0, 0, 102, 102, 51, 6, 7], at);
    [a, 0, 0, d, x, y].forEach((n, i) => v.setFloat32(at + 13 + i * 4, n, true));
    bytes.set([10, 7, 0, 0, 0, 229, 0, 0, 0, 1], at + 37);
  }
  cell(15, 0.25, 0.25, 64, 128);
  cell(62, -0.25, 0.25, 192, 128);
  const parse = (inside = (id) => id === 229) =>
    directTerrainPatch(bytes, 0, bytes.length, 1024, 640, inside);
  const patch = parse();
  const edge = { x: 63, y: 127, w: 130, h: 66 };
  assert.deepEqual(patch.scroll, { x: 0, y: 0, repaint: true, edge });
  assert.equal(parse(() => false).scroll, undefined);
  assert.equal(parse(null).scroll, undefined);
  assert.equal(gpu.scroll(patch, context), null);
  const initial = { ...patch, width: 0, height: 0, blit: 15, scroll: undefined };
  gpu.terrain(initial, src);
  assert.equal(gpu.scroll({ ...patch, sh: patch.sh - 1 }, context), null);
  assert.equal(gpu.scroll(patch, { ...context, filter: 'blur(1px)' }), null);
  const scroll = gpu.scroll(patch, context);
  assert.ok(scroll);
  gpu.invalidate(src);
  gpu.terrain({ ...patch, width: 0, height: 0 }, src, null, false, scroll);
  assert.equal(stats.terrainRepaints, 1);
  assert.equal(stats.terrainRepaintSaved, patch.sw * patch.sh - 130 * 66);
  assert.deepEqual(sent[1], { region: sent[0].region, image: src, edge });
  gpu.invalidate(src);
  assert.equal(gpu.scroll(patch, context), null);
  for (const [x, y] of [
    [0.25, 128],
    [1040, 640],
    [1024, 608],
  ]) {
    cell(62, 0.25, 0.25, x, y);
    assert.equal(parse().scroll, undefined);
  }
  cell(62, 0.25, 0.25, 128, 128);
  bytes[62 + 38] = 8;
  assert.equal(parse().scroll, undefined);
});

test('ordered terrain edges reach the device exactly once and close after each frame', () => {
  const order = [];
  const r = rig(null, {
    background(img, w, h, hud, patch) {
      if (!hud) order.push(['draw', img, ...(patch?.updates || []).map((q) => q.map)]);
    },
  });
  r.send(r.packet(1, 0, 10));
  order.length = 0;
  const a = r.packet(2, 20, 14),
    b = r.packet(3, 25, 15),
    c = r.packet(4, 30, 16);
  const map = a.ground,
    one = r.bitmap(),
    two = r.bitmap(),
    three = r.bitmap();
  a.terrain = {};
  b.ground = c.ground = null;
  b.terrain = { updates: [{ map: one }] };
  c.terrain = { updates: [{ map: two }, { map: three }] };
  r.send(a);
  r.send(b);
  r.send(c);
  assert.deepEqual(order, [
    ['draw', map],
    ['draw', null, one],
    ['draw', null, two, three],
  ]);
  const tail = r.packet(5, 40, 17),
    abandoned = r.bitmap();
  tail.ground = null;
  tail.terrain = { updates: [{ map: abandoned }] };
  r.send(tail);
  r.send({ stop: true });
  for (const item of [map, one, two, three, abandoned]) assert.equal(item.closed, 1);
  assert.equal(order.length, 4);
});

test('map crop offsets accumulate in the resident image and reset after invalidation', () => {
  const canvas = {
    width: 1024,
    height: 640,
    ownerDocument: { createElement: () => ({ getContext: () => ({}) }) },
  };
  const src = {},
    stats = {},
    sent = [];
  const gpu = createDirectGpu(canvas, stats, () => ({
    dimensions: canvas,
    remote: true,
    terrain(patch, image) {
      sent.push({ region: patch.region, image });
    },
  }));
  const ctx = {
    canvas: src,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    filter: 'none',
    shadowColor: 'rgba(0, 0, 0, 0)',
    getTransform: () => ({ isIdentity: true }),
  };
  const initial = { ...terrainStream().parse(), width: 0, height: 0, sw: 1232, sh: 744 };
  const x = { ...initial, blit: 68, sw: 1160, scroll: { x: 72, y: 0 } };
  const y = { ...x, blit: 97, sh: 672, scroll: { x: 0, y: 72 } };
  assert.equal(gpu.scroll(x, ctx), null);
  gpu.terrain(initial, src);
  for (const bad of [
    { canvas: {} },
    { globalAlpha: 0.5 },
    { isContextLost: () => true },
    { getTransform: () => ({ isIdentity: false }) },
    { filter: 'blur(1px)' },
  ])
    assert.equal(gpu.scroll(x, { ...ctx, ...bad }), null);
  for (const p of [x, y]) {
    const scroll = gpu.scroll(p, ctx);
    assert.ok(scroll);
    gpu.invalidate(src);
    gpu.terrain(p, src, null, false, scroll);
  }
  assert.equal(gpu.scroll(y, ctx), null);
  gpu.terrain({ ...y, blit: 15 }, src);
  gpu.invalidate(src);
  gpu.terrain({ ...y, blit: 15 }, src);
  const region = { x: 72, y: 72, w: 1232, h: 744 };
  assert.deepEqual(sent, [
    { image: src, region: undefined },
    { image: null, region: { ...region, y: 0 } },
    { image: null, region },
    { image: null, region },
    { image: src, region: undefined },
  ]);
  assert.equal(stats.terrainScrollHits, 2);
  assert.equal(stats.terrainScrollSaved, 1160 * (744 + 672));
});
