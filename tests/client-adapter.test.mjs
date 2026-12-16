import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import { adaptClient, bridgeIds, buildHash } from '../tools/client/adapt.mjs';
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

test('only the frozen JS can produce the audited network and Canvas bridges', () => {
  const { source, audit } = adaptClient();
  assert.deepEqual(
    audit.changes.map((edit) => edit.id),
    [
      'http-discovery-url',
      'websocket-url-before-validation',
      'startup-hostname',
      'canvas-measure-dispatch',
      'canvas-measure-import',
      'canvas-text-metrics',
      'canvas-text-width',
      'canvas-batch-start',
      'canvas-mob-cache',
      'canvas-layer-offset',
      'canvas-source-lifetime',
      'canvas-mob-paths',
      'canvas-item-pages',
      'canvas-create-scope',
      'canvas-create-end',
      'canvas-image-scope',
      'canvas-image-end',
      'canvas-item-release',
      'canvas-item-crop',
      'canvas-small-surface',
      'canvas-small-surface-fallback',
      'canvas-small-recycle',
      'canvas-empty-groups',
      'canvas-mob-groups',
      'canvas-loot-instances',
      'canvas-particle-instances',
      'canvas-full-health',
      'canvas-label-replay',
      'canvas-map-cells',
      'canvas-fill-color',
      'canvas-stroke-color',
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

test('the display canvas keeps the native synchronized presentation for world and HUD', () => {
  const { source } = adaptClient();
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
