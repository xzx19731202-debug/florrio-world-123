import { createMobPrograms } from './mob-programs.mjs';

// Persistent cache for the native creature layer. Both pixel storage and
// the number of Canvas contexts are bounded independently of the viewport.
export function createMobCache(
  document,
  stats,
  limit = 12 * 1024 * 1024,
  compile = createMobPrograms,
) {
  const programs = compile(),
    types = new Map(),
    frames = [],
    tracked = new Map();
  const coords = new Float32Array(programs.poseLimit),
    layouts = [];
  let cursor = 0;
  const tiers = [32, 48, 64, 96, 128, 192, 256, 384, 512, 768];
  // Reserve capacity for the opposite zoom. Any tier can borrow the
  // remaining pixels. Returning to ET must not evict hundreds of small
  // surfaces to fit a handful of close-ups (or vice versa).
  const reserve = [48, 72, 60, 52, 52, 60, 28, 16, 10, 0];
  const counts = new Uint16Array(tiers.length);
  const spare = Math.max(0, limit - tiers.reduce((total, w, i) => total + w * w * reserve[i], 0));
  let borrowed = 0,
    nextPressureRelease = 0;
  let pixels = 0,
    tick = 0,
    budget = 0,
    baking = false,
    now = 0,
    nextSweep = 0,
    work = 0,
    registrations = 0,
    discoveries = 0,
    remainingPixels = 0;
  Object.assign(stats, {
    mobHits: 0,
    mobBuilds: 0,
    mobCulled: 0,
    mobMisses: 0,
    shadows: 0,
    mobCreated: 0,
    mobRecycled: 0,
    pathRunFills: 0,
    pathRunBytes: 0,
    pathPairs: 0,
    deferredBatches: 0,
    mobPixels: 0,
    mobSurfaces: 0,
    mobPeakPixels: 0,
    mobPeakSurfaces: 0,
    mobEvicted: 0,
    mobDeferred: 0,
    mobPrograms: 0,
    mobProgramBytes: 0,
    mobInvalidated: 0,
    mobTierFallbacks: 0,
    mobOverlayHits: 0,
    shadowRuns: 0,
    shadowAlphaWrites: 0,
  });

  // Native fades restore alpha between fills, then immediately write the
  // next alpha. Leave the final restore in the stream. Each path keeps its
  // own winding rule and opacity, including intersections with older fills.
  function fills(v, start, ctx, paths, color) {
    let p = start,
      lastRgb = -1,
      lastAlpha = -1;
    while (
      p + 36 <= v.byteLength &&
      v.getUint8(p) === 25 &&
      v.getUint32(p + 1, true) === 0 &&
      v.getUint8(p + 9) === 25 &&
      v.getUint32(p + 10, true) === 0 &&
      v.getUint8(p + 18) === 21 &&
      v.getUint32(p + 19, true) === 0 &&
      v.getUint8(p + 26) === 10 &&
      v.getUint32(p + 27, true) === 0
    ) {
      const alpha = v.getFloat32(p + 14, true);
      const path = paths[v.getUint32(p + 31, true)];
      if (!path || !(alpha >= 0 && alpha <= 1)) break;
      const rgb = v.getUint32(p + 22, false);
      if (rgb !== lastRgb) {
        ctx.fillStyle = color(rgb >> 16, (rgb >> 8) & 255, rgb & 255);
        lastRgb = rgb;
      }
      if (alpha !== lastAlpha) {
        ctx.globalAlpha = alpha;
        lastAlpha = alpha;
      }
      ctx.fill(path, v.getUint8(p + 35) & 1 ? 'nonzero' : 'evenodd');
      p += 36;
    }
    stats.pathRunFills += (p - start) / 36;
    return p - start;
  }
  function append(v, start, id, path) {
    const length = programs.append(v, start, id, path);
    stats.pathRunBytes += length;
    return length;
  }

  function detach(frame) {
    if (!frame.variant) return;
    const list = frame.variant.frames;
    list.splice(list.indexOf(frame), 1);
    frame.variant = null;
    frame.used = now;
  }
  function discard(frame) {
    const index = frames.indexOf(frame);
    if (index < 0) return;
    detach(frame);
    frames.splice(index, 1);
    const size = frame.width * frame.width;
    if (counts[frame.tier]-- > reserve[frame.tier]) borrowed -= size;
    pixels -= size;
    frame.canvas.oncontextlost = null;
    frame.canvas.width = 0;
    stats.mobPixels = pixels;
    stats.mobSurfaces = frames.length;
    stats.mobEvicted++;
  }
  function retire(variant) {
    variant.owner.delete(variant.key);
    stats.mobProgramBytes -= variant.ref.byteLength;
    for (const id of variant.paths) {
      const set = tracked.get(id);
      set.delete(variant);
      if (!set.size) tracked.delete(id);
    }
    for (const part of [variant, variant.overlay]) {
      if (part) while (part.frames.length) detach(part.frames.at(-1));
    }
  }
  function invalidate(id, op, v, p) {
    const set = tracked.get(id);
    if (set)
      for (const variant of set) {
        retire(variant);
        stats.mobInvalidated++;
      }
    programs.edit(id, op, v, p);
  }
  // Cooldown avoids repeated eviction during ET toggles. Release a few
  // inactive surfaces per sweep, never empty the pool on a camera change.
  function sweep() {
    nextSweep = now + 250;
    // Commands retain copied bytes and path dependencies even after their
    // last raster was reused. Inspect one layout per sweep, not the scene.
    if (layouts.length) {
      const shape = layouts[cursor++ % layouts.length];
      for (const entry of shape.variants.values()) {
        if (now - entry.used > 45000 && !entry.frames.length && !entry.overlay?.frames.length)
          retire(entry);
      }
    }
    let count = 4;
    for (let i = frames.length - 1; i >= 0 && count; i--) {
      const f = frames[i];
      if (now - f.used > (f.variant ? 30000 : 10000)) {
        discard(f);
        count--;
      }
    }
  }
  function acquire(width) {
    const size = width * width;
    if (size > limit) return;
    let oldest, same;
    for (const f of frames) {
      if (f.tick === tick) continue;
      if (!oldest || f.used < oldest.used) oldest = f;
      if (
        f.width === width &&
        (!same ||
          (!f.variant && same.variant) ||
          (!!f.variant === !!same.variant && f.used < same.used))
      )
        same = f;
    }
    const tier = tiers.indexOf(width),
      loan = counts[tier] >= reserve[tier];
    const full = pixels + size > limit || frames.length >= 448 || (loan && borrowed + size > spare);
    if (
      same &&
      (!same.variant ||
        now - same.used > 8000 ||
        (full && (now - same.used > 2500 || limit < 2 * size)))
    ) {
      detach(same);
      stats.mobRecycled++;
      return same;
    }
    if (full) {
      // One release at most per attempt. If all candidates are hot, use
      // the previous tier or the original path until the working set cools.
      if (!oldest || now - oldest.used < 10000 || now < nextPressureRelease) return;
      if (loan && counts[oldest.tier] <= reserve[oldest.tier]) return;
      nextPressureRelease = now + 250;
      discard(oldest);
      if (pixels + size > limit || (loan && borrowed + size > spare)) return;
    }
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = width;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    if (loan) borrowed += size;
    counts[tier]++;
    const frame = {
      tier,
      canvas,
      ctx,
      width,
      pose: new Float32Array(128),
      unscoped: false,
      variant: null,
      used: now,
      tick,
    };
    canvas.oncontextlost = () => discard(frame);
    pixels += size;
    frames.push(frame);
    stats.mobPeakPixels = Math.max(stats.mobPeakPixels, pixels);
    stats.mobPeakSurfaces = Math.max(stats.mobPeakSurfaces, frames.length);
    stats.mobCreated++;
    stats.mobPixels = pixels;
    stats.mobSurfaces = frames.length;
    return frame;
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
    if (!registrations || stats.mobProgramBytes + s.size > 2 * 1024 * 1024) {
      registrations = 0;
      return;
    }
    for (let i = 0; i < s.codes.length; i++) {
      const at = p + s.offsets[i];
      if (v.getUint8(at) !== s.codes[i] || v.getUint32(at + 1, true)) return;
    }
    // A colliding color/geometry key must not continually expel a hot
    // pose. Preserve the first variant and promote a different matching
    // packet through a secondary hash of its fixed fields.
    const old = s.variants.get(key);
    if (old) retire(old);
    if (s.variants.size >= 64) {
      let oldest;
      for (const entry of s.variants.values())
        if (!oldest || entry.used < oldest.used) oldest = entry;
      retire(oldest);
    }
    const ref = new DataView(v.buffer.slice(v.byteOffset + p, v.byteOffset + p + s.size));
    const entry = {
      key,
      ref,
      owner: s.variants,
      used: now,
      frames: [],
      overlay: s.split ? { frames: [] } : null,
      paths: new Set(s.refs.map((j) => ref.getUint32(j, true))),
    };
    for (const id of entry.paths) {
      if (!tracked.has(id)) tracked.set(id, new Set());
      tracked.get(id).add(entry);
    }
    s.variants.set(key, entry);
    stats.mobProgramBytes += s.size;
    registrations--;
  }
  function keyOf(v, p, s) {
    return (
      Math.imul(v.getUint32(p + s.color, true), 16777619) ^
      v.getUint32(p + s.detail, true) ^
      Math.imul(v.getUint32(p + s.extra, true), 0x9e3779b1)
    );
  }
  function secondaryKey(v, p, s) {
    let hash = 0;
    for (let i = 0; i < s.ranges.length; i += 2) {
      for (let j = s.ranges[i]; j < s.ranges[i + 1]; j++)
        hash = Math.imul(hash ^ v.getUint8(p + j), 16777619);
    }
    // Keep this index disjoint from the signed 32-bit primary key.
    return 4294967296 + hash;
  }
  function learn(v, p, op) {
    if (!discoveries) return;
    const s = programs.discover(v, p);
    if (!s) return;
    let group = types.get(op);
    if (!group) types.set(op, (group = []));
    if (group.length >= 16) {
      let i = 0;
      for (let j = 1; j < group.length; j++) if (group[j].used < group[i].used) i = j;
      if (now - group[i].used < 2000) return;
      for (const entry of group[i].variants.values()) retire(entry);
      layouts.splice(layouts.indexOf(group[i]), 1);
      group.splice(i, 1);
    }
    s.used = now;
    group.push(s);
    layouts.push(s);
    stats.mobPrograms++;
    discoveries--;
    register(v, p, s, keyOf(v, p, s));
    return s;
  }

  // Convert positions to the body's coordinate system. Independently
  // animated groups do not need the Cartesian product of all their poses.
  function normalize(v, p, s, a, b, x, y, len2, second) {
    let n = 0;
    for (const offset of s.pose)
      if (!s.split || offset >= s.split === second) coords[n++] = v.getFloat32(p + offset, true);
    for (const offset of s.matrices) {
      if (offset === s.base || (s.split && offset >= s.split !== second)) continue;
      const j = p + offset;
      for (let k = 0; k < 24; k += 8) {
        const u = v.getFloat32(j + k, true) - (k === 16 ? x : 0),
          w = v.getFloat32(j + k + 4, true) - (k === 16 ? y : 0);
        const factor = (k === 16 ? 1 : 40) / len2;
        coords[n++] = (a * u + b * w) * factor;
        coords[n++] = (a * w - b * u) * factor;
      }
    }
    return n;
  }

  function bake(v, p, s, part, n, contexts, play, second, scale, rigid) {
    const { data, view } = s;
    const from = second ? s.split : 0,
      to = s.split && !second ? s.split : s.size;
    data.set(new Uint8Array(v.buffer, v.byteOffset + p, s.size));
    let t = 0;
    for (const offset of s.pose) if (offset >= from && offset < to) t++;
    for (const j of s.matrices) {
      if (j < from || j >= to) continue;
      for (let k = 0; k < 6; k++) {
        const value = j === s.base ? +(k === 0 || k === 3) : coords[t++] / (k < 4 ? 40 : 1);
        view.setFloat32(j + k * 4, value, true);
      }
    }
    const box = programs.bounds(s, from, to);
    if (!box) return;
    const projected = box.side * scale;
    const maxSide = rigid ? 768 : 512;
    if (projected > maxSide) return;
    let width = maxSide;
    for (const tier of tiers)
      if (tier <= maxSide && tier >= projected * (rigid ? 1 : 1.35)) {
        width = tier;
        break;
      }
    if (width * width > remainingPixels) return;
    const frame = acquire(width);
    if (!frame) return;
    remainingPixels -= width * width;
    // A one-pixel gutter prevents bilinear filtering from clipping edges.
    const density = (width - 2) / box.side;
    frame.side = width / density;
    frame.x = box.x - 1 / density;
    frame.y = box.y - 1 / density;
    frame.extent =
      Math.SQRT2 *
      Math.max(
        Math.abs(frame.x),
        Math.abs(frame.y),
        Math.abs(frame.x + frame.side),
        Math.abs(frame.y + frame.side),
      );
    for (const j of s.matrices) {
      if (j < from || j >= to) continue;
      for (let k = 0; k < 6; k++) {
        const offset = k === 4 ? frame.x : k === 5 ? frame.y : 0;
        view.setFloat32(j + k * 4, (view.getFloat32(j + k * 4, true) - offset) * density, true);
      }
    }
    const ctx = frame.ctx;
    if (frame.unscoped) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.lineJoin = 'miter';
      ctx.lineWidth = 1;
    }
    ctx.clearRect(0, 0, width, width);
    ctx.lineCap = 'round';
    const start = from ? from - 5 : 0;
    if (from) {
      if (s.inherit) {
        ctx.lineJoin = 'round';
        ctx.lineWidth = view.getFloat32(s.inherit, true);
      }
      data.copyWithin(start, 0, 5);
    }
    if (to < s.size) data.copyWithin(to, s.size - 10);
    const original = contexts[0];
    contexts[0] = ctx;
    baking = true;
    try {
      // A private pose surface cannot affect the main paint stack.
      // Only elide the outer save pair for an independently validated
      // group with no clipping or nested state. Keep its final beginPath.
      frame.unscoped = !!document.createTileCanvas && s.flat;
      const trim = frame.unscoped ? 5 : 0;
      play(start + trim, (to < s.size ? to + 10 : to) - start - 2 * trim, 0, 0, data);
    } finally {
      contexts[0] = original;
      baking = false;
    }
    frame.version = (frame.version || 0) + 1;
    frame.canvas.sceneVersion = frame.version;
    frame.variant = part;
    // Grow only surfaces which actually cache a large group. Keep that
    // allocation while the surface is recycled between variants.
    if (n > frame.pose.length) frame.pose = new Float32Array(coords.length);
    for (let i = 0; i < n; i++) frame.pose[i] = coords[i];
    part.frames.push(frame);
    stats.mobBuilds++;
    return frame;
  }
  function resolve(v, p, s, part, n, contexts, play, second, scale, rigid = false) {
    const list = part.frames,
      error = 0.85 / scale;
    let best,
      index = 0,
      score = Infinity;
    outer: for (let i = 0; i < list.length; i++) {
      const f = list[i];
      for (let j = 0; j < n; j++) if (!(Math.abs(f.pose[j] - coords[j]) <= error)) continue outer;
      const ratio = f.width / (scale * f.side);
      // Overlapping bands retain a good tier through small zoom changes.
      if (
        (ratio >= 0.99 && (ratio <= 2.6 || f.width === 32)) ||
        (ratio >= 0.97 && f.width === 512)
      ) {
        best = f;
        index = i;
        score = 0;
        break;
      }
      const cost = ratio < 1 ? 1 / ratio : ratio;
      if (cost < score && ratio >= 0.72) {
        score = cost;
        best = f;
        index = i;
      }
    }
    // Pin the fallback before admission. A larger tier may not fit and
    // must never evict the very surface this draw is about to use.
    if (best) best.tick = tick;
    if (score && budget && !(rigid && best && best.width >= scale * best.side)) {
      const start = performance.now();
      if (!work || start - work < 0.65) {
        if (!work) work = start;
        budget--;
        const frame = bake(v, p, s, part, n, contexts, play, second, scale, rigid);
        if (frame) {
          frame.used = now;
          frame.tick = tick;
          return frame;
        }
      } else budget = 0;
    }
    if (!best) {
      stats.mobDeferred++;
      return;
    }
    if (index) {
      const current = list.indexOf(best);
      if (current > 0) {
        list[current] = list[0];
        list[0] = best;
      }
    }
    if (score) stats.mobTierFallbacks++;
    best.used = now;
    best.tick = tick;
    if (second) stats.mobOverlayHits++;
    else stats.mobHits++;
    return best;
  }

  // Rigid subprograms retain the same path dependencies, pixel limits and
  // invalidation as whole creatures. Use a separate layout bucket because
  // the input is just the balanced body, with no animated strokes attached.
  function rigid(v, contexts, play) {
    const op = 256 + v.getUint8(5);
    let s, variant;
    const group = types.get(op);
    if (group)
      for (const layout of group) {
        if (layout.size !== v.byteLength || layout.split) continue;
        const hit = layout.variants.get(keyOf(v, 0, layout));
        if (!hit || !equal(v, 0, layout, hit.ref)) continue;
        s = layout;
        variant = hit;
        break;
      }
    if (!s) {
      s = learn(v, 0, op);
      if (!s || s.split) return;
      variant = s.variants.get(keyOf(v, 0, s));
      if (!variant) return;
    }
    const j = s.base,
      a = v.getFloat32(j, true),
      b = v.getFloat32(j + 4, true);
    const len2 = a * a + b * b,
      x = v.getFloat32(j + 16, true),
      y = v.getFloat32(j + 20, true);
    if (
      !(len2 > 0 && len2 <= 144) ||
      v.getFloat32(j + 8, true) !== -b ||
      v.getFloat32(j + 12, true) !== a ||
      !Number.isFinite(x + y)
    )
      return;
    s.used = variant.used = now;
    const n = normalize(v, 0, s, a, b, x, y, len2, false);
    const frame = resolve(v, 0, s, variant, n, contexts, play, false, Math.sqrt(len2), true);
    if (frame) return { frame, a, b, x, y };
  }

  function paint(ctx, f) {
    ctx.drawImage(f.canvas, f.x, f.y, f.side, f.side);
  }
  function draw(v, start, contexts, play, bodies) {
    if (baking || start + 10 > v.byteLength) return 0;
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
      saved = false,
      queued = false,
      visible = 0;
    outer: while (p + 10 <= v.byteLength && v.getUint8(p) === 3) {
      const op = v.getUint8(p + 5);
      if (
        op !== 3 &&
        op !== 6 &&
        op !== 14 &&
        op !== 21 &&
        op !== 22 &&
        op !== 25 &&
        op !== 33 &&
        op !== 45
      )
        break;
      const group = types.get(op);
      if (group)
        for (let i = 0; i < group.length; i++) {
          const s = group[i];
          if (
            p + s.size > v.byteLength ||
            v.getUint8(p + s.size - 5) !== 4 ||
            v.getUint8(p + s.size - 10) !== 14 ||
            v.getUint8(p + s.base - 5) !== 6
          )
            continue;
          let key = keyOf(v, p, s);
          let variant = s.variants.get(key);
          if (variant && !equal(v, p, s, variant.ref)) {
            key = secondaryKey(v, p, s);
            variant = s.variants.get(key);
            if (variant && !equal(v, p, s, variant.ref)) variant = null;
          }
          if (!variant) {
            if (!registrations) break outer;
            const before = registrations;
            register(v, p, s, key);
            if (before !== registrations) break outer;
            continue;
          }
          const j = p + s.base,
            a = v.getFloat32(j, true),
            b = v.getFloat32(j + 4, true),
            len2 = a * a + b * b;
          if (
            !(len2 > 0 && len2 <= 16) ||
            v.getFloat32(j + 8, true) !== -b ||
            v.getFloat32(j + 12, true) !== a
          )
            break outer;
          const x = v.getFloat32(j + 16, true),
            y = v.getFloat32(j + 20, true);
          if (!Number.isFinite(x + y)) break outer;
          s.used = variant.used = now;
          const scale = Math.sqrt(len2);
          const count = normalize(v, p, s, a, b, x, y, len2, false);
          const body = resolve(v, p, s, variant, count, contexts, play, false, scale);
          let overlay;
          if (s.split && body) {
            const n = normalize(v, p, s, a, b, x, y, len2, true);
            overlay = resolve(v, p, s, variant.overlay, n, contexts, play, true, scale);
          }
          if (!body || (s.split && !overlay)) {
            stats.mobMisses++;
            break outer;
          }
          const extent = Math.max(body.extent, overlay?.extent ?? 0) * scale;
          if (
            x + extent < 0 ||
            x - extent > ctx.canvas.width ||
            y + extent < 0 ||
            y - extent > ctx.canvas.height
          )
            stats.mobCulled++;
          else {
            if (!saved && !bodies?.preservesState) {
              ctx.save();
              saved = true;
            }
            if (bodies && visible === bodies.threshold) queued = bodies.start(ctx);
            visible++;
            if (queued) {
              bodies.add(body, a, b, x, y, false);
              if (overlay) bodies.add(overlay, a, b, x, y, false);
            } else {
              ctx.setTransform(a, b, -b, a, x, y);
              paint(ctx, body);
              if (overlay) paint(ctx, overlay);
            }
          }
          p += s.size;
          if (visible >= 4096) break outer;
          continue outer;
        }
      if (registrations && p === start) learn(v, p, op);
      break;
    }
    if (queued) bodies.end(ctx);
    if (bodies && visible >= 320) bodies.note(ctx, visible);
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
  function shadows(v, start, contexts, rects) {
    const ctx = contexts[0];
    if (ctx?.canvas.id !== 'canvas' || ctx.globalCompositeOperation !== 'source-over') return 0;
    let p = start,
      alphaSet = -1,
      queued = false,
      visible = 0;
    while (p + 94 <= v.byteLength && visible < 8192) {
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
      if (p === start && !rects?.preservesState) {
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
      }
      if (rects?.capture) rects.capture(v, p, source, side, x, y, scale, alpha);
      const r = 60 * scale;
      if (x + r >= 0 && x - r <= ctx.canvas.width && y + r >= 0 && y - r <= ctx.canvas.height) {
        if (rects && visible === rects.threshold) queued = rects.start(ctx, 1);
        visible++;
        if (queued)
          rects.add(
            source,
            v.getUint32(p + 48, true),
            side,
            side,
            x - r,
            y - r,
            r * 2,
            r * 2,
            alpha,
          );
        else {
          if (alphaSet !== alpha) {
            ctx.globalAlpha = alphaSet = alpha;
            stats.shadowAlphaWrites++;
          }
          ctx.drawImage(source, 0, 0, side, side, x - r, y - r, r * 2, r * 2);
        }
      }
      p += 94;
      stats.shadows++;
    }
    if (p !== start) {
      if (queued) rects.end(ctx);
      stats.shadowRuns++;
      if (!rects?.preservesState) ctx.restore();
      ctx.beginPath();
    }
    return p - start;
  }

  return {
    begin(late = false, time = performance.now()) {
      tick++;
      now = time;
      work = 0;
      // A slow device must still be able to warm its cache. Discovery and
      // admission are separate, so new shapes do not monopolise raster work.
      budget = late ? 1 : 4;
      remainingPixels = stats.motionState === 'ready' ? 768 ** 2 : late ? 262144 : 524288;
      registrations = 24;
      discoveries = 6;
      if (now >= nextSweep) sweep();
      if (late) stats.deferredBatches++;
    },
    fills,
    append,
    rigid,
    insideCell: programs.insideCell,
    bounds: programs.bounds,
    discover: programs.discover,
    draw,
    invalidate,
    pairs,
    shadows,
  };
}
