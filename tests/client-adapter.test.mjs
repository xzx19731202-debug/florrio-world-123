import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import { adaptClient, bridgeIds, buildHash } from '../tools/client/adapt.mjs';
import { createWorldLabels } from '../tools/client/world-labels.mjs';
import { deriveDirectRenderer } from '../tools/client/direct-wasm.mjs';
import { createCanvasCache } from '../tools/client/canvas-cache.mjs';
import { discoveryResponse, routes } from '../tools/client/discovery.mjs';
import { runtimeLayout } from '../tools/client/runtime-layout.mjs';

const localSource = readFileSync(new URL('../web/local.js', import.meta.url), 'utf8');
function environment(origin = 'http://localhost:8490/', runtime = {}) {
  const storage = new Map([['florrio_tutorial', 'in-progress']]);
  const window = {
    location: { href: origin },
    localStorage: { setItem: (key, value) => storage.set(key, value) },
    Module: runtime,
  };
  const events = [];
  window.__worldObserve = (event) => events.push(event);
  vm.runInNewContext(localSource, { window, URL, performance });
  return { window, events, storage };
}

test('local startup completes the tutorial before the frozen runtime loads', () => {
  assert.equal(environment().storage.get('florrio_tutorial'), 'complete');
});

test('local frames suppress the Passkey reminder after account resets and heap growth', () => {
  assert.equal(buildHash, runtimeLayout.buildHash);
  const { passkeySkipped, hasPasskey } = runtimeLayout.globals;
  let calls = 0;
  const runtime = {
    preMainLoop(...args) {
      assert.equal(this, runtime);
      assert.deepEqual(args, ['frame']);
      assert.equal(this.HEAPU8[passkeySkipped], 1);
      calls++;
      return false;
    },
  };
  environment('http://localhost:8490/', runtime);
  // The adapter is installed before Wasm provides its first heap view.
  for (const bound of [false, true]) {
    runtime.HEAPU8 = new Uint8Array(hasPasskey + 1).fill(0x55);
    runtime.HEAPU8[passkeySkipped] = 0;
    runtime.HEAPU8[hasPasskey] = Number(bound);
    const expected = runtime.HEAPU8.slice();
    expected[passkeySkipped] = 1;
    assert.equal(runtime.preMainLoop('frame'), false);
    assert.deepEqual(runtime.HEAPU8, expected);
  }
  assert.equal(calls, 2);
});

