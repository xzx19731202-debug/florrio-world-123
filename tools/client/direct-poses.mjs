// The native renderer visits entities in visibility and attachment order.
// A tile belongs to a material, resolution and animation phase. Each visible
// instance only references a tile and a transform, never a canvas of its own.
export function createPoseCache(runtime, document, stats, sprites, batch) {
  const kinds = {
    21: [492, 84],
    42: [281, 56],
    52: [245, 68],
    53: [518, 98],
    80: [507, 120],
    81: [119, 124],
  };
  const max = 8192,
    maxPixels = 6 * 1024 * 1024;
  const recordedHandles = new Uint32Array(max),
    records = new Float32Array(max * 4),
    sources = new Array(max),
    slots = new Array(32768),
    handles = new Uint32Array(32768);
  const materials = new Map(),
    pending = [];
  // Until prepare() validates the first native pose, keep every original
  // command intact. Remember where the same material was requested so
  // even its first frame can use the resulting tile, in native draw order.
  const cold = new Map();
  let batchOffset = 0;
  const length = 4648944 >> 2;
  let epoch = 0,
    count = 0,
    now = 0,
    pixels = 0,
    armed = false,
    planned = 0,
    plannedPixels = 0,
    clock = 0;
  Object.assign(stats, {
    sceneInstances: 0,
    directTierHits: 0,
    sceneSameFrame: 0,
    sceneSeeds: 0,
    sceneMisses: 0,
    sceneCulled: 0,
    sceneSaved: 0,
    scenePixels: 0,
    sceneReused: 0,
    sceneInvalid: 0,
    sceneChanges: 0,
    sceneSkips: 0,
    sceneEvicted: 0,
  });
  function begin(time) {
    epoch++;
    now = time;
    armed = true;
    planned = 0;
    plannedPixels = 0;
    batch.begin();
    if (now - clock > 1000) {
      clock = now;
      let n = 0;
      for (const [key, t] of materials) {
        if (now - t.used < 30000 || t.frame === epoch || t.pending) continue;
        materials.delete(key);
        t.retired = true;
        if (t.canvas) {
          pixels -= t.width * t.width;
          t.canvas.oncontextlost = null;
          t.canvas.width = t.canvas.height = 0;
          t.canvas = null;
          stats.sceneEvicted++;
        }
        if (++n === 4) break;
      }
      stats.scenePixels = pixels;
    }
  }
  function flush() {
    for (let i = 0; i < pending.length; i++) pending[i].pending = false;
    pending.length = 0;
    cold.clear();
    for (let i = 0; i < count; i++) sources[i] = null;
    count = 0;
  }
  function end() {
    armed = false;
    flush();
  }
  // A leaf can reference an existing material directly. A cold pose must
  // visit the original animation and material builder exactly once.
  // The early path and the native post-animation path must pick the same
  // material for a given pose. Both use the native oscillator frequencies.
  function phase(type, width, time, mix) {
    if (type === 21 || type === 80) {
      const bins = width <= 32 ? 12 : width <= 64 ? 24 : width <= 128 ? 48 : 96;
      const ticks = time * 0.015 * (bins / (2 * Math.PI));
      return ((Math.round(ticks) % bins) + bins) % bins;
    }
    if (type === 42 || type === 53) {
      mix = Math.min(1, Math.max(0, mix));
      const amplitude =
        0.5 - 0.5 * (Math.cos(0.01 * time) * (1 - mix) + Math.cos(0.03 * time) * mix);
      return Math.round(amplitude * (width <= 32 ? 4 : width <= 64 ? 8 : 16));
    }
    return 0;
  }
  // One oscillator is shared by all resolutions. A change of tier
  // need not send every copy of the same pose back through f1558.
  // The first miss can still seed the exact tier in enter().
  function otherTier(type, width, projected, time, mix) {
    for (let w = 32; w <= 512; w *= 2) {
      if (w === width || w < projected * 0.85) continue;
      const pose = phase(type, w, time, mix);
      const t = materials.get((type * 256 + pose) * 512 + w);
      if (!t?.canvas?.width || t.retired) continue;
      t.used = now;
      t.frame = epoch;
      stats.directTierHits++;
      return t;
    }
    return null;
  }
  function fits(type, projected) {
    // The 512px tile still covers 600px at otherTier's 0.85 quality
    // floor. Only extend the range for the two single-pose materials.
    if (!(projected > 0)) return false;
    if (stats.motionState !== 'ready') return projected <= 248;
    return projected <= (type === 81 || type === 52 ? 600 : 496);
  }
  function canSeed(width, type) {
    // The two fixed poses need one tile each. Keep them admissible at
    // 256px and 512px even if the animated poses filled their share.
    // All four close-up tiles together fit in 640 Ki pixels.
    if (stats.motionState === 'ready' && width >= 256 && (type === 81 || type === 52))
      return planned < 18 && pixels + plannedPixels + width * width <= maxPixels * 0.7;
    // A cold 128px pose can otherwise send dozens of copies through
    // the native vector strip. Even 28 such tiles fit in 448 Ki pixels.
    // Keep the four-tile limit for large close-ups and reserve
    // the final tenth of the same pixel pool for 32/64px materials.
    const small = stats.motionState === 'ready' && width <= 128;
    return (
      planned < (small ? 28 : 4) &&
      pixels + plannedPixels + width * width <=
        (width === 512
          ? maxPixels / 4
          : width === 256
            ? maxPixels / 3
            : width === 128
              ? maxPixels * (small ? 0.9 : 0.7)
              : maxPixels)
    );
  }
  function lookup(type, handle, projected, time, mix = 0) {
    if (!armed || !fits(type, projected)) return null;
    const width = tier(projected);
    const pose = phase(type, width, time, mix);
    const key = (type * 256 + pose) * 512 + width;
    const slot = handle & 32767;
    let tile = slots[slot];
    if (handles[slot] !== handle || !tile || tile.key !== key || tile.retired) {
      tile = materials.get(key);
      if (!tile) return canSeed(width, type) ? null : otherTier(type, width, projected, time, mix);
      slots[slot] = tile;
      handles[slot] = handle;
    }
    if (!tile.canvas || tile.retired)
      return tile.pending || !canSeed(width, type)
        ? otherTier(type, width, projected, time, mix)
        : null;
    tile.used = now;
    tile.frame = epoch;
    return tile;
  }
  function tier(projected) {
    // Use the same resolution floor as otherTier during ET entry. A 128px
    // pose already covers up to 150px at the accepted 0.85 ratio. Waiting
    // for a 256px slot there repeatedly paints each leg and body by hand.
    return projected <= 25
      ? 32
      : projected <= 50
        ? 64
        : projected <= (stats.motionState === 'ready' ? 150 : 108)
          ? 128
          : projected <= 248
            ? 256
            : 512;
  }
  function enter(type, ctx, entity) {
    if (!armed || !entity || !ctx || count >= max) return 0;
    const u = runtime.HEAPU8,
      w = runtime.HEAPU32,
      f = runtime.HEAPF32,
      d = runtime.HEAPF64;
    const e = entity >>> 2,
      c = ctx >>> 2,
      m = w[e + 25],
      s = w[e + 20],
      rid = m && w[(m + 32) >>> 2];
    const len = w[length],
      base = w[length + 2];
    if (
      !rid ||
      !s ||
      u[m + 12] !== type ||
      !kinds[type] ||
      w[c + 57] ||
      d[(ctx + 168) >>> 3] !== 1 ||
      w[(s + 68) >>> 2] ||
      w[length - 1] ||
      !base ||
      len < 5 ||
      len + 5 > w[length + 1] ||
      base + len + 5 > u.length
    ) {
      stats.sceneSkips++;
      return 0;
    }
    const a = f[c],
      b = f[c + 1],
      x = f[c + 4],
      y = f[c + 5],
      scale = Math.sqrt(a * a + b * b);
    const config = kinds[type],
      projected = config[1] * scale;
    if (f[c + 2] !== -b || f[c + 3] !== a || !fits(type, projected) || !Number.isFinite(x + y))
      return 0;
    // Winged species submit width and round joins while advancing animation.
    const wing = type === 42 || type === 53,
      prefix = wing ? 15 : 0;
    let pos = base + len - prefix;
    if (
      wing &&
      (len < 20 ||
        u[pos] !== 33 ||
        u[pos + 1] ||
        u[pos + 2] ||
        u[pos + 3] ||
        u[pos + 4] ||
        u[pos + 9] !== 45 ||
        u[pos + 10] ||
        u[pos + 11] ||
        u[pos + 12] ||
        u[pos + 13] ||
        u[pos + 14] !== 1)
    )
      return 0;
    const width = tier(projected);
    const pose = phase(
      type,
      width,
      d[(rid + (type === 42 ? 16 : 8)) >>> 3],
      wing ? f[(rid + (type === 42 ? 8 : 16)) >>> 2] : 0,
    );
    const key = (type * 256 + pose) * 512 + width;
    if (!Number.isFinite(pose)) return 0;
    const handle = w[e + 7],
      slot = handle & 32767;
    let tile = slots[slot];
    if (handles[slot] !== handle || !tile || tile.retired || tile.key !== key) {
      tile = materials.get(key);
      if (!tile) {
        if (materials.size >= 1024) return 0;
        tile = {
          key,
          type,
          width,
          side: config[1],
          size: config[0],
          used: now,
          frame: 0,
          pending: false,
        };
        materials.set(key, tile);
      }
      slots[slot] = tile;
      handles[slot] = handle;
      stats.sceneChanges++;
    } else stats.sceneReused++;
    tile.used = now;
    tile.frame = epoch;
    if (!tile.canvas || !tile.canvas.width) {
      if (!tile.pending && canSeed(width, type)) {
        tile.pending = true;
        tile.start = len - prefix;
        tile.a = a;
        tile.b = b;
        tile.tx = x;
        tile.ty = y;
        pending.push(tile);
        planned++;
        plannedPixels += width * width;
      }
      if (tile.pending) cold.set(len - prefix, { tile, a, b, x, y, handle });
      stats.sceneMisses++;
      return 0;
    }
    // Replace just the paint inside the original save/restore. Transform and
    // resource state at the parent boundary are restored by the native code.
    const i = count++;
    records[i * 4] = a;
    records[i * 4 + 1] = b;
    records[i * 4 + 2] = x;
    records[i * 4 + 3] = y;
    sources[i] = tile;
    recordedHandles[i] = handle;
    u[pos] = 253;
    u[pos + 1] = i;
    u[pos + 2] = i >> 8;
    u[pos + 3] = u[pos + 4] = 0;
    w[length] = len - prefix + 5;
    stats.sceneInstances++;
    stats.sceneSaved += tile.size - 5;
    return 1;
  }
  // Learn geometry from one native emission. Only local vector primitives
  // can be baked. Reject surface mutations, complex scopes and missing paths.
  const sizes = {
    6: 29,
    8: 5,
    9: 5,
    10: 10,
    14: 5,
    21: 8,
    22: 8,
    25: 9,
    26: 13,
    28: 21,
    31: 26,
    32: 34,
    33: 9,
    45: 6,
  };
  function bake(t, data, paths, contexts, play, bounds) {
    const p = t.start,
      n = t.size;
    if (p < 5 || p + n + 10 > data.length || data[p + n] !== 14 || data[p + n + 5] !== 4)
      return false;
    const raw = data.slice(p, p + n),
      v = new DataView(raw.buffer, raw.byteOffset, n);
    const k = 1 / (t.a * t.a + t.b * t.b),
      a = t.a * k,
      b = t.b * k;
    const ops = { view: v, codes: [], offsets: [] };
    let changed = false;
    for (let j = 0; j < n; ) {
      const op = raw[j],
        size = sizes[op];
      if (!size || j + size > n || v.getUint32(j + 1, true)) return false;
      if (op === 10 && !paths[v.getUint32(j + 5, true)]) return false;
      ops.codes.push(op);
      ops.offsets.push(j);
      if (op === 6) {
        changed = true;
        for (let r = 0; r <= 16; r += 8) {
          const off = j + 5 + r,
            U = v.getFloat32(off, true) - (r === 16 ? t.tx : 0),
            V = v.getFloat32(off + 4, true) - (r === 16 ? t.ty : 0);
          const dx = a * U + b * V,
            dy = a * V - b * U;
          if (!Number.isFinite(dx + dy)) return false;
          v.setFloat32(off, dx, true);
          v.setFloat32(off + 4, dy, true);
        }
      }
      j += size;
    }
    if (!changed) return false;
    // Include off-centre feelers, path bounds, leg control points and stroke
    // widths in the raster rectangle. An estimate may only select the tier.
    const box = bounds(ops, 0, n);
    if (!box || !Number.isFinite(box.x + box.y) || box.side > t.side * 2) return false;
    const res = (t.width - 2) / box.side;
    t.side = t.width / res;
    t.x = box.x - 1 / res;
    t.y = box.y - 1 / res;
    t.extent = Math.max(-t.x, -t.y, t.x + t.side, t.y + t.side);
    for (let i = 0; i < ops.codes.length; i++)
      if (ops.codes[i] === 6) {
        for (let j = 0; j < 6; j++) {
          const offset = ops.offsets[i] + 5 + j * 4;
          v.setFloat32(
            offset,
            (v.getFloat32(offset, true) - (j === 4 ? t.x : j === 5 ? t.y : 0)) * res,
            true,
          );
        }
      }
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = t.width;
    const paint = canvas.getContext('2d');
    if (!paint) return false;
    const original = contexts[0];
    paint.lineCap = paint.lineJoin = 'round';
    paint.beginPath();
    contexts[0] = paint;
    try {
      play(0, n, 0, 0, raw);
    } finally {
      contexts[0] = original;
    }
    t.canvas = canvas;
    t.version = (t.version || 0) + 1;

    canvas.oncontextlost = () => {
      if (t.canvas === canvas) {
        t.canvas = null;
        pixels -= t.width * t.width;
      }
    };
    pixels += t.width * t.width;
    stats.scenePixels = pixels;
    stats.sceneSeeds++;
    return true;
  }
  function prepare(bytes, offset, n, paths, contexts, play, bounds) {
    if (!pending.length) return;
    const data = bytes.subarray(offset, offset + n);
    batchOffset = bytes.byteOffset + offset;
    for (const tile of pending)
      if (!bake(tile, data, paths, contexts, play, bounds)) stats.sceneInvalid++;
  }
  function run(v, start, ctx, queue) {
    let p = start,
      saved = false,
      queued = false,
      visible = 0,
      depth = 0;
    const W = ctx.canvas.width,
      H = ctx.canvas.height;
    while (p + 5 <= v.byteLength) {
      const op = v.getUint8(p);
      if (op === 3 && v.getUint32(p + 1, true) === 0) {
        // A composite may contain a foreground body and a child behind it.
        // Never elide an unmatched scope. Recognize complete groups only.
        if (
          p + 20 <= v.byteLength &&
          v.getUint8(p + 5) === 253 &&
          v.getUint32(p + 10, true) === 14 &&
          v.getUint32(p + 15, true) === 4
        ) {
          depth = 1;
          p += 5;
        } else if (
          p + 40 <= v.byteLength &&
          v.getUint32(p + 5, true) === 3 &&
          v.getUint8(p + 10) === 253 &&
          v.getUint32(p + 15, true) === 14 &&
          v.getUint32(p + 20, true) === 4 &&
          v.getUint8(p + 25) === 253 &&
          v.getUint32(p + 30, true) === 14 &&
          v.getUint32(p + 35, true) === 4
        ) {
          depth = 2;
          p += 10;
        } else break;
      } else if (op !== 253) break;
      do {
        const i = v.getUint32(p + 1, true),
          t = sources[i],
          j = i * 4;
        const a = records[j],
          b = records[j + 1],
          x = records[j + 2],
          y = records[j + 3],
          side = t.side;
        const extent = (Math.abs(a) + Math.abs(b)) * t.extent;
        if (x + extent < 0 || x - extent > W || y + extent < 0 || y - extent > H)
          stats.sceneCulled++;
        else {
          if (!saved && !queue.preservesState) {
            ctx.save();
            saved = true;
          }
          if (visible++ === queue.threshold) queued = queue.start(ctx);
          if (queued) {
            queue.add(t, a, b, x, y, false, recordedHandles[i]);
            if (batch.notePose && queue === batch.bodies) batch.notePose();
          } else {
            ctx.setTransform(a, b, -b, a, x, y);
            ctx.drawImage(t.canvas, t.x, t.y, side, side);
          }
        }
        p += depth ? 15 : 5;
      } while (depth && --depth);
      if (visible >= 4096) break;
    }
    if (queued) queue.end(ctx);
    if (saved) ctx.restore();
    if (p !== start) ctx.beginPath();
    return p - start;
  }
  function firstUse(op, v, p, ctx) {
    // Some attached bodies follow a child inside a shared save scope.
    // Leave its beginPath/restore for the decoder in that case.
    const scope = op === 3;
    // A native child can be the first draw in its parent's save scope.
    // Leave that save live for the following body and its original restore.
    const nested = scope && p + 10 <= v.byteLength && v.getUint8(p + 5) === 3;
    const start = scope ? p + (nested ? 10 : 5) : p;
    const e = cold.get(v.byteOffset + start - batchOffset);
    if (
      !e ||
      !e.tile.canvas?.width ||
      e.tile.retired ||
      ctx.globalAlpha !== 1 ||
      ctx.globalCompositeOperation !== 'source-over' ||
      !ctx.imageSmoothingEnabled
    )
      return 0;
    const end = start + e.tile.size;
    if (
      end + 10 > v.byteLength ||
      (scope && v.getUint32(p + 1, true)) ||
      (nested && v.getUint32(p + 6, true)) ||
      v.getUint8(end) !== 14 ||
      v.getUint32(end + 1, true) ||
      v.getUint8(end + 5) !== 4 ||
      v.getUint32(end + 6, true)
    )
      return 0;
    if (nested) ctx.save();
    batch.bodies.add(e.tile, e.a, e.b, e.x, e.y, false, e.handle);
    batch.notePose();
    stats.sceneSameFrame++;
    if (scope) ctx.beginPath();
    return e.tile.size + (nested ? 20 : scope ? 15 : 0);
  }
  function step(op, v, p, contexts, play, mobs, cache, plates) {
    // State-only operations can precede submission. Keep restoration,
    // clipping, resource mutations and every unknown paint as barriers.
    if (op === 5 || op === 21 || op === 22 || op === 42 || op === 43 || op === 44 || op === 45)
      return 0;
    if (op !== 3 && op !== 253 && op !== 254 && op !== 33 && op !== 6 && op !== 25) {
      batch.flush();
      return 0;
    }
    const ctx = contexts[0];
    let used = 0;
    if (ctx?.canvas.id === 'canvas') {
      if (cold.size && (op === 3 || op === 33) && v.buffer === runtime.HEAPU8.buffer) {
        const consumed = firstUse(op, v, p, ctx);
        if (consumed) return consumed;
      }
      if (op === 3 && p + 10 <= v.byteLength && v.getUint32(p + 1, true) === 0) {
        const next = v.getUint8(p + 5);
        if (next === 253 || (next === 3 && p + 11 <= v.byteLength && v.getUint8(p + 10) === 253))
          used = run(v, p, ctx, batch.bodies);
        else if (next === 25 && p + 15 <= v.byteLength && v.getUint8(p + 14) === 6)
          used = mobs.shadows(v, p, contexts, batch.rectangles);
        else if (next !== 3 && next !== 42 && next !== 14)
          used = mobs.draw(v, p, contexts, play, batch.bodies);
      } else if (op === 253) used = run(v, p, ctx, batch.bodies);
      else if (
        op === 254 ||
        (op === 33 && p + 15 < v.byteLength && v.getUint8(p + 9) === 14 && v.getUint8(p + 14) === 6)
      )
        used = cache.plateRun(v, p, contexts, stats, batch.rectangles, plates);
      else if (op === 6 && p + 30 <= v.byteLength && v.getUint8(p + 29) === 36)
        used = sprites.draw(v, p, contexts, batch);
      else if (
        op === 25 &&
        p + 18 <= v.byteLength &&
        v.getUint8(p + 9) === 21 &&
        v.getUint8(p + 17) === 22
      )
        used = sprites.particles(v, p, ctx, cache.color, batch);
    }
    if (!used && op !== 6 && op !== 25 && op !== 33) batch.flush();
    return used;
  }
  return {
    extent: (type) => kinds[type][1],
    lookup,
    enter,
    begin,
    end,
    flush,
    prepare,
    run,
    step,
    submit: batch.flush,
  };
}
