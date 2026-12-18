import { createDirectDevice } from './direct-device.mjs';
import { createDirectParts } from './direct-parts.mjs';
// One synchronized, directly presented WebGL2 surface. No GL readback or
// drawImage of the framebuffer. The page table holds no strong references
// to canvas sources. Reassigning a page invalidates all of its old entries.
export function createDirectGpu(
  canvas,
  stats,
  makeDevice = createDirectDevice,
  makeParts = createDirectParts,
) {
  const device = makeDevice(canvas);
  if (!device) return null;
  const size = 2048,
    limit = 8192,
    atlas = {};
  const vertices = new Float32Array(limit * 12);
  if (device.remote) canvas = device.dimensions;
  // Reserve one row of atlas pages for changing, non-cacheable vector
  // groups. Only its used rectangle is uploaded, once per submission.
  // A remote strip is consumed by the worker. Keep its backing size fixed
  // even when a different number of glyphs and effects arrive each frame.
  const detachable = !!device.consumeStrip;
  const strip = detachable
    ? new OffscreenCanvas(size, 256)
    : canvas.ownerDocument.createElement('canvas');
  if (!detachable) {
    strip.width = size;
    strip.height = 256;
  }
  const rawPen = strip.getContext('2d');
  let pen = rawPen,
    vectors;
  stats.directVectorWords = stats.directVectorAtlas = stats.directVectorLocal = 0;
  // The strip spans only complete self-contained groups. Unrecognized
  // commands drain the recorded prefix into rawPen synchronously.
  const dispatch = {
    hudSource: rawPen,
    canRecordHud: () => true,
    balancedHud: () => true,
    redirectHud(target) {
      pen = target;
    },
    detachHud() {
      pen = rawPen;
    },
  };
  function startStrip() {
    if (!right && vectors && device.hudReady?.()) {
      vectors.start(dispatch, null, stats.directSampleTime ?? performance.now());
    }
  }
  let right = 0,
    bottom = 0;
  // Native loot labels may occur between any two bodies. Keep the native
  // font, kerning, colours and transform. Only the padded glyph rectangle
  // goes in the transient strip, in the same order as the original strokes.
  let decoder;
  stats.directShadowFills = stats.directGlyphs = stats.directScopedCrops = 0;
  function glyph(v, p, ctx, stroke) {
    if (
      !device.remote ||
      p + 14 > v.byteLength ||
      ctx.globalCompositeOperation !== 'source-over' ||
      ctx.shadowBlur ||
      ctx.shadowOffsetX ||
      ctx.shadowOffsetY ||
      ctx.filter !== 'none'
    )
      return 0;
    let end = p + 13;
    while (end < v.byteLength && end - p < 270 && v.getUint8(end)) end++;
    if (end >= v.byteLength || end - p >= 270) return 0;
    const len = end - p + 1;
    const text = (decoder ??= new TextDecoder()).decode(
      new Uint8Array(v.buffer, v.byteOffset + p + 13, end - p - 13),
    );
    if (!text) return len;
    let both = stroke && p + len * 2 <= v.byteLength && v.getUint8(p + len) === 40;
    if (both)
      for (let i = 1; i < len; i++)
        if (v.getUint8(p + i) !== v.getUint8(p + len + i)) {
          both = false;
          break;
        }
    const consumed = both ? len * 2 : len;
    const m = ctx.getTransform();
    const x = v.getFloat32(p + 5, true),
      y = v.getFloat32(p + 9, true);
    const t = ctx.measureText(text);
    const cx = m.a * x + m.c * y + m.e,
      cy = m.b * x + m.d * y + m.f;
    const pad = stroke ? ctx.lineWidth * (ctx.lineJoin === 'miter' ? ctx.miterLimit : 1) : 0;
    const rx =
      Math.max(Math.abs(t.actualBoundingBoxLeft), Math.abs(t.actualBoundingBoxRight)) + pad;
    const ry =
      Math.max(Math.abs(t.actualBoundingBoxAscent), Math.abs(t.actualBoundingBoxDescent)) + pad;
    const dx = Math.abs(m.a) * rx + Math.abs(m.c) * ry + 3,
      dy = Math.abs(m.b) * rx + Math.abs(m.d) * ry + 3;
    if (!Number.isFinite(cx + cy + dx + dy)) return 0;
    const left = Math.floor(cx - dx),
      upper = Math.floor(cy - dy);
    const w = Math.ceil(cx + dx) - left,
      h = Math.ceil(cy + dy) - upper;
    if (left >= canvas.width || upper >= canvas.height || left + w <= 0 || upper + h <= 0)
      return consumed;
    if (w > 512 || h > 256) return 0;
    order();
    if (right + w > size || count === limit) flush();
    startStrip();
    pen.save();
    pen.setTransform(m.a, m.b, m.c, m.d, m.e + right - left, m.f - upper);
    pen.globalAlpha = ctx.globalAlpha;
    pen.font = ctx.font;
    pen.textAlign = ctx.textAlign;
    pen.textBaseline = ctx.textBaseline;
    pen.direction = ctx.direction;
    if (stroke) {
      pen.strokeStyle = ctx.strokeStyle;
      pen.lineWidth = ctx.lineWidth;
      pen.lineJoin = ctx.lineJoin;
      pen.lineCap = ctx.lineCap;
      pen.miterLimit = ctx.miterLimit;
      pen.strokeText(text, x, y);
    }
    if (!stroke || both) {
      pen.fillStyle = ctx.fillStyle;
      pen.fillText(text, x, y);
    }
    pen.restore();
    emit(w, 0, 0, h, left + w / 2, upper + h / 2, right, size - 256, w, h, 1, 0);
    right += w;
    bottom = Math.max(bottom, h);
    stats.directGlyphs++;
    return consumed;
  }
  // A cold pose may be larger than an atlas page during a zoom. Keep
  // fixed transfer sizes so every bitmap can be consumed in its entirety.
  const masks = [],
    maskTimes = [];
  let extraMasks = 0,
    nextSweep = 0;
  stats.directMaskTransfers = 0;
  stats.directWideStamps = stats.directEdgeStamps = stats.directOversize = 0;
  stats.directFlatStamps = 0;
  const parts = device.remote && makeParts(stats, emit, body, order);
  let stripPaint;
  function stamp(v, p, ctxs, play, mobs, tail = false, makePaint) {
    const ops = mobs.discover(v, p, tail, device.ordered);
    if (!ops || ctxs[0].globalCompositeOperation !== 'source-over') return 0;
    const consumed = ops.size - (tail ? 5 : 0);
    ops.data.set(new Uint8Array(v.buffer, v.byteOffset + p, ops.size));
    const box = mobs.bounds(ops, 0, ops.size);
    if (!box) return 0;
    let x = Math.floor(box.x) - 1,
      y = Math.floor(box.y) - 1,
      side = box.side + 3;
    if (x >= canvas.width || y >= canvas.height || x + side <= 0 || y + side <= 0) {
      ctxs[0].beginPath();
      return consumed;
    }
    if (
      parts &&
      side > 128 &&
      ctxs[0].globalAlpha === 1 &&
      ctxs[0].imageSmoothingEnabled &&
      ctxs[0].lineCap === 'round' &&
      (!ctxs[0].filter || ctxs[0].filter === 'none') &&
      !ctxs[0].shadowBlur &&
      !ctxs[0].shadowOffsetX &&
      !ctxs[0].shadowOffsetY &&
      parts(ops, ctxs, play, mobs, tail)
    ) {
      ctxs[0].beginPath();
      return consumed;
    }
    // A large native group used to force the remaining mob layer back to
    // a screen-sized pass. Borrow an unused 512px atlas cell for this frame.
    let page,
      mask,
      w = side,
      h = side;
    if (side > 256) {
      if (!device.remote) return 0;
      // Crop before choosing a page. A large rotating limb may touch
      // just a corner during zoom. Keep a margin for the moving camera.
      const left = Math.max(-32, x),
        top = Math.max(-32, y);
      w = Math.min(canvas.width + 32, x + side) - left;
      h = Math.min(canvas.height + 32, y + side) - top;
      x = left;
      y = top;
      const span = Math.max(w, h);
      if (span > 512) stats.directOversize++;
      else page = reserveLarge(true);
      if (!page && (!detachable || span > 1024 || extraMasks >= 4)) return 0;
      const index = Math.ceil(span / 256);
      const extent = index * 256;
      mask = masks[index] ??= new OffscreenCanvas(extent, extent).getContext('2d');
      if (!mask || mask.isContextLost?.()) return 0;
      maskTimes[index] = stats.directSampleTime;
      if (w < side || h < side) stats.directEdgeStamps++;
    }
    order();
    if ((mask && !page) || (!mask && right + side > size) || count === limit) flush();
    if (!mask) startStrip();
    const saved = ctxs[0],
      target = mask || pen;
    ctxs[0] = target;
    target.globalAlpha = saved.globalAlpha;
    target.lineCap = saved.lineCap;
    target.lineJoin = saved.lineJoin;
    target.beginPath();
    // discover() proved that each draw defines its own paint and
    // transform. Alpha and cap/join are seeded above. Only a clip can
    // leave persistent state on this private strip. Keep nested scopes,
    // including their path resets, and restore identity for clearRect.
    const flat =
      device.ordered &&
      ops.codes &&
      (tail || ops.codes[0] === 3) &&
      !ops.codes.includes(12) &&
      !ops.codes.includes(13);
    const skip = flat && !tail ? 5 : 0;
    // discover() proved the inner scopes are balanced. For a clipped
    // portrait keep the surrounding body saves on the reusable JS stack.
    // Only the two pupil clips need a native save on the vector strip.
    const painter =
      !flat &&
      !tail &&
      device.ordered &&
      target === rawPen &&
      makePaint &&
      (stripPaint ??= makePaint(pen, stats));
    if (painter) ctxs[0] = painter.begin();
    if (tail && !flat) target.save();
    try {
      play(skip, consumed - 2 * skip, x - (target === pen ? right : 0), y, ops.data);
    } finally {
      if (painter) painter.releasePaint();
      if (flat) {
        target.resetTransform();
        stats.directFlatStamps++;
      } else if (tail) target.restore();
      ctxs[0] = saved;
    }
    if (mask) {
      const extent = mask.canvas.width;
      if (page) {
        if (detachable) device.upload(page.x, page.y, extent, extent, mask.canvas, 0, 0, true);
        else {
          device.upload(page.x, page.y, w, h, mask.canvas);
          mask.clearRect(0, 0, extent, extent);
        }
      }
      stats.directWideStamps++;
      stats.directStampPixels += detachable ? extent * extent : w * h;
    }
    emit(
      w,
      0,
      0,
      h,
      x + w / 2,
      y + h / 2,
      page ? page.x : mask ? 0 : right,
      page ? page.y : mask ? 0 : size - 256,
      w,
      h,
      1,
      0,
    );
    if (mask && !page) {
      // Whole isolated image, but sample just the clipped shape.
      flush(mask.canvas, true);
      extraMasks++;
      stats.directTransfers++;
      stats.directMaskTransfers++;
    } else if (!mask) {
      right += side;
      bottom = Math.max(bottom, side);
    }
    saved.beginPath();
    stats.directStamps++;
    return consumed;
  }
  let count = 0,
    serial = 0,
    dirty = false,
    top;
  const large = [],
    pages = [],
    slots = new WeakMap();
  let resident, residentWidth, residentHeight, region;
  stats.terrainRepaints = stats.terrainRepaintSaved = 0;
  stats.terrainEdgeHits = stats.terrainEdgePixels = 0;
  stats.terrainScrollHits = stats.terrainScrollSaved = 0;
  stats.terrainHits = stats.terrainUploads = stats.terrainPixels = stats.terrainFull = 0;
  const pageSize = 256;
  stats.directAtlasBytes = (device.remote ? 3072 ** 2 : size ** 2) * 4;
  stats.directLargeHits = stats.directLargeUploads = stats.directBorrowedPages = 0;
  // The native map update, if any, has already run. The native arrow
  // is one translucent round-join stroke. The retraced tip must not blend
  // twice. Following particles are independent white disks. Prepare the
  // first instances in place, but publish none until the entire stream
  // matches. Unknown effects stay together on the original Canvas layer.
  const groundPlan = { n: 0, disks: 0, z: 0, x: 0, y: 0 };
  stats.directGroundStreams = stats.directGroundDisks = stats.directGroundSkippedPixels = 0;
  function planGround(bytes, start, length) {
    if (length < 162 || count || start < 0 || start + length > bytes.byteLength) return null;
    const v = new DataView(bytes.buffer, bytes.byteOffset + start, length);
    const op = (i, tag) => v.getUint8(i) === tag && !v.getUint32(i + 1, true);
    const f = (i) => v.getFloat32(i, true);
    const matrix = (i) =>
      op(i, 6) && f(i + 5) > 0 && f(i + 5) === f(i + 17) && f(i + 9) === 0 && f(i + 13) === 0;
    // A short arrow can fade again immediately before the transform.
    const fade = op(45, 25) ? 9 : 0;
    const baseAlpha = f(15);
    if (
      length < 162 + fade ||
      !(baseAlpha >= 0 && baseAlpha <= 1) ||
      !op(0, 3) ||
      !op(5, 3) ||
      !op(10, 25) ||
      !op(19, 44) ||
      v.getUint8(24) !== 1 ||
      !op(25, 45) ||
      v.getUint8(30) !== 1 ||
      !op(31, 33) ||
      !op(40, 14) ||
      !matrix(fade + 45) ||
      !op(fade + 74, 26) ||
      !op(fade + 87, 27) ||
      !op(fade + 100, 27) ||
      !op(fade + 113, 27) ||
      !op(fade + 126, 27) ||
      f(fade + 92) !== f(fade + 118) ||
      f(fade + 96) !== f(fade + 122) ||
      !op(fade + 139, 22) ||
      v.getUint32(fade + 143, true) !== 0x33333300 ||
      !op(fade + 147, 9) ||
      !op(fade + 152, 14) ||
      !op(fade + 157, 4)
    )
      return null;
    const z = f(fade + 50),
      x = f(fade + 66),
      y = f(fade + 70),
      r = z * f(36) * 0.5,
      alpha = fade ? f(50) : baseAlpha;
    if (!(alpha >= 0 && alpha <= 1 && r > 0 && r <= 128)) return null;
    const ax = x + z * f(fade + 79),
      ay = y + z * f(fade + 83),
      tx = x + z * f(fade + 92),
      ty = y + z * f(fade + 96),
      bx = x + z * f(fade + 105),
      by = y + z * f(fade + 109),
      cx = x + z * f(fade + 131),
      cy = y + z * f(fade + 135);
    if (
      !(
        Math.abs(ax) +
          Math.abs(ay) +
          Math.abs(tx) +
          Math.abs(ty) +
          Math.abs(bx) +
          Math.abs(by) +
          Math.abs(cx) +
          Math.abs(cy) <
        1e6
      ) ||
      (alpha > 0 && (ax - tx) ** 2 + (ay - ty) ** 2 < 1)
    )
      return null;
    vertices[0] = ax;
    vertices[1] = ay;
    vertices[2] = bx;
    vertices[3] = by;
    vertices[4] = tx;
    vertices[5] = ty;
    vertices[6] = cx;
    vertices[7] = cy;
    vertices[8] = r;
    vertices[9] = 0;
    vertices[10] = alpha;
    vertices[11] = 8;
    const arrow = alpha > 0 ? 1 : 0;
    let p = 162 + fade,
      n = arrow;
    while (p < length) {
      if (n >= limit || p + 54 > length) return null;
      if (op(p, 21)) {
        if (p + 62 > length || v.getUint32(p + 4, true) !== 0xffffff00) return null;
        p += 8;
      } else if (n === arrow) return null;
      if (!op(p, 25) || !op(p + 9, 14)) return null;
      const opacity = f(p + 5);
      p += 14;
      if (n === arrow) {
        if (p + 69 > length || !matrix(p) || f(p + 5) !== z || f(p + 21) !== x || f(p + 25) !== y)
          return null;
        p += 29;
      }
      if (
        !op(p, 31) ||
        f(p + 17) !== 0 ||
        f(p + 21) !== Math.fround(2 * Math.PI) ||
        v.getUint8(p + 25) !== 0 ||
        !op(p + 26, 8) ||
        !op(p + 31, 25) ||
        f(p + 36) !== 1
      )
        return null;
      const radius = z * f(p + 13),
        dx = x + z * f(p + 5),
        dy = y + z * f(p + 9);
      if (
        !(
          radius > 0 &&
          radius <= 128 &&
          opacity >= 0 &&
          opacity <= 1 &&
          Math.abs(dx) + Math.abs(dy) < 1e6
        )
      )
        return null;
      const j = n++ * 12;
      vertices[j] = radius;
      vertices[j + 1] = 0;
      vertices[j + 2] = 0;
      vertices[j + 3] = radius;
      vertices[j + 4] = dx;
      vertices[j + 5] = dy;
      vertices[j + 6] = vertices[j + 7] = vertices[j + 8] = vertices[j + 9] = 1;
      vertices[j + 10] = opacity;
      vertices[j + 11] = 7;
      p += 40;
    }
    groundPlan.n = n;
    groundPlan.disks = n - arrow;
    groundPlan.z = z;
    groundPlan.x = x;
    groundPlan.y = y;
    return groundPlan;
  }
  function begin(ctx, tx, ty, z) {
    top = ctx;
    count = 0;
    dirty = false;
    serial++;
    extraMasks = 0;
    const now = stats.directSampleTime;
    if (masks.length && now >= nextSweep) {
      nextSweep = now + 500;
      for (let i = masks.length - 1; i > 0; i--) {
        if (!masks[i] || now - maskTimes[i] < 20000) continue;
        masks[i].canvas.width = 0;
        masks[i] = null;
        break;
      }
    }
    const w = canvas.width,
      h = canvas.height;
    device.begin(w, h, tx, ty, z);
  }
  function flush(src, consume = false) {
    if (!count) return;
    if (right) {
      // A partial texSubImage2D of a transferred ImageBitmap can trigger a
      // synchronous readback. Detach a nearly full strip, otherwise crop
      // into a reusable size class before transfer. Padding stays within
      // the reserved row and each sprite samples only its own bounds.
      const full = detachable && right * bottom >= size * 192;
      const w = full ? size : detachable ? (right + 127) & ~127 : right;
      const h = full ? 256 : detachable ? (bottom + 31) & ~31 : bottom;
      const batch = vectors?.end();
      if (batch) {
        device.uploadStrip(w, h, batch, vectors);
        stats.directVectorAtlas++;
        stats.directVectorWords += batch.n;
      } else {
        stats.directVectorLocal++;
        device.upload(0, size - 256, w, h, strip, 0, 0, full);
      }
      stats.directStampPixels += w * h;
      if (!full && !batch) pen.clearRect(0, 0, right, bottom);
      right = bottom = 0;
    }
    device.draw(vertices, count, src, false, consume);
    stats.directDraws++;
    stats.directInstances += count;
    count = 0;
  }
  function emit(a, b, c, d, x, y, u, v, w, h, alpha, kind) {
    if (count === limit) flush();
    const p = count++ * 12;
    vertices[p] = a;
    vertices[p + 1] = b;
    vertices[p + 2] = c;
    vertices[p + 3] = d;
    vertices[p + 4] = x;
    vertices[p + 5] = y;
    vertices[p + 6] = u;
    vertices[p + 7] = v;
    vertices[p + 8] = w;
    vertices[p + 9] = h;
    vertices[p + 10] = alpha;
    vertices[p + 11] = kind;
  }
  // An unsupported *interleaved* native effect needs to appear below the
  // next GL instance. Only then lift the pending transparent foreground.
  // An ordinary trailing player, effect or HUD stays on the display canvas.
  function transferImage(src, a, b, c, d, x, y, w, h, alpha, kind, consume = false) {
    flush();
    emit(a, b, c, d, x, y, 0, 0, w, h, alpha, kind);
    flush(src, consume);
    stats.directTransfers++;
  }
  function order() {
    if (!dirty) return;
    dirty = false;
    const src = top.canvas,
      w = src.width,
      h = src.height;
    transferImage(src, w, 0, 0, h, w / 2, h / 2, w, h, 1, 0, true);
    top.save();
    top.resetTransform();
    top.clearRect(0, 0, w, h);
    top.restore();
    stats.directLifts++;
  }
  // An ET scene can have many more 192px poses than close-ups. Lend a
  // cold 512px cell as four regular pages. No additional texture storage.
  // A hit on any of the four pins the whole cell for this submission.
  function touch(page) {
    page.frame = serial;
    if (page.bank) page.bank.frame = serial;
  }
  function reclaim(bank) {
    for (let i = pages.length - 1; i >= 56; --i) {
      if (pages[i].bank !== bank) continue;
      pages[i].generation++;
      pages.splice(i, 1);
    }
    bank.split = false;
    stats.directBorrowedPages -= 4;
    stats.directPages = pages.length;
  }
  // A close-up can span four adjacent large cells. Pin and invalidate
  // them together, keeping one contiguous texture rectangle (no seams).
  function placeWide(src, version) {
    let cells,
      oldest = Infinity;
    for (const first of [0, 4, 8, 10, 12]) {
      const stride = first < 8 ? 2 : 6;
      const ids = [first, first + 1, first + stride, first + stride + 1];
      const age = Math.max(...ids.map((i) => large[i]?.frame ?? -1));
      if (age === serial || age >= oldest) continue;
      cells = ids;
      oldest = age;
      if (age === -1) break;
    }
    if (!cells) return;
    while (large.length <= cells[3]) large.push(newLarge(large.length));
    const blocks = cells.map((i) => large[i]);
    for (const page of blocks) {
      if (page.split) reclaim(page);
      page.generation++;
      page.frame = serial;
      page.scratch = false;
    }
    const { x, y } = blocks[0];
    const slot = { blocks, versions: blocks.map((p) => p.generation), version, x, y };
    device.upload(x, y, src.width, src.height, src);
    slots.set(src, slot);
    stats.directUploads++;
    stats.directLargeUploads++;
    return slot;
  }
  function newLarge(i) {
    return {
      x: i < 8 ? 2048 + (i % 2) * 512 : ((i - 8) % 6) * 512,
      y: i < 8 ? (i >> 1) * 512 : 2048 + Math.floor((i - 8) / 6) * 512,
      generation: 0,
      large: true,
      frame: -1,
      scratch: true,
    };
  }
  function reserveLarge(scratch, borrow = false) {
    let page;
    for (const candidate of large)
      if (candidate.scratch && candidate.frame !== serial) {
        page = candidate;
        break;
      }
    if (page) page.generation++;
    else if (large.length < (borrow ? 16 : 20)) {
      page = newLarge(large.length);
      large.push(page);
    } else {
      for (const p of large) {
        if (p.frame === serial || (borrow && (p.split || serial - p.frame <= 90))) continue;
        if (!page || p.frame < page.frame) page = p;
      }
      if (!page) return null;
      if (page.split) reclaim(page);
      page.generation++;
      stats.directEvictions++;
    }
    page.frame = serial;
    page.scratch = scratch;
    return page;
  }
  function borrowPages() {
    if (!device.remote || stats.directBorrowedPages >= 64) return;
    const bank = reserveLarge(false, true);
    if (!bank) return;
    bank.split = true;
    for (let i = 0; i < 4; i++)
      pages.push({
        x: bank.x + (i & 1) * pageSize,
        y: bank.y + (i >> 1) * pageSize,
        bank,
        frame: -1,
        generation: 0,
      });
    stats.directBorrowedPages += 4;
    return pages[pages.length - 4];
  }
  // Keep the common single-page lookup free of a closure capturing slot.
  function blocksCurrent(slot) {
    for (let i = 0; i < slot.blocks.length; i++) {
      if (slot.blocks[i].generation !== slot.versions[i]) return false;
    }
    return true;
  }
  function place(src, version) {
    let slot = slots.get(src);
    if (slot?.blocks) {
      if (slot.version === version && blocksCurrent(slot)) {
        for (const p of slot.blocks) touch(p);
        stats.directHits++;
        stats.directLargeHits++;
        return slot;
      }
      slot = null;
    }
    if (slot && slot.page.generation === slot.generation && slot.version === version) {
      touch(slot.page);
      stats.directHits++;
      if (slot.page.large) stats.directLargeHits++;
      return slot;
    }
    const w = src.width,
      h = src.height;
    if (!w || !h) return null;
    if (w > pageSize || h > pageSize) {
      // Twenty 512px cells outside the 2048px base atlas. A page that
      // appears in this frame cannot be reassigned before submission.
      if (!device.remote || w > 768 || h > 768 || src.blit) return null;
      if (w > 512 || h > 512) return placeWide(src, version);
      const page = reserveLarge(false);
      if (!page) return null;
      device.upload(page.x, page.y, w, h, src);
      slot = { page, generation: page.generation, x: page.x, y: page.y, version };
      slots.set(src, slot);
      stats.directUploads++;
      stats.directLargeUploads++;
      return slot;
    }
    const sw = 1 << Math.ceil(Math.log2(Math.max(w, 16))),
      sh = 1 << Math.ceil(Math.log2(Math.max(h, 16)));
    let page, oldest;
    for (const p of pages) {
      if (p.sw === sw && p.sh === sh && p.next < p.capacity) {
        page = p;
        break;
      }
      if (p.frame !== serial && (!oldest || p.frame < oldest.frame)) oldest = p;
    }
    if (!page) {
      if (pages.length < 56) {
        const i = pages.length;
        page = { x: (i & 7) * pageSize, y: (i >> 3) * pageSize, generation: 0 };
        pages.push(page);
      } else {
        page = oldest?.frame === -1 ? oldest : borrowPages() || oldest;
        if (!page) return null;
        if (page.frame !== -1) {
          page.generation++;
          stats.directEvictions++;
        }
      }
      page.sw = sw;
      page.sh = sh;
      page.next = 0;
      page.capacity = (pageSize * pageSize) / (sw * sh);
    }
    const n = page.next++,
      x = page.x + ((n * sw) % pageSize),
      y = page.y + Math.floor((n * sw) / pageSize) * sh;
    touch(page);
    slot = { page, generation: page.generation, x, y, version };
    if (src.blit) {
      src.bake();
      const s = src.slot;
      device.upload(x, y, w, h, s.page.canvas, s.left, s.top, false, page);
    } else device.upload(x, y, w, h, src, 0, 0, false, page);
    slots.set(src, slot);
    stats.directUploads++;
    stats.directPages = pages.length;
    return slot;
  }
  function sprite(src, a, b, c, d, x, y, w, h, alpha, kind = 0) {
    order();
    const t = place(src, src.sceneVersion || 0);
    if (t) emit(a, b, c, d, x, y, t.x, t.y, w, h, alpha, kind);
    else transferImage(src, a, b, c, d, x, y, w, h, alpha, kind);
  }
  // Red and green strokes can each set their own opacity. Preserve both
  // in one instance, including the variant with no red alpha command.
  function fadingBar(v, p, ctx) {
    if (p + 206 > v.byteLength) return 0;
    const extra = v.getUint8(p + 82) === 25 ? 9 : 0;
    // A full-opacity green stroke has no leading opacity instruction.
    // This also occurs on cold label cache misses during a camera transition.
    const fade = v.getUint8(p + 144 + extra) === 25;
    const shift = extra + (fade ? 9 : 0);
    if (
      p + 206 + shift > v.byteLength ||
      ctx.globalAlpha !== 1 ||
      ctx.lineCap !== 'round' ||
      ctx.globalCompositeOperation !== 'source-over'
    )
      return 0;
    const op = (j, k) => v.getUint8(p + j) === k && v.getUint32(p + j + 1, true) === 0;
    const f = (j) => v.getFloat32(p + j, true);
    const half = f(61),
      y = f(52),
      scale = f(19),
      redAlpha = extra ? f(87) : 1,
      red = f(114 + extra),
      green = f(176 + shift),
      opacity = fade ? f(149 + extra) : 1;
    if (
      !(
        half > 0 &&
        red >= -half &&
        red <= half &&
        green >= -half &&
        green <= half &&
        scale > 0 &&
        scale <= 1 &&
        redAlpha >= 0 &&
        redAlpha <= 1 &&
        opacity >= 0 &&
        opacity <= 1 &&
        Number.isFinite(y + f(35) + f(39))
      )
    )
      return 0;
    const stroke = (j, width, start, rgb) =>
      op(j, 33) &&
      f(j + 5) === width &&
      op(j + 9, 14) &&
      op(start, 26) &&
      f(start + 5) === -half &&
      f(start + 9) === y &&
      op(start + 13, 27) &&
      f(start + 22) === y &&
      op(start + 26, 22) &&
      v.getUint32(p + start + 31, false) >>> 8 === rgb &&
      op(start + 34, 9);
    if (
      !op(14, 6) ||
      f(23) ||
      f(27) ||
      f(31) !== scale ||
      !stroke(0, 10, 43, 0x222222) ||
      (extra && !op(82, 25)) ||
      !stroke(82 + extra, 6, 96 + extra, 0xdd3434) ||
      !op(135 + extra, 25) ||
      f(140 + extra) !== 1 ||
      (fade && !op(144 + extra, 25)) ||
      !stroke(144 + shift, 7, 158 + shift, 0x75dd34) ||
      !op(197 + shift, 25) ||
      f(202 + shift) !== 1
    )
      return 0;
    const x = f(35),
      ty = f(39);
    bar(
      x,
      ty + y * scale,
      scale,
      half * scale,
      red * scale,
      green * scale,
      null,
      opacity,
      redAlpha,
    );
    ctx.setTransform(scale, 0, 0, scale, x, ty);
    ctx.strokeStyle = '#75dd34';
    ctx.lineWidth = 7;
    ctx.beginPath();
    return 206 + shift;
  }
  // The native path, fill style and transform remain live after fill().
  // Replace only the fill of a complete, flat, circular shadow. A later
  // stroke, clip or partial arc still sees the original current path.
  function shadow(v, end, ctx) {
    const p = end - 77;
    if (
      !device.remote ||
      p < 0 ||
      end + 14 > v.byteLength ||
      v.getUint8(p + 51) !== 31 ||
      v.getUint8(p) !== 25 ||
      v.getUint8(p + 9) !== 21 ||
      v.getUint8(p + 17) !== 14 ||
      v.getUint8(p + 22) !== 6 ||
      v.getUint8(end + 5) !== 25 ||
      v.getUint32(p + 1, true) ||
      v.getUint32(p + 10, true) ||
      v.getUint32(p + 18, true) ||
      v.getUint32(p + 23, true) ||
      v.getUint32(p + 52, true) ||
      v.getUint32(end + 6, true) ||
      v.getUint8(p + 76) & 1 ||
      ctx.globalCompositeOperation !== 'source-over' ||
      (ctx.filter && ctx.filter !== 'none') ||
      ctx.shadowBlur ||
      ctx.shadowOffsetX ||
      ctx.shadowOffsetY
    )
      return 0;
    const f = (k) => v.getFloat32(p + k, true);
    const scale = f(27),
      x = f(43),
      y = f(47),
      radius = f(64) * scale;
    if (
      !(scale > 0 && radius >= 1 && radius < 4096) ||
      f(31) !== 0 ||
      f(35) !== 0 ||
      f(39) !== scale ||
      f(56) !== 0 ||
      f(60) !== 0 ||
      f(68) !== 0 ||
      !(Math.abs(f(72) - Math.PI * 2) < 1e-5) ||
      !Number.isFinite(x + y)
    )
      return 0;
    if (
      x + radius + 1 >= 0 &&
      x - radius - 1 < canvas.width &&
      y + radius + 1 >= 0 &&
      y - radius - 1 < canvas.height
    ) {
      order();
      emit(
        radius,
        0,
        0,
        radius,
        x,
        y,
        v.getUint8(p + 14) / 255,
        v.getUint8(p + 15) / 255,
        v.getUint8(p + 16) / 255,
        0,
        ctx.globalAlpha,
        7,
      );
    }
    stats.directShadowFills++;
    return 5;
  }
  function square(v, p, ctx) {
    if (p + 21 > v.byteLength || ctx.globalCompositeOperation !== 'source-over') return 0;
    const w = v.getFloat32(p + 13, true),
      h = v.getFloat32(p + 17, true);
    if (!(w > 0 && w === h)) return 0;
    const m = ctx.getTransform(),
      color = ctx.fillStyle;
    if (
      m.a !== m.d ||
      m.c !== -m.b ||
      typeof color !== 'string' ||
      color.length !== 7 ||
      color[0] !== '#'
    )
      return 0;
    const x = v.getFloat32(p + 5, true) + w / 2,
      y = v.getFloat32(p + 9, true) + h / 2;
    const rgb = Number.parseInt(color.slice(1), 16);
    if (!m.a && !m.b) return 21;
    order();
    emit(
      m.a * w,
      m.b * w,
      m.c * h,
      m.d * h,
      m.e + m.a * x + m.c * y,
      m.f + m.b * x + m.d * y,
      (rgb >> 16) / 255,
      ((rgb >> 8) & 255) / 255,
      (rgb & 255) / 255,
      0,
      ctx.globalAlpha,
      3,
    );
    stats.directParticles++;
    return 21;
  }
  // Fold save/alpha/alpha/matrix/crop/beginPath/restore. The matrix and
  // the second alpha are absolute. Only the empty path survives restore.
  function scopedCrop(v, p, contexts) {
    if (
      p + 103 > v.byteLength ||
      v.getUint32(p, true) !== 3 ||
      v.getUint8(p + 4) ||
      v.getUint32(p + 5, true) !== 25 ||
      v.getUint8(p + 9) ||
      v.getUint32(p + 14, true) !== 25 ||
      v.getUint8(p + 18) ||
      v.getUint32(p + 23, true) !== 6 ||
      v.getUint8(p + 27) ||
      v.getUint32(p + 52, true) !== 36 ||
      v.getUint8(p + 56) ||
      v.getUint32(p + 93, true) !== 14 ||
      v.getUint8(p + 97) ||
      v.getUint32(p + 98, true) !== 4 ||
      v.getUint8(p + 102)
    )
      return 0;
    const alpha = v.getFloat32(p + 19, true),
      ctx = contexts[0];
    if (
      !(alpha >= 0 && alpha <= 1) ||
      (ctx.filter && ctx.filter !== 'none') ||
      ctx.shadowBlur ||
      ctx.shadowOffsetX ||
      ctx.shadowOffsetY ||
      !crop(v, p + 52, contexts, p + 28, alpha)
    )
      return 0;
    ctx.beginPath();
    stats.directScopedCrops++;
    return 103;
  }
  function crop(v, p, contexts, matrix = 0, opacity) {
    if (p + 41 > v.byteLength || v.getFloat32(p + 9, true) || v.getFloat32(p + 13, true)) return 0;
    const id = v.getUint32(p + 5, true),
      ctx = contexts[0];
    if (
      !id ||
      !contexts[id] ||
      ctx.globalCompositeOperation !== 'source-over' ||
      !ctx.imageSmoothingEnabled
    )
      return 0;
    // A transparent source-over crop cannot change the current target.
    // Its source has already been generated by the native client.
    const alpha = matrix ? opacity : ctx.globalAlpha;
    if (alpha === 0 && (!ctx.filter || ctx.filter === 'none')) return 41;
    const src = contexts[id].blit ? contexts[id] : contexts[id].canvas;
    const maxSide = device.remote && !src.blit ? 512 : 256;
    const sw = v.getFloat32(p + 17, true),
      sh = v.getFloat32(p + 21, true);
    const w = v.getFloat32(p + 33, true),
      h = v.getFloat32(p + 37, true);
    if (
      !(
        sw > 0 &&
        sh > 0 &&
        sw <= src.width &&
        sh <= src.height &&
        w > 0 &&
        h > 0 &&
        src.width <= maxSide &&
        src.height <= maxSide
      )
    )
      return 0;
    const x = v.getFloat32(p + 25, true) + w / 2,
      y = v.getFloat32(p + 29, true) + h / 2;
    let a, b, c, d, e, f;
    if (matrix) {
      a = v.getFloat32(matrix, true);
      b = v.getFloat32(matrix + 4, true);
      c = v.getFloat32(matrix + 8, true);
      d = v.getFloat32(matrix + 12, true);
      e = v.getFloat32(matrix + 16, true);
      f = v.getFloat32(matrix + 20, true);
      if (!Number.isFinite(a + b + c + d + e + f + x + y) || a * d === b * c) return 0;
    } else ({ a, b, c, d, e, f } = ctx.getTransform());
    sprite(src, a * w, b * w, c * h, d * h, e + a * x + c * y, f + b * x + d * y, sw, sh, alpha);
    stats.directRects++;
    return 41;
  }
  // Ordered packets already hold the four transform components together.
  // Keep them in the float buffer across the renderer boundary.
  function leaf(tile, data, i) {
    order();
    const src = tile.canvas;
    const slot = place(src, src.sceneVersion || 0);
    const a = data[i],
      b = data[i + 1],
      x = data[i + 2],
      y = data[i + 3];
    let width, u, v, cx, cy, alpha;
    // Web crops may be fractional. Check the shape before loading
    // the double so the common body/web dispatch doesn't box it twice.
    const cropped = 'crop' in tile;
    if (cropped) {
      width = tile.crop;
      u = a;
      v = 0;
      cx = x;
      cy = y;
      alpha = b;
      stats.directWebGpu++;
    } else {
      const l = tile.x + tile.side / 2,
        m = tile.y + tile.side / 2;
      width = tile.width;
      u = a * tile.side;
      v = b * tile.side;
      cx = x + a * l - b * m;
      cy = y + b * l + a * m;
      alpha = 1;
      stats.directBodies++;
      stats.directMobGpu++;
    }
    if (slot) emit(u, v, cropped ? 0 : -v, u, cx, cy, slot.x, slot.y, width, width, alpha, 1);
    else transferImage(src, u, v, cropped ? 0 : -v, u, cx, cy, width, width, alpha, 1);
  }
  function web(tile, side, alpha, x, y) {
    sprite(tile.canvas, side, 0, 0, side, x, y, tile.crop, tile.crop, alpha, 1);
  }
  function body(t, a, b, x, y, world = false) {
    const l = t.x + t.side / 2,
      m = t.y + t.side / 2;
    sprite(
      t.canvas,
      a * t.side,
      b * t.side,
      -b * t.side,
      a * t.side,
      x + a * l - b * m,
      y + b * l + a * m,
      t.width,
      t.width,
      1,
      world ? 1 : 0,
    );
    stats.directBodies++;
  }
  function rect(src, id, sw, sh, x, y, w, h, alpha) {
    sprite(src, w, 0, 0, h, x + w / 2, y + h / 2, sw, sh, alpha);
    stats.directRects++;
  }
  function bar(x, y, k, half, red, green, stroke, opacity = 1, redAlpha = 1) {
    order();
    emit(k, half, red, green, x, y, redAlpha, 0, 0, 0, opacity, 2);
    stats.directBars++;
  }
  function item(src, id, sw, sh, a, b, c, d, x, y, alpha) {
    sprite(src, 90 * a, 90 * b, 80 * c, 80 * d, x, y, sw, sh, alpha);
    stats.directItems++;
  }
  function particles(ctx, data, n) {
    if (n) order();
    for (let i = 0; i < n * 11; i += 11)
      emit(
        data[i],
        data[i + 1],
        data[i + 2],
        data[i + 3],
        data[i + 4],
        data[i + 5],
        data[i + 6],
        data[i + 7],
        data[i + 8],
        0,
        data[i + 10],
        3,
      );
    stats.directParticles += n;
  }
  // Plate instances have already been validated when emitted by
  // f2409. Consume consecutive records here without another layout pass,
  // DOM property reads, sprite lookup or a state change for every bar.
  function records(v, start, programs, scale, scratch, time, max, out) {
    const width = canvas.width,
      height = canvas.height;
    const y0 = -44 * scale,
      y1 = height + 36 * scale;
    let p = start,
      visible = 0;
    // The final coordinates are only read for a nonempty run. Keep
    // both accumulators numeric across iterations to avoid boxing.
    let tx = 0,
      ty = 0;
    while (p + 16 <= v.byteLength && visible < max && v.getUint8(p) === 254) {
      const t = programs.get(v, p);
      const layout = t?.layout;
      if (!layout || layout.scratch !== scratch || scale !== t.scale) break;
      const tile = layout.tile;
      if (t.pageSerial !== serial || t.atlas !== atlas) {
        const src = tile.canvas;
        if (!src.width || !src.height) break;
        const loc = place(src, src.sceneVersion || 0);
        if (!loc) break;
        t.pageSerial = serial;
        t.atlas = atlas;
        t.uvX = loc.x;
        t.uvY = loc.y;
        t.tw = src.width;
        t.th = src.height;
        t.dy = layout.y * scale;
        t.rx = tile.radius * scale;
        tile.used = time;
      } else stats.directHits++;
      tx = v.getFloat32(p + 8, true);
      ty = v.getFloat32(p + 12, true);
      const y = ty + t.dy;
      if (tx + t.rx >= 0 && tx - t.rx <= width && y >= y0 && y <= y1) {
        if (dirty) order();
        if (layout.damaged) {
          const i = v.getUint32(p + 4, true) >>> 10;
          const health = programs.health;
          bar(tx, y, scale, t.width * 0.5 * scale, health[i] * scale, health[i + 1] * scale);
          stats.damagedPlates++;
        }
        emit(t.rx * 2, 0, 0, 80 * scale, tx, y + 4 * scale, t.uvX, t.uvY, t.tw, t.th, 1, 0);
        visible++;
      }
      p += 16;
    }
    if (start === p) return 0;
    stats.directRects += visible;
    stats.directPlateInstances += (p - start) >>> 4;
    out.visible = visible;
    out.x = tx;
    out.y = ty;
    return p - start;
  }
  function noop() {}
  const start = () => true;
  const bodies = { preservesState: true, threshold: 0, start, end: noop, note: noop, add: body };
  return {
    begin,
    body,
    leaf: device.ordered ? leaf : null,
    web,
    flush,
    start,
    item,
    particles,
    crop,
    scopedCrop,
    stamp,
    glyph,
    square,
    shadow,
    fadingBar,
    mark: () => {
      dirty = true;
    },
    invalidate(src) {
      if (resident === src) resident = null;
      slots.delete(src);
    },
    ready: device.ready,
    remote: device.remote,
    ordered: device.ordered,
    hudReady: device.hudReady,
    background(bitmap) {
      resident = null;
      stats.terrainFull++;
      stats.terrainPixels += bitmap.width * bitmap.height;
      device.background(bitmap);
    },
    effects: device.effects,
    setVectors(sender) {
      if (device.ordered && device.uploadStrip) vectors = sender;
    },
    invalidateVectorPath(path) {
      vectors?.invalidate(path);
    },
    planGround: device.ordered ? planGround : null,
    scroll(patch, ctx) {
      // A crop may only reference initialized pixels of the last active
      // rectangle. The backing canvas can be larger and contain stale cells.
      const s = patch.scroll;
      if (
        !ctx ||
        !resident ||
        ctx.canvas !== resident ||
        !s ||
        (s.repaint && (patch.sw !== residentWidth || patch.sh !== residentHeight)) ||
        s.x + (s.cw ?? patch.sw) > residentWidth ||
        s.y + (s.ch ?? patch.sh) > residentHeight ||
        (s.edge &&
          (!device.wrap ||
            patch.sw > (region?.w ?? residentWidth) ||
            patch.sh > (region?.h ?? residentHeight))) ||
        ctx.globalAlpha !== 1 ||
        ctx.globalCompositeOperation !== 'source-over' ||
        ctx.filter !== 'none' ||
        ctx.shadowColor !== 'rgba(0, 0, 0, 0)' ||
        ctx.isContextLost?.() ||
        ((patch.blit === 68 || s.identity === false) && !ctx.getTransform().isIdentity)
      )
        return null;
      const w = region?.w ?? residentWidth,
        h = region?.h ?? residentHeight;
      return {
        src: resident,
        x: ((region?.x ?? 0) + s.x - (s.tx ?? 0) + w) % w,
        y: ((region?.y ?? 0) + s.y - (s.ty ?? 0) + h) % h,
        w,
        h,
        edge: s.edge,
      };
    },
    terrain(patch, src, effects, cropped = false, scroll, plan) {
      const reuse = scroll && scroll.src === src;
      const dirty =
        !reuse &&
        (patch.blit !== 15 ||
          resident !== src ||
          residentWidth !== patch.sw ||
          residentHeight !== patch.sh);
      if (dirty)
        region = device.wrap
          ? { x: 0, y: 0, w: (patch.sw + 127) & ~127, h: (patch.sh + 127) & ~127 }
          : null;
      if (reuse) {
        region = { x: scroll.x, y: scroll.y, w: scroll.w, h: scroll.h };
        stats.terrainScrollHits++;
        const area = scroll.edge ? scroll.edge.w * scroll.edge.h : 0;
        stats.terrainScrollSaved += patch.sw * patch.sh - area;
        if (patch.scroll?.repaint) {
          stats.terrainRepaints++;
          stats.terrainRepaintSaved += patch.sw * patch.sh - area;
        }
        if (area) {
          stats.terrainEdgeHits++;
          stats.terrainEdgePixels += area;
          stats.terrainPixels += area;
        }
      }
      device.terrain(
        region ? { ...patch, region } : patch,
        dirty || (reuse && scroll.edge) ? src : null,
        reuse && scroll.edge,
      );
      resident = src;
      residentWidth = patch.sw;
      residentHeight = patch.sh;
      if (dirty) {
        stats.terrainUploads++;
        stats.terrainPixels += region ? region.w * region.h : patch.sw * patch.sh;
      } else stats.terrainHits++;
      const { left, top, width: w, height: h } = patch;
      if (plan) {
        count = plan.n;
        stats.directGroundStreams++;
        stats.directGroundDisks += plan.disks;
        stats.directGroundSkippedPixels += w * h;
        return;
      }
      if (w > 0 && h > 0) {
        stats.terrainPixels += w * h;
        transferImage(
          cropped ? effects : { region: effects, left, top, width: w, height: h },
          w,
          0,
          0,
          h,
          left + w / 2,
          top + h / 2,
          w,
          h,
          1,
          0,
          cropped,
        );
      }
    },
    end: device.remote
      ? (suffix) => {
          if (suffix) dirty = true;
          order();
        }
      : undefined,
    finish: device.finish,
    overlay: device.overlay,
    resize: device.resize,
    schedule: device.schedule,
    resetAtlas() {
      // CPU bitmaps are still live. Only their GPU coordinates expired.
      for (const page of pages) page.generation++;
      for (const page of large) page.generation++;
    },
    stop() {
      masks.length = maskTimes.length = 0;
      resident = null;
      vectors?.stop();
      device.stop?.();
    },
    bodies,
    rectangles: { preservesState: true, threshold: 0, start, end: noop, add: rect, bar, records },
  };
}
