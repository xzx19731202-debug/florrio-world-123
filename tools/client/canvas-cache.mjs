// Local Canvas helpers for client 52618cae. Embedded in the checked JS bridge
// by adapt.mjs. No changes to the Wasm renderer, visibility or world state.
export function createCanvasCache(document, names, deferScratch = false) {
  const metrics = new Map();
  const labels = new Map();
  const itemLabels = new Map();
  const hudLabels = new Map();
  const plates = new Map();
  const layouts = new Map();
  const widths = new Map();
  let plateBatch;
  let platesLeft = 0;
  // Keep zoom out of the cache key. A new transform every frame during a
  // transition must not result in a new canvas or a new set of glyphs.
  const maxLabelScale = 0.55;
  // Hd opens a new DataView for each command buffer. Bound cold work when
  // zooming into a new area, and let the native commands draw cache misses.
  let batch;
  let tilesLeft = 0;
  const fonts = new Map();
  const colors = new Map();
  function color(r, g, b) {
    const rgb = (r << 16) | (g << 8) | b;
    let css = colors.get(rgb);
    if (!css) {
      if (colors.size >= 512) colors.delete(colors.keys().next().value);
      css = '#' + rgb.toString(16).padStart(6, '0').toUpperCase();
      colors.set(rgb, css);
    }
    return css;
  }

  const fontSet = document.fonts;
  let loading = fontSet?.status === 'loading';
  fontSet?.addEventListener('loading', () => {
    loading = true;
  });
  const win = document.defaultView;
  const language = win?.navigator?.language?.replace('-', '_') ?? 'en_US';
  const local =
    names?.[language] ??
    names?.[Object.keys(names).find((k) => k.startsWith(language.split('_')[0] + '_'))] ??
    names?.en_US;
  let warming = false,
    nextName = 0;
  const reset = () => {
    loading = false;
    metrics.clear();
    labels.clear();
    itemLabels.clear();
    hudLabels.clear();
    plates.clear();
    layouts.clear();
    widths.clear();
    plateBatch = undefined;
    batch = undefined;
    nextName = 0;
  };
  fontSet?.addEventListener('loadingdone', reset);
  fontSet?.addEventListener('loadingerror', reset);

  function font(size) {
    const units = (2048 * size) | 0;
    let css = fonts.get(units);
    if (!css) {
      css = '700 ' + units / 2048 + 'px Game, Microsoft YaHei, sans-serif';
      if (fonts.size >= 128) fonts.clear();
      fonts.set(units, css);
    }
    return css;
  }

  // The native text blocks set canvas 4's font several times without
  // reading it. Commit the last write on any other use or batch boundary.
  let pending, pendingSize;
  function flush() {
    if (!pending) return;
    pending.font = font(pendingSize);
    pending = undefined;
  }
  function setFont(contexts, id, size) {
    if (id !== 4 || !deferScratch) contexts[id].font = font(size);
    else {
      pending = contexts[id];
      pendingSize = size;
    }
  }

  // Never block a frame to warm the inventory. Use the original measurement
  // context after fonts settle. A language mismatch is an ordinary cache miss.
  function prime(context) {
    if (!local || warming || nextName >= local.length || !win?.requestIdleCallback) return;
    warming = true;
    const step = (deadline) => {
      if (fontSet?.status === 'loading') {
        warming = false;
        return;
      }
      const start = performance.now();
      for (
        let i = 0;
        i < 6 &&
        nextName < local.length &&
        deadline.timeRemaining() > 1 &&
        performance.now() - start < 0.4;
        i++
      ) {
        measure(context, local[nextName++], 12);
      }
      if (nextName < local.length) win.requestIdleCallback(step);
      else warming = false;
    };
    win.requestIdleCallback(step);
  }

  // Ac uses a dedicated one-pixel measurement context. It asks for the
  // same bounds and advance hundreds of times per frame even during zoom.
  function measure(context, text, size) {
    if (size === 12 && local && !warming && nextName < local.length) prime(context);
    const css = font(size);
    if (text.length > 96 || loading) {
      context.font = css;
      return context.measureText(text);
    }
    let entries = metrics.get(css);
    if (!entries) {
      if (metrics.size >= 32) metrics.delete(metrics.keys().next().value);
      entries = new Map();
      metrics.set(css, entries);
    }
    let value = entries.get(text);
    if (value === undefined) {
      context.font = css;
      value = context.measureText(text);
      if (entries.size >= (size === 12 ? 384 : 128)) entries.delete(entries.keys().next().value);
      entries.set(text, value);
    }
    return value;
  }

  // Name buffers in Wasm are reused. Check the UTF-8 content before
  // bypassing both the decoder and the text metrics lookup.
  function width(context, size, bytes, start, length, decode) {
    if (length < 1 || length > 48 || loading)
      return measure(context, decode(start, length), size).width;
    const key =
      (bytes[start] << 24) ^
      (bytes[start + length - 1] << 16) ^
      (bytes[start + (length >> 1)] << 8) ^
      length ^
      (size << 3);
    const entry = widths.get(key);
    if (entry && entry.size === size && entry.text.length === length) {
      let i = 0;
      while (i < length && bytes[start + i] === entry.text[i]) i++;
      if (i === length) return entry.width;
    }
    const width = measure(context, decode(start, length), size).width;
    if (widths.size >= 512) widths.delete(widths.keys().next().value);
    widths.set(key, { size, text: new Uint8Array(bytes.subarray(start, start + length)), width });
    return width;
  }

  function raster(text, size, rgb, lineWidth, item, density) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: item });
    if (!ctx) return null;
    ctx.font = font(size);
    ctx.textAlign = 'center';
    const bounds = ctx.measureText(text);
    const pad = Math.ceil(lineWidth) + 2;
    const x =
      Math.ceil(Math.max(bounds.actualBoundingBoxLeft, bounds.actualBoundingBoxRight)) + pad;
    const y = Math.ceil(bounds.actualBoundingBoxAscent) + pad;
    const height = y + Math.ceil(bounds.actualBoundingBoxDescent) + pad;
    if (!(x > 0 && x <= 192 && height > 0 && height <= 48)) return null;
    canvas.width = 2 * x * density;
    canvas.height = height * density;
    if (density !== 1) ctx.scale(density, density);
    ctx.font = font(size);
    ctx.textAlign = 'center';
    ctx.lineJoin = 'round';
    ctx.lineWidth = lineWidth;
    ctx.strokeStyle = '#000';
    ctx.fillStyle = color(rgb >> 16, (rgb >> 8) & 255, rgb & 255);
    ctx.strokeText(text, x, y);
    ctx.fillText(text, x, y);
    return { canvas, x, y, height };
  }

  // Hd emits a balanced save/restore for each outlined name or rarity.
  // The caller just set the measurement font. Speculatively read the repeat
  // of that setting and the label commands. Leave the original cursor alone
  // on a mismatch so that the native decoder (including errors) still runs.
  function label(view, start, bytes, contexts, scratch, size, decode, capture, smallSurface) {
    // Fixed commands through beginPath + restore, two NULs, variable UTF-8.
    let fixedBytes = 136;
    if (start + fixedBytes > view.byteLength || view.getUint8(start) !== 3) return 0;
    const id = view.getUint32(start + 1, true);
    const ctx = contexts[id];
    const item = !!smallSurface?.has(ctx);
    const hud =
      id === 2 &&
      !item &&
      ctx?.canvas.width >= 512 &&
      ctx.canvas.width === contexts[0]?.canvas.width;
    if (id === scratch || (!item && !hud && ctx?.canvas.id !== 'canvas')) return 0;
    let p = start + 5; // save
    function command(op, target = id) {
      if (view.getUint8(p) !== op || view.getUint32(p + 1, true) !== target) return false;
      p += 5;
      return true;
    }
    function float() {
      const n = view.getFloat32(p, true);
      p += 4;
      return n;
    }
    if (!command(42, scratch) || float() !== size || !command(6)) return 0;
    const scale = float();
    const rotation = float();
    if (
      !(scale > 0) ||
      !Number.isFinite(scale + rotation) ||
      (!item && rotation !== 0) ||
      float() !== -rotation ||
      float() !== scale
    )
      return 0;
    const tx = float();
    const ty = float();

    // Scope the fast path to the centered, black-outlined world style.
    const cap = item || (hud && view.getUint8(p + 9) === 44);
    const both = hud && !cap && view.getUint8(p + 15) === 44;
    if (both) {
      fixedBytes += 6;
      if (start + fixedBytes > view.byteLength) return 0;
    }
    if (
      !command(42) ||
      float() !== size ||
      !command(cap ? 44 : 45) ||
      view.getUint8(p++) !== 1 || // round caps on items, round joins on mobs
      (both && (!command(44) || view.getUint8(p++) !== 1)) ||
      !command(43) ||
      view.getUint8(p++) !== 1 || // centered
      !command(42) ||
      float() !== size ||
      !command(33)
    )
      return 0;
    const width = float();
    if (
      // Wasm may round the 0.12 multiplier to f32 before multiplication.
      (width !== Math.fround(size * Math.fround(0.12)) && width !== Math.fround(size * 0.12)) ||
      !command(22) ||
      view.getUint8(p++) ||
      view.getUint8(p++) ||
      view.getUint8(p++) ||
      !command(21)
    )
      return 0;
    const rgb = (view.getUint8(p++) << 16) | (view.getUint8(p++) << 8) | view.getUint8(p++);
    if (!command(41)) return 0;
    const x = float();
    const y = float();
    const first = view.byteOffset + p;
    let length = 0;
    while (length <= 96 && p + length < view.byteLength && bytes[first + length]) length++;
    if (length < 1 || length > 96 || start + fixedBytes + 2 * length > view.byteLength) return 0;
    p += length + 1;
    if (!command(40) || float() !== x || float() !== y) return 0;
    const second = view.byteOffset + p;
    for (let i = 0; i <= length; ++i) {
      if (bytes[first + i] !== bytes[second + i]) return 0;
    }
    p += length + 1;
    if (!command(14) || !command(4)) return 0;

    if (!Number.isFinite(tx + ty + x + y)) return 0;
    const cx = tx + x * scale - y * rotation;
    const cy = ty + y * scale + x * rotation;
    if (capture) {
      if (capture.hud) {
        if (!hud || id !== 2) return 0;
        capture.scale = scale;
        capture.tx = tx;
        capture.ty = ty;
        capture.x = x;
        capture.y = y;
        capture.rgb = rgb;
        capture.width = width;
        capture.cap = cap || both;
        capture.join = !cap;
        capture.text = decode(first, length);
        return p - start;
      }
      if (id !== 0) return 0;
      capture.cx = cx;
      capture.cy = cy;
      capture.scale = scale;
      capture.rgb = rgb;
      capture.size = size;
      capture.text = decode(first, length);
      return p - start;
    }
    // Only cull when even a conservative glyph envelope misses the viewport.
    // The camera animates independently of the server's target zoom.
    const padX = scale * (length + 1) * size * 2;
    const padY = scale * size * 3;
    if (ctx.globalCompositeOperation !== 'source-over') return 0;
    if (
      item ||
      (cx >= -padX &&
        cx <= ctx.canvas.width + padX &&
        cy >= -padY &&
        cy <= ctx.canvas.height + padY)
    ) {
      if (
        (item
          ? scale * scale + rotation * rotation > 0.09 || ctx.lineJoin !== 'round'
          : hud
            ? scale > 2 || (cap && ctx.lineJoin !== 'round')
            : scale > maxLabelScale) ||
        ctx.globalAlpha !== 1 ||
        !ctx.imageSmoothingEnabled ||
        loading
      )
        return 0;
      const text = decode(first, length);
      const density = hud && scale > maxLabelScale ? 2 : 1;
      const key = density + '/' + size + '/' + rgb + '/' + text;
      const cache = item ? itemLabels : hud ? hudLabels : labels;
      let tile = cache.get(key);
      if (!tile) {
        if (batch !== view) {
          batch = view;
          tilesLeft = 6;
        }
        if (!tilesLeft) return 0;
        tilesLeft--;
        tile = raster(text, size, rgb, width, item, density);
        if (!tile) return 0;
        if (cache.size >= 96) cache.delete(cache.keys().next().value);
        cache.set(key, tile);
      }
      ctx.save();
      try {
        ctx.setTransform(scale, rotation, -rotation, scale, cx, cy);
        if (density === 1) ctx.drawImage(tile.canvas, -tile.x, -tile.y);
        else ctx.drawImage(tile.canvas, -tile.x, -tile.y, 2 * tile.x, tile.height);
      } finally {
        ctx.restore();
      }
    }
    // The current path is not part of Canvas save/restore state.
    ctx.beginPath();
    return p - start;
  }

  // Group consecutive HUD labels, including floating damage numbers.
  // Keep the native text for changing values, sharing one saved state
  // while retaining each transform and separate stroke/fill alpha.
  const line = { hud: true };
  function hudRun(v, start, bytes, contexts, size, decode, smallSurface) {
    const ctx = contexts[2];
    if (!ctx || !contexts[4] || ctx.globalCompositeOperation !== 'source-over') return 0;
    let p = start,
      last = start,
      alpha = ctx.globalAlpha,
      lastAlpha = alpha,
      lastSize,
      join,
      cap,
      previousSize;
    while (p + 136 <= v.byteLength && size >= 8 && size <= 100 && v.getUint32(p + 1, true) === 2) {
      const n = label(v, p, bytes, contexts, 4, size, decode, line, smallSurface);
      if (!n) break;
      if (last === start) {
        ctx.save();
        join = ctx.lineJoin;
        cap = ctx.lineCap;
        ctx.textAlign = 'center';
        ctx.strokeStyle = '#000';
      }
      if (alpha !== lastAlpha) ctx.globalAlpha = alpha;
      ctx.setTransform(line.scale, 0, 0, line.scale, line.tx, line.ty);
      if (previousSize !== size) {
        ctx.font = font(size);
        ctx.lineWidth = line.width;
        previousSize = size;
      }
      ctx.lineJoin = line.join ? 'round' : join;
      ctx.lineCap = line.cap ? 'round' : cap;
      ctx.fillStyle = color(line.rgb >> 16, (line.rgb >> 8) & 255, line.rgb & 255);
      ctx.strokeText(line.text, line.x, line.y);
      ctx.fillText(line.text, line.x, line.y);
      lastSize = size;
      lastAlpha = alpha;
      last = p += n;
      while (p + 9 <= v.byteLength && v.getUint8(p) === 25 && v.getUint32(p + 1, true) === 2) {
        const next = v.getFloat32(p + 5, true);
        if (next >= 0 && next <= 1) alpha = next;
        p += 9;
      }
      if (p + 9 > v.byteLength || v.getUint8(p) !== 42 || v.getUint32(p + 1, true) !== 4) break;
      size = v.getFloat32(p + 5, true);
      p += 9;
    }
    if (last !== start) {
      ctx.restore();
      ctx.globalAlpha = lastAlpha;
      ctx.beginPath();
      setFont(contexts, 4, lastSize);
    }
    return last - start;
  }

  // The common full-health case consists of three horizontal strokes
  // followed by two native text blocks. Cache the group, not its position.
  // Damaged bars and unknown styles still run through the native decoder.
  const name = {};
  const rarity = {};
  function makePlate(half, density) {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    let radius = half + 6;
    for (const line of [name, rarity]) {
      ctx.font = font(line.size);
      radius = Math.max(radius, Math.abs(line.dx) + ctx.measureText(line.text).width / 2 + 8);
    }
    radius = Math.ceil(radius);
    if (!(radius <= 192)) return null;
    canvas.width = radius * 2 * density;
    canvas.height = 80 * density;
    ctx.setTransform(density, 0, 0, density, radius * density, 36 * density);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-half, 0);
    ctx.lineTo(half, 0);
    for (const [width, style] of [
      [10, '#222222'],
      [6, '#dd3434'],
      [7, '#75dd34'],
    ]) {
      ctx.lineWidth = width;
      ctx.strokeStyle = style;
      ctx.stroke();
    }
    ctx.lineJoin = 'round';
    ctx.textAlign = 'center';
    ctx.strokeStyle = '#000';
    for (const line of [name, rarity]) {
      ctx.font = font(line.size);
      ctx.lineWidth = line.size * 0.12;
      ctx.fillStyle = color(line.rgb >> 16, (line.rgb >> 8) & 255, line.rgb & 255);
      ctx.strokeText(line.text, line.dx, line.dy);
      ctx.fillText(line.text, line.dx, line.dy);
    }
    return { canvas, radius };
  }

  // Cache a fully validated native plate program. Only the three matrices
  // may vary. Compare every other byte (including both copies of each UTF-8
  // label, health endpoints and colors) before skipping any commands.
  function layoutKey(v, p) {
    return v.getUint32(p + 335, true) ^ v.getUint32(p + 52, true);
  }
  function same(v, p, ref, i, end) {
    for (; i + 4 <= end; i += 4)
      if (v.getUint32(p + i, true) !== ref.getUint32(i, true)) return false;
    for (; i < end; i++) if (v.getUint8(p + i) !== ref.getUint8(i)) return false;
    return true;
  }
  function aligned(v, p, scale, x, y) {
    return (
      v.getFloat32(p, true) === scale &&
      v.getFloat32(p + 4, true) === 0 &&
      v.getFloat32(p + 8, true) === 0 &&
      v.getFloat32(p + 12, true) === scale &&
      Math.abs(v.getFloat32(p + 16, true) - x) < 0.02 &&
      Math.abs(v.getFloat32(p + 20, true) - y) < 0.02
    );
  }
  function plateRun(v, start, contexts, stats) {
    if (start + 500 > v.byteLength || !layouts.size) return 0;
    const ctx = contexts[0];
    const scale = v.getFloat32(start + 19, true);
    if (
      !(scale > 0 && scale <= 0.4) ||
      ctx?.canvas.id !== 'canvas' ||
      ctx.globalAlpha !== 1 ||
      ctx.lineCap !== 'round' ||
      ctx.globalCompositeOperation !== 'source-over' ||
      !ctx.imageSmoothingEnabled ||
      loading
    )
      return 0;
    let p = start,
      last,
      scratch,
      endX,
      endY;
    while (p + 500 <= v.byteLength) {
      const l = layouts.get(layoutKey(v, p));
      if (
        !l ||
        p + l.length > v.byteLength ||
        l.low !== scale <= 0.2 ||
        !contexts[l.scratch] ||
        (scratch && scratch !== l.scratch)
      )
        break;
      const tx = v.getFloat32(p + 35, true),
        ty = v.getFloat32(p + 39, true);
      if (
        !Number.isFinite(tx + ty) ||
        !aligned(v, p + 19, scale, tx, ty) ||
        !aligned(v, p + 243, scale, tx + l.x1 * scale, ty + l.y1 * scale) ||
        !aligned(v, p + l.second, scale, tx + l.x2 * scale, ty + l.y2 * scale) ||
        !same(v, p, l.ref, 0, 19) ||
        !same(v, p, l.ref, 43, 243) ||
        !same(v, p, l.ref, 267, l.second) ||
        !same(v, p, l.ref, l.second + 24, l.length)
      )
        break;
      const y = ty + l.y * scale;
      const w = l.tile.radius * scale;
      if (!last) ctx.setTransform(scale, 0, 0, scale, 0, 0);
      if (
        tx + w >= 0 &&
        tx - w <= ctx.canvas.width &&
        y + 44 * scale >= 0 &&
        y - 36 * scale <= ctx.canvas.height
      ) {
        ctx.drawImage(
          l.tile.canvas,
          tx / scale - l.tile.radius,
          y / scale - 36,
          2 * l.tile.radius,
          80,
        );
      }
      scratch = l.scratch;
      endX = tx;
      endY = ty;
      last = p + l.length;
      stats.plates++;
      // Adjacent plates are separated by a reset to globalAlpha=1.
      if (
        last + 9 > v.byteLength ||
        v.getUint8(last) !== 25 ||
        v.getUint32(last + 1, true) !== 0 ||
        v.getFloat32(last + 5, true) !== 1
      )
        break;
      p = last + 9;
    }
    if (!last) return 0;
    setFont(contexts, scratch, 14);
    ctx.setTransform(scale, 0, 0, scale, endX, endY);
    ctx.strokeStyle = '#75dd34';
    ctx.lineWidth = 7;
    ctx.beginPath();
    return last - start;
  }

  function plate(view, start, bytes, contexts, decode) {
    if (start + 224 > view.byteLength) return 0;
    const ctx = contexts[0];
    const scale = view.getFloat32(start + 19, true);
    if (!(scale > 0 && scale <= 0.4) || ctx?.canvas.id !== 'canvas') return 0;
    const f = (offset) => view.getFloat32(start + offset, true);
    const op = (offset, code, id = 0) =>
      view.getUint8(start + offset) === code && view.getUint32(start + offset + 1, true) === id;
    const half = f(61);
    const y = f(52);
    const line = (offset, width, move, rgb) =>
      op(offset, 33) &&
      f(offset + 5) === width &&
      op(offset + 9, 14) &&
      op(move, 26) &&
      f(move + 5) === -half &&
      f(move + 9) === y &&
      op(move + 13, 27) &&
      f(move + 18) === half &&
      f(move + 22) === y &&
      op(move + 26, 22) &&
      view.getUint32(start + move + 31, false) >>> 8 === rgb &&
      op(move + 34, 9);
    if (
      !(half > 0 && half <= 160) ||
      !op(14, 6) ||
      f(23) !== 0 ||
      f(27) !== 0 ||
      f(31) !== scale ||
      !line(0, 10, 43, 0x222222) ||
      !line(82, 6, 96, 0xdd3434) ||
      !op(135, 25) ||
      f(140) !== 1 ||
      !line(144, 7, 158, 0x75dd34) ||
      !op(197, 25) ||
      f(202) !== 1
    )
      return 0;
    const scratch = view.getUint32(start + 207, true);
    if (
      !scratch ||
      !contexts[scratch] ||
      !op(206, 42, scratch) ||
      f(211) !== 16 ||
      !op(215, 42, scratch) ||
      f(220) !== 16 ||
      ctx.globalAlpha !== 1 ||
      ctx.lineCap !== 'round' ||
      ctx.globalCompositeOperation !== 'source-over' ||
      !ctx.imageSmoothingEnabled ||
      loading
    )
      return 0;
    const tx = f(35),
      ty = f(39);
    if (!Number.isFinite(tx + ty + y)) return 0;
    const baseline = ty + scale * y;
    const first = label(view, start + 224, bytes, contexts, scratch, 16, decode, name);
    const secondOffset = 224 + first;
    if (
      !first ||
      start + secondOffset + 9 > view.byteLength ||
      !op(secondOffset, 42, scratch) ||
      f(secondOffset + 5) !== 14
    )
      return 0;
    const second = label(
      view,
      start + secondOffset + 9,
      bytes,
      contexts,
      scratch,
      14,
      decode,
      rarity,
    );
    if (!second) return 0;
    for (const line of [name, rarity]) {
      if (line.scale !== scale) return 0;
      // Ignore subpixel noise in the relative anchor during interpolation.
      line.dx = Math.round(((line.cx - tx) / scale) * 8) / 8;
      line.dy = Math.round(((line.cy - baseline) / scale) * 8) / 8;
      if (!(Math.abs(line.dx) <= 128 && line.dy >= -12 && line.dy <= 26)) return 0;
    }
    const visible =
      tx >= -192 * scale &&
      tx <= ctx.canvas.width + 192 * scale &&
      baseline >= -44 * scale &&
      baseline <= ctx.canvas.height + 36 * scale;
    let tile;
    if (visible) {
      const density = scale <= 0.2 ? 0.5 : 1;
      const key =
        density +
        '/' +
        half +
        '/' +
        name.rgb +
        '/' +
        name.dx +
        '/' +
        name.dy +
        '/' +
        rarity.rgb +
        '/' +
        rarity.dx +
        '/' +
        rarity.dy +
        '/' +
        name.text +
        '\0' +
        rarity.text;
      tile = plates.get(key);
      if (!tile) {
        if (plateBatch !== view) {
          plateBatch = view;
          platesLeft = 4;
        }
        if (!platesLeft) return 0;
        platesLeft--;
        tile = makePlate(half, density);
        if (!tile) return 0;
        if (plates.size >= 128) plates.delete(plates.keys().next().value);
        plates.set(key, tile);
      }
      const length = secondOffset + 9 + second;
      const slot = layoutKey(view, start);
      if (layouts.get(slot)?.tile !== tile) {
        if (layouts.size >= 128) layouts.delete(layouts.keys().next().value);
        const origin = view.byteOffset + start;
        const offset = secondOffset + 9 + 19;
        layouts.set(slot, {
          tile,
          scratch,
          y,
          length,
          second: offset,
          low: density === 0.5,
          ref: new DataView(view.buffer.slice(origin, origin + length)),
          x1: (f(259) - tx) / scale,
          y1: (f(263) - ty) / scale,
          x2: (f(offset + 16) - tx) / scale,
          y2: (f(offset + 20) - ty) / scale,
        });
      }
    }
    // Mirror side effects of the strokes outside save/restore. The two
    // labels are balanced, except for the separate measurement context.
    setFont(contexts, scratch, 14);
    ctx.setTransform(scale, 0, 0, scale, tx, ty);
    ctx.strokeStyle = '#75dd34';
    ctx.lineWidth = 7;
    if (tile) ctx.drawImage(tile.canvas, -tile.radius, y - 36, tile.radius * 2, 80);
    ctx.beginPath();
    return secondOffset + 9 + second;
  }

  return { measure, width, label, plate, plateRun, font, color, hudRun, setFont, flush };
}
