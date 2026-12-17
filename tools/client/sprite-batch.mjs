// Decoder for the cropped 90 x 80 item image emitted by build 52618cae.
// A run may contain setTransform, drawImage and intervening alpha changes.
// Stop at the first other instruction; never reorder across a state change.
export function createSpriteBatch(document, createGpu, requested) {
  const mode = ['legacy', 'canvas', 'webgl2'].includes(requested) ? requested : 'auto';
  const enabled = mode !== 'legacy';
  const stats = {
    mode,
    gpu: mode === 'canvas' || !enabled ? 'off' : 'idle',
    plates: 0,
    plateRuns: 0,
    damagedPlates: 0,
    gpuPlates: 0,
    gpuBars: 0,
    gpuBodies: 0,
    mobBatchFallbacks: 0,
    gpuShadows: 0,
    shadowAlphaWrites: 0,
    sprites: 0,
    culled: 0,
    tiles: 0,
    gpuDraws: 0,
    gpuSprites: 0,
    particles: 0,
    gpuParticles: 0,
    reused: 0,
    gridBuilds: 0,
    gridHits: 0,
    packed: 0,
    baked: 0,
    skippedItems: 0,
  };
  const atlasSize = 1024;
  const slots = new Map();
  const free = [];
  const instances = new Float32Array(8192 * 11);
  let atlas,
    brush,
    gpu,
    version = 0,
    nextSlot = 0;
  let remaining = 0,
    coldStart = 0,
    dirty = false;
  // Small batches and large batches have different break-even points.
  // Compare the whole submission, including the eventual Canvas composite.
  const minBatch = 224;
  const trials = [0, 1].map(() => ({ gpu: [], canvas: [], choice: '' }));
  let skipUntil = 0,
    sample,
    startTime,
    uploadedThisFrame = false;
  const clock = () => performance.now();
  // Native discardable alpha canvases get destroyed and recreated by the
  // hundreds on zoom. Keep exact-size bins for the common case. Only
  // borrow from released discardable alpha surfaces, never the HUD.
  const small = new WeakSet();
  const pool = new Map();
  let pooled = 0;
  const minimum = requested === 'direct' ? 1 : 2;
  stats.tinyCreated = stats.tinyResized = 0;
  function borrow(w, h) {
    // During a zoom the working set migrates across sizes. Prefer a
    // surplus bin and break ties in favour of changing just one axis.
    // Leave small pools alone so isolated misses don't churn hot sizes.
    if (requested !== 'direct' || pooled < 8) return null;
    let donor,
      best = 0;
    for (const [key, bin] of pool) {
      if (bin.length < 2) continue;
      const score = 2 * bin.length + (key >> 6 === w || (key & 63) === h);
      if (score > best) {
        donor = bin;
        best = score;
      }
    }
    if (!donor) return null;
    const ctx = donor.pop();
    pooled--;
    if (ctx.isContextLost?.()) return null;
    // release() has already reset the context, removed the old handle
    // and invalidated the native source. Shrink before growing.
    const canvas = ctx.canvas;
    if (canvas.width > w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    if (canvas.width !== w) canvas.width = w;
    stats.reused++;
    stats.tinyResized++;
    return ctx;
  }
  function acquire(w, h, flags) {
    if (!enabled || flags !== 3 || w < minimum || h < minimum || w > 32 || h > 32) return null;
    const bin = pool.get(w * 64 + h);
    if (bin?.length) {
      const ctx = bin.pop();
      pooled--;
      if (!ctx.isContextLost?.()) {
        stats.reused++;
        return ctx;
      }
    }
    const borrowed = borrow(w, h);
    if (borrowed) return borrowed;
    stats.tinyCreated++;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    // A direct item can start as a native 2x2 surface while its sources
    // are still being created. Its labels and atlas uploads are GPU-backed.
    // A software destination would synchronously read those pixels back
    // when the first drawImage into the staging sheet flushes this canvas.
    const ctx = canvas.getContext('2d', {
      alpha: true,
      willReadFrequently: requested !== 'direct',
    });
    if (ctx) small.add(ctx);
    return ctx;
  }
  function release(ctx) {
    if (pooled >= 768 || !small.has(ctx) || !ctx.reset || ctx.isContextLost?.()) return false;
    const { width, height } = ctx.canvas;
    if (width < minimum || height < minimum || width > 32 || height > 32) return false;
    const key = width * 64 + height;
    let bin = pool.get(key);
    if (!bin) pool.set(key, (bin = []));
    ctx.reset();
    if (ctx.worldClipped) ctx.worldClipped = false;
    bin.push(ctx);
    pooled++;
    return true;
  }

  // The original client owns all of the source canvases and can recycle
  // their handles. Retain only slot numbers. Invalidate *before* any paint.
  function invalidate(id) {
    gpu?.invalidate?.(id);
    const slot = slots.get(id);
    if (slot !== undefined) {
      slots.delete(id);
      free.push(slot);
    }
  }
  function begin() {
    skipUntil = 0;
    sample = null;
    uploadedThisFrame = false;
    remaining = 16;
    coldStart = 0;
    dirty = false;
  }
  function finish() {
    if (!sample || !gpu) return;
    const { trial, path } = sample;
    sample = null;
    trial[path].push(clock() - startTime);
    if (trial.gpu.length >= 12 && trial.canvas.length >= 12) {
      const median = (a) => a.sort((x, y) => x - y)[Math.floor(a.length / 2)];
      trial.choice = median(trial.gpu) < median(trial.canvas) * 0.95 ? 'gpu' : 'canvas';
    }
  }
  function tile(id, source) {
    let slot = slots.get(id);
    if (slot !== undefined) return slot;
    if (!remaining || (coldStart && clock() - coldStart > 0.65)) {
      remaining = 0;
      return -1;
    }
    if (!coldStart) coldStart = clock();
    if (!atlas) {
      atlas = document.createElement('canvas');
      atlas.width = atlas.height = atlasSize;
      brush = atlas.getContext('2d');
      if (!brush) return -1;
      atlas.addEventListener('contextlost', () => {
        slots.clear();
        free.length = nextSlot = 0;
        brush = null;
      });
      atlas.addEventListener('contextrestored', () => {
        brush = atlas.getContext('2d');
      });
    }
    if (!brush) return -1;
    // On overflow keep the hot set. Native invalidations free cells as
    // items leave the scene. Flushing here would force repeated rebuilds.
    if (!free.length && nextSlot >= 1024) {
      remaining = 0;
      return -1;
    }
    slot = free.length ? free.pop() : nextSlot++;
    const x = (slot & 31) * 32;
    const y = (slot >> 5) * 32;
    brush.clearRect(x, y, 32, 32);
    if (source.blit)
      source.blit(
        brush,
        0,
        0,
        source.width,
        source.height,
        x + 2,
        y + 2,
        source.width,
        source.height,
      );
    else brush.drawImage(source, x + 2, y + 2);
    slots.set(id, slot);
    remaining--;
    version++;
    stats.tiles++;
    dirty = true;
    return slot;
  }
  function disableGpu() {
    gpu = null;
    stats.gpu = 'fallback';
  }
  // Compile off the active draw call. A blocked/unsupported WebGL context,
  // driver reset or failed shader never prevents native Canvas rendering.
  function warm(canvas) {
    if (stats.gpu !== 'idle') return;
    stats.gpu = 'pending';
    const start = () => {
      try {
        gpu = createGpu(document, canvas.width, canvas.height, atlasSize, disableGpu);
        stats.gpu = gpu ? 'ready' : 'fallback';
      } catch {
        disableGpu();
      }
    };
    const win = document.defaultView;
    if (win?.requestIdleCallback) win.requestIdleCallback(start, { timeout: 1500 });
    else setTimeout(start, 50);
  }
  function replay(ctx, count, left, top, right, bottom) {
    if (!count) return;
    const forced = mode === 'webgl2';
    const dense = count >= (forced ? 32 : minBatch);
    if (dense && stats.gpu === 'idle') warm(ctx.canvas);
    const trial = trials[count < minBatch * 2 ? 0 : 1];
    const eligible = gpu && dense && !uploadedThisFrame && !sample;
    let useGpu = eligible && (forced || trial.choice === 'gpu');
    if (eligible && !forced) {
      if (!trial.choice) {
        useGpu = trial.gpu.length < trial.canvas.length;
        sample = { trial, path: useGpu ? 'gpu' : 'canvas' };
        startTime = clock();
        stats.gpu = 'measuring';
      } else {
        stats.gpu = useGpu ? 'selected' : 'canvas-faster';
      }
    }
    let drawn = false;
    if (useGpu) {
      try {
        drawn = gpu.draw(
          ctx,
          atlas,
          version,
          instances,
          count,
          left,
          top,
          right - left,
          bottom - top,
        );
        if (drawn) {
          if (dirty) uploadedThisFrame = true;
          stats.gpuDraws++;
          stats.gpuSprites += count;
        }
      } catch {
        disableGpu();
      }
    }
    if (!drawn) {
      let alpha = ctx.globalAlpha;
      for (let i = 0; i < count * 11; i += 11) {
        const d = instances;
        if (alpha !== d[i + 10]) ctx.globalAlpha = alpha = d[i + 10];
        ctx.setTransform(d[i], d[i + 1], d[i + 2], d[i + 3], d[i + 4], d[i + 5]);
        ctx.drawImage(atlas, d[i + 6], d[i + 7], d[i + 8], d[i + 9], -45, -40, 90, 80);
      }
    }
    if (useGpu && !drawn) sample = null;
  }

  // Each newly visible drop can emit a burst of rotated squares. Their
  // stroke color is set but only the fill is used. Keep the final state
  // even when a whole run is outside the current interpolated viewport.
  function particles(view, start, ctx, color, scene) {
    if (!enabled || ctx?.canvas.id !== 'canvas' || ctx.globalCompositeOperation !== 'source-over')
      return 0;
    const width = ctx.canvas.width,
      height = ctx.canvas.height;
    const main = (p, op) => view.getUint32(p, true) === op && view.getUint8(p + 4) === 0;
    const f = (p) => view.getFloat32(p, true);
    const data = instances;
    let p = start,
      count = 0,
      left = width,
      right = 0,
      top = height,
      bottom = 0;
    while (p + 84 <= view.byteLength && count < 8192) {
      if (
        !main(p, 25) ||
        !main(p + 9, 21) ||
        !main(p + 17, 22) ||
        !main(p + 25, 6) ||
        !main(p + 54, 19) ||
        !main(p + 75, 25) ||
        f(p + 59) !== -0.5 ||
        f(p + 63) !== -0.5 ||
        f(p + 67) !== 1 ||
        f(p + 71) !== 1 ||
        f(p + 80) !== 1 ||
        (view.getUint32(p + 14, true) & 0xffffff) !== (view.getUint32(p + 22, true) & 0xffffff)
      )
        break;
      const a = f(p + 30),
        b = f(p + 34),
        x = f(p + 46),
        y = f(p + 50),
        alpha = f(p + 5);
      const radius = (Math.abs(a) + Math.abs(b)) * 0.5 + 1;
      if (
        !(
          radius > 1 &&
          radius <= 32 &&
          f(p + 38) === -b &&
          f(p + 42) === a &&
          Number.isFinite(x + y) &&
          alpha >= 0 &&
          alpha <= 1
        )
      )
        break;
      if (x + radius < 0 || y + radius < 0 || x - radius > width || y - radius > height || !alpha) {
        stats.culled++;
      } else {
        const i = count++ * 11;
        data[i] = a;
        data[i + 1] = b;
        data[i + 2] = -b;
        data[i + 3] = a;
        data[i + 4] = x;
        data[i + 5] = y;
        data[i + 6] = view.getUint8(p + 14) / 255;
        data[i + 7] = view.getUint8(p + 15) / 255;
        data[i + 8] = view.getUint8(p + 16) / 255;
        data[i + 9] = -1;
        data[i + 10] = alpha;
        left = Math.min(left, x - radius);
        top = Math.min(top, y - radius);
        right = Math.max(right, x + radius);
        bottom = Math.max(bottom, y + radius);
      }
      p += 84;
    }
    if (p === start) return 0;
    stats.particles += count;
    let drawn = false;
    if (scene) {
      scene.particles(ctx, data, count);
      drawn = true;
    } else if (count >= (mode === 'webgl2' ? 128 : 768)) {
      if (stats.gpu === 'idle') warm(ctx.canvas);
      if (gpu) {
        left = Math.max(0, Math.floor(left));
        top = Math.max(0, Math.floor(top));
        try {
          drawn = gpu.draw(
            ctx,
            null,
            0,
            data,
            count,
            left,
            top,
            Math.min(width, Math.ceil(right)) - left,
            Math.min(height, Math.ceil(bottom)) - top,
          );
          if (drawn) {
            stats.gpuParticles += count;
            stats.gpuDraws++;
          }
        } catch {
          disableGpu();
        }
      }
    }
    if (!drawn) {
      let last = -1;
      for (let i = 0; i < count * 11; i += 11) {
        const r = Math.round(data[i + 6] * 255),
          g = Math.round(data[i + 7] * 255),
          b = Math.round(data[i + 8] * 255);
        const rgb = (r << 16) | (g << 8) | b;
        if (last !== rgb) {
          ctx.fillStyle = color(r, g, b);
          last = rgb;
        }
        ctx.globalAlpha = data[i + 10];
        ctx.setTransform(data[i], data[i + 1], data[i + 2], data[i + 3], data[i + 4], data[i + 5]);
        ctx.fillRect(-0.5, -0.5, 1, 1);
      }
    }
    const q = p - 84;
    ctx.fillStyle = ctx.strokeStyle = color(
      view.getUint8(q + 14),
      view.getUint8(q + 15),
      view.getUint8(q + 16),
    );
    ctx.globalAlpha = 1;
    ctx.setTransform(f(q + 30), f(q + 34), f(q + 38), f(q + 42), f(q + 46), f(q + 50));
    return p - start;
  }

  function draw(view, start, contexts, scene) {
    // Even an isolated item can be far outside the viewport on the first
    // zoom frame. Avoid the expensive first draw of its new backing store.
    let sparse = start < skipUntil || !remaining;
    const ctx = contexts[0];
    if (
      !enabled ||
      !ctx ||
      ctx.canvas.id !== 'canvas' ||
      !ctx.imageSmoothingEnabled ||
      ctx.globalCompositeOperation !== 'source-over'
    )
      return 0;
    const width = ctx.canvas.width,
      height = ctx.canvas.height;
    let left = width,
      top = height,
      right = 0,
      bottom = 0;
    const end = view.byteLength;
    if (start + 70 > end || view.getFloat32(start + 54, true) !== -45) return 0;
    // Avoid atlas work for sparse drops and fragmented runs. Check only
    // command boundaries here; the full matcher below still validates every
    // field before consuming anything.
    if (!scene && !sparse && mode === 'auto') {
      let n = 0,
        q = start;
      while (
        n < minBatch &&
        q + 70 <= end &&
        view.getUint8(q) === 6 &&
        view.getUint8(q + 29) === 36
      ) {
        n++;
        q += 70;
        while (q + 9 <= end && view.getUint8(q) === 25) q += 9;
      }
      if (n < minBatch) {
        skipUntil = q;
        sparse = true;
      }
    }
    let p = start,
      cursor = start,
      count = 0,
      last = 0;
    let alpha = ctx.globalAlpha,
      lastAlpha = alpha;
    const data = instances;
    while (count < 1024 && p + 70 <= end) {
      // The source crop is in the original per-item cache. The world
      // transform includes rotation, camera interpolation and pickup scale.
      if (
        view.getUint8(p) !== 6 ||
        view.getUint32(p + 1, true) !== 0 ||
        view.getUint8(p + 29) !== 36 ||
        view.getUint32(p + 30, true) !== 0 ||
        view.getFloat32(p + 38, true) !== 0 ||
        view.getFloat32(p + 42, true) !== 0 ||
        view.getFloat32(p + 54, true) !== -45 ||
        view.getFloat32(p + 58, true) !== -40 ||
        view.getFloat32(p + 62, true) !== 90 ||
        view.getFloat32(p + 66, true) !== 80
      )
        break;
      const id = view.getUint32(p + 34, true);
      const sw = view.getFloat32(p + 46, true),
        sh = view.getFloat32(p + 50, true);
      const src = contexts[id]?.blit ? contexts[id] : contexts[id]?.canvas;
      if (
        !id ||
        id > 65535 ||
        !src ||
        !(sw > 0 && sh > 0 && sw <= src.width && sh <= src.height) ||
        src.width > 60 ||
        src.height > 60
      )
        break;
      const a = view.getFloat32(p + 5, true),
        b = view.getFloat32(p + 9, true);
      const c = view.getFloat32(p + 13, true),
        d = view.getFloat32(p + 17, true);
      const x = view.getFloat32(p + 21, true),
        y = view.getFloat32(p + 25, true);
      const rx = Math.abs(a) * 45 + Math.abs(c) * 40 + 2;
      const ry = Math.abs(b) * 45 + Math.abs(d) * 40 + 2;
      if (!(rx <= 64 && ry <= 64 && Number.isFinite(x + y))) break;
      if (x + rx < 0 || y + ry < 0 || x - rx > width || y - ry > height || !alpha) {
        stats.culled++;
      } else {
        if (scene) {
          if (!count) scene.start(ctx, 3);
          scene.item(src, id, sw, sh, a, b, c, d, x, y, alpha, rx, ry);
          count++;
        } else {
          if (sparse || rx > 32 || ry > 32 || src.width > 28 || src.height > 28) break;
          const slot = tile(id, src);
          if (slot < 0) break;
          const i = count++ * 11;
          data[i] = a;
          data[i + 1] = b;
          data[i + 2] = c;
          data[i + 3] = d;
          data[i + 4] = x;
          data[i + 5] = y;
          data[i + 6] = (slot & 31) * 32 + 2;
          data[i + 7] = (slot >> 5) * 32 + 2;
          data[i + 8] = sw;
          data[i + 9] = sh;
          data[i + 10] = alpha;
          left = Math.min(left, x - rx);
          top = Math.min(top, y - ry);
          right = Math.max(right, x + rx);
          bottom = Math.max(bottom, y + ry);
        }
      }
      last = p;
      lastAlpha = alpha;
      cursor = p += 70;
      while (p + 9 <= end && view.getUint8(p) === 25 && view.getUint32(p + 1, true) === 0) {
        const value = view.getFloat32(p + 5, true);
        if (!(value >= 0 && value <= 1)) break;
        alpha = value;
        p += 9;
      }
    }
    if (cursor === start) return 0;
    if (!scene)
      replay(
        ctx,
        count,
        Math.max(0, Math.floor(left)),
        Math.max(0, Math.floor(top)),
        Math.min(width, Math.ceil(right)),
        Math.min(height, Math.ceil(bottom)),
      );
    stats.sprites += count;
    // Restore the native state left by the last consumed transform. Alpha
    // commands after it are still owned by the original decoder.
    ctx.setTransform(
      view.getFloat32(last + 5, true),
      view.getFloat32(last + 9, true),
      view.getFloat32(last + 13, true),
      view.getFloat32(last + 17, true),
      view.getFloat32(last + 21, true),
      view.getFloat32(last + 25, true),
    );
    ctx.globalAlpha = lastAlpha;
    return cursor - start;
  }
  // Only collect the tail of a long run. Small runs use direct Canvas
  // calls with shared state. Benchmark each layer independently, since a
  // second GPU canvas composite can be expensive on integrated graphics.
  const shadowTrial = { gpu: [], canvas: [], choice: '' };
  const rectSources = [],
    rectIds = new Uint32Array(8192);
  let rectCount = 0,
    rectKind = 0,
    minX,
    minY,
    maxX,
    maxY;
  function startRects(ctx, kind) {
    if (stats.gpu === 'idle') warm(ctx.canvas);
    if (!gpu?.rectangles || (kind ? shadowTrial.choice === 'canvas' : !attemptPlates)) return false;
    rectKind = kind;
    rectCount = 0;
    minX = ctx.canvas.width;
    minY = ctx.canvas.height;
    maxX = maxY = 0;
    return true;
  }
  function rect(src, id, sw, sh, x, y, w, h, alpha) {
    const i = rectCount * 11,
      d = instances;
    rectSources[rectCount] = src;
    rectIds[rectCount++] = id;
    d[i] = w / 90;
    d[i + 1] = d[i + 2] = 0;
    d[i + 3] = h / 80;
    d[i + 4] = x + w / 2;
    d[i + 5] = y + h / 2;
    d[i + 8] = sw;
    d[i + 9] = sh;
    d[i + 10] = alpha;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x + w);
    maxY = Math.max(maxY, y + h);
  }
  let bars = 0,
    paintBar;
  function bar(x, y, scale, half, red, green, stroke) {
    const i = rectCount * 11,
      d = instances;
    rectSources[rectCount++] = null;
    d[i] = scale;
    d[i + 1] = half;
    d[i + 2] = red;
    d[i + 3] = green;
    d[i + 4] = x;
    d[i + 5] = y;
    d[i + 8] = -1;
    d[i + 9] = 1;
    d[i + 10] = 1;
    bars++;
    paintBar = stroke;
  }
  function endRects(ctx) {
    const count = rectCount;
    if (!count) return;
    const trial = shadowTrial,
      force = mode === 'webgl2';
    const dense = count >= (force ? 8 : 160);
    const useGpu =
      dense &&
      (!rectKind || force || trial.choice === 'gpu' || trial.gpu.length < trial.canvas.length);
    const testing = rectKind && dense && !force && !trial.choice;
    const start = testing ? clock() : 0;
    let drawn = false;
    if (useGpu) {
      const x = Math.max(0, Math.floor(minX)),
        y = Math.max(0, Math.floor(minY));
      try {
        drawn = gpu.rectangles(
          ctx,
          rectSources,
          rectIds,
          instances,
          count,
          x,
          y,
          Math.min(ctx.canvas.width, Math.ceil(maxX)) - x,
          Math.min(ctx.canvas.height, Math.ceil(maxY)) - y,
        );
      } catch {
        disableGpu();
      }
    }
    if (drawn) {
      stats.gpuDraws++;
      if (rectKind) stats.gpuShadows += count;
      else {
        submittedPlates = true;
        stats.gpuPlates += count - bars;
        stats.gpuBars += bars;
      }
    } else {
      const d = instances;
      let alpha = ctx.globalAlpha;
      for (let j = 0; j < count; j++) {
        const i = j * 11,
          w = d[i] * 90,
          h = d[i + 3] * 80;
        if (alpha !== d[i + 10]) {
          ctx.globalAlpha = alpha = d[i + 10];
          stats.shadowAlphaWrites++;
        }
        if (!rectSources[j]) {
          paintBar(ctx, d[i + 1], d[i + 2], d[i + 3], d[i + 5], d[i], d[i + 4]);
          continue;
        }
        ctx.drawImage(
          rectSources[j],
          0,
          0,
          d[i + 8],
          d[i + 9],
          d[i + 4] - w / 2,
          d[i + 5] - h / 2,
          w,
          h,
        );
      }
    }
    rectSources.length = rectCount = bars = 0;
    if (testing) {
      if (useGpu && !drawn) {
        if ((trial.failures = (trial.failures || 0) + 1) > 6) trial.choice = 'canvas';
      } else {
        trial[drawn ? 'gpu' : 'canvas'].push((clock() - start) / count);
        if (trial.gpu.length >= 8 && trial.canvas.length >= 8) {
          const median = (a) => a.sort((a, b) => a - b)[4];
          trial.choice = median(trial.gpu) < median(trial.canvas) * 0.85 ? 'gpu' : 'canvas';
          stats.shadowBackend = trial.choice;
        }
      }
    }
  }
  const rectangles = {
    start: startRects,
    bar,
    add: rect,
    end: endRects,
    threshold: mode === 'webgl2' ? 16 : 128,
  };

  // Collect a contiguous span only, never reorder translucent overlays
  // or cross a native save/restore boundary outside the recognised group.
  // A WebGL composite can shift time between drawImage and the browser's
  // subsequent commit. Compare whole main-loop intervals on adjacent frames
  // at similar density. Never time just the JS call that queues the work.
  const bodySources = [];
  const forced = mode === 'webgl2';
  const trial = () => ({ gpu: [], canvas: [], choice: '', failures: 0 });
  const bodyTrials = [trial(), trial()],
    statusTrials = [trial(), trial()];
  // A single frame's time cannot be attributed to two changes. Finish the
  // body comparison at this density before measuring the status pass.
  function record(test, on, success, dt) {
    if (!test || !(dt > 0 && dt < 100)) return;
    if (on && !success) {
      if (++test.failures >= 32) test.choice = 'canvas';
      return;
    }
    test.failures = 0;
    if (test.choice) return;
    (success ? test.gpu : test.canvas).push(dt);
    if (test.canvas.length >= 24 && test.gpu.length >= 24) {
      const median = (a) => a.sort((x, y) => x - y)[12];
      test.choice = median(test.gpu) < median(test.canvas) * 0.97 ? 'gpu' : 'canvas';
    }
  }
  function preferGpu(test) {
    if (forced) return true;
    if (!test) return false;
    if (test.choice) return test.choice === 'gpu';
    const phase = (test.canvas.length + test.gpu.length) % 4;
    return phase === 1 || phase === 2;
  }
  let bodyCount = 0,
    bodyOK = true,
    largest = 0,
    testing,
    attempt = forced,
    submitted = false,
    previous = 0,
    previousPlates = 0,
    plateTest,
    attemptPlates = forced,
    submittedPlates = false;
  function frame(now) {
    const dt = now - previous;
    previous = now;
    const plateCount = stats.plates - previousPlates;
    previousPlates = stats.plates;
    const next =
      !forced && gpu?.bodies && largest >= 320 ? bodyTrials[+(largest >= 800)] : undefined;
    if (next === testing) record(testing, attempt, submitted, dt);
    const status =
      !forced && gpu?.rectangles && plateCount >= 700 && (!next || next.choice)
        ? statusTrials[+(plateCount >= 1600)]
        : undefined;
    if (status === plateTest && next === testing)
      record(plateTest, attemptPlates, submittedPlates, dt);
    largest = 0;
    submitted = submittedPlates = false;
    testing = next;
    plateTest = status;
    attempt = preferGpu(testing);
    attemptPlates = preferGpu(plateTest);
    stats.bodyBackend = forced ? 'webgl2' : testing?.choice || (testing ? 'measuring' : 'canvas');
    stats.plateBackend = forced
      ? 'webgl2'
      : plateTest?.choice || (plateTest ? 'measuring' : 'canvas');
  }
  function noteBodies(ctx, count) {
    largest = Math.max(largest, count);
    if (stats.gpu === 'idle') warm(ctx.canvas);
  }
  function startBodies(ctx) {
    if (!attempt) return false;
    if (forced && stats.gpu === 'idle') warm(ctx.canvas);
    if (!gpu?.bodies) return false;
    bodyCount = 0;
    bodyOK = true;
    minX = ctx.canvas.width;
    minY = ctx.canvas.height;
    maxX = maxY = 0;
    return true;
  }
  function addBody(f, a, b, x, y) {
    const i = bodyCount * 11,
      d = instances;
    bodySources[bodyCount++] = f;
    const w = f.side,
      u = f.x + w / 2,
      v = f.y + w / 2;
    const cx = x + a * u - b * v,
      cy = y + b * u + a * v;
    const r = ((Math.abs(a) + Math.abs(b)) * w) / 2;
    if (f.width > 128 && r > 64) bodyOK = false;
    d[i] = (a * w) / 90;
    d[i + 1] = (b * w) / 90;
    d[i + 2] = (-b * w) / 80;
    d[i + 3] = (a * w) / 80;
    d[i + 4] = cx;
    d[i + 5] = cy;
    d[i + 8] = d[i + 9] = Math.min(128, f.width);
    d[i + 10] = 1;
    minX = Math.min(minX, cx - r);
    minY = Math.min(minY, cy - r);
    maxX = Math.max(maxX, cx + r);
    maxY = Math.max(maxY, cy + r);
  }
  function endBodies(ctx) {
    const count = bodyCount,
      use = bodyOK && count >= (forced ? 8 : 225);
    let drawn = false;
    if (use) {
      const x = Math.max(0, Math.floor(minX)),
        y = Math.max(0, Math.floor(minY));
      try {
        drawn = gpu.bodies(
          ctx,
          bodySources,
          instances,
          count,
          x,
          y,
          Math.min(ctx.canvas.width, Math.ceil(maxX)) - x,
          Math.min(ctx.canvas.height, Math.ceil(maxY)) - y,
        );
      } catch {
        disableGpu();
      }
    }
    if (drawn) {
      stats.gpuDraws++;
      stats.gpuBodies += count;
      submitted = true;
    } else {
      if (use) stats.mobBatchFallbacks++;
      for (let j = 0; j < count; j++) {
        const i = j * 11,
          f = bodySources[j],
          d = instances;
        const a = (d[i] * 90) / f.side,
          b = (d[i + 1] * 90) / f.side;
        ctx.setTransform(a, b, -b, a, d[i + 4], d[i + 5]);
        ctx.drawImage(f.canvas, -f.side / 2, -f.side / 2, f.side, f.side);
      }
    }
    bodySources.fill(null, 0, count);
    bodyCount = 0;
  }
  const bodies = {
    note: noteBodies,
    start: startBodies,
    add: addBody,
    end: endBodies,
    threshold: mode === 'webgl2' ? 16 : 64,
  };
  return {
    rectangles,
    bodies,
    frame,
    enabled,
    stats,
    draw,
    particles,
    begin,
    finish,
    invalidate,
    acquire,
    release,
    small,
  };
}
