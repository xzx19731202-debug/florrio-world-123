// Local Canvas helpers for client 52618cae. Embedded in the checked JS bridge
// by adapt.mjs. A plate can arrive as a native group or a checked instance.
export function createCanvasCache(document, names, deferScratch = false) {
  const metrics = new Map();
  const labels = new Map();
  const itemLabels = new Map();
  const hudLabels = new Map();
  const plates = new Map();
  const layouts = new Map();
  let layoutSerial = 0;
  const widths = new Map();
  const baselines = new Map();
  let plateTime = 0,
    nextPlateSweep = 0;
  // The worker can detach an immutable bitmap from the drawing surface.
  // Reuse the same painter (including its font caches) on every miss.
  // The main-thread client and readback-oriented items keep their canvas.
  let scratch = null;
  let detachable = !!document.createTileCanvas;
  const pendingClose = [];
  function tileCanvas(software = false) {
    if (detachable && !software) {
      if (!scratch) {
        scratch = document.createTileCanvas();
        if (!scratch.transferToImageBitmap || !scratch.getContext('2d')) {
          scratch = null;
          detachable = false;
        }
      }
      if (scratch) return scratch;
    }
    return document.createElement('canvas');
  }
  function finishTile(canvas) {
    if (canvas !== scratch) return canvas;
    try {
      if (!canvas.getContext('2d').isContextLost?.()) return canvas.transferToImageBitmap();
    } catch {
      // Replay this miss natively and keep future tiles on their own canvases.
      detachable = false;
    }
    scratch = null;
    return null;
  }
  function releaseTile(src) {
    if (src.close) src.close();
    else {
      src.oncontextlost = null;
      src.width = 0;
    }
  }
  function retirePlate(tile) {
    if (plates.get(tile.key) !== tile) return;
    plates.delete(tile.key);
    for (const [key, layout] of layouts) if (layout.tile === tile) layouts.delete(key);
    releaseTile(tile.canvas);
  }
  function begin(time) {
    // An evicted label may still be queued in the preceding packet.
    while (pendingClose.length) pendingClose.pop().close();
    plateTime = time;
    hudBudget = 2;
    if (time < nextPlateSweep) return;
    nextPlateSweep = time + 500;
    let remaining = 2;
    let expire = 2;
    for (const [key, tile] of hudText)
      if (time - tile.used > (tile.split ? 5000 : 15000)) {
        retireText(key, tile);
        if (!--expire) break;
      }
    for (const tile of plates.values()) {
      if (time - tile.used > 30000) {
        retirePlate(tile);
        if (!--remaining) break;
      }
    }
  }
  let plateBatch;
  let platesLeft = 0;
  // Keep zoom out of the cache key. A new transform every frame during a
  // transition must not result in a new canvas or a new set of glyphs.
  const maxLabelScale = 0.55;
  // A normal camera at 2560x1440 has a scale of 2/3. Populate one
  // slightly denser plate all the way from this view down to ET so a
  // camera change alone never creates another set of name textures.
  const maxDirectPlateScale = 0.7;
  const directPlateDensity = 0.75;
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
  function counterWidths() {
    const face = document.gameFont;
    return face?.status === 'loaded' && fontSet.size === 1 && fontSet.has(face) ? new Map() : null;
  }
  let counters = counterWidths();
  let loading = fontSet?.status === 'loading';
  fontSet?.addEventListener('loading', () => {
    loading = true;
    counters = null;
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
    counters = counterWidths();
    metrics.clear();
    for (const cache of [labels, itemLabels, hudLabels, plates])
      for (const tile of cache.values()) tile.canvas.close?.();
    labels.clear();
    itemLabels.clear();
    hudLabels.clear();
    for (const [key, tile] of hudText) retireText(key, tile);
    seenText.clear();
    plates.clear();
    layouts.clear();
    widths.clear();
    baselines.clear();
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

  // The native probe always uses the same glyphs. Cache the two numbers
  // rather than reading TextMetrics properties for every name and rarity.
  function bounds(context, size, heap, ascent, descent) {
    const key = (2048 * size) | 0;
    let pair = loading ? null : baselines.get(key);
    if (!pair) {
      const result = measure(context, '0aA-_', size);
      pair = [-result.fontBoundingBoxAscent, result.fontBoundingBoxDescent];
      if (!loading) {
        if (baselines.size >= 64) baselines.delete(baselines.keys().next().value);
        baselines.set(key, pair);
      }
    }
    heap[ascent >> 2] = pair[0];
    heap[descent >> 2] = pair[1];
  }

  // Only the worker has already loaded the pinned Ubuntu-B face here.
  // Its decimal digits have identical advances in these three ASCII runs.
  // Keep only the advance. Neither the native string nor its paint command
  // is rewritten. A different face or a new font load disables this path.
  const counterPattern =
    /^(?:entities \d+\/\d+\/\d+\/\d+\/\d+ new\/chg\/del\/unk\/total|\d+ ctxs \(\d+m pxls\)|\d+ KB - \d+x\d+ - \d+\.\d+\/\d+\.\d+\/\d+\.\d+ ms \(min\/avg\/max\) - \d+\.\d+ fps)$/;
  function advance(context, text, size) {
    if (
      counters &&
      !loading &&
      size === 12 &&
      text.length >= 16 &&
      text.length <= 96 &&
      counterPattern.test(text)
    ) {
      const key = text.replace(/[0-9]/g, '0');
      let width = counters.get(key);
      if (width === undefined) {
        width = measure(context, text, size).width;
        if (counters.size >= 64) counters.delete(counters.keys().next().value);
        counters.set(key, width);
      }
      return width;
    }
    return measure(context, text, size).width;
  }

  // Name buffers in Wasm are reused. Check the UTF-8 content before
  // bypassing both the decoder and the text metrics lookup.
  function width(context, size, bytes, start, length, decode) {
    if (length < 1 || length > 48 || loading) return advance(context, decode(start, length), size);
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
    const width = advance(context, decode(start, length), size);
    if (widths.size >= 512) widths.delete(widths.keys().next().value);
    widths.set(key, { size, text: new Uint8Array(bytes.subarray(start, start + length)), width });
    return width;
  }

  function raster(text, size, rgb, lineWidth, willReadFrequently, density) {
    const canvas = tileCanvas(willReadFrequently);
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently });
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
    const image = finishTile(canvas);
    return image && { canvas: image, x, y, height };
  }

  function labelOp(view, p, op, id) {
    return view.getUint8(p) === op && view.getUint32(p + 1, true) === id;
  }
  // Hd emits a balanced save/restore for each outlined name or rarity.
  // The caller just set the measurement font. Speculatively read the repeat
  // of that setting and the label commands. Leave the original cursor alone
  // on a mismatch so that the native decoder (including errors) still runs.
  function label(
    view,
    start,
    bytes,
    contexts,
    scratch,
    size,
    decode,
    capture,
    smallSurface,
    rects,
  ) {
    // Fixed commands through beginPath + restore, two NULs, variable UTF-8.
    let fixedBytes = 136;
    if (start + fixedBytes > view.byteLength || view.getUint8(start) !== 3) return 0;
    const id = view.getUint32(start + 1, true);
    const ctx = contexts[id];
    const item = !!smallSurface?.has(ctx);
    const hud =
      id === 2 &&
      !item &&
      (capture?.cropped ||
        (ctx?.canvas.width >= 512 && ctx.canvas.width === contexts[0]?.canvas.width));
    if (id === scratch || (!item && !hud && ctx?.canvas.id !== 'canvas')) return 0;
    // The transform and font commands have fixed offsets. Keep the cursor
    // local to this call, including nested replays. A mutable cursor captured
    // by several readers allocates a closure context for every label.
    if (
      !labelOp(view, start + 5, 42, scratch) ||
      view.getFloat32(start + 10, true) !== size ||
      !labelOp(view, start + 14, 6, id)
    )
      return 0;
    const scale = view.getFloat32(start + 19, true);
    const rotation = view.getFloat32(start + 23, true);
    if (
      !(scale > 0) ||
      !Number.isFinite(scale + rotation) ||
      (!item && rotation !== 0) ||
      view.getFloat32(start + 27, true) !== -rotation ||
      view.getFloat32(start + 31, true) !== scale
    )
      return 0;
    const tx = view.getFloat32(start + 35, true);
    const ty = view.getFloat32(start + 39, true);

    // Optional round cap after a round join shifts the remaining fields.
    let p = start + 43;
    const cap = item || (hud && view.getUint8(p + 9) === 44);
    const both = hud && !cap && view.getUint8(p + 15) === 44;
    if (
      !labelOp(view, p, 42, id) ||
      view.getFloat32(p + 5, true) !== size ||
      !labelOp(view, p + 9, cap ? 44 : 45, id) ||
      view.getUint8(p + 14) !== 1
    )
      return 0;
    p += 15;
    if (both) {
      fixedBytes += 6;
      if (
        start + fixedBytes > view.byteLength ||
        !labelOp(view, p, 44, id) ||
        view.getUint8(p + 5) !== 1
      )
        return 0;
      p += 6;
    }
    if (
      !labelOp(view, p, 43, id) ||
      view.getUint8(p + 5) !== 1 ||
      !labelOp(view, p + 6, 42, id) ||
      view.getFloat32(p + 11, true) !== size ||
      !labelOp(view, p + 15, 33, id)
    )
      return 0;
    const width = view.getFloat32(p + 20, true);
    p += 24;
    if (
      // Wasm may round the 0.12 multiplier to f32 before multiplication.
      (width !== Math.fround(size * Math.fround(0.12)) && width !== Math.fround(size * 0.12)) ||
      !labelOp(view, p, 22, id) ||
      view.getUint8(p + 5) ||
      view.getUint8(p + 6) ||
      view.getUint8(p + 7) ||
      !labelOp(view, p + 8, 21, id)
    )
      return 0;
    p += 13;
    const rgb = (view.getUint8(p++) << 16) | (view.getUint8(p++) << 8) | view.getUint8(p++);
    if (!labelOp(view, p, 41, id)) return 0;
    const x = view.getFloat32(p + 5, true);
    const y = view.getFloat32(p + 9, true);
    p += 13;
    const first = view.byteOffset + p;
    let length = 0;
    while (length <= 96 && p + length < view.byteLength && bytes[first + length]) length++;
    if (length < 1 || length > 96 || start + fixedBytes + 2 * length > view.byteLength) return 0;
    p += length + 1;
    if (
      !labelOp(view, p, 40, id) ||
      view.getFloat32(p + 5, true) !== x ||
      view.getFloat32(p + 9, true) !== y
    )
      return 0;
    p += 13;
    const second = view.byteOffset + p;
    for (let i = 0; i <= length; ++i) {
      if (bytes[first + i] !== bytes[second + i]) return 0;
    }
    p += length + 1;
    if (!labelOp(view, p, 14, id) || !labelOp(view, p + 5, 4, id)) return 0;
    p += 10;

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
        // Only memoize ASCII damage values that have already earned a
        // tile. Prefix with one to keep leading zeroes distinct. Up to
        // nine digits fit exactly in a signed 32-bit integer.
        let digits = 0;
        if (length <= 9 && scale <= 0.4 && size >= 24 && both) {
          digits = 1;
          for (let j = 0; j < length; j++) {
            const digit = bytes[first + j] - 48;
            if (digit < 0 || digit > 9) {
              digits = 0;
              break;
            }
            digits = digits * 10 + digit;
          }
        }
        capture.digits = digits;
        capture.damage = null;
        if (digits) {
          const index = Math.imul(digits ^ rgb, 0x9e3779b1) >>> 24;
          const tile = damageIndex[index];
          capture.index = index;
          if (tile && tile.digits === digits && tile.rgb === rgb) capture.damage = tile;
        }
        capture.text = capture.damage?.text ?? decode(first, length);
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
        // Match the target item's backing store when building a cold label.
        const software = item && ctx.getContextAttributes?.().willReadFrequently !== false;
        tile = raster(text, size, rgb, width, software, density);
        if (!tile) return 0;
        if (cache.size >= 96) {
          const oldest = cache.keys().next().value;
          const image = cache.get(oldest).canvas;
          if (image.close) pendingClose.push(image);
          cache.delete(oldest);
        }
        cache.set(key, tile);
      }
      if (rects && id === 0 && !rotation && density === 1) {
        const src = tile.canvas;
        rects.add(
          src,
          0,
          src.width,
          src.height,
          cx - tile.x * scale,
          cy - tile.y * scale,
          src.width * scale,
          src.height * scale,
          1,
        );
        ctx.beginPath();
        return p - start;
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
  // Fixed UI retains subpixel alignment. Only split tiles can be faded.
  // A font change invalidates both kinds of source.
  const damageIndex = new Array(256);
  // One hot placement per fixed label. Verify the same fields as the
  // full key before reusing it, including the exact subpixel offsets.
  // An alias cannot keep an expired tile alive.
  const placements = new Map();
  const hudText = new Map(),
    seenText = new Map();
  let hudBudget = 0,
    damageTiles = 0,
    textPixels = 0;
  function retireText(key, tile) {
    if (hudText.get(key) !== tile) return;
    hudText.delete(key);
    textPixels -= tile.pixels;
    if (tile.split) {
      damageTiles--;
      if (damageIndex[tile.index] === tile) damageIndex[tile.index] = null;
    }
    if (!tile.split && placements.get(tile.text) === tile) placements.delete(tile.text);
    releaseTile(tile.canvas);
  }
  // A metrics query reads font state, never pixels. Going through the
  // packet recorder would drain the whole HUD to a full-screen bitmap.
  // Measure with the same native font environment, then restore the state
  // that the paint stack expects when it resumes or replays locally.
  function measureTile(ctx, text) {
    const raw = ctx.hudSource;
    if (!raw) return ctx.measureText(text);
    raw.save();
    try {
      raw.font = ctx.font;
      raw.textBaseline = ctx.textBaseline;
      raw.textAlign = ctx.textAlign;
      raw.direction = ctx.direction;
      return raw.measureText(text);
    } finally {
      raw.restore();
    }
  }
  function cachedText(ctx, size, line, stats, join, alpha) {
    const s = line.scale;
    // At ET scale the same damage value pulses through several font sizes
    // and then fades. Cache one 24px source, keeping separate outline and
    // fill rectangles so each blend uses this frame's actual alpha.
    const split =
      stats.mode === 'direct' &&
      s <= 0.4 &&
      size >= 24 &&
      s * size <= 24 &&
      line.join &&
      line.cap &&
      (line.damage || /^[0-9]{1,9}$/.test(line.text)) &&
      (!ctx.filter || ctx.filter === 'none') &&
      !ctx.shadowBlur &&
      !ctx.shadowOffsetX &&
      !ctx.shadowOffsetY;
    if (alpha !== 1 && !split) return false;
    // The native boss name and rarity pulse through many fractional
    // transforms. Use one high-resolution source per opaque label.
    const badge =
      stats.mode === 'direct' &&
      (size === 36 || size === 22) &&
      s >= 0.5 &&
      s <= 2 &&
      line.text.length <= 10;
    if (
      !(s > 0 && s <= 2 && (s * size <= 42 || badge)) ||
      !ctx.imageSmoothingEnabled ||
      loading ||
      ctx.textBaseline !== 'alphabetic' ||
      (!line.join && join !== 'round')
    )
      return false;
    const x = line.tx + line.x * s,
      y = line.ty + line.y * s;
    const dx = Math.floor(x),
      dy = Math.floor(y);
    const scaled = s <= 0.4 || badge;
    const scale = split ? 24 / size : badge ? 2 : scaled ? 0.5 : s;
    const ux = scaled ? 0 : x - dx,
      uy = scaled ? 0 : y - dy;
    let tile = split ? line.damage : placements.get(line.text);
    if (
      !split &&
      tile &&
      (tile.size !== size ||
        tile.rgb !== line.rgb ||
        tile.scale !== scale ||
        tile.ux !== ux ||
        tile.uy !== uy)
    )
      tile = undefined;
    let key;
    if (!tile) {
      key = split
        ? 'damage/' + line.rgb + '/' + line.text
        : size + '/' + line.rgb + '/' + scale + '/' + ux + '/' + uy + '/' + line.text;
      tile = hudText.get(key);
    }
    if (!tile) {
      // A full set of fixed labels must leave room for the first damage
      // values after zooming. Both pools share the original pixel limit.
      if (!hudBudget || (split ? damageTiles >= 48 : hudText.size - damageTiles >= 96))
        return false;
      // Require reuse across frames. Avoid allocating a canvas per score
      // or for a fractional scale seen only once during a zoom transition.
      if (!seenText.has(key)) {
        if (seenText.size >= 256) seenText.delete(seenText.keys().next().value);
        seenText.set(key, plateTime);
        return false;
      }
      if (seenText.get(key) === plateTime) return false;
      hudBudget--;
      const stroke = line.width;
      ctx.font = font(size);
      const metrics = measureTile(ctx, line.text);
      const pad = 2 + Math.ceil(scale * stroke);
      const l = Math.ceil(scale * Math.max(0, metrics.actualBoundingBoxLeft)) + pad;
      const t = Math.ceil(scale * Math.max(0, metrics.actualBoundingBoxAscent)) + pad;
      const width = l + Math.ceil(scale * metrics.actualBoundingBoxRight) + pad + 1;
      const height = t + Math.ceil(scale * metrics.actualBoundingBoxDescent) + pad + 1;
      const pixels = width * height * (split ? 2 : 1);
      if (
        !(width > 0 && width <= 512 && height > 0 && height <= (badge ? 112 : 64)) ||
        !(pixels <= (badge ? 49152 : 12288) && pixels + textPixels <= 96 * 12288)
      )
        return false;
      const canvas = tileCanvas();
      canvas.width = width;
      canvas.height = split ? 2 * height : height;
      const pen = canvas.getContext('2d');
      if (!pen) return false;
      pen.setTransform(scale, 0, 0, scale, l + ux, t + uy);
      pen.font = font(size);
      pen.textAlign = 'center';
      pen.lineWidth = stroke;
      pen.lineJoin = 'round';
      pen.strokeStyle = '#000';
      pen.fillStyle = color(line.rgb >> 16, (line.rgb >> 8) & 255, line.rgb & 255);
      pen.strokeText(line.text, 0, 0);
      if (split) {
        pen.setTransform(scale, 0, 0, scale, l, t + height);
      }
      pen.fillText(line.text, 0, 0);
      const image = finishTile(canvas);
      if (!image) return false;
      if (split) damageTiles++;
      tile = { canvas: image, l, t, used: plateTime, pixels, split };
      if (!split) {
        tile.text = line.text;
        tile.size = size;
        tile.rgb = line.rgb;
        tile.scale = scale;
        tile.ux = ux;
        tile.uy = uy;
      }
      if (split && line.digits) {
        tile.index = line.index;
        tile.digits = line.digits;
        tile.rgb = line.rgb;
        tile.text = line.text;
        damageIndex[line.index] = tile;
      }
      textPixels += pixels;
      if (image === canvas) canvas.oncontextlost = () => retireText(key, tile);
      hudText.set(key, tile);
      stats.hudTextBuilds++;
    }
    if (!tile.canvas.width) return false;
    if (!split && key) placements.set(line.text, tile);
    tile.used = plateTime;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (split) {
      const k = (s * size) / 24,
        w = tile.canvas.width,
        h = tile.canvas.height / 2;
      const left = x - tile.l * k,
        top = y - tile.t * k;
      if (!ctx.damagePair?.(tile.canvas, w, h, left, top, w * k, h * k)) {
        ctx.drawImage(tile.canvas, 0, 0, w, h, left, top, w * k, h * k);
        ctx.drawImage(tile.canvas, 0, h, w, h, left, top, w * k, h * k);
      }
      stats.damageTextHits = (stats.damageTextHits ?? 0) + 1;
    } else if (scaled) {
      const k = s / scale;
      ctx.drawImage(
        tile.canvas,
        x - tile.l * k,
        y - tile.t * k,
        tile.canvas.width * k,
        tile.canvas.height * k,
      );
    } else ctx.drawImage(tile.canvas, dx - tile.l, dy - tile.t);
    stats.hudTextHits++;
    return true;
  }
  const line = { hud: true };
  function hudRun(
    v,
    start,
    bytes,
    contexts,
    size,
    decode,
    smallSurface,
    stats,
    ox = 0,
    oy = 0,
    cropped = false,
  ) {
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
    line.cropped = cropped;
    while (p + 136 <= v.byteLength && size >= 8 && size <= 100 && v.getUint32(p + 1, true) === 2) {
      const n = label(v, p, bytes, contexts, 4, size, decode, line, smallSurface);
      if (!n) break;
      if (cropped) {
        line.tx -= ox;
        line.ty -= oy;
      }
      if (last === start) {
        ctx.save();
        join = ctx.lineJoin;
        cap = ctx.lineCap;
        ctx.textAlign = 'center';
        ctx.strokeStyle = '#000';
      }
      if (alpha !== lastAlpha) ctx.globalAlpha = alpha;
      if (stats && cachedText(ctx, size, line, stats, join, alpha)) {
        previousSize = undefined;
      } else {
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
      }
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
  // When health changes, cache only the two labels. Paint the exact
  // live endpoints below them without creating per-health textures.
  const name = {};
  const rarity = {};
  function strokes(ctx, half, red, green, y, scale = 1, x = 0) {
    function line(width, style, right) {
      ctx.beginPath();
      ctx.moveTo(x - half, y);
      ctx.lineTo(x + right, y);
      ctx.lineWidth = width * scale;
      ctx.strokeStyle = style;
      ctx.stroke();
    }
    line(10, '#222222', half);
    line(6, '#dd3434', red);
    line(7, '#75dd34', green);
  }
  function makePlate(half, density, dynamic, direct) {
    const canvas = tileCanvas();
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    let radius = half + 6;
    for (const line of [name, rarity]) {
      const width = measure(ctx, line.text, line.size).width;
      radius = Math.max(radius, Math.abs(line.dx) + width / 2 + 8);
    }
    radius = Math.ceil(radius);
    if (!(radius <= 192)) return null;
    // A wide localized label must still fit a 256-pixel atlas page.
    // Keep the raster above the maximum display density of this pass.
    if (direct && radius * 2 * density > 256) {
      density = 128 / radius;
      canvas.width = 256;
    } else canvas.width = Math.ceil(radius * 2 * density);
    canvas.height = Math.ceil(80 * density);
    const sx = canvas.width / (radius * 2),
      sy = canvas.height / 80;
    ctx.setTransform(sx, 0, 0, sy, radius * sx, 36 * sy);
    ctx.lineCap = 'round';
    if (!dynamic) strokes(ctx, half, half, half, 0);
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
    const image = finishTile(canvas);
    return image && { canvas: image, radius };
  }

  // Full and damaged plates have separate templates. Check both copies
  // of the text and every style byte. Only transforms and the two validated
  // health endpoints may vary within one template.
  function layoutKey(v, p, damaged) {
    return (v.getUint32(p + 335, true) ^ v.getUint32(p + 52, true)) + (damaged ? 4294967296 : 0);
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
  // Validate once for every native template and again for any ordinary
  // command that has no short instance record.
  function layoutAt(v, p, scale) {
    if (p + 500 > v.byteLength || !layouts.size || loading) return;
    const half = v.getFloat32(p + 61, true),
      red = v.getFloat32(p + 114, true),
      green = v.getFloat32(p + 176, true);
    const damaged = red !== half || green !== half;
    const l = layouts.get(layoutKey(v, p, damaged));
    if (!l || p + l.length > v.byteLength || (l.low !== null && l.low !== scale <= 0.2)) return;
    const tx = v.getFloat32(p + 35, true),
      ty = v.getFloat32(p + 39, true);
    if (
      !Number.isFinite(tx + ty) ||
      !aligned(v, p + 19, scale, tx, ty) ||
      !aligned(v, p + 243, scale, tx + l.x1 * scale, ty + l.y1 * scale) ||
      !aligned(v, p + l.second, scale, tx + l.x2 * scale, ty + l.y2 * scale) ||
      !same(v, p, l.ref, 0, 19) ||
      !(damaged
        ? red >= -half &&
          red <= half &&
          green >= -half &&
          green <= half &&
          same(v, p, l.ref, 43, 114) &&
          same(v, p, l.ref, 118, 176) &&
          same(v, p, l.ref, 180, 243)
        : same(v, p, l.ref, 43, 243)) ||
      !same(v, p, l.ref, 267, l.second) ||
      !same(v, p, l.ref, l.second + 24, l.length)
    )
      return;

    return l;
  }
  const packed = { x: 0, y: 0, visible: 0 };
  function plateRun(v, start, contexts, stats, rects, programs) {
    if (start + 16 > v.byteLength) return 0;
    const ctx = contexts[0];
    const first = programs && v.getUint8(start) === 254 ? programs.get(v, start) : null;
    if (!first && start + 500 > v.byteLength) return 0;
    const scale = first ? first.scale : v.getFloat32(start + 19, true);
    if (
      !(scale > 0 && scale <= (stats?.mode === 'direct' ? maxDirectPlateScale : 0.4)) ||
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
    let queued = false,
      visible = 0;
    while (p + 16 <= v.byteLength && visible < 4096) {
      const record = programs && v.getUint8(p) === 254 ? programs.get(v, p) : null;
      if (!record && v.getUint8(p) !== 33) break;
      const l = record ? record.layout : layoutAt(v, p, scale);
      if (
        !l ||
        !contexts[l.scratch] ||
        (scratch && scratch !== l.scratch) ||
        (record && (record.scale !== scale || loading || !l.tile.canvas.width))
      )
        break;
      if (record && rects?.records && (queued || !visible)) {
        const bytes = rects.records(
          v,
          p,
          programs,
          scale,
          l.scratch,
          plateTime,
          4096 - visible,
          packed,
        );
        if (bytes) {
          if (!last) ctx.setTransform(1, 0, 0, 1, 0, 0);
          queued = true;
          visible += packed.visible;
          scratch = l.scratch;
          endX = packed.x;
          endY = packed.y;
          stats.plates += bytes >>> 4;
          last = p += bytes;
          continue;
        }
      }
      const tx = v.getFloat32(p + (record ? 8 : 35), true),
        ty = v.getFloat32(p + (record ? 12 : 39), true);
      const y = ty + l.y * scale;
      const w = l.tile.radius * scale;
      if (!last) ctx.setTransform(1, 0, 0, 1, 0, 0);
      if (
        tx + w >= 0 &&
        tx - w <= ctx.canvas.width &&
        y + 44 * scale >= 0 &&
        y - 36 * scale <= ctx.canvas.height
      ) {
        const source = l.tile.canvas;
        l.tile.used = plateTime;
        if (rects && visible === rects.threshold) queued = rects.start(ctx, 0);
        if (l.damaged) {
          const i = record ? v.getUint32(p + 4, true) >>> 10 : 0;
          const half = record ? record.width / 2 : v.getFloat32(p + 61, true),
            red = record ? programs.health[i] : v.getFloat32(p + 114, true),
            green = record ? programs.health[i + 1] : v.getFloat32(p + 176, true);
          if (queued && rects.bar)
            rects.bar(tx, y, scale, half * scale, red * scale, green * scale, strokes);
          else {
            if (queued) {
              rects.end(ctx);
              queued = false;
            }
            strokes(ctx, half * scale, red * scale, green * scale, y, scale, tx);
          }
          stats.damagedPlates = (stats.damagedPlates || 0) + 1;
        }

        visible++;
        if (queued)
          rects.add(
            source,
            0,
            source.width,
            source.height,
            tx - w,
            y - 36 * scale,
            w * 2,
            80 * scale,
            1,
          );
        else ctx.drawImage(source, tx - w, y - 36 * scale, w * 2, 80 * scale);
      }
      scratch = l.scratch;
      endX = tx;
      endY = ty;
      stats.plates++;
      if (record) {
        last = p += 16;
        continue;
      }
      last = p + l.length;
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
    if (queued) rects.end(ctx);
    stats.plateRuns = (stats.plateRuns || 0) + 1;
    setFont(contexts, scratch, 14);
    ctx.setTransform(scale, 0, 0, scale, endX, endY);
    ctx.strokeStyle = '#75dd34';
    ctx.lineWidth = 7;
    ctx.beginPath();
    return last - start;
  }

  function plate(view, start, bytes, contexts, decode, stats, rects) {
    if (start + 224 > view.byteLength) return 0;
    const ctx = contexts[0];
    const scale = view.getFloat32(start + 19, true);
    if (
      !(scale > 0 && scale <= (stats?.mode === 'direct' ? maxDirectPlateScale : 0.4)) ||
      ctx?.canvas.id !== 'canvas'
    )
      return 0;
    const f = (offset) => view.getFloat32(start + offset, true);
    const op = (offset, code, id = 0) =>
      view.getUint8(start + offset) === code && view.getUint32(start + offset + 1, true) === id;
    const half = f(61);
    const y = f(52);
    const red = f(114),
      green = f(176);
    const dynamic = red !== half || green !== half;
    if (dynamic && (!stats || !(red >= -half && red <= half && green >= -half && green <= half)))
      return 0;
    const line = (offset, width, move, rgb, endpoint) =>
      op(offset, 33) &&
      f(offset + 5) === width &&
      op(offset + 9, 14) &&
      op(move, 26) &&
      f(move + 5) === -half &&
      f(move + 9) === y &&
      op(move + 13, 27) &&
      f(move + 18) === endpoint &&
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
      !line(0, 10, 43, 0x222222, half) ||
      !line(82, 6, 96, 0xdd3434, red) ||
      !op(135, 25) ||
      f(140) !== 1 ||
      !line(144, 7, 158, 0x75dd34, green) ||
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
      const density = stats?.mode === 'direct' ? directPlateDensity : scale <= 0.2 ? 0.5 : 1;
      const key =
        (dynamic ? 'labels/' : 'full/') +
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
        if (plates.size >= 128) {
          let cold;
          for (const entry of plates.values()) if (!cold || cold.used > entry.used) cold = entry;
          if (plateTime - cold.used < 1000) return 0;
          retirePlate(cold);
        }
        tile = makePlate(half, density, dynamic, stats?.mode === 'direct');
        if (!tile) return 0;
        tile.key = key;
        if (!tile.canvas.close) tile.canvas.oncontextlost = () => retirePlate(tile);
        plates.set(key, tile);
      }
      tile.used = plateTime;
      const length = secondOffset + 9 + second;
      const slot = layoutKey(view, start, dynamic);
      if (layouts.get(slot)?.tile !== tile) {
        if (layouts.size >= 128) layouts.delete(layouts.keys().next().value);
        const origin = view.byteOffset + start;
        const offset = secondOffset + 9 + 19;
        layouts.set(slot, {
          slot,
          serial: ++layoutSerial,
          damaged: dynamic,
          tile,
          scratch,
          y,
          length,
          second: offset,
          low: density === directPlateDensity ? null : density === 0.5,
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
    if (dynamic && tile) {
      if (rects) rects.bar(tx, baseline, scale, half * scale, red * scale, green * scale, strokes);
      else strokes(ctx, half, red, green, y);
      ctx.strokeStyle = '#75dd34';
      ctx.lineWidth = 7;
      stats.damagedPlates = (stats.damagedPlates || 0) + 1;
    } else {
      ctx.strokeStyle = '#75dd34';
      ctx.lineWidth = 7;
    }
    if (tile && rects)
      rects.add(
        tile.canvas,
        0,
        tile.canvas.width,
        tile.canvas.height,
        tx - tile.radius * scale,
        baseline - 36 * scale,
        tile.radius * 2 * scale,
        80 * scale,
        1,
      );
    else if (tile) ctx.drawImage(tile.canvas, -tile.radius, y - 36, tile.radius * 2, 80);
    ctx.beginPath();
    return secondOffset + 9 + second;
  }

  return {
    begin,
    measure,
    bounds,
    width,
    label,
    plate,
    plateRun,
    maxDirectPlateScale,
    layoutAt,
    retainedLayout(slot, serial) {
      const l = layouts.get(slot);
      if (
        !l ||
        loading ||
        l.serial !== serial ||
        l.low !== null ||
        !l.tile.canvas.width ||
        !l.tile.canvas.height
      )
        return;
      return l;
    },
    font,
    color,
    hudRun,
    setFont,
    flush,
  };
}