test('Canvas command groups preserve cursor, nested replay, offsets and fallback errors', () => {
  const edit = adaptClient().audit.changes.find((item) => item.id === 'canvas-command-groups');
  const bytes = Buffer.alloc(256);
  let cursor = 7;
  function op(code) {
    bytes[cursor++] = code;
    cursor += 4; // zero context or path ID
  }
  function numbers(...values) {
    for (const value of values) cursor = bytes.writeFloatLE(value, cursor);
  }
  op(2);
  bytes[cursor++] = 1;
  op(3);
  op(6);
  numbers(2, 0, 0, 2, 25, 40);
  op(21);
  bytes.set([16, 32, 64], cursor);
  cursor += 3;
  op(8);
  op(34);
  cursor += 4;
  numbers(4, 5);
  op(43);
  bytes[cursor++] = 1;
  op(50);
  bytes[cursor++] = 2;
  op(40);
  numbers(7, 9);
  bytes.set([65, 66, 0], cursor);
  cursor += 3;
  op(41);
  numbers(-1.25, 4.5);
  cursor += bytes.write('蝎子\0', cursor);
  op(61);
  op(63);
  numbers(12, 14);
  op(253);
  op(254);
  cursor += 11;
  op(4);
  function run(source) {
    const log = [];
    const ctx = {
      canvas: { width: 40 },
      save: () => log.push('save'),
      restore: () => log.push('restore'),
      setTransform: (...matrix) => log.push(matrix),
      fill() {
        log.push(this.fillStyle);
        decode(0, 5, 0, 0, Uint8Array.of(9, 0, 0, 0, 0));
      },
      stroke: () => log.push('stroke'),
      drawImage: (image, x, y) => log.push([image.width, x, y]),
      fillText: (...args) => log.push(args),
      strokeText: (...args) => log.push(args),
    };
    const decode = vm.runInNewContext(source + ';worldDecode', {
      x: [ctx],
      k: {},
      ma: [],
      Path2D: class {
        moveTo(x, y) {
          log.push([x, y]);
        }
      },
      worldDirect: { combine: () => false, invalidate() {}, pathData() {} },
      worldHotbar: null,
      worldSprites: { enabled: false },
      worldPlay() {},
      worldScene: { run: () => (log.push('loot'), 5) },
      worldMobs: { invalidate() {}, append: () => 0 },
      worldTerrain: { invalidate() {} },
      worldPlates: {},
      worldCanvasCache: {
        color: (...rgb) => rgb.join(','),
        plateRun: () => (log.push('plate'), 16),
      },
      Th: () => 'test',
    });
    decode(7, cursor - 7, 5, 10, new Uint8Array(bytes), (i, n) => bytes.toString('utf8', i, i + n));
    assert.throws(
      () => decode(0, 6, 0, 0, Uint8Array.of(4, 0, 0, 0, 0, 255)),
      /Bad cmd 255, last cmd: 4/,
    );
    return [log, ctx.direction, ctx.textAlign, ctx.globalCompositeOperation];
  }
  const actual = run(edit.after);
  assert.deepEqual(actual, run(edit.before));
  assert.deepEqual(actual, [
    [
      'save',
      [2, 0, 0, 2, 20, 30],
      '16,32,64',
      'stroke',
      [40, 4, 5],
      ['AB', 7, 9],
      ['蝎子', -1.25, 4.5],
      [12, 14],
      'loot',
      'plate',
      'restore',
      'restore',
    ],
    'ltr',
    'center',
    'source-atop',
  ]);
});

test('only the frozen JS can produce the audited network and Canvas bridges', () => {
  const { source, audit } = adaptClient();
  assert.deepEqual(
    audit.changes.map((edit) => edit.id),
    [
      'http-discovery-url',
      'websocket-url-before-validation',
      'websocket-release-input',
      'startup-hostname',
      'canvas-measure-dispatch',
      'canvas-measure-import',
      'canvas-world-labels',
      'canvas-label-frame',
      'canvas-text-metrics',
      'canvas-text-bounds',
      'canvas-text-width',
      'direct-refresh',
      'canvas-batch-start',
      'canvas-mob-cache',
      'canvas-short-clip',
      'canvas-layer-offset',
      'canvas-source-lifetime',
      'canvas-mob-paths',
      'canvas-item-pages',
      'canvas-create-scope',
      'canvas-create-end',
      'canvas-image-scope',
      'canvas-image-end',
      'canvas-item-release',
      'canvas-direct-display',
      'canvas-transition-fill',
      'canvas-item-crop',
      'canvas-small-surface',
      'canvas-small-surface-fallback',
      'canvas-small-recycle',
      'canvas-empty-groups',
      'canvas-mob-groups',
      'canvas-loot-instances',
      'canvas-particle-instances',
      'canvas-path-construction',
      'canvas-path-fades',
      'canvas-full-health',
      'canvas-label-replay',
      'canvas-map-cells',
      'canvas-fill-color',
      'canvas-stroke-color',
      'canvas-command-groups',
    ],
  );
  assert.equal(audit.wasm.changed, false);
  assert.doesNotThrow(() => new vm.Script(source));
  assert.match(source, /new URL\(a\)\)\.hostname!=\s*\(new URL\(b.url\)\)\.hostname/);
  const original = readFileSync(
    new URL(`../reference/${buildHash.slice(0, 8)}/client.js`, import.meta.url),
  );
  original[0] ^= 1;
  assert.throws(() => adaptClient({ source: original }), /Unsupported client build/);
});

