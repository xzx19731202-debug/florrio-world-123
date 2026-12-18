// Isolated deterministic pixel checks. No server, game login or real saves.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { launchBrowser } from './browser.mjs';
import { createDirectDevice } from './direct-device.mjs';
import { createLayerDevice } from './layer-device.mjs';
import { createLayerCompiler } from './retained-layers.mjs';
import { replayHud, createHudPlayer } from './hud-packet.mjs';

function check() {
  const width = 128,
    height = 96;
  const canvas = new OffscreenCanvas(width, height);
  const host = createDirectDevice(canvas, 3072);
  const { gl } = host;
  const layers = createLayerCompiler(createLayerDevice(host), replayHud);
  const player = createHudPlayer(replayHud, layers);
  const reference = new OffscreenCanvas(width, height).getContext('2d', {
    willReadFrequently: true,
  });
  const group = new OffscreenCanvas(width, height).getContext('2d');
  function packet(words, strings = []) {
    return { n: words.length, v: new Float64Array(words), strings, changes: [] };
  }
  const pixel = new Uint8Array(4);
  const result = {};
  function run(p, name, samples, assets = []) {
    reference.reset();
    group.reset();
    replayHud(p, reference, group, assets);
    host.begin(width, height, 0, 0, 1);
    layers.begin();
    if (!layers.render(width, height, p, assets, false))
      throw Error(name + ' ' + layers.stats.layerReason);
    let max = 0;
    for (const [x, y] of samples) {
      gl.readPixels(x, height - 1 - y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      const ref = reference.getImageData(x, y, 1, 1).data;
      for (let i = 0; i < 4; i++) {
        const expected = i === 3 ? ref[i] : Math.round((ref[i] * ref[3]) / 255);
        max = Math.max(max, Math.abs(pixel[i] - expected));
        if (max > 4)
          throw Error(
            name + ' at ' + x + ',' + y + ' expected ' + ref + ' got premultiplied ' + pixel,
          );
      }
    }
    const error = gl.getError();
    if (error) throw Error(name + ' GL ' + error);
    result[name] = max;
  }
  for (const mode of [
    'source-over',
    'source-in',
    'source-atop',
    'destination-over',
    'destination-in',
    'destination-out',
    'screen',
    'copy',
    'difference',
    'lighter',
    'multiply',
    'saturation',
    'hue',
    'overlay',
    'darken',
    'hard-light',
    'soft-light',
  ]) {
    run(
      packet(
        [28, 0, 27, 0.75, 8, 2, 3, 72, 62, 36, 2, 28, 1, 27, 0.55, 8, 25, 18, 66, 57],
        ['#d74c2a', '#4683be', mode],
      ),
      mode,
      [
        [12, 15],
        [38, 25],
        [55, 54],
        [85, 26],
        [95, 83],
      ],
    );
  }
  // The same arbitrary object uses a clip, a winding mask, a circle, a
  // text label and a translucent group. No game entity id is available.
  const obj = packet(
    [
      138,
      0,
      0,
      width,
      height,
      129,
      132,
      135,
      2,
      2,
      112,
      84,
      5,
      146,
      156,
      0,
      136,
      0,
      0,
      125,
      95,
      156,
      1,
      132,
      139,
      5,
      5,
      140,
      70,
      5,
      140,
      70,
      50,
      140,
      5,
      50,
      133,
      144,
      156,
      2,
      132,
      143,
      58,
      38,
      17,
      0,
      2 * Math.PI,
      0,
      144,
      162,
      3,
      147,
      4,
      18,
      75,
      130,
      27,
      0.65,
      24,
      -1,
      0,
      0,
    ],
    ['#433297', '#d9a128', '#74a83b', 'bold 12px sans-serif', 'O7'],
  );
  run(
    packet(
      [
        4,
        6,
        0,
        0,
        width,
        height,
        15,
        58,
        45,
        22,
        0,
        Math.PI * 2,
        1,
        18,
        28,
        0,
        8,
        0,
        0,
        width,
        height,
      ],
      ['#ee7d21'],
    ),
    'iris',
    [
      [5, 5],
      [120, 90],
      [58, 45],
      [88, 25],
    ],
  );
  const spots = [
    [0, 0],
    [12, 12],
    [59, 42],
    [80, 36],
    [94, 75],
    [116, 65],
  ];
  run(obj, 'object', spots);
  run(obj, 'retained', spots);
  if (!layers.stats.layerListReuse || !layers.stats.layerGroupReuse)
    throw Error('No retained group hit');
  obj.strings[1] = '#1bcdda';
  run(obj, 'updated', spots);
  // Path2D with overlapping subpaths switches the winding rule.
  const path = new Path2D(),
    bytes = new Uint8Array(42),
    view = new DataView(bytes.buffer);
  for (const [i, x, y, w, h] of [
    [0, 10, 10, 75, 60],
    [21, 35, 20, 35, 40],
  ]) {
    path.rect(x, y, w, h);
    bytes[i] = 65;
    [x, y, w, h].forEach((n, j) => view.setFloat32(i + 5 + 4 * j, n, true));
  }
  layers.pathInfo(path, bytes);
  for (const even of [0, 1])
    run(
      packet([28, 0, 21, 0, even], ['#51a132']),
      'winding' + even,
      [
        [6, 9],
        [16, 27],
        [50, 40],
        [78, 50],
      ],
      [path],
    );
  const copy = new Path2D(path),
    named = bytes.slice(),
    before = layers.stats.layerPathMeshes;
  named[1] = named[22] = 97;
  layers.pathInfo(copy, named);
  const replacement = packet([28, 0, 21, 0, 1], ['#51a132']);
  replacement.changes.push({ id: 0, path: named });
  run(
    replacement,
    'sameGeometry',
    [
      [16, 27],
      [50, 40],
    ],
    [copy],
  );
  if (!layers.stats.layerPathShares || before !== layers.stats.layerPathMeshes)
    throw Error('Unexpected duplicate mesh');
  const changed = new Path2D(),
    single = named.slice(0, 21);
  changed.rect(10, 10, 75, 60);
  layers.pathInfo(changed, single);
  replacement.changes[0].path = single;
  run(
    replacement,
    'changedGeometry',
    [
      [16, 27],
      [50, 40],
    ],
    [changed],
  );
  if (before === layers.stats.layerPathMeshes) throw Error('Stale geometry');
  // A rejected command must not affect the current framebuffer or leave
  // stale state in the next group. Only this layer can use compatibility.
  const fallback = packet(
    [28, 0, 8, 0, 0, 120, 80, 4, 6, 0, 0, 20, 20, 18, 4, 6, 3, 3, 10, 10, 18],
    ['#ff0000'],
  );
  host.begin(width, height, 0, 0, 1);
  const local = player.render(width, height, fallback);
  if (!local) throw Error('Expected local clip compatibility');
  local.close();
  gl.readPixels(5, 10, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
  if (pixel[3]) throw Error('Partial transaction leaked');
  run(obj, 'afterCompat', spots);
  const strip = packet([28, 0, 8, 2, 2, 14, 10], ['#119944']);
  if (player.renderStrip(18, 16, strip)) throw Error('Expected WebGL strip');
  const fb = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, host.atlas, 0);
  gl.readPixels(7, 1792 + 4, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
  if (pixel[0] !== 17 || pixel[1] !== 153 || pixel[2] !== 68 || pixel[3] !== 255)
    throw Error('Incorrect world strip ' + pixel);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  player.stop();
  layers.stop();
  if (layers.stats.layerLivePixels || layers.stats.layerEntries)
    throw Error('Atlas retained retired entries');
  run(obj, 'afterStop', spots);
  return {
    max: Math.max(...Object.values(result)),
    cases: Object.keys(result).length,
    stats: layers.stats,
  };
}
const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const browser = await launchBrowser(
  process.env.WORLD_BROWSER || (existsSync(chrome) ? chrome : undefined),
);
try {
  const page = await browser.newPage();
  const r = await page.evaluate(
    '(()=>{' +
      [
        createDirectDevice,
        createLayerDevice,
        createLayerCompiler,
        replayHud,
        createHudPlayer,
        check,
      ].join('\n') +
      ';return check()})()',
  );
  assert.equal(r.stats.layerHudCompat, 1);
  assert.equal(r.stats.layerStripCompat, 0);
  assert.ok(r.stats.layerPathMeshes >= 3);
  console.log(r);
} finally {
  await browser.close();
}
