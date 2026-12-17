// The inventory viewport is one balanced save/clip/restore in build 52618cae.
// Keep the original renderer for all state changes, including scrolling, count
// changes, hover and drag. Only rasterize a layer once it has stopped moving.
export function createRetainedGrid(document, stats) {
  const dependencies = new Set();
  let snapshot = new Uint8Array(0);
  let layer,
    lastFont,
    lastAlpha,
    ready = false,
    length = 0;
  const reset = () => {
    length = 0;
    ready = false;
    dependencies.clear();
  };
  document.fonts?.addEventListener('loadingdone', reset);
  document.fonts?.addEventListener('loadingerror', reset);
  function invalidate(id) {
    if (dependencies.has(id)) reset();
  }

  // Only accept operations whose effects are local to the saved context.
  // The original text scratch context's last font is restored on a cache hit.
  const sizes = new Uint8Array(46);
  for (const op of [3, 4, 9, 12, 14]) sizes[op] = 5;
  for (const op of [43, 44, 45]) sizes[op] = 6;
  sizes[6] = 29;
  sizes[16] = 21;
  sizes[21] = sizes[22] = 8;
  sizes[25] = sizes[33] = sizes[42] = 9;
  sizes[26] = sizes[27] = 13;
  sizes[36] = 41;
  sizes[40] = sizes[41] = 14;
  function inspect(view, start, contexts) {
    let p = start,
      depth = 0,
      images = 0;
    const max = Math.min(view.byteLength, start + 65536);
    lastFont = 0;
    do {
      if (p + 5 > max) return 0;
      const op = view.getUint8(p),
        size = sizes[op];
      if (!size || p + size > max) return 0;
      const dest = view.getUint32(p + 1, true);
      if (dest !== 0) {
        if (op !== 42 || dest !== 4 || !contexts[4]) return 0;
        lastFont = view.getFloat32(p + 5, true);
      }
      if (op === 3) depth++;
      else if (op === 4) depth--;
      else if (op === 36) {
        const source = view.getUint32(p + 5, true);
        if (!source || source > 65535 || !contexts[source]) return 0;
        dependencies.add(source);
        images++;
      }
      p += size;
      if (op === 40 || op === 41) {
        while (p <= max && view.getUint8(p - 1)) p++;
        if (p > max) return 0;
      }
    } while (depth);
    return images >= 4 && lastFont && view.getUint8(p - 10) === 14 ? p - start : 0;
  }
  function same(view, start) {
    if (!length || start + length > view.byteLength) return false;
    const copy = new DataView(snapshot.buffer);
    let i = 0;
    for (; i + 4 <= length; i += 4) {
      if (view.getUint32(start + i, true) !== copy.getUint32(i, true)) return false;
    }
    for (; i < length; i++) if (view.getUint8(start + i) !== snapshot[i]) return false;
    return true;
  }
  function draw(view, start, contexts, replay, font) {
    const ctx = contexts[0];
    if (
      start + 65 > view.byteLength ||
      ctx?.canvas.id !== 'canvas' ||
      ctx.globalAlpha < 0.99 ||
      ctx.globalCompositeOperation !== 'source-over' ||
      !ctx.imageSmoothingEnabled ||
      document.fonts?.status === 'loading'
    )
      return 0;
    const main = (p, op) =>
      view.getUint8(start + p) === op && view.getUint32(start + p + 1, true) === 0;
    const f = (p) => view.getFloat32(start + p, true);
    if (
      !main(0, 3) ||
      !main(5, 14) ||
      !main(10, 6) ||
      !main(39, 16) ||
      !main(60, 12) ||
      f(19) !== 0 ||
      f(23) !== 0 ||
      f(15) !== f(27) ||
      f(44) !== 0 ||
      f(48) !== 0 ||
      f(52) !== 380
    )
      return 0;
    const x = Math.floor(f(31)),
      y = Math.floor(f(35));
    const width = Math.ceil(f(31) + 380 * f(15)) - x,
      height = Math.ceil(f(35) + f(56) * f(15)) - y;
    if (!(width > 0 && height > 0 && width * height <= 2097152)) return 0;
    if (lastAlpha !== ctx.globalAlpha || !same(view, start)) {
      reset();
      lastAlpha = ctx.globalAlpha;
      length = inspect(view, start, contexts);
      if (!length) {
        dependencies.clear();
        return 0;
      }
      if (snapshot.length < length) snapshot = new Uint8Array(65536);
      snapshot.set(new Uint8Array(view.buffer, view.byteOffset + start, length));
      return 0;
    }
    if (!ready) {
      if (!layer) {
        const canvas = document.createElement('canvas');
        canvas.addEventListener('contextlost', reset);
        layer = canvas.getContext('2d');
        if (!layer) return 0;
      }
      const canvas = layer.canvas;
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      if (layer.isContextLost?.()) return 0;
      canvas.hudVersion = (canvas.hudVersion || 0) + 1;
      layer.clearRect(0, 0, width, height);
      layer.globalAlpha = lastAlpha;
      layer.lineCap = ctx.lineCap;
      layer.lineJoin = ctx.lineJoin;
      layer.direction = ctx.direction;
      layer.textBaseline = ctx.textBaseline;
      contexts[0] = layer;
      try {
        replay(view.byteOffset + start, length, x, y);
      } finally {
        contexts[0] = ctx;
      }
      ready = true;
      stats.gridBuilds++;
    } else {
      contexts[4].font = font(lastFont);
      stats.gridHits++;
    }
    ctx.save();
    ctx.globalAlpha = 1;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(layer.canvas, x, y);
    ctx.restore();
    ctx.beginPath();
    return length;
  }
  return { draw, invalidate };
}