test('the local client always requests one direct module derived from the pinned archive', () => {
  const bytes = readFileSync(new URL('../reference/52618cae/client.wasm', import.meta.url));
  const original = Buffer.from(bytes);
  const derived = deriveDirectRenderer(bytes);
  assert.ok(WebAssembly.validate(derived));
  assert.ok(derived.length > original.length);
  assert.ok(original.equals(bytes));
  const source = adaptClient().source;
  assert.ok(source.includes('var oa="client.wasm";'));
  assert.doesNotMatch(source, /client\.wasm\?|searchParams\.get\(['"]renderer/);
  bytes[1239091] ^= 1;
  assert.throws(() => deriveDirectRenderer(bytes), /Unsupported plate renderer/);
});

test('the display canvas keeps the native synchronized presentation for world and HUD', () => {
  const { source } = adaptClient();
  // The HUD starts at 1x1 before resize. Only texture handles may
  // acquire a surface marked as a small item by the label decoder.
  assert.ok(source.includes('G>4&&worldSprites.acquire(I,S,B)'));
  // The HUD is drawn after the world on the same canvas. Low-latency
  // presentation can expose the intervening world-only frame.
  assert.ok(source.includes('pc.getContext("2d",{alpha:!!Hg,willReadFrequently:!1})'));
});

test('native text imports read aligned doubles and preserve generic callbacks', () => {
  const { source } = adaptClient();
  const dispatch = source.slice(source.indexOf('function Sc('), source.indexOf('function fa('));
  const P = new Uint8Array(64);
  P.set([100, 105, 105, 0]);
  const m = new Int32Array(P.buffer);
  const la = new Float64Array(P.buffer);
  la[2] = 13.625;
  m[6] = 123;
  m[7] = -5;
  const Tc = {
    4614591: () => false,
    4614332: (...args) => args,
    4614462: (size, a, b) => size + a + b,
    42: (...args) => args,
  };
  const Sc = vm.runInNewContext(dispatch + ';Sc', { P, m, la, Tc, Rc: (sig, ptr) => [sig, ptr] });
  assert.equal(Sc(4614591, 1, 0), false);
  for (const ptr of [12, 16]) {
    assert.deepEqual(Sc(4614332, 0, ptr), [13.625, 123, -5]);
    assert.equal(Sc(4614462, 0, ptr), 131.625);
    assert.deepEqual(Sc(42, 0, ptr), [0, ptr]);
    assert.deepEqual(Sc(4614332, 1, ptr), [1, ptr]);
  }
});

test('Canvas caches preserve native rounding, RGB and font-load invalidation', () => {
  const fonts = new EventTarget();
  const cache = createCanvasCache({ fonts });
  const context = { measureText: (text) => ({ text, font: context.font }) };
  assert.equal(cache.color(0, 15, 255), '#000FFF');
  const first = cache.measure(context, 'Bee', 16);
  assert.equal(first.font, '700 16px Game, Microsoft YaHei, sans-serif');
  assert.equal(cache.measure(context, 'Bee', 16.0001), first);
  assert.notEqual(cache.measure(context, 'Bee', 16.001), first);
  fonts.dispatchEvent(new Event('loadingdone'));
  assert.notEqual(cache.measure(context, 'Bee', 16), first);
});

// The frozen Hd stream uses little-endian numbers, unaligned offsets and
// NUL-terminated UTF-8 strings. Include a non-zero heap and command offset.
function labelStream(scale, tx, text = '蜜蜂', fill = text) {
  const data = Buffer.alloc(512);
  const start = 3;
  let p = start;
  const integer = (n) => {
    p = data.writeUInt32LE(n, p);
  };
  const float = (n) => {
    p = data.writeFloatLE(n, p);
  };
  const command = (op, id = 0) => {
    data[p++] = op;
    integer(id);
  };
  command(3);
  command(42, 4);
  float(16);
  command(6);
  [scale, 0, 0, scale, tx, 50].forEach(float);
  command(42);
  float(16);
  command(45);
  data[p++] = 1;
  command(43);
  data[p++] = 1;
  command(42);
  float(16);
  command(33);
  float(1.92);
  command(22);
  p += 3;
  command(21);
  data.fill(255, p, p + 3);
  p += 3;
  for (const [op, value] of [
    [41, text],
    [40, fill],
  ]) {
    command(op);
    float(20);
    float(17.2);
    p += data.write(value, p) + 1;
  }
  command(14);
  command(4);
  const bytes = Buffer.concat([Buffer.alloc(31), data.subarray(0, p)]);
  const view = new DataView(bytes.buffer, bytes.byteOffset + 31, p);
  return { view, start, heap: new Uint8Array(bytes.buffer) };
}

test('zoom reuses native labels, respects viewport boundaries and preserves the cursor on fallback', () => {
  const fonts = new EventTarget();
  const tiles = [];
  const draws = [];
  const cache = createCanvasCache({
    fonts,
    createElement() {
      const canvas = {
        getContext: () => ({
          measureText: () => ({
            actualBoundingBoxLeft: 16,
            actualBoundingBoxRight: 16,
            actualBoundingBoxAscent: 13,
            actualBoundingBoxDescent: 3,
          }),
          strokeText() {},
          fillText(text) {
            tiles.push(text);
          },
        }),
      };
      return canvas;
    },
  });
  const ctx = {
    canvas: { id: 'canvas', width: 800, height: 600 },
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    imageSmoothingEnabled: true,
    save() {},
    restore() {},
    beginPath() {},
    setTransform() {},
    drawImage(image) {
      draws.push(image);
    },
  };
  const run = ({ view, start, heap }) =>
    cache.label(view, start, heap, [ctx], 4, 16, (at, size) =>
      new TextDecoder().decode(heap.subarray(at, at + size)),
    );
  for (const [scale, x] of [
    [0.1, 20],
    [0.3, 785],
    [0.125, -500],
  ]) {
    const packet = labelStream(scale, x);
    assert.equal(run(packet), packet.view.byteLength - packet.start);
  }
  assert.deepEqual(tiles, ['蜜蜂']);
  assert.equal(draws.length, 2);
  assert.equal(draws[0], draws[1]);
  assert.equal(run(labelStream(1, 100)), 0);
  assert.equal(run(labelStream(0.2, 100, 'Bee', 'Ant')), 0);
  const short = labelStream(0.1, 10);
  short.view = new DataView(short.view.buffer, short.view.byteOffset, short.view.byteLength - 1);
  assert.equal(run(short), 0);
  ctx.globalAlpha = 0.5;
  assert.equal(run(labelStream(0.1, 100)), 0);
  assert.equal(draws.length, 2);
  ctx.globalAlpha = 1;
  fonts.dispatchEvent(new Event('loadingdone'));
  assert.ok(run(labelStream(0.2, 10)) > 0);
  assert.notEqual(draws.at(-1), draws[0]);

  // A burst of different labels in a single Hd buffer must fall back to
  // native text, then resume caching on the next frame.
  const packet = labelStream(0.1, 50, 'A');
  for (let i = 0; i < 7; ++i) {
    const next = labelStream(0.1, 50, String.fromCharCode(65 + i));
    packet.heap.set(
      next.heap.subarray(next.view.byteOffset, next.view.byteOffset + next.view.byteLength),
      packet.view.byteOffset,
    );
    assert.equal(run(packet) > 0, i < 6);
  }
  assert.ok(run(labelStream(0.1, 50, 'G')) > 0);
});

test('IP pages use their own origin while only the startup hostname bridge is normalized', () => {
  const { source } = adaptClient();
  const begin = source.indexOf(`${bridgeIds.startupHostname}:`);
  const end = source.indexOf(',', begin);
  for (const origin of [
    'http://127.0.0.1:8490/',
    'http://192.168.1.20:8492/',
    'http://[::1]:8490/',
    'http://[2001:db8::20]:8492/',
    'https://192.168.1.20:8443/',
  ]) {
    const { window } = environment(origin);
    const page = new URL(origin);
    const methods = vm.runInNewContext('({' + source.slice(begin, end) + '})', {
      R: (value) => value,
      location: page,
    });
    assert.equal(methods[bridgeIds.startupHostname](), 'localhost');
    assert.equal(
      window.__worldLocal.http('https://api.n.m28.io/endpoint/florrio-map-0-green/findEach/'),
      new URL('/world/discovery/endpoint/florrio-map-0-green/findEach/', page).href,
    );
    const socket = new URL('/world/socket/world-map-0', page);
    socket.protocol = page.protocol === 'https:' ? 'wss:' : 'ws:';
    assert.equal(window.__worldLocal.socket('ws://127.0.0.1:443/'), socket.href);
    assert.equal(page.href, origin);
  }
  // This separate frozen bridge must keep the actual hostname for Passkey RP selection.
  assert.ok(source.includes('4632611:()=>{var a=location.hostname;'));
  assert.throws(() => environment('file:///tmp/index.html'), /requires HTTP or HTTPS/);
});

test('discovery writes to the status element only on retry and recovery transitions', () => {
  const { window } = environment();
  const writes = [];
  const status = new Proxy(
    { hidden: true, textContent: '' },
    {
      set(target, key, value) {
        writes.push(key);
        return Reflect.set(target, key, value);
      },
    },
  );
  window.document = { getElementById: (id) => (id === 'local-network-status' ? status : null) };
  const adapter = window.__worldLocal;
  const connect = () => adapter.socket('ws://127.0.0.1:443/');
  const discover = () => adapter.http('https://api.n.m28.io/server/world-map-0');
  connect();
  discover();
  assert.deepEqual(writes, []);
  discover();
  discover();
  assert.deepEqual(writes, ['textContent', 'hidden']);
  assert.equal(status.hidden, false);
  assert.match(status.textContent, /Retrying discovery/);
  connect();
  connect();
  assert.deepEqual(writes, ['textContent', 'hidden', 'textContent', 'hidden']);
  assert.equal(status.hidden, true);
  assert.equal(status.textContent, '');
});

test('discovery rewrites retain region/version input and never proxy unrelated APIs', () => {
  const { window, events } = environment();
  const adapter = window.__worldLocal;
  assert.equal(
    adapter.http('https://api.n.m28.io/endpoint/florrio-map-0-green/findEach/'),
    'http://localhost:8490/world/discovery/endpoint/florrio-map-0-green/findEach/',
  );
  assert.equal(
    adapter.http('https://api.n.m28.io/server/world-map-0'),
    'http://localhost:8490/world/discovery/server/world-map-0',
  );
  assert.equal(
    adapter.http('https://api.n.m28.io/endpoint/latency/findEach/'),
    'http://localhost:8490/world/discovery/endpoint/latency/findEach/',
  );
  for (const url of [
    'https://api.n.m28.io/endpoint/florrio-map-0-blue/findEach/',
    'https://api.n.m28.io/account/token',
    'https://example.org/endpoint/florrio-map-0-green/findEach/',
  ]) {
    assert.equal(adapter.http(url), url);
  }
  assert.equal(events.length, 6);
});

test('HTTP IP transport and region probes reach the same configured local service', () => {
  const { window } = environment();
  for (const url of [
    'ws://127.0.0.1:443',
    'ws://world-map-0.s.m28n.net',
    'wss://world-map-0.s.m28n.net:443/',
  ]) {
    assert.equal(window.__worldLocal.socket(url), 'ws://localhost:8490/world/socket/world-map-0');
  }
  assert.equal(
    environment('https://localhost:8443/').window.__worldLocal.socket(
      'wss://world-map-0.s.m28n.net/',
    ),
    'wss://localhost:8443/world/socket/world-map-0',
  );
  for (const url of [
    'ws://198.51.100.1:443/',
    'wss://example.org/',
    'wss://world-map-0.s.m28n.net/private',
    'wss://world-map-0.s.m28n.net/?token=unknown',
  ]) {
    assert.throws(() => window.__worldLocal.socket(url), /Unsupported World socket URL/);
  }
});

test('the actual adapted socket bridge retains hostname validation and message queue semantics', () => {
  const { window } = environment();
  const original = adaptClient().source;
  const begin = original.indexOf(`${bridgeIds.websocketConstruct}:`);
  const end = original.indexOf(`,${bridgeIds.websocketClose}:`, begin);
  const bridge = original.slice(begin, end);
  const buffers = new Uint8Array(64);
  const sockets = [];
  let signals = 0;
  class Socket {
    constructor(url) {
      this.url = url;
      sockets.push(this);
    }
  }
  const document = {
    getElementById() {
      throw new Error('Original hostname guard fired');
    },
  };
  const context = {
    window,
    URL,
    WebSocket: Socket,
    document,
    pa: [],
    y: (v) => v,
    ba: () => 8,
    X: buffers,
    Xa: () => signals++,
  };
  const methods = vm.runInNewContext('({' + bridge + '})', context);
  assert.equal(methods[bridgeIds.websocketConstruct]('ws://127.0.0.1:443'), 0);
  const socket = sockets[0];
  assert.equal(socket.url, 'ws://localhost:8490/world/socket/world-map-0');
  assert.equal(socket.binaryType, 'arraybuffer');
  socket.onopen();
  const input = new Uint8Array([1, 128, 255]);
  socket.onmessage({ data: input.buffer });
  input.fill(0);
  assert.deepEqual([...buffers.subarray(8, 11)], [1, 128, 255]);
  assert.deepEqual(
    Array.from(socket.zh, (row) => Array.from(row)),
    [
      [2, 0, 0],
      [1, 8, 3],
    ],
  );
  assert.equal(signals, 2);
  // A private worker can retire the input only once the queue owns a copy.
  const payload = new Uint8Array([42, 3, 6, 7]);
  document.releaseSocketInput = (buffer) => {
    assert.equal(signals, 3);
    assert.equal(buffer, payload.buffer);
    assert.deepEqual([...buffers.subarray(8, 12)], [...payload]);
    assert.deepEqual(Array.from(socket.zh.at(-1)), [1, 8, 4]);
    structuredClone(buffer, { transfer: [buffer] });
  };
  socket.onmessage({ data: payload.buffer });
  assert.equal(payload.byteLength, 0);
  assert.deepEqual([...buffers.subarray(8, 12)], [42, 3, 6, 7]);
});

test('local routes preserve comma groups and fail closed for unimplemented worlds and invitations', () => {
  assert.deepEqual(routes[0].dungeons, ['training_grounds', 'garden', 'crystal_room']);
  assert.equal(routes[0].sourceTags.dungeon, 'training_grounds,garden,crystal_room');
  const map0 = discoveryResponse('/world/discovery/endpoint/florrio-map-0-green/findEach/');
  assert.deepEqual(Object.keys(map0.body.servers), [
    'vultr-miami',
    'vultr-frankfurt',
    'vultr-tokyo',
  ]);
  assert.equal(new Set(Object.values(map0.body.servers).map((server) => server.id)).size, 1);
  assert.deepEqual(
    discoveryResponse('/world/discovery/endpoint/florrio-map-1-green/findEach/').body,
    { servers: {} },
  );
  assert.equal(discoveryResponse('/world/discovery/server/unknown').status, 404);
  assert.equal(
    discoveryResponse('/world/discovery/endpoint/latency/findEach/').body.servers['vultr-tokyo'].id,
    'world-latency',
  );
  assert.equal(discoveryResponse('/world/discovery/endpoint/florrio-map-0-blue/findEach/'), null);
});

function labelFixture() {
  const runtime = {},
    stats = {},
    funcs = new Map(),
    calls = [];
  const grow = () => {
    const old = runtime.HEAPU8;
    const raw = new ArrayBuffer((old?.length ?? 4500000) + 4096);
    runtime.HEAPU32 = new Uint32Array(raw);
    runtime.HEAPU16 = new Uint16Array(raw);
    runtime.HEAPU8 = new Uint8Array(raw);
    if (old) runtime.HEAPU8.set(old);
  };
  grow();
  const { HEAPU32: words } = runtime;
  words[4428420 >>> 2] = 2644;
  words[4428432 >>> 2] = 2647;
  words[16] = 128;
  words[(128 + 4) >>> 2] = 256;
  words[(128 + 8) >>> 2] = 512;
  const table = { length: 2700, get: (i) => funcs.get(i), set: (i, value) => funcs.set(i, value) };
  const names = { 2644: '苍蝇', 2647: 'Extraordinary' };
  for (const [index, dest] of [
    [2644, 304],
    [2647, 656],
  ]) {
    funcs.set(index, () => {
      calls.push(index);
      if (calls.length === 1) grow();
      const text = Buffer.from(names[index]);
      const bytes = runtime.HEAPU8;
      if (text.length <= 10) {
        bytes.set(text, dest);
        bytes[dest + 11] = text.length;
      } else {
        bytes.set(text, 1024);
        bytes[dest + 11] = 128;
        runtime.HEAPU32[dest >>> 2] = 1024;
        runtime.HEAPU32[(dest + 4) >>> 2] = text.length;
      }
    });
  }
  return { runtime, stats, table, calls, names };
}

test('native label reuse validates translated bytes, keys, heap growth and the frame boundary', () => {
  const { runtime, table, calls, names, stats } = labelFixture();
  const cache = createWorldLabels(runtime, stats, true);
  cache.install(table);
  cache.install(table);
  assert.equal(stats.labelCache, true);
  const name = table.get(2644),
    rarity = table.get(2647);
  const render = () => {
    name(64, 80);
    rarity(64, 80);
  };
  cache.begin();
  render();
  render();
  assert.deepEqual(calls, [2644, 2647]);
  assert.equal(stats.labelHits, 2);
  runtime.HEAPU8[305] ^= 1;
  runtime.HEAPU8[1028] ^= 1;
  render();
  assert.equal(calls.length, 4);
  runtime.HEAPU16[40] = 19;
  render();
  assert.equal(calls.length, 6);
  cache.end();
  render();
  assert.equal(calls.length, 8);
  names[2644] = 'Fly';
  cache.begin();
  render();
  render();
  assert.equal(calls.length, 10);
  assert.equal(stats.labelHits, 4);
  assert.equal(stats.labelFormats, 8);
  assert.equal(Buffer.from(runtime.HEAPU8.slice(304, 307)).toString(), 'Fly');
  cache.end();
});

test('native formatters are retained on build mismatch, unsupported tables and legacy renderer', () => {
  for (const mode of ['legacy', 'changed', 'rejected']) {
    const { runtime, stats, table } = labelFixture();
    const name = table.get(2644),
      rarity = table.get(2647);
    if (mode === 'changed') runtime.HEAPU32[4428420 >>> 2] = 2000;
    if (mode === 'rejected') {
      const assign = table.set;
      table.set = (index, f) => {
        if (index === 2647) throw new TypeError('unavailable');
        assign(index, f);
      };
    }
    createWorldLabels(runtime, stats, mode !== 'legacy').install(table);
    assert.equal(stats.labelCache, false);
    assert.equal(table.get(2644), name);
    assert.equal(table.get(2647), rarity);
  }
});
test('native labels larger than a cache slot always use the full formatter', () => {
  const { runtime, stats, table, names, calls } = labelFixture();
  names[2644] = 'x'.repeat(49);
  const cache = createWorldLabels(runtime, stats, true);
  cache.install(table);
  cache.begin();
  table.get(2644)(64, 80);
  table.get(2644)(64, 80);
  assert.deepEqual(calls, [2644, 2644]);
  assert.equal(stats.labelHits, 0);
});

test('cached font baselines populate both native outputs and expire with font loading', () => {
  const fonts = new EventTarget();
  const cache = createCanvasCache({ fonts });
  let count = 0;
  const ctx = {
    measureText(text) {
      assert.equal(text, '0aA-_');
      return { fontBoundingBoxAscent: 12 + ++count, fontBoundingBoxDescent: count };
    },
  };
  const heap = new Float32Array(8);
  cache.bounds(ctx, 16, heap, 0, 4);
  cache.bounds(ctx, 16, heap, 8, 12);
  assert.deepEqual([...heap.slice(0, 4)], [-13, 1, -13, 1]);
  fonts.dispatchEvent(new Event('loading'));
  cache.bounds(ctx, 16, heap, 0, 4);
  cache.bounds(ctx, 16, heap, 0, 4);
  assert.equal(count, 3);
  fonts.dispatchEvent(new Event('loadingdone'));
  cache.bounds(ctx, 16, heap, 16, 20);
  assert.deepEqual([...heap.slice(4, 6)], [-16, 4]);
});
