// Geometry is expressed in the native local coordinate system. Recording is
// transactional: no destination is touched until both lists have validated.
// Also used for the transient world strip, whose origin is in the world atlas.
export function createLayerCompiler(device, replay) {
  const { stats, tile, draw } = device;
  const unsupported = {};
  let reason,
    used = false,
    imageRead = false;
  function reject(name) {
    reason = name;
    throw unsupported;
  }
  const css = new Map();
  function rgba(style) {
    let c = css.get(style);
    if (c !== undefined) return c;
    if (style === '#000') return 0;
    if (style === '#fff') return 0xffffff;
    if (typeof style !== 'string' || !/^#[0-9a-f]{6}$/i.test(style)) reject('color');
    c = parseInt(style.slice(1), 16);
    if (css.size >= 512) css.clear();
    css.set(style, c);
    return c;
  }
  const paths = new WeakMap();
  // Two Path2D objects can describe the same drawing. Handle words are
  // local resource names and are not geometry. A hash is only a lookup
  // hint, then every opcode and coordinate byte must match.
  const pathCache = new Array(1024);
  const lengths = [13, 13, 21, 26, 34, 21, 29, 5];
  function identical(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; ) {
      if (a[i] !== b[i]) return false;
      const end = i + lengths[a[i] - 63];
      for (i += 5; i < end; i++) if (a[i] !== b[i]) return false;
    }
    return true;
  }
  let shapeId = 0;
  // Path2D has no bounds API. Use its source commands. Control points and
  // the enclosing circle of an ellipse give conservative bounds.
  function pathInfo(path, bytes) {
    let index = -1;
    if (bytes.buffer.byteLength <= 2048) {
      let hash = 0x811c9dc5;
      for (let i = 0; i < bytes.length; ) {
        const n = lengths[bytes[i] - 63];
        if (!n || i + n > bytes.length) throw Error('Invalid path command');
        const end = i + n;
        hash = Math.imul(hash ^ bytes[i], 16777619);
        for (i += 5; i < end; i++) hash = Math.imul(hash ^ bytes[i], 16777619);
      }
      index = (hash ^ (hash >>> 16)) & 1023;
      const prev = pathCache[index];
      if (prev && identical(bytes, prev.polygon)) {
        paths.set(path, prev);
        stats.layerPathShares++;
        return;
      }
    }
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let l = Infinity,
      t = Infinity,
      r = -Infinity,
      b = -Infinity;
    for (let i = 0; i < bytes.length; ) {
      const k = bytes[i] - 63;
      i += 5;
      const n = [2, 2, 4, 5, 7, 4, 6, 0][k];
      if (n === undefined) throw Error('Invalid path command');
      const f = (j) => v.getFloat32(i + j * 4, true);
      for (let j = 0; j < (k >= 2 && k <= 4 ? 2 : n); j += 2) {
        const x = f(j),
          y = f(j + 1);
        const a = k === 3 ? f(2) : k === 4 ? Math.max(f(2), f(3)) : 0;
        l = Math.min(l, x - a, k === 2 ? x + f(2) : x);
        t = Math.min(t, y - a, k === 2 ? y + f(3) : y);
        r = Math.max(r, x + a, k === 2 ? x + f(2) : x);
        b = Math.max(b, y + a, k === 2 ? y + f(3) : y);
      }
      i += n * 4 + (k === 3 || k === 4 ? 1 : 0);
    }
    const info = { l, t, r, b, id: ++shapeId, polygon: bytes };
    if (index >= 0) pathCache[index] = info;
    paths.set(path, info);
  }
  const pixel = (v) => Math.max(0.0625, Math.min(8, Math.ceil(v * 16) / 16));
  const scratch = new OffscreenCanvas(1, 1);
  const brush = scratch.getContext('2d');
  const tau = 2 * Math.PI;
  const words = 24;
  const fonts = new Map();
  const segment = [
    null,
    null,
    null,
    null,
    null,
    null,
    'rect',
    'roundRect',
    null,
    null,
    null,
    'moveTo',
    'lineTo',
    'quadraticCurveTo',
    'bezierCurveTo',
    'arc',
  ];
  segment[42] = 'ellipse';
  const modes = [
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
  ];
  const fields = [
    'globalAlpha',
    'fillStyle',
    'strokeStyle',
    'lineWidth',
    'lineJoin',
    'lineCap',
    'textBaseline',
    'textAlign',
    'direction',
    'font',
    'miterLimit',
    'imageSmoothingEnabled',
    'globalCompositeOperation',
    'lineDashOffset',
  ];
  function copy(out, s) {
    out.a = s.a;
    out.b = s.b;
    out.c = s.c;
    out.d = s.d;
    out.x = s.x;
    out.y = s.y;
    out.clipRect = s.clipRect;
    for (let i = 0; i < fields.length; i++) out[fields[i]] = s[fields[i]];
  }
  function list(id) {
    return { id, values: new Float32Array(256 * words), count: 0 };
  }
  const base = list(0),
    group = list(1),
    strip = list(2);
  const groupImage = {};
  const noClip = [0, 0, 0, 0, 0];
  // Per-instance layout: axes, center/type/opacity, crop or geometry,
  // tint/clip radius, clip bounds, sampling/composite. Geometry never
  // depends on game ids. A source is pinned by the resource manager.
  function pen(target) {
    const stack = [],
      clips = [];
    let depth = 0,
      part = 0,
      complex = false,
      transformed = false,
      ax,
      ay,
      bx,
      by,
      ox,
      oy;
    let minX, minY, maxX, maxY;
    const coords = new Float64Array(2048);
    let count = 0;
    const p = {
      reset(w, h) {
        depth = 0;
        target.count = 0;
        target.w = w;
        target.h = h;
        p.a = p.d = 1;
        p.b = p.c = p.x = p.y = 0;
        p.globalAlpha = 1;
        p.fillStyle = p.strokeStyle = '#000000';
        p.lineWidth = 1;
        p.lineJoin = 'miter';
        p.lineCap = 'butt';
        p.miterLimit = 10;
        p.lineDashOffset = 0;
        p.imageSmoothingEnabled = true;
        p.globalCompositeOperation = 'source-over';
        p.clipRect = noClip;
        p.textAlign = 'start';
        p.direction = 'ltr';
        p.textBaseline = 'alphabetic';
        p.font = '10px sans-serif';
        p.beginPath();
      },
      get canvas() {
        return groupImage;
      },
      save() {
        copy((stack[depth] ??= {}), p);
        depth++;
      },
      restore() {
        if (depth) copy(p, stack[--depth]);
      },
      setTransform(a, b, c, d, x, y) {
        p.a = a;
        p.b = b;
        p.c = c;
        p.d = d;
        p.x = x;
        p.y = y;
      },
      beginPath() {
        part = count = 0;
        transformed = complex = false;
        minX = minY = Infinity;
        maxX = maxY = -Infinity;
      },
      closePath() {
        if (count) push(5, 0);
      },
      rect(x, y, w, h) {
        push(6, 4, x, y, w, h);
        bounds(x, y);
        bounds(x + w, y + h);
      },
      roundRect(x, y, w, h, r) {
        push(7, 5, x, y, w, h, r);
        bounds(x, y);
        bounds(x + w, y + h);
      },
      moveTo(x, y) {
        push(11, 2, x, y);
        bounds(x, y);
      },
      lineTo(x, y) {
        push(12, 2, x, y);
        bounds(x, y);
      },
      quadraticCurveTo(x, y, u, v) {
        push(13, 4, x, y, u, v);
        bounds(x, y);
        bounds(u, v);
      },
      bezierCurveTo(x, y, u, v, l, t) {
        push(14, 6, x, y, u, v, l, t);
        bounds(x, y);
        bounds(u, v);
        bounds(l, t);
      },
      arc(x, y, r, a, b, ccw) {
        push(15, 6, x, y, r, a, b, +ccw);
        bounds(x - r, y - r);
        bounds(x + r, y + r);
      },
      ellipse(x, y, r, s, rot, a, b, ccw) {
        push(42, 8, x, y, r, s, rot, a, b, +ccw);
        const z = Math.max(r, s);
        bounds(x - z, y - z);
        bounds(x + z, y + z);
      },
      clip(path) {
        if (path || transformed || p.clipRect !== noClip) reject('clip');
        // A rectangle covering the target with an opposite-winding
        // circular hole needs only the inverse circle's coverage.
        const hole =
          complex &&
          part === 6 &&
          count === 14 &&
          coords[6] === 15 &&
          coords[13] &&
          Math.abs(Math.abs(coords[12] - coords[11]) - tau) < 1e-6 &&
          !ay &&
          !bx &&
          ax > 0 &&
          by > 0 &&
          ox + ax * coords[2] <= 0 &&
          oy + by * coords[3] <= 0 &&
          Math.fround(ox + ax * (coords[2] + coords[4])) >= target.w &&
          Math.fround(oy + by * (coords[3] + coords[5])) >= target.h;
        if (complex && !hole) reject('clip');
        const sx = Math.hypot(ax, ay),
          sy = Math.hypot(bx, by);
        if (Math.abs(ax * bx + ay * by) > 1e-5 * sx * sy) reject('clipShear');
        let x = coords[2],
          y = coords[3],
          w = coords[4],
          h = coords[5],
          r = 0;
        if (hole) {
          x = coords[8];
          y = coords[9];
          w = coords[10] * sx;
          h = coords[10] * sy;
          r = -2;
        } else if (part === 6 || part === 7) {
          x += w / 2;
          y += h / 2;
          w = Math.abs((w * sx) / 2);
          h = Math.abs((h * sy) / 2);
          if (part === 7) r = Math.min(w, h, coords[6] * sx);
        } else if (part === 15 && Math.abs(coords[6] - coords[5]) >= tau - 1e-6) {
          h = w * sy;
          w = w * sx;
          r = -1;
        } else reject('clipShape');
        const rect = (clips[depth] ??= new Float64Array(6));
        rect[5] = ax < 0 || ay ? 5 - Math.atan2(ay, ax) : 1;
        rect[0] = ox + ax * x + bx * y;
        rect[1] = oy + by * y + ay * x;
        rect[2] = w;
        rect[3] = h;
        rect[4] = r;
        p.clipRect = rect;
      },
      clearRect(x, y, w, h) {
        if (
          target !== group ||
          imageRead ||
          x ||
          y ||
          w !== target.w ||
          h !== target.h ||
          p.a !== 1 ||
          p.b ||
          p.c ||
          p.d !== 1 ||
          p.x ||
          p.y ||
          p.clipRect !== noClip
        )
          reject('clear');
        target.count = 0;
        used = true;
      },
      fill(path, rule) {
        paint(false, path, rule);
      },
      stroke(path) {
        paint(true, path);
      },
      fillRect(x, y, w, h) {
        rect(p.a, p.b, p.c, p.d, p.x, p.y, x, y, w, h, 0, 0, rgba(p.fillStyle));
      },
      strokeRect(x, y, w, h) {
        rect(p.a, p.b, p.c, p.d, p.x, p.y, x, y, w, h, 0, p.lineWidth, rgba(p.strokeStyle));
      },
      fillText(text, x, y) {
        label(text, x, y, false);
      },
      strokeText(text, x, y) {
        label(text, x, y, true);
      },
      drawImage(src, a, b, c, d, e, f, g, h) {
        if (!src) reject('missingImage');
        let x = a,
          y = b,
          w = c ?? src.width,
          z = d ?? src.height,
          u = 0,
          v = 0,
          sw = src.width,
          sh = src.height;
        if (h !== undefined) {
          x = e;
          y = f;
          w = g;
          z = h;
          u = a;
          v = b;
          sw = c;
          sh = d;
        }
        if (!w || !z || !sw || !sh) return;
        if (
          sw < 0 ||
          sh < 0 ||
          u < 0 ||
          v < 0 ||
          u + sw > src.width + 0.001 ||
          v + sh > src.height + 0.001
        )
          reject('crop');
        if (w < 0) {
          x += w;
          w = -w;
        }
        if (z < 0) {
          y += z;
          z = -z;
        }
        let tx = 0,
          ty = 0,
          kind = 0;
        if (src === groupImage) {
          if (target !== base || !used) reject('feedback');
          imageRead = true;
          kind = 5;
        } else {
          const slot = tile(src, src.width, src.height, src);
          if (!slot) reject('imageBudget');
          tx = slot.x;
          ty = slot.y;
        }
        quad(
          p.a,
          p.b,
          p.c,
          p.d,
          p.x,
          p.y,
          x + w / 2,
          y + z / 2,
          w,
          z,
          kind,
          tx + u,
          ty + v,
          sw,
          sh,
          0xffffff,
        );
      },
    };
    function bounds(x, y) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
    function push(op, n, a, b, c, d, e, f, g, h) {
      if (!count) {
        part = op;
        ax = p.a;
        ay = p.b;
        bx = p.c;
        by = p.d;
        ox = p.x;
        oy = p.y;
      } else if (op !== 5) {
        if (ax !== p.a || ay !== p.b || bx !== p.c || by !== p.d || ox !== p.x || oy !== p.y)
          transformed = true;
        if (!(part === 11 && op === 12 && count === 4)) complex = true;
      }
      if (count + 10 > coords.length) reject('pathSize');
      coords[count] = op;
      coords[count + 1] = n;
      coords[count + 2] = a;
      coords[count + 3] = b;
      coords[count + 4] = c;
      coords[count + 5] = d;
      coords[count + 6] = e;
      coords[count + 7] = f;
      coords[count + 8] = g;
      coords[count + 9] = h;
      count += n + 2;
    }
    function quad(a, b, c, d, tx, ty, x, y, w, h, kind, u, v, s, t, color) {
      const mode =
        p.globalCompositeOperation === 'source-over'
          ? 0
          : modes.indexOf(p.globalCompositeOperation);
      if (mode < 0) reject('blend');
      const full = mode === 1 || mode === 4 || mode === 7;
      if (!w || !h || (!full && p.globalAlpha === 0)) return;
      if (full && a * d === b * c) reject('singular');
      if (target === group && imageRead) reject('writeAfterRead');
      const cx = tx + a * x + c * y,
        cy = ty + b * x + d * y;
      const aw = a * w,
        bw = b * w,
        ch = c * h,
        dh = d * h;
      const rx = (Math.abs(aw) + Math.abs(ch)) * 0.5 + 1,
        ry = (Math.abs(bw) + Math.abs(dh)) * 0.5 + 1;
      if (!full && (cx + rx < 0 || cy + ry < 0 || cx - rx > target.w || cy - ry > target.h)) return;
      let data = target.values;
      const i = target.count * words;
      if (i === data.length) {
        if (target.count >= 8192) reject('capacity');
        const old = data;
        data = target.values = new Float32Array(i * 2);
        data.set(old);
      }
      data[i] = aw;
      data[i + 1] = bw;
      data[i + 2] = ch;
      data[i + 3] = dh;
      data[i + 4] = cx;
      data[i + 5] = cy;
      data[i + 6] = kind;
      data[i + 7] = p.globalAlpha;
      data[i + 8] = u;
      data[i + 9] = v;
      data[i + 10] = s;
      data[i + 11] = t;
      data[i + 12] = (color >> 16) / 255;
      data[i + 13] = ((color >> 8) & 255) / 255;
      data[i + 14] = (color & 255) / 255;
      const clip = p.clipRect;
      data[i + 15] = clip[4];
      data[i + 16] = clip[0];
      data[i + 17] = clip[1];
      data[i + 18] = clip[2];
      data[i + 19] = clip[3];
      data[i + 20] = +!!p.imageSmoothingEnabled;
      data[i + 21] = mode;
      data[i + 22] = clip === noClip ? 0 : clip[5];
      data[i + 23] = kind === 1 || kind === 2 ? w / 2 - u : 0;
      target.count++;
    }
    function rect(a, b, c, d, tx, ty, x, y, w, h, radius, stroke, color) {
      if (!w || !h) return;
      const dx = Math.abs(w) / 2,
        dy = Math.abs(h) / 2;
      const pad = 1 / Math.max(0.01, Math.min(Math.hypot(a, b), Math.hypot(c, d))) + stroke / 2;
      quad(
        a,
        b,
        c,
        d,
        tx,
        ty,
        x + w / 2,
        y + h / 2,
        2 * (dx + pad),
        2 * (dy + pad),
        1,
        dx,
        dy,
        Math.min(dx, dy, radius),
        stroke / 2,
        color,
      );
    }
    function paint(stroke, path, rule = 'nonzero') {
      if (!path && !count) return;
      if (!path && transformed) reject('mixedTransforms');
      const a = path ? p.a : ax,
        b = path ? p.b : ay,
        c = path ? p.c : bx,
        d = path ? p.d : by,
        x = path ? p.x : ox,
        y = path ? p.y : oy;
      if (stroke && (p.a !== a || p.b !== b || p.c !== c || p.d !== d)) reject('strokeTransform');
      const scale = Math.max(Math.hypot(a, b), Math.hypot(c, d));
      if (!(scale > 0)) return;
      const color = rgba(stroke ? p.strokeStyle : p.fillStyle),
        width = stroke ? p.lineWidth : 0;
      if (
        !path &&
        part === 11 &&
        p.clipRect === noClip &&
        ((stroke && count === 10 && coords[4] === 13 && p.lineCap === 'round') ||
          (!stroke && (count === 12 || count === 14) && coords[4] === 12 && coords[8] === 12))
      ) {
        // The three control points travel with the instance. These
        // un-clipped primitives can reuse the clip attributes for bounds.
        const pad = width / 2 + 1 / scale;
        const w = maxX - minX + 2 * pad,
          h = maxY - minY + 2 * pad;
        const at = target.count;
        quad(
          a,
          b,
          c,
          d,
          x,
          y,
          (minX + maxX) * 0.5,
          (minY + maxY) * 0.5,
          w,
          h,
          stroke ? 3 : 4,
          coords[6] - coords[2],
          coords[7] - coords[3],
          coords[stroke ? 8 : 10] - coords[2],
          coords[stroke ? 9 : 11] - coords[3],
          color,
        );
        if (target.count !== at) {
          const i = at * words;
          const data = target.values;
          data[i + 15] = width * 0.5;
          data[i + 16] = minX - pad - coords[2];
          data[i + 17] = minY - pad - coords[3];
          data[i + 18] = w;
          data[i + 19] = h;
        }
        return;
      }
      if (!path && !complex) {
        const cx = coords[2],
          cy = coords[3],
          w = coords[4],
          h = coords[5];
        if ((part === 6 || part === 7) && (!stroke || part === 7 || p.lineJoin === 'miter')) {
          rect(a, b, c, d, x, y, cx, cy, w, h, part === 7 ? coords[6] : 0, width, color);
          return;
        }
        if (part === 15 && Math.abs(coords[6] - h) >= tau - 1e-6) {
          const pad = 1 / Math.max(0.01, Math.min(Math.hypot(a, b), Math.hypot(c, d))) + width / 2;
          quad(
            a,
            b,
            c,
            d,
            x,
            y,
            cx,
            cy,
            2 * (w + pad),
            2 * (w + pad),
            2,
            w,
            w,
            0,
            width / 2,
            color,
          );
          return;
        }
        if (part === 42 && Math.abs(coords[8] - coords[7]) >= tau - 1e-6 && !stroke) {
          const cos = Math.cos(coords[6]),
            sin = Math.sin(coords[6]),
            pad = 1 / scale;
          quad(
            a * cos + c * sin,
            b * cos + d * sin,
            c * cos - a * sin,
            d * cos - b * sin,
            x + a * cx + c * cy,
            y + b * cx + d * cy,
            0,
            0,
            2 * (w + pad),
            2 * (h + pad),
            2,
            w,
            h,
            0,
            0,
            color,
          );
          return;
        }
        if (part === 11 && count === 8) {
          if (!stroke) return;
          const dx = coords[6] - cx,
            dy = coords[7] - cy;
          const len = Math.hypot(dx, dy);
          const co = len ? dx / len : 1,
            si = len ? dy / len : 0;
          const extent = (len + (p.lineCap === 'butt' ? 0 : width)) / 2;
          rect(
            a * co + c * si,
            b * co + d * si,
            c * co - a * si,
            d * co - b * si,
            x + a * (cx + dx / 2) + c * (cy + dy / 2),
            y + b * (cx + dx / 2) + d * (cy + dy / 2),
            -extent,
            -width / 2,
            2 * extent,
            width,
            p.lineCap === 'round' ? width / 2 : 0,
            0,
            color,
          );
          return;
        }
      }
      const info = path ? paths.get(path) : null;
      if (path && !info) reject('pathInfo');
      const x0 = info ? info.l : minX,
        y0 = info ? info.t : minY,
        x1 = info ? info.r : maxX,
        y1 = info ? info.b : maxY;
      if (x1 < x0 || y1 < y0) return;
      const density = pixel(scale),
        pad = 2 + Math.ceil((width * density * (p.lineJoin === 'miter' ? p.miterLimit : 1)) / 2);
      const left = Math.floor(x0 * density) - pad,
        top = Math.floor(y0 * density) - pad;
      const w = Math.ceil(x1 * density) + pad - left,
        h = Math.ceil(y1 * density) + pad - top;
      let key = info ? 'p' + info.id : 's' + coords.subarray(0, count).join(',');
      key +=
        '/' +
        density +
        '/' +
        (stroke ? width + '/' + p.lineCap + '/' + p.lineJoin + '/' + p.miterLimit : rule);
      let entry = tile(key);
      if (!entry) {
        if (!fits(w, h)) reject('pathBudget');
        // Preserve the winding rule. A reused path only changes instance
        // opacity and transform. Long polygon runs use a GPU winding mask.
        if (!stroke && info?.polygon) {
          entry = device.polygon(key, w, h, info.polygon, density, left, top, rule);
        } else if (!stroke && !info) {
          entry = device.polygon(key, w, h, coords, density, left, top, rule, count);
        }
        if (!entry) {
          resetBrush(w, h);
          brush.setTransform(density, 0, 0, density, -left, -top);
          brush.lineWidth = width || 1;
          brush.lineCap = p.lineCap;
          brush.lineJoin = p.lineJoin;
          brush.miterLimit = p.miterLimit;
          if (!info)
            for (let j = 0; j < count; j += 2 + coords[j + 1]) {
              const op = coords[j];
              if (op === 5) brush.closePath();
              else brush[segment[op]](...coords.subarray(j + 2, j + 2 + coords[j + 1]));
            }
          if (stroke) {
            if (path) brush.stroke(path);
            else brush.stroke();
          } else if (path) brush.fill(path, rule);
          else brush.fill(rule);
          entry = tile(key, w, h, scratch);
          stats.layerMaskBuilds++;
        }
      }
      if (!entry) reject('maskBudget');
      quad(
        a,
        b,
        c,
        d,
        x,
        y,
        (left + w / 2) / density,
        (top + h / 2) / density,
        w / density,
        h / density,
        0,
        entry.x,
        entry.y,
        w,
        h,
        color,
      );
    }
    function label(text, x, y, stroke) {
      if (!text) return;
      const scale = pixel(Math.max(Math.hypot(p.a, p.b), Math.hypot(p.c, p.d)));
      const style =
        p.font +
        '|' +
        p.direction +
        '|' +
        p.textBaseline +
        '|' +
        scale +
        '|' +
        (stroke ? p.lineWidth + '/' + p.lineJoin + '/' + p.miterLimit : 'f') +
        '|';
      const color = rgba(stroke ? p.strokeStyle : p.fillStyle);
      // Keep complex scripts together. Changing ASCII counters can use
      // shared glyphs if measured advances exactly match the native run.
      const digits =
        p.direction !== 'rtl' && text.length > 1 && /[0-9]/.test(text) && /^[ -~]+$/.test(text);
      if (digits && text.length >= 12) {
        // Preserve kerning within each static run. A changed digit does
        // not invalidate the labels on either side of it.
        brush.font = p.font;
        const width = brush.measureText(text).width;
        const begin = x - align(width);
        x = begin;
        let start = 0;
        for (let i = 0; i <= text.length; i++) {
          if (i < text.length && (text.charCodeAt(i) < 48 || text.charCodeAt(i) > 57)) continue;
          if (start < i) x += glyph(text.slice(start, i), x, y, stroke, scale, color, style, false);
          if (i < text.length) x += glyph(text[i], x, y, stroke, scale, color, style, false);
          start = i + 1;
        }
        return;
      }
      if (digits) {
        let f = fonts.get(p.font);
        if (!f) {
          if (fonts.size >= 64) fonts.clear();
          f = new Float64Array(128);
          fonts.set(p.font, f);
        }
        let total = 0;
        for (let i = 0; i < text.length; i++) {
          const code = text.charCodeAt(i);
          if (!f[code]) {
            brush.font = p.font;
            f[code] = brush.measureText(text[i]).width;
          }
          total += f[code];
        }
        brush.font = p.font;
        if (Math.abs(total - brush.measureText(text).width) < 0.01) {
          x -= align(total);
          for (let i = 0; i < text.length; i++) {
            if (text[i] !== ' ') glyph(text[i], x, y, stroke, scale, color, style, false);
            x += f[text.charCodeAt(i)];
          }
          return;
        }
      }
      glyph(text, x, y, stroke, scale, color, style, true);
    }
    function align(w) {
      return p.textAlign === 'center'
        ? w * 0.5
        : p.textAlign === 'right' ||
            (p.direction === 'rtl' ? p.textAlign === 'start' : p.textAlign === 'end')
          ? w
          : 0;
    }
    function glyph(text, x, y, stroke, s, color, style, run) {
      const key = 'g' + style + text;
      let slot = tile(key);
      if (!slot) {
        brush.font = p.font;
        brush.direction = p.direction;
        brush.textAlign = 'left';
        brush.textBaseline = p.textBaseline;
        const m = brush.measureText(text);
        const pad = 2 + (stroke ? Math.ceil(s * p.lineWidth) : 0);
        const l = Math.ceil(m.actualBoundingBoxLeft * s) + pad,
          t = Math.ceil(m.actualBoundingBoxAscent * s) + pad;
        const w = l + Math.ceil(m.actualBoundingBoxRight * s) + pad,
          h = t + Math.ceil(m.actualBoundingBoxDescent * s) + pad;
        if (!fits(w, h)) reject('glyphSize');
        resetBrush(w, h);
        brush.font = p.font;
        brush.direction = p.direction;
        brush.textAlign = 'left';
        brush.textBaseline = p.textBaseline;
        brush.setTransform(s, 0, 0, s, l, t);
        if (stroke) {
          brush.lineJoin = p.lineJoin;
          brush.miterLimit = p.miterLimit;
          brush.lineWidth = p.lineWidth;
          brush.strokeText(text, 0, 0);
        } else brush.fillText(text, 0, 0);
        slot = tile(key, w, h, scratch);
        if (!slot) reject('glyphBudget');
        slot.left = l;
        slot.top = t;
        slot.advance = m.width;
        stats.layerGlyphBuilds++;
      }
      if (run) x -= align(slot.advance);
      quad(
        p.a,
        p.b,
        p.c,
        p.d,
        p.x,
        p.y,
        x + (slot.w / 2 - slot.left) / s,
        y + (slot.h / 2 - slot.top) / s,
        slot.w / s,
        slot.h / s,
        0,
        slot.x,
        slot.y,
        slot.w,
        slot.h,
        color,
      );
      return slot.advance;
    }
    return p;
  }
  function fits(w, h) {
    return w > 0 && h > 0 && w <= 1024 && h <= 1024 && w * h <= 1048576;
  }
  function resetBrush(w, h) {
    if (scratch.width < w) scratch.width = Math.min(1024, (w + 63) & ~63);
    if (scratch.height < h) scratch.height = Math.min(1024, (h + 63) & ~63);
    brush.resetTransform();
    brush.clearRect(0, 0, w, h);
    brush.beginPath();
    brush.fillStyle = brush.strokeStyle = '#ffffff';
  }
  const main = pen(base),
    ui = pen(group),
    vectors = pen(strip);
  // Source ids are local to each player. A replacement/removal forces
  // re-recording even when all the numeric commands are identical.
  const hudMemo = {},
    stripMemo = {};
  function matches(m, w, h, p) {
    if (
      !m.valid ||
      m.w !== w ||
      m.h !== h ||
      m.n !== p.n ||
      p.changes.length ||
      p.remove?.length ||
      m.strings.length !== p.strings.length
    )
      return false;
    for (let i = 0; i < p.strings.length; i++) if (p.strings[i] !== m.strings[i]) return false;
    for (let i = 0; i < p.n; i++) if (p.v[i] !== m.v[i]) return false;
    return device.reuse();
  }
  function remember(m, w, h, p) {
    if (!m.v || m.v.length < p.n) m.v = new Float64Array(p.v.length);
    m.v.set(p.v.subarray(0, p.n));
    const s = (m.strings ??= []);
    s.length = p.strings.length;
    for (let i = 0; i < s.length; i++) s[i] = p.strings[i];
    m.n = p.n;
    m.w = w;
    m.h = h;
    m.group = imageRead;
    m.valid = true;
  }
  return {
    begin: device.begin,
    stats,
    pathInfo,
    render(w, h, packet, assets, isStrip) {
      device.prepare(isStrip);
      const memo = isStrip ? stripMemo : hudMemo;
      if (matches(memo, w, h, packet)) {
        if (isStrip) draw(strip, true);
        else {
          if (memo.group) draw(group, true);
          draw(base, true);
        }
        stats.layerListReuse++;
        device.restore();
        return true;
      }
      memo.valid = false;
      device.record();
      used = imageRead = false;
      groupImage.width = w;
      groupImage.height = h;
      const top = isStrip ? vectors : main,
        small = isStrip ? vectors : ui;
      top.reset(w, h);
      if (!isStrip) ui.reset(w, h);
      try {
        replay(packet, top, small, assets);
        remember(memo, w, h, packet);
        if (isStrip) draw(strip);
        else {
          if (imageRead) draw(group);
          draw(base);
        }
        return true;
      } catch (e) {
        if (e !== unsupported) throw e;
        stats.layerReason = reason;
        stats.layerCompatPixels += w * h;
        if (isStrip) stats.layerStripCompat++;
        else {
          stats.layerHudCompat++;
          stats.layerCompatLongest = Math.max(stats.layerCompatLongest, ++stats.layerCompatStreak);
        }
        return false;
      } finally {
        device.restore();
      }
    },
    stop() {
      for (const m of [hudMemo, stripMemo]) {
        m.valid = false;
        m.v = m.strings = null;
      }
      pathCache.fill(null);
      fonts.clear();
      css.clear();
      scratch.width = scratch.height = 1;
      device.stop();
    },
  };
}
