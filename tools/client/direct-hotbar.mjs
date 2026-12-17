// The native equipment HUD starts with slot backgrounds and shortcut labels.
// Cache that prefix alone. Everything from the first animation onward,
// including the closing restore, remains in the original instruction stream.
export function createHotbarCache(document, stats) {
  const sources = new Set();
  let plan,
    pen,
    building = false,
    measure,
    retry = 0,
    now = 0,
    expires = 0;
  stats.hotbarHits = stats.hotbarBuilds = stats.hotbarMisses = stats.hotbarPixels = 0;
  function reset() {
    plan = null;
    sources.clear();
  }
  document.fonts?.addEventListener('loadingdone', reset);
  document.fonts?.addEventListener('loadingerror', reset);
  function begin(time) {
    now = time;
    if (!expires || time < expires) return;
    expires = 0;
    reset();
    if (pen) {
      pen.canvas.oncontextlost = null;
      pen.canvas.width = 0;
      pen = null;
    }
    stats.hotbarPixels = 0;
  }
  function invalidate(id) {
    if (sources.has(id)) reset();
  }
  function inspect(v, start, contexts, cache, decode) {
    const end = Math.min(v.byteLength, start + 8192);
    const op = (p, k, id = 2) =>
      p + 5 <= end && v.getUint8(p) === k && v.getUint32(p + 1, true) === id;
    const f = (p) => v.getFloat32(p, true);
    if (!op(start, 3) || !op(start + 5, 45) || start + 81 > end || v.getUint8(start + 10) !== 1)
      return;
    let left = Infinity,
      top = Infinity,
      right = -Infinity,
      bottom = -Infinity;
    function include(x, y, w, h) {
      left = Math.min(left, x - w);
      top = Math.min(top, y - h);
      right = Math.max(right, x + w);
      bottom = Math.max(bottom, y + h);
    }
    const bytes = new Uint8Array(v.buffer),
      line = { hud: true };
    let p = start + 11,
      x,
      y,
      z,
      images = 0,
      labels = 0,
      size;
    while (p < end) {
      if (op(p, 6) && op(p + 29, 36) && p + 70 <= end) {
        z = f(p + 5);
        x = f(p + 21);
        y = f(p + 25);
        if (
          !(z > 0 && z <= 6) ||
          f(p + 9) !== 0 ||
          f(p + 13) !== 0 ||
          f(p + 17) !== z ||
          f(p + 54) !== -41 ||
          f(p + 58) !== -41 ||
          f(p + 62) !== 82 ||
          f(p + 66) !== 82
        )
          return;
        const id = v.getUint32(p + 34, true);
        if (id <= 4 || id > 65535 || !contexts[id] || contexts[id].blit || !contexts[id].canvas)
          return;
        sources.add(id);
        include(x, y, 41 * z, 41 * z);
        images++;
        p += 70;
      } else if (images && op(p, 42, 4) && p + 9 <= end) {
        size = f(p + 5);
        if (!(size >= 8 && size <= 32)) return;
        const len = cache.label(v, p + 9, bytes, contexts, 4, size, decode, line);
        if (!len || p + 9 + len > end || !line.cap || line.scale > 6) return;
        measure ??= document.createElement('canvas').getContext('2d');
        if (!measure) return;
        measure.font = cache.font(size);
        const w = measure.measureText(line.text).width + size;
        include(
          line.tx + line.x * line.scale,
          line.ty + line.y * line.scale,
          w * line.scale,
          size * 2 * line.scale,
        );
        labels++;
        p += 9 + len;
      } else break;
    }
    if (images < 8 || labels < 4 || !op(p, 25) || !op(p + 9, 14) || !op(p + 14, 6)) return;
    const l = Math.floor(left) - 2,
      t = Math.floor(top) - 2;
    const w = Math.ceil(right) + 2 - l,
      h = Math.ceil(bottom) + 2 - t;
    if (!(w > 0 && w <= 4096 && h > 0 && h <= 768 && w * h <= 1024 * 1024)) return;
    const length = p - start;
    const copy = bytes.slice(v.byteOffset + start, v.byteOffset + p);
    return {
      snapshot: new DataView(copy.buffer),
      length,
      l,
      t,
      w,
      h,
      x,
      y,
      z,
      size,
      ctx: contexts[2],
    };
  }
  function same(v, start, a) {
    if (start + a.length > v.byteLength) return false;
    let i = 0;
    for (; i + 4 <= a.length; i += 4)
      if (v.getUint32(start + i, true) !== a.snapshot.getUint32(i, true)) return false;
    for (; i < a.length; i++) if (v.getUint8(start + i) !== a.snapshot.getUint8(i)) return false;
    return true;
  }
  function raster(a, v, start, contexts, play) {
    if (!pen) {
      const c = document.createElement('canvas');
      c.oncontextlost = reset;
      pen = c.getContext('2d');
      if (!pen) return false;
    }
    if (pen.canvas.width !== a.w) pen.canvas.width = a.w;
    if (pen.canvas.height !== a.h) pen.canvas.height = a.h;
    if (pen.isContextLost?.()) return false;
    pen.canvas.hudVersion = (pen.canvas.hudVersion || 0) + 1;
    pen.clearRect(0, 0, a.w, a.h);
    pen.save();
    building = true;
    contexts[2] = pen;
    try {
      pen.lineJoin = 'round';
      pen.textBaseline = a.ctx.textBaseline;
      pen.direction = a.ctx.direction;
      play(v.byteOffset + start + 11, a.length - 11, a.l, a.t);
    } finally {
      contexts[2] = a.ctx;
      building = false;
      pen.restore();
    }
    return true;
  }
  function draw(v, start, contexts, play, cache, decode) {
    const ctx = contexts[2];
    if (
      building ||
      !ctx ||
      !contexts[4] ||
      ctx.globalAlpha !== 1 ||
      ctx.globalCompositeOperation !== 'source-over' ||
      ctx.textBaseline !== 'alphabetic' ||
      (ctx.filter && ctx.filter !== 'none') ||
      ctx.shadowBlur ||
      ctx.shadowOffsetX ||
      ctx.shadowOffsetY ||
      !ctx.imageSmoothingEnabled ||
      document.fonts?.status === 'loading'
    )
      return 0;
    let a = plan;
    if (!a || a.ctx !== ctx || a.direction !== ctx.direction || !same(v, start, a)) {
      if (now < retry) return 0;
      retry = now + 120;
      expires = now + 20000;
      reset();
      stats.hotbarMisses++;
      a = inspect(v, start, contexts, cache, decode);
      if (a) {
        a.direction = ctx.direction;
        plan = a;
      }
      return 0;
    }
    expires = now + 20000;
    cache.flush();
    if (!a.ready) {
      if (!raster(a, v, start, contexts, play) || a !== plan) {
        reset();
        return 0;
      }
      a.ready = true;
      stats.hotbarBuilds++;
      stats.hotbarPixels = a.w * a.h;
    } else stats.hotbarHits++;
    // Leave the same open save, path and last slot transform as native.
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.resetTransform();
    ctx.drawImage(pen.canvas, a.l, a.t);
    ctx.setTransform(a.z, 0, 0, a.z, a.x, a.y);
    ctx.beginPath();
    cache.setFont(contexts, 4, a.size);
    return a.length;
  }
  return { begin, draw, invalidate, cropping: () => building };
}
