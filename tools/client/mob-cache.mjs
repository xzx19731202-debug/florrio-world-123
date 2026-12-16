// Native 52618cae emits each creature as a balanced group on canvas 0.
// Recognize only the known self-contained shapes. Geometry and colors
// always come from the native stream. Unknown programs run unmodified.
export function createMobCache(document, stats, limit = 12 * 1024 * 1024) {
  const sizes = {
    3: 5,
    4: 5,
    6: 29,
    8: 5,
    9: 5,
    10: 10,
    13: 9,
    14: 5,
    15: 5,
    21: 8,
    22: 8,
    25: 9,
    26: 13,
    27: 13,
    28: 21,
    31: 26,
    32: 34,
    33: 9,
    45: 6,
  };
  const types = new Map();
  const repeat = (n, ...ops) => Array(n).fill(ops).flat();
  const dots = [14, 31, 8];
  const body = repeat(2, 21, ...dots);
  const pincer = [14, 6, 26, 28, 28, 15, 21, 22, 33, 8, 9];
  const legs = [26, 28, 9, ...repeat(7, 14, 26, 28, 9)];
  const head = [26, 28, 9, 14, 26, 28, 9, ...body];
  const shell = [
    ...[14, 26, 28, 28, 28, 28, 15, 21, 22, 33, 8, 9, 33],
    ...repeat(4, 14, 26, 28, 22, 9),
    ...repeat(2, 21, 6, 10, 21, 10),
  ];
  const tail = [45, ...pincer, ...pincer, 22, 14, 6, ...legs, ...shell];

  // Compile offsets and byte ranges once, outside the animation loop.
  // anchor indexes the unscaled body matrix among the part matrices.
  function shape(radius, anchor, ...ops) {
    const codes = [3, ...ops, 14, 4],
      offsets = [],
      matrices = [],
      ranges = [],
      pose = [],
      paths = [];
    let size = 0,
      fixed = 0,
      color,
      spot;
    for (let i = 0; i < codes.length; i++) {
      const op = codes[i];
      offsets.push(size);
      // Hit flashes can leave the first (dark) pincer paint unchanged.
      // Index by the final body paint, then verify every fixed byte below.
      if (op === 21) color = size + 5;
      if (op === 10 || op === 13) paths.push(size + 5);
      if (op === 31 && codes[1] === 21 && i > 15 && !spot) spot = size + 5;
      if (op === 6 || (op === 28 && codes[i - 1] === 26 && codes[i + 1] === 9)) {
        ranges.push(fixed, size + 5);
        fixed = size + sizes[op];
        if (op === 6) matrices.push(size + 5);
        else for (let j = 5; j < 21; j += 4) pose.push(size + j);
      }
      size += sizes[op];
    }
    ranges.push(fixed, size);
    const group = types.get(ops[0]) || [];
    types.set(ops[0], group);
    // The scorpion's pincers and legs have independent cycles. Retaining
    // them together would require the product of both sets of poses.
    const split = ops.length > 90 ? matrices[anchor] - 18 : 0;
    // Replays are synchronous and baking blocks recursive admission.
    const data = new Uint8Array(size);
    group.push({
      data,
      view: new DataView(data.buffer),
      codes,
      offsets,
      size,
      radius,
      base: matrices[anchor],
      matrices,
      ranges,
      pose,
      paths,
      color,
      spot,
      split,
      anchor,
      variants: new Map(),
    });
  }
  // Op lists describe the packet layout, never the art. The first two
  // arguments are the local half-size with bleed, and the anchor index.
  const abdomen = [33, 45, 21, 14, 6, 31, 8, 21, ...dots];
  const wings = [25, 21, 22, ...repeat(2, 14, 6, 32, 8), 25];
  const thorax = [22, 14, 6, ...head];
  shape(33, 0, 33, 45, ...thorax); // Baby ant
  shape(38, 0, ...abdomen, ...thorax); // Worker
  shape(38, 0, ...abdomen, ...wings, ...thorax); // Soldier
  shape(43, 0, 33, 45, 22, 14, 6, ...legs, ...body); // Spider

  const bee = [33, 45, 21, 22, 14, 6, 26, 27, 27, 15, 8, 9, 14, 32, 21, 8];
  const stripes = [21, 10, 14, 32, 22, 9, 22, 21, 33];
  shape(50, 0, ...bee, ...stripes, ...repeat(2, 14, 26, 28, 9, ...dots));
  const beetle = [45, ...repeat(2, 3, ...pincer, 14, 4), 21, 6, 10, 21, 10, 21, 10, 21];
  shape(74, 2, ...beetle, ...repeat(6, ...dots));
  const ladybug = [21, 14, 6, 31, 8, 21, ...dots, 21, 10, 3, 13, 21, 22];
  for (let n = 1; n <= 12; n++) shape(43, 0, ...ladybug, ...repeat(n, ...dots), 14, 4, 21, 10);
  shape(84, 2, ...tail);
  shape(84, 3, 3, 45, 33, 21, 22, 14, 6, 26, 27, 27, 15, 8, 9, 14, 4, ...tail);

  const tracked = new Set();
  const frames = [];
  const coords = new Float32Array(96);
  let pixels = 0,
    tick = 0,
    budget = 0,
    baking = false;
  stats.mobHits = stats.mobBuilds = stats.mobCulled = stats.mobMisses = stats.shadows = 0;
  stats.mobCreated = stats.mobRecycled = stats.pathPairs = stats.deferredBatches = 0;

  function detach(frame) {
    if (!frame.variant) return;
    const list = frame.variant.frames;
    list.splice(list.indexOf(frame), 1);
    frame.variant = null;
    frame.used = -Infinity;
  }
  function discard(frame) {
    const index = frames.indexOf(frame);
    if (index < 0) return;
    detach(frame);
    frames.splice(index, 1);
    pixels -= frame.width * frame.width;
    frame.canvas.oncontextlost = null;
    frame.canvas.width = 0;
  }
  // The frame list is bounded by the pixel cap. Only scan it when
  // baking (at most four times per buffer), never on cache hits. Prefer
  // an idle backing of the right size. Allow a species that is missing
  // frequently to grow its share, and retire stale sizes after a pan.
  function acquire(width) {
    if (width * width > limit) return;
    for (;;) {
      let oldest, same;
      for (let i = 0; i < frames.length; i++) {
        const frame = frames[i];
        if (!oldest || frame.used < oldest.used) oldest = frame;
        if (frame.width === width && (!same || frame.used < same.used)) same = frame;
      }
      const full = pixels + width * width > limit;
      if (
        same &&
        (!same.variant ||
          (full && (same === oldest || (tick > same.used && tick - oldest.used < 1800))))
      ) {
        detach(same);
        stats.mobRecycled++;
        return same;
      }
      if (!full) break;
      discard(oldest);
    }
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = width;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const frame = {
      canvas,
      ctx,
      width,
      pose: new Float32Array(coords.length),
      variant: null,
      used: 0,
    };
    canvas.oncontextlost = () => discard(frame);
    pixels += width * width;
    frames.push(frame);
    stats.mobCreated++;
    return frame;
  }
  function reset() {
    for (const item of frames) detach(item);
    for (const group of types.values()) for (const s of group) s.variants.clear();
    tracked.clear();
  }
  function invalidate(id) {
    if (tracked.has(id)) reset();
  }
  function equal(v, p, s, ref) {
    for (let r = 0; r < s.ranges.length; r += 2) {
      let i = s.ranges[r];
      const end = s.ranges[r + 1];
      for (; i + 4 <= end; i += 4)
        if (v.getUint32(p + i, true) !== ref.getUint32(i, true)) return false;
      for (; i < end; i++) if (v.getUint8(p + i) !== ref.getUint8(i)) return false;
    }
    return true;
  }
  function register(v, p, s, key) {
    for (let i = 0; i < s.codes.length; i++) {
      const offset = p + s.offsets[i];
      if (v.getUint8(offset) !== s.codes[i] || v.getUint32(offset + 1, true) !== 0) return;
    }
    const ref = new DataView(v.buffer.slice(v.byteOffset + p, v.byteOffset + p + s.size));
    for (const offset of s.paths) tracked.add(ref.getUint32(offset, true));
    const variant = { ref, frames: [], claws: s.split ? { frames: [] } : null };
    if (s.variants.size >= 64) s.variants.delete(s.variants.keys().next().value);
    s.variants.set(key, variant);
    return variant;
  }

  // Transform all animated parts back into body coordinates. A new frame
  // can move, rotate and zoom without requiring a new raster. Only reuse
  // a pose while its control points still agree to within a screen pixel.
  function normalize(v, p, s, a, b, x, y, len2, claws) {
    let n = 0;
    if (!claws)
      for (let i = 0; i < s.pose.length; i++) coords[n++] = v.getFloat32(p + s.pose[i], true);
    for (
      let i = s.split && !claws ? s.anchor : 0;
      i < (claws ? s.anchor : s.matrices.length);
      i++
    ) {
      const j = p + s.matrices[i];
      if (j === p + s.base) continue;
      for (let k = 0; k < 24; k += 8) {
        const u = v.getFloat32(j + k, true) - (k === 16 ? x : 0);
        const w = v.getFloat32(j + k + 4, true) - (k === 16 ? y : 0);
        const factor = (k === 16 ? 1 : 40) / len2;
        coords[n++] = (a * u + b * w) * factor;
        coords[n++] = (a * w - b * u) * factor;
      }
    }
    return n;
  }
  function find(frames, n, error) {
    outer: for (let i = 0; i < frames.length; i++) {
      const frame = frames[i];
      for (let j = 0; j < n; j++)
        if (!(Math.abs(frame.pose[j] - coords[j]) <= error)) continue outer;
      if (i) {
        frames[i] = frames[0];
        frames[0] = frame;
      }
      frame.used = tick;
      return frame;
    }
  }
  function bake(v, p, s, variant, n, contexts, play, claws) {
    budget--;
    const r = s.radius,
      density = 1.5,
      width = r * 2 * density;
    const frame = acquire(width);
    if (!frame) return;
    const ctx = frame.ctx;
    ctx.clearRect(0, 0, width, width);
    ctx.lineCap = 'round';
    const { data, view } = s;
    data.set(new Uint8Array(v.buffer, v.byteOffset + p, s.size));
    let t = claws ? 0 : s.pose.length;
    for (const j of s.matrices) {
      if (s.split && j < s.split !== claws) continue;
      const base = j === s.base;
      for (let k = 0; k < 6; k++) {
        const val = base ? +(k === 0 || k === 3) : coords[t++] / (k < 4 ? 40 : 1);
        view.setFloat32(j + k * 4, (val + (k < 4 ? 0 : r)) * density, true);
      }
    }
    // Keep both replays balanced with the original save/restore. The
    // leg strokes inherit the final pincer line width and round join.
    let start = 0,
      end = data.length;
    if (claws) {
      data.copyWithin(s.split, data.length - 10);
      end = s.split + 10;
    } else if (s.split) {
      start = s.split - 5;
      ctx.lineJoin = 'round';
      ctx.lineWidth = view.getFloat32(s.split - 14, true);
      data.copyWithin(start, 0, 5);
    }
    const original = contexts[0];
    contexts[0] = ctx;
    baking = true;
    try {
      play(start, end - start, 0, 0, data);
    } finally {
      contexts[0] = original;
      baking = false;
    }
    frame.variant = variant;
    frame.used = tick;
    for (let i = 0; i < n; i++) frame.pose[i] = coords[i];
    variant.frames.push(frame);
    stats.mobBuilds++;
    return frame;
  }
  function draw(v, start, contexts, play) {
    if (baking || start + 10 > v.byteLength || !types.has(v.getUint8(start + 5))) return 0;
    const ctx = contexts[0];
    if (
      ctx?.canvas.id !== 'canvas' ||
      ctx.globalAlpha !== 1 ||
      ctx.lineCap !== 'round' ||
      ctx.globalCompositeOperation !== 'source-over' ||
      !ctx.imageSmoothingEnabled
    )
      return 0;
    let p = start,
      saved = false;
    outer: while (p + 10 <= v.byteLength && v.getUint8(p) === 3) {
      const group = types.get(v.getUint8(p + 5));
      if (!group) break;
      for (let i = 0; i < group.length; i++) {
        const s = group[i];
        if (
          p + s.size > v.byteLength ||
          v.getUint8(p + s.size - 5) !== 4 ||
          v.getUint8(p + s.size - 10) !== 14 ||
          v.getUint8(p + s.base - 5) !== 6
        )
          continue;
        const j = p + s.base,
          a = v.getFloat32(j, true),
          b = v.getFloat32(j + 4, true);
        const len2 = a * a + b * b;
        if (
          !(len2 > 0.0025 && len2 <= 5.76) ||
          v.getFloat32(j + 8, true) !== -b ||
          v.getFloat32(j + 12, true) !== a
        )
          continue;
        const x = v.getFloat32(j + 16, true),
          y = v.getFloat32(j + 20, true);
        if (!Number.isFinite(x + y)) break outer;
        const key = v.getUint32(p + s.color, true) ^ (s.spot ? v.getUint32(p + s.spot, true) : 0);
        let variant = s.variants.get(key);
        if (!variant || !equal(v, p, s, variant.ref)) {
          if (!budget) continue;
          variant = register(v, p, s, key);
          if (!variant) continue;
          // One-off flashes are cheaper to draw directly. Only admit a
          // variant to the raster cache after a second verified occurrence.
          break outer;
        }
        const scale = Math.sqrt(len2),
          radius = s.radius,
          extent = radius * scale * 1.42;
        if (
          x + extent < 0 ||
          x - extent > ctx.canvas.width ||
          y + extent < 0 ||
          y - extent > ctx.canvas.height
        )
          stats.mobCulled++;
        else {
          let claws;
          if (s.split) {
            const count = normalize(v, p, s, a, b, x, y, len2, true);
            claws = find(variant.claws.frames, count, 1 / scale);
            if (!claws && budget) claws = bake(v, p, s, variant.claws, count, contexts, play, true);
            if (!claws) {
              stats.mobMisses++;
              break outer;
            }
          }
          const n = normalize(v, p, s, a, b, x, y, len2, false);
          let frame = find(variant.frames, n, 1 / scale);
          if (frame) stats.mobHits++;
          else {
            if (!budget) {
              stats.mobMisses++;
              break outer;
            }
            frame = bake(v, p, s, variant, n, contexts, play, false);
            if (!frame || (claws && claws.variant !== variant.claws)) break outer;
          }
          if (!saved) {
            ctx.save();
            saved = true;
          }
          ctx.setTransform(a, b, -b, a, x, y);
          if (claws) ctx.drawImage(claws.canvas, -radius, -radius, radius * 2, radius * 2);
          ctx.drawImage(frame.canvas, -radius, -radius, radius * 2, radius * 2);
        }
        p += s.size;
        continue outer;
      }
      break;
    }
    if (saved) ctx.restore();
    if (p > start) ctx.beginPath();
    return p - start;
  }
  // Two native fills in double save/restore scopes (e.g. Sticks). Each
  // resets its own transform and paints, so share the outer state only.
  const pairOffsets = [0, 5, 10, 18, 47, 57, 65, 75, 80, 85, 90];
  const pairCodes = [3, 3, 21, 6, 10, 21, 10, 14, 4, 14, 4];
  function pairs(v, start, ctx, paths, color) {
    if (ctx?.canvas.id !== 'canvas') return 0;
    let p = start;
    outer: while (p + 95 <= v.byteLength) {
      for (let i = 0; i < pairOffsets.length; i++) {
        const at = p + pairOffsets[i];
        if (v.getUint8(at) !== pairCodes[i] || v.getUint32(at + 1, true) !== 0) break outer;
      }
      const first = paths[v.getUint32(p + 52, true)],
        second = paths[v.getUint32(p + 70, true)];
      if (!first || !second) break;
      const a = v.getFloat32(p + 23, true),
        b = v.getFloat32(p + 27, true),
        c = v.getFloat32(p + 31, true),
        d = v.getFloat32(p + 35, true),
        x = v.getFloat32(p + 39, true),
        y = v.getFloat32(p + 43, true);
      if (!Number.isFinite(a + b + c + d + x + y)) break;
      if (p === start) ctx.save();
      ctx.setTransform(a, b, c, d, x, y);
      ctx.fillStyle = color(v.getUint8(p + 15), v.getUint8(p + 16), v.getUint8(p + 17));
      ctx.fill(first, v.getUint8(p + 56) & 1 ? 'nonzero' : 'evenodd');
      ctx.fillStyle = color(v.getUint8(p + 62), v.getUint8(p + 63), v.getUint8(p + 64));
      ctx.fill(second, v.getUint8(p + 74) & 1 ? 'nonzero' : 'evenodd');
      stats.pathPairs++;
      p += 95;
    }
    if (p !== start) {
      ctx.restore();
      ctx.beginPath();
    }
    return p - start;
  }
  // Native shadows are already cached images. Collapse a sequence of
  // save / alpha / scale / crop / beginPath / restore into one scope.
  function shadows(v, start, contexts) {
    const ctx = contexts[0];
    if (ctx?.canvas.id !== 'canvas' || ctx.globalCompositeOperation !== 'source-over') return 0;
    let p = start;
    while (p + 94 <= v.byteLength) {
      if (
        v.getUint32(p, true) !== 3 ||
        v.getUint8(p + 4) ||
        v.getUint32(p + 5, true) !== 25 ||
        v.getUint8(p + 9) ||
        v.getUint32(p + 14, true) !== 6 ||
        v.getUint8(p + 18) ||
        v.getUint32(p + 43, true) !== 36 ||
        v.getUint8(p + 47) ||
        v.getUint32(p + 84, true) !== 14 ||
        v.getUint8(p + 88) ||
        v.getUint32(p + 89, true) !== 4 ||
        v.getUint8(p + 93)
      )
        break;
      const source = contexts[v.getUint32(p + 48, true)]?.canvas;
      const alpha = v.getFloat32(p + 10, true),
        scale = v.getFloat32(p + 19, true);
      const x = v.getFloat32(p + 35, true),
        y = v.getFloat32(p + 39, true);
      const side = v.getFloat32(p + 60, true);
      if (
        !source ||
        source === ctx.canvas ||
        !(scale > 0 && scale < 5 && alpha >= 0 && alpha <= 1 && side > 0) ||
        !Number.isFinite(x + y) ||
        v.getFloat32(p + 23, true) !== 0 ||
        v.getFloat32(p + 27, true) !== 0 ||
        v.getFloat32(p + 31, true) !== scale ||
        v.getFloat32(p + 52, true) !== 0 ||
        v.getFloat32(p + 56, true) !== 0 ||
        v.getFloat32(p + 64, true) !== side ||
        v.getFloat32(p + 68, true) !== -60 ||
        v.getFloat32(p + 72, true) !== -60 ||
        v.getFloat32(p + 76, true) !== 120 ||
        v.getFloat32(p + 80, true) !== 120
      )
        break;
      if (p === start) {
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
      }
      const r = 60 * scale;
      if (x + r >= 0 && x - r <= ctx.canvas.width && y + r >= 0 && y - r <= ctx.canvas.height) {
        ctx.globalAlpha = alpha;
        ctx.drawImage(source, 0, 0, side, side, x - r, y - r, r * 2, r * 2);
      }
      p += 94;
      stats.shadows++;
    }
    if (p !== start) {
      ctx.restore();
      ctx.beginPath();
    }
    return p - start;
  }
  return {
    begin(late = false) {
      tick++;
      // Keep all hits. Misses on an already late frame go straight to
      // native vector drawing without paying to prepare the next frame.
      budget = late ? 0 : 4;
      if (late) stats.deferredBatches++;
    },
    draw,
    invalidate,
    pairs,
    shadows,
  };
}
