// Compile reusable, self-contained draws from the native instruction stream.
// There is no creature-id switch. A new species built from these primitives
// goes through the same validation, sizing and eviction as an existing one.
export function createMobPrograms() {
  // Large thorn rings can have 69 transforms. Keep both scratch arrays bounded.
  const poseLimit = 768;
  const sizes = new Uint8Array(46);
  for (const [op, size] of Object.entries({
    3: 5,
    4: 5,
    6: 29,
    8: 5,
    9: 5,
    10: 10,
    11: 9,
    12: 5,
    13: 9,
    14: 5,
    15: 5,
    16: 21,
    19: 21,
    20: 21,
    21: 8,
    22: 8,
    25: 9,
    26: 13,
    27: 13,
    28: 21,
    29: 29,
    30: 37,
    31: 26,
    32: 34,
    33: 9,
    45: 6,
  }))
    sizes[op] = size;
  const codes = new Uint8Array(384),
    offsets = new Uint16Array(384);
  const paths = new Map();
  // Track conservative bounds as the native Path2D is constructed. Never
  // read pixels back from the GPU. Missing or edited paths cannot be reused.
  function point(box, x, y) {
    box.left = Math.min(box.left, x);
    box.right = Math.max(box.right, x);
    box.top = Math.min(box.top, y);
    box.bottom = Math.max(box.bottom, y);
  }
  function empty() {
    return { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  }
  function edit(id, op, v, p) {
    if (op === 61) {
      if (paths.size >= 4096 && !paths.has(id)) paths.delete(paths.keys().next().value);
      paths.set(id, empty());
      return;
    }
    if (!op || op === 62) {
      paths.delete(id);
      return;
    }
    const box = paths.get(id);
    if (!box || op === 70) return;
    const x = v.getFloat32(p, true),
      y = v.getFloat32(p + 4, true);
    if (op === 66 || op === 67) {
      const r = Math.max(v.getFloat32(p + 8, true), op === 67 ? v.getFloat32(p + 12, true) : 0);
      point(box, x - r, y - r);
      point(box, x + r, y + r);
    } else {
      point(box, x, y);
      if (op === 65) point(box, x + v.getFloat32(p + 8, true), y + v.getFloat32(p + 12, true));
      if (op >= 68) point(box, v.getFloat32(p + 8, true), v.getFloat32(p + 12, true));
      if (op === 69) point(box, v.getFloat32(p + 16, true), v.getFloat32(p + 20, true));
    }
  }
  // Reject any read of inherited paint, path or transform state. Only
  // complete balanced groups ending with the native path reset are safe.
  const states = new Uint8Array(6);
  // Transient atlas stamps are consumed synchronously. A slot owns just
  // the instruction layout and scratch bytes, never a path, entity or
  // painted image. Retained poses always get separate, private programs.
  const stamps = new Array(64);
  function discover(v, start, tail = false, scratch = false) {
    // An attached rear has already consumed the inner save/restore pair.
    // Validate its parent's final self-contained path segment with a
    // virtual outer save. The decoder still owns the actual restore.
    if (tail) states[0] = 0;
    let flat = !tail,
      depth = tail ? 1 : 0,
      state = 0,
      path = false,
      draws = 0,
      n = 0,
      p = start;
    do {
      if (n >= codes.length || p + 5 > v.byteLength || v.getUint32(p + 1, true) !== 0) return;
      const op = v.getUint8(p),
        size = sizes[op];
      if (!size || p + size > v.byteLength) return;
      if ((op === 3 && depth) || op === 12 || op === 13) flat = false;
      if (op === 3) {
        if (depth >= states.length) return;
        states[depth++] = state;
      } else if (op === 4) {
        if (depth === 0) return;
        state = states[--depth];
      } else if (!depth) return;
      else if (op === 21) state |= 1;
      else if (op === 22) state |= 2;
      else if (op === 33) {
        if (!(v.getFloat32(p + 5, true) > 0)) return;
        state |= 4;
      } else if (op === 6) state |= 8;
      else if (op === 14) path = true;
      else if (op === 25) {
        const alpha = v.getFloat32(p + 5, true);
        if (!(alpha >= 0 && alpha <= 1)) return;
      } else if (op !== 45) {
        if (!(state & 8)) return;
        if (op === 10 || op === 11 || op === 13) {
          if (!paths.has(v.getUint32(p + 5, true))) return;
        } else if (op !== 19 && op !== 20 && !path) return;
        if (op === 8 || op === 10 || op === 19) {
          if (!(state & 1)) return;
          draws++;
        }
        if (op === 9 || op === 11 || op === 20) {
          if ((state & 6) !== 6) return;
          draws++;
        }
      }
      codes[n] = op;
      offsets[n++] = p - start;
      p += size;
    } while (depth);
    if (!draws || codes[n - 2] !== 14 || n < 6) return;
    // Opcode sizes are fixed. Revalidate scope, inputs and path handles
    // above on every call, and compare the entire layout, even on a hit.
    // Bounds on length and slots also bound the reusable byte buffers.
    const slot = scratch && p - start <= 4096 ? (p - start + n * 17) & 63 : -1;
    if (slot >= 0) {
      const prev = stamps[slot];
      if (prev && prev.codes.length === n && prev.size === p - start) {
        let j = 0;
        while (j < n && prev.codes[j] === codes[j]) j++;
        if (j === n) return prev;
      }
    }
    const matrices = [],
      ranges = [],
      pose = [],
      refs = [],
      paints = [];
    let fixed = 0,
      split = 0,
      anchor = 0,
      inherit = 0,
      spot,
      geometry;
    // Independent translucent wing pairs have their own animation cycle.
    const wings = [25, 21, 14, 6, 32, 8, 14, 6, 32, 8, 25, 14, 4];
    if (n > wings.length + 4 && wings.every((op, i) => codes[n - wings.length + i] === op))
      split = offsets[n - wings.length];
    for (let i = 0; i < n; i++) {
      const op = codes[i],
        offset = offsets[i];
      if (op === 21 || op === 22) paints.push(offset + 5);
      // Repeated silhouettes can have different markings and polygon
      // vertices. Include a stable sample in the index, then verify all bytes.
      if (op === 31 && refs.length && !spot) spot = offset + 5;
      if (!geometry && (op === 27 || op === 31)) geometry = offset + 5;
      if (op === 10 || op === 11 || op === 13) refs.push(offset + 5);
      if (op === 6 || (op === 28 && codes[i - 1] === 26 && codes[i + 1] === 9)) {
        ranges.push(fixed, offset + 5);
        fixed = offset + sizes[op];
        if (op === 6) {
          // Two independent pincers followed by the leg strokes. Preserve
          // their inherited line width and use the leg transform as origin.
          if (
            i > 20 &&
            matrices.length >= 2 &&
            codes[i - 5] === 33 &&
            codes[i - 4] === 8 &&
            codes[i - 3] === 9 &&
            codes[i - 2] === 22 &&
            codes[i - 1] === 14 &&
            codes[i + 1] === 26 &&
            codes[i + 2] === 28
          ) {
            anchor = matrices.length;
            split = offsets[i - 2];
            inherit = offsets[i - 5] + 5;
          }
          matrices.push(offset + 5);
        } else for (let k = 5; k < 21; k += 4) pose.push(offset + k);
      }
    }
    if (!matrices.length || pose.length + 6 * (matrices.length - 1) > poseLimit) return;
    if (split && ((!inherit && matrices[0] > split) || pose.some((j) => j < split && inherit)))
      split = inherit = anchor = 0;
    ranges.push(fixed, p - start);
    const data = new Uint8Array(p - start);
    const program = {
      flat,
      codes: codes.slice(0, n),
      offsets: offsets.slice(0, n),
      size: p - start,
      matrices,
      ranges,
      pose,
      refs,
      base: matrices[anchor],
      split,
      inherit,
      color: paints.at(-1),
      detail: spot ?? refs[0] ?? geometry ?? paints[0],
      extra: codes[1] === 25 ? offsets[1] + 5 : paints[0],
      data,
      view: new DataView(data.buffer),
      variants: new Map(),
    };
    if (slot >= 0) stamps[slot] = program;
    return program;
  }
  // The validator admits at most six nested saves. Bounds calculations
  // are synchronous and never call the renderer during the walk.
  const transformStack = new Float64Array(states.length * 7);
  // Only on a cache miss. Transforms in 'data' are in local body space.
  // Include control points, path bounds, stroke widths and raster bleed.
  function bounds(s, from, to) {
    const v = s.view,
      box = empty(),
      stack = transformStack;
    let depth = 0,
      a = 1,
      b = 0,
      c = 0,
      d = 1,
      x = 0,
      y = 0,
      line = 0,
      stroke = 0;
    const add = (u, w) => point(box, a * u + c * w + x, b * u + d * w + y);
    for (let i = 0; i < s.codes.length; i++) {
      const off = s.offsets[i],
        op = s.codes[i],
        p = off + 5;
      if (off >= to) break;
      if (op === 33) line = v.getFloat32(p, true);
      if (off < from) continue;
      if (op === 3) {
        if (depth >= stack.length) return;
        stack[depth++] = a;
        stack[depth++] = b;
        stack[depth++] = c;
        stack[depth++] = d;
        stack[depth++] = x;
        stack[depth++] = y;
        stack[depth++] = line;
        continue;
      }
      if (op === 4) {
        if (depth) {
          line = stack[--depth];
          y = stack[--depth];
          x = stack[--depth];
          d = stack[--depth];
          c = stack[--depth];
          b = stack[--depth];
          a = stack[--depth];
        }
        continue;
      }
      if (op === 6) {
        a = v.getFloat32(p, true);
        b = v.getFloat32(p + 4, true);
        c = v.getFloat32(p + 8, true);
        d = v.getFloat32(p + 12, true);
        x = v.getFloat32(p + 16, true);
        y = v.getFloat32(p + 20, true);
      }
      if (op === 9 || op === 11 || op === 20)
        stroke = Math.max(
          stroke,
          line * Math.max(Math.abs(a) + Math.abs(c), Math.abs(b) + Math.abs(d)),
        );
      let left, top, right, bottom;
      if (op === 10 || op === 11 || op === 13) {
        const path = paths.get(v.getUint32(p, true));
        if (!path) return;
        if (op === 13) continue;
        ({ left, top, right, bottom } = path);
      } else if (op >= 26 && op <= 29) {
        for (let j = p; j < off + sizes[op]; j += 8)
          add(v.getFloat32(j, true), v.getFloat32(j + 4, true));
        continue;
      } else if (op === 16 || op === 19 || op === 20 || op === 30 || op === 31 || op === 32) {
        left = v.getFloat32(p, true);
        top = v.getFloat32(p + 4, true);
        if (op >= 31) {
          const r = Math.max(v.getFloat32(p + 8, true), op === 32 ? v.getFloat32(p + 12, true) : 0);
          right = left + r;
          bottom = top + r;
          left -= r;
          top -= r;
        } else {
          right = left + v.getFloat32(p + 8, true);
          bottom = top + v.getFloat32(p + 12, true);
        }
      } else continue;
      add(left, top);
      add(right, top);
      add(left, bottom);
      add(right, bottom);
    }
    const side = Math.ceil(Math.max(box.right - box.left, box.bottom - box.top) + stroke + 4);
    if (!(side > 0 && side <= 4096)) return;
    return { side, x: (box.right + box.left - side) / 2, y: (box.bottom + box.top - side) / 2 };
  }
  function insideCell(id) {
    const b = paths.get(id);
    return !!b && b.left >= 0 && b.top >= 0 && b.right <= 256 && b.bottom <= 256;
  }
  // The caller has already invalidated the old handle on create. Consume
  // only contiguous edits of this new path. No draw or cache lookup can
  // observe an intermediate bounding box.
  function append(v, start, id, path) {
    const box = paths.get(id);
    if (!box) return 0;
    let p = start;
    while (p + 5 <= v.byteLength && v.getUint32(p + 1, true) === id) {
      const op = v.getUint8(p);
      if (op === 70) {
        path.closePath();
        p += 5;
        break;
      }
      if ((op !== 63 && op !== 64 && op !== 68) || p + (op === 68 ? 21 : 13) > v.byteLength) break;
      const x = v.getFloat32(p + 5, true),
        y = v.getFloat32(p + 9, true);
      point(box, x, y);
      if (op === 68) {
        const ex = v.getFloat32(p + 13, true),
          ey = v.getFloat32(p + 17, true);
        path.quadraticCurveTo(x, y, ex, ey);
        point(box, ex, ey);
        p += 21;
      } else {
        if (op === 63) path.moveTo(x, y);
        else path.lineTo(x, y);
        p += 13;
      }
    }
    return p - start;
  }
  return { poseLimit, discover, bounds, edit, insideCell, append };
}
