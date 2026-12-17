// Split validated native groups into a rigid body and independently
// transformed strokes or ellipses. Keep all-or-nothing fallback: even the
// last limb must pass validation before emitting the first instance.
export function createDirectParts(stats, emit, body, order) {
  const parts = new Float64Array(32 * 12);
  const buffer = new Uint8Array(1024);
  const views = new Map();
  stats.directPartBodies = stats.directLegs = stats.directWingsDrawn = 0;
  function rigid(size, contexts, play, mobs) {
    let view = views.get(size);
    if (!view) views.set(size, (view = new DataView(buffer.buffer, 0, size)));
    return mobs.rigid(view, contexts, play);
  }
  return function partsOf(ops, contexts, play, mobs, tail) {
    const { codes: c, offsets: o, size, view: r, data } = ops;
    if (size > buffer.length || !mobs.rigid) return false;
    const f = (j) => r.getFloat32(j, true);
    const j = ops.base,
      a = f(j),
      b = f(j + 4),
      x = f(j + 16),
      y = f(j + 20);
    if (
      !(a * a + b * b > 0) ||
      f(j + 8) !== -b ||
      f(j + 12) !== a ||
      !Number.isFinite(a + b + x + y)
    )
      return false;
    let n = 0,
      t,
      kind;
    if (ops.split && !ops.inherit && !tail) {
      // discover() validated both ellipse/fill sequences and their alpha.
      const i = c.length - 13;
      const color = o[i + 1] + 5,
        alpha = f(o[i] + 5);
      if (c[0] !== 3 || !(alpha >= 0 && alpha <= 1)) return false;
      for (let k = i + 3; k <= i + 7; k += 4) {
        const m = o[k] + 5,
          e = o[k + 1] + 5;
        const u = f(m),
          w = f(m + 4),
          rx = f(e + 8),
          ry = f(e + 12),
          angle = f(e + 16);
        if (
          f(m + 8) !== -w ||
          f(m + 12) !== u ||
          !(rx > 0 && ry > 0) ||
          !(u * u + w * w > 0) ||
          f(e + 20) !== 0 ||
          !(Math.abs(f(e + 24) - Math.PI * 2) < 1e-5) ||
          r.getUint8(e + 28) & 1
        )
          return false;
        const cos = Math.cos(angle),
          sin = Math.sin(angle);
        const dx = u * cos - w * sin,
          dy = w * cos + u * sin;
        const l = n * 12;
        parts[l] = dx * rx;
        parts[l + 1] = dy * rx;
        parts[l + 2] = -dy * ry;
        parts[l + 3] = dx * ry;
        parts[l + 4] = f(m + 16) + u * f(e) - w * f(e + 4);
        parts[l + 5] = f(m + 20) + w * f(e) + u * f(e + 4);
        if (
          !Number.isFinite(
            parts[l] + parts[l + 1] + parts[l + 2] + parts[l + 3] + parts[l + 4] + parts[l + 5],
          )
        )
          return false;
        parts[l + 6] = r.getUint8(color) / 255;
        parts[l + 7] = r.getUint8(color + 1) / 255;
        parts[l + 8] = r.getUint8(color + 2) / 255;
        parts[l + 9] = 0;
        parts[l + 10] = alpha;
        n++;
      }
      buffer.set(data.subarray(0, ops.split));
      buffer.set(data.subarray(size - 10), ops.split);
      t = rigid(ops.split + 10, contexts, play, mobs);
      kind = 7;
    } else {
      let i = tail ? 0 : 1;
      if (
        (!tail && c[0] !== 3) ||
        c[i] !== 33 ||
        c[i + 1] !== 45 ||
        c[i + 2] !== 22 ||
        c[i + 3] !== 14 ||
        c[i + 4] !== 6 ||
        o[i + 4] + 5 !== j ||
        contexts[0].lineCap !== 'round'
      )
        return false;
      const radius = f(o[i] + 5) * Math.sqrt(a * a + b * b) * 0.5,
        color = o[i + 2] + 5;
      i += 5;
      while (c[i] === 26 && c[i + 1] === 28 && c[i + 2] === 9) {
        if (n >= 32) return false;
        const q = o[i + 1] + 5;
        if (f(o[i] + 5) !== 0 || f(o[i] + 9) !== 0) return false;
        const dx = f(q + 8),
          dy = f(q + 12),
          l2 = dx * dx + dy * dy;
        const u = (f(q) * dx + f(q + 4) * dy) / l2,
          w = (f(q + 4) * dx - f(q) * dy) / l2;
        // A monotone, shallow quadratic has one nearby root. Leave
        // loops, sharp bends and degenerate paths to the native pen.
        if (
          !(
            u >= 0.45 &&
            u <= 0.81 &&
            Math.abs(w) <= 0.16 &&
            radius > 0 &&
            radius * radius <= 0.01 * l2 * (a * a + b * b)
          )
        )
          return false;
        const l = n * 12;
        parts[l] = a * dx - b * dy;
        parts[l + 1] = b * dx + a * dy;
        parts[l + 2] = u;
        parts[l + 3] = w;
        parts[l + 4] = x;
        parts[l + 5] = y;
        parts[l + 6] = radius;
        parts[l + 7] = r.getUint8(color) / 255;
        parts[l + 8] = r.getUint8(color + 1) / 255;
        parts[l + 9] = r.getUint8(color + 2) / 255;
        parts[l + 10] = 1;
        n++;
        i += 3;
        if (c[i] !== 14) break;
        if (c[i + 1] !== 26) return false;
        i++;
      }
      if (!n || c[i] !== 21 || (c[i + 1] !== 6 && c[i + 1] !== 14)) return false;
      // Balance the body's independent commands; the decoder owns the
      // outer restore for an attached tail.
      buffer[0] = 3;
      buffer.fill(0, 1, 5);
      let start = 5;
      if (c[i + 1] === 14) {
        buffer.set(data.subarray(j - 5, j + 24), 5);
        start += 29;
      }
      buffer.set(data.subarray(o[i]), start);
      t = rigid(start + size - o[i], contexts, play, mobs);
      kind = 6;
    }
    if (!t) return false;
    order();
    if (kind === 7) body(t.frame, t.a, t.b, t.x, t.y, false);
    for (let l = 0; l < n * 12; l += 12) {
      emit(
        parts[l],
        parts[l + 1],
        parts[l + 2],
        parts[l + 3],
        parts[l + 4],
        parts[l + 5],
        parts[l + 6],
        parts[l + 7],
        parts[l + 8],
        parts[l + 9],
        parts[l + 10],
        kind,
      );
    }
    if (kind === 6) {
      body(t.frame, t.a, t.b, t.x, t.y, false);
      stats.directLegs += n;
    } else stats.directWingsDrawn += n;
    stats.directPartBodies++;
    return true;
  };
}
