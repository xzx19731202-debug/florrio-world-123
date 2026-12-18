// Serialize only changing texture rectangles and the ordered instance stream.
// The native client owns gameplay, input, and all HUD paint commands.
export function createMotionPresenter(canvas, stats, local) {
  if (!globalThis.Worker || !globalThis.OffscreenCanvas || !canvas.transferControlToOffscreen)
    return local(canvas);
  stats.motionOrdered = true;
  let worker;
  try {
    worker = canvas.gameLink || new Worker('/direct-worker.js');
  } catch {
    return local(canvas);
  }
  const dimensions = {
    ownerDocument: canvas.ownerDocument,
    width: canvas.width,
    height: canvas.height,
  };
  const pool = [],
    strips = { free: [], pixels: 0, limit: 72, budget: 12 * 1024 * 1024 },
    surfaces = { free: [], pixels: 0, limit: 2, budget: Infinity };
  // A zoom can fill every slot with tiny split batches. A returned
  // large buffer must still be eligible for the next dense frame. Every
  // larger block can also hold a smaller draw. Keep at most twelve, each
  // bounded by the 8192-instance limit (512 KiB after rounding).
  const maxBuffers = 12;
  stats.motionStreamAllocations =
    stats.motionStreamBytes =
    stats.motionStreamReuses =
    stats.motionStreamRetiredBytes =
      0;
  function recycleStream(buffer) {
    if (pool.length < maxBuffers) {
      pool.push(buffer);
      return;
    }
    let smallest = 0;
    for (let i = 1; i < pool.length; i++)
      if (pool[i].byteLength < pool[smallest].byteLength) smallest = i;
    if (buffer.byteLength > pool[smallest].byteLength) {
      stats.motionStreamRetiredBytes += pool[smallest].byteLength;
      pool[smallest] = buffer;
    } else stats.motionStreamRetiredBytes += buffer.byteLength;
  }
  function takeStream(bytes) {
    // Find the tightest fit without allocating an iterator or splice result.
    let best = -1;
    for (let i = 0; i < pool.length; i++) {
      const size = pool[i].byteLength;
      if (size >= bytes && (best < 0 || size < pool[best].byteLength)) best = i;
    }
    if (best >= 0) {
      const buffer = pool[best];
      pool[best] = pool[pool.length - 1];
      pool.pop();
      stats.motionStreamReuses++;
      return buffer;
    }
    const capacity = Math.max(512, 2 ** Math.ceil(Math.log2(bytes)));
    stats.motionStreamAllocations++;
    stats.motionStreamBytes += capacity;
    return new ArrayBuffer(capacity);
  }
  // The first substantial atlas run is kept on both sides of the ordered
  // channel. Independent images and later runs keep their own streaming VAO.
  let retained = false,
    previous,
    previousSize = 0,
    previousSerial = 0,
    streamUntil = 0;
  stats.motionDynamicFrames = 0;
  stats.motionDeltaBytes = stats.motionDeltaSaved = stats.motionDeltaFrames = 0;
  let effects,
    nextSweep = 0;
  stats.motionSheetBuilds = stats.motionSheetHits = stats.motionSheetEvictions = 0;
  let live = false,
    closed = false,
    frame,
    serial = 0,
    epoch = 1;
  let callback,
    watchdog,
    lastScale = 0,
    lastBegin = 0;
  // Register rAF before rendering. Only the native client can request
  // another game update. During a zoom the compositor occasionally skips
  // a callback even with an empty queue. Once the worker has observed
  // 165 Hz, allow one pending request to run on a late refresh. Both
  // paths consume the same request. Never replay a backlog or run an
  // independent timer loop when the browser stops sending frames.
  const period = 1000 / 165;
  let gamePending = false,
    nextGameTick,
    lastRefresh = 0,
    fastRefreshes = 0,
    guardUntil = 0,
    alarm = 0,
    due = 0,
    served = 0;
  stats.motionGameDeadlines = 0;
  function lateRefresh() {
    alarm = 0;
    const now = performance.now();
    if (
      !nextGameTick ||
      !live ||
      document.hidden ||
      serial - stats.motionCompleted >= 3 ||
      now < due ||
      now - due >= period / 2
    )
      return;
    const fn = nextGameTick;
    nextGameTick = null;
    served = due;
    stats.motionGameDeadlines++;
    fn(now);
  }
  function gameFrame(time) {
    if (alarm) clearTimeout(alarm);
    alarm = 0;
    const span = time - lastRefresh;
    lastRefresh = time;
    if (Math.abs(span - period) < 0.2) fastRefreshes = Math.min(12, fastRefreshes + 1);
    else if (Math.abs(span - 2 * period) < 0.2) fastRefreshes = Math.max(0, fastRefreshes - 2);
    else fastRefreshes = 0;
    const fn = nextGameTick;
    if (!fn) {
      gamePending = false;
      served = fastRefreshes = 0;
      return;
    }
    requestAnimationFrame(gameFrame);
    // A pending native update owns resources allocated in that update.
    // Keep its rAF request queued until both ends have reset the atlas.
    if (!live && !closed) return;
    const now = performance.now();
    due = time + period;
    if (time < guardUntil && fastRefreshes >= 6 && now < due - 0.3)
      alarm = setTimeout(lateRefresh, Math.ceil(due + 0.4 - now));
    if (served && time < served + period / 2) return;
    served = 0;
    nextGameTick = null;
    fn(time);
  }
  function resume() {
    if (!callback) return;
    const tick = callback;
    callback = null;
    clearTimeout(watchdog);
    requestAnimationFrame(function wait(time) {
      if (!live && !closed) requestAnimationFrame(wait);
      else tick(time);
    });
  }
  stats.motionState = 'starting';
  stats.motionFrames = stats.motionFresh = stats.motionMissed = stats.motionInterpolated = 0;
  stats.motionPackets = stats.motionBitmaps = stats.motionDropped = 0;
  stats.motionCompleted = 0;
  stats.motionPaced = stats.motionUploadPixels = 0;
  stats.motionFps = stats.motionInputFps = stats.motionPresented = 0;
  function fail(reason) {
    if (closed) return;
    closed = true;
    if (canvas.gameLink) worker.close();
    else worker.terminate();
    live = false;
    stats.motionState = 'lost';
    stats.motionError = String(reason);
    resume();
    // Hand back a normal canvas if the optional presenter cannot run.
    canvas.dispatchEvent(new Event('worldpresenterfailed'));
  }
  worker.onerror = (e) => {
    e.preventDefault();
    fail(e.message);
  };
  let readyHud = false,
    hudSender,
    vectorSender;
  worker.onmessage = ({ data }) => {
    if (data.vectorBuffers) for (const b of data.vectorBuffers) vectorSender?.recycle(b);
    if (data.hudBuffer) hudSender?.recycle(data.hudBuffer);
    if (data.hudReady) readyHud = true;
    if (data.error) return fail(data.error);
    if (data.suspended) {
      live = readyHud = false;
      stats.motionState = 'restoring';
      canvas.dispatchEvent(new Event('worldpresenterreset'));
      worker.postMessage({ resume: true, epoch: ++epoch });
      return;
    }
    if (data.ready) {
      retained = !!data.retained;
      live = true;
      stats.motionState = 'ready';
      if (data.restored) canvas.dispatchEvent(new Event('worldpresenterready'));
    }
    if (data.done) {
      stats.motionCompleted = data.done;
      if (callback && serial - data.done < 3) resume();
    }
    if (data.telemetry) Object.assign(stats, data.telemetry);
    if (data.recycle) for (const buf of data.recycle) recycleStream(buf);
  };
  let offscreen;
  try {
    offscreen = canvas.transferControlToOffscreen();
  } catch {
    if (canvas.gameLink) worker.close();
    else worker.terminate();
    stats.motionState = 'unavailable';
    return local(canvas);
  }
  worker.postMessage({ canvas: offscreen }, [offscreen]);
  function capture(image, left, top, w, h, consume, region = false) {
    // The interleaved foreground is discarded immediately after use.
    // Keep the small vector strip cached and copy only its dirty rectangle.
    if (consume && image.transferToImageBitmap) {
      const ground = effects?.sheet.canvas === image;
      if (ground) {
        if (effects.paint) {
          effects.paint.restore();
          effects.paint.releasePaint();
        } else effects.sheet.restore();
      }
      const bitmap = image.transferToImageBitmap();
      if (ground) {
        releaseSheet(effects);
        effects = null;
      }
      frame.transfer.push(bitmap);
      stats.motionBitmaps++;
      return bitmap;
    }
    const cell = staging(w, h, region);
    const sheet = cell.sheet;
    sheet.drawImage(image, left, top, w, h, 0, 0, w, h);
    const map = sheet.canvas.transferToImageBitmap();
    releaseSheet(cell);
    frame.transfer.push(map);
    stats.motionBitmaps++;
    return map;
  }
  // Slots on a 256px page are assigned in order. A page touched in this
  // packet is pinned until submission, so the unallocated suffix is safe
  // padding. Never include an older row or an earlier cell in an upload.
  const batches = new Map();
  stats.directJoinedUploads = 0;
  function pack(page, x, y, w, h, image, left, top) {
    let group = batches.get(page);
    if (!group || y >= group.op.y + group.op.h) {
      if (group) sendGroup(group);
      const width = page.x + 256 - x;
      const height =
        x === page.x && page.sw === 128 && page.sh === 128 ? page.y + 256 - y : page.sh;
      const cell = staging(width, height, false);
      const op = { x, y, w: width, h: height, map: null };
      frame.ops.push(op);
      batches.set(page, (group = { cell, op }));
    } else stats.directJoinedUploads++;
    group.cell.sheet.drawImage(image, left, top, w, h, x - group.op.x, y - group.op.y, w, h);
  }
  function sendGroup({ cell, op }) {
    op.map = cell.sheet.canvas.transferToImageBitmap();
    frame.transfer.push(op.map);
    stats.motionBitmaps++;
    releaseSheet(cell);
  }
  function staging(w, h, region) {
    // The ground-effects rectangle varies by a few cells while scrolling.
    // Pool the backing sizes, keeping the exact source and instance bounds.
    // The shader clamps to the original region, never to the padding.
    const width = region ? (w + 127) & ~127 : w;
    const height = region ? (h + 127) & ~127 : h;
    // Several pages can need the same dimensions in one packet. An
    // active sheet is private until transferToImageBitmap clears it.
    const key = width * 65536 + height;
    const area = width * height;
    const cache = area > 1024 * 1024 ? surfaces : strips;
    const free = cache.free;
    for (let i = free.length - 1; i >= 0; i--) {
      const cell = free[i];
      if (cell.key !== key) continue;
      free[i] = free[free.length - 1];
      free.pop();
      cache.pixels -= area;
      if (cell.sheet.isContextLost?.()) break;
      stats.motionSheetHits++;
      return cell;
    }
    const sheet = new OffscreenCanvas(width, height).getContext('2d');
    stats.motionSheetBuilds++;
    return { sheet, key, area, cache, used: 0 };
  }
  function evictSheet(cache, cutoff) {
    const free = cache.free;
    let victim = -1;
    for (let i = 0; i < free.length; i++) {
      if (free[i].used >= cutoff) continue;
      cutoff = free[i].used;
      victim = i;
    }
    if (victim < 0) return false;
    cache.pixels -= free[victim].area;
    free[victim] = free[free.length - 1];
    free.pop();
    stats.motionSheetEvictions++;
    return true;
  }
  function releaseSheet(cell) {
    const { cache, area } = cell;
    // Never discard a long list of small sheets to admit a rare large
    // one. The two full-size map slots have their own independent limit.
    for (let n = 0; cache.free.length >= cache.limit || cache.pixels + area > cache.budget; n++) {
      if (n === 2 || !evictSheet(cache, Infinity)) return;
    }
    cell.used = lastBegin;
    cache.pixels += area;
    cache.free.push(cell);
  }
  return {
    effects(w, h, makePaint) {
      effects = staging(w, h, true);
      // Ground effects replay native transforms and styles. Keep the
      // neutral state required by later map and sprite copies.
      if (makePaint && !effects.paint) effects.paint = makePaint(effects.sheet, stats);
      const target = effects.paint ? effects.paint.begin() : effects.sheet;
      target.save();
      return target;
    },
    remote: true,
    ordered: true,
    hudReady: () => readyHud,
    consumeStrip: true,
    wrap: true,
    dimensions,
    ready: () => live,
    schedule(tick) {
      // Ordered producers receive their own native rAF. Waiting for
      // the graphics worker's acknowledgement here loses game ticks.
      if (!live || callback || document.hidden) return false;
      if (serial - stats.motionCompleted < 3) {
        nextGameTick = tick;
        if (!gamePending) {
          gamePending = true;
          requestAnimationFrame(gameFrame);
        }
        return true;
      }
      callback = tick;
      // One outstanding request. A busy game loop never has to catch up
      // on old refresh messages ahead of input, networking or navigation.
      watchdog = setTimeout(() => resume(), 64);
      return true;
    },
    resize(w, h) {
      dimensions.width = w;
      dimensions.height = h;
    },
    begin(w, h, x, y, z) {
      const now = performance.now();
      if (now >= nextSweep) {
        nextSweep = now + 500;
        evictSheet(strips, now - 15000);
        evictSheet(surfaces, now - 15000);
      }
      if (lastScale && Math.abs(z - lastScale) > z * 0.0001) guardUntil = now + 170;
      lastBegin = now;
      lastScale = z;
      frame = {
        w,
        h,
        x,
        y,
        z,
        serial: ++serial,
        epoch,
        ops: [],
        transfer: [],
      };
    },
    terrain(patch, image, edge) {
      frame.terrain = patch;
      if (!image) return;
      if (!edge) {
        frame.ground = capture(image, 0, 0, patch.sw, patch.sh, false, true);
        return;
      }
      // Wrap at the actual backing boundary. Each piece is a complete
      // bitmap so the worker never asks the driver for a source crop.
      const r = patch.region,
        updates = (patch.updates = []);
      for (let dy = 0; dy < edge.h; ) {
        const y = (r.y + edge.y + dy) % r.h,
          h = Math.min(edge.h - dy, r.h - y);
        for (let dx = 0; dx < edge.w; ) {
          const x = (r.x + edge.x + dx) % r.w,
            w = Math.min(edge.w - dx, r.w - x);
          updates.push({ x, y, map: capture(image, edge.x + dx, edge.y + dy, w, h) });
          dx += w;
        }
        dy += h;
      }
    },
    background(bitmap) {
      frame.ground = bitmap;
      frame.transfer.push(bitmap);
    },
    uploadStrip(w, h, vector, sender) {
      vectorSender = sender;
      frame.ops.push({ w, h, vector });
      frame.transfer.push(vector.v.buffer);
    },
    overlay(bitmap, packet, sender) {
      if (packet) {
        hudSender = sender;
        frame.hud = packet;
        frame.transfer.push(packet.v.buffer);
        for (const item of packet.changes) if (item.bitmap) frame.transfer.push(item.bitmap);
        return;
      }
      frame.overlay = bitmap;
      frame.transfer.push(bitmap);
    },
    upload(x, y, w, h, image, left = 0, top = 0, consume = false, page) {
      if (page && page.sw <= 128 && page.sh <= 128) return pack(page, x, y, w, h, image, left, top);
      frame.ops.push({ x, y, w, h, map: capture(image, left, top, w, h, consume) });
    },
    draw(v, n, src, _keys, consume = false) {
      if (retained && !src && n >= 32 && n <= 8192 && previousSerial !== serial && !frame.dynamic) {
        const size = n * 12;
        if (serial >= streamUntil) {
          if (!previous || previous.length < size) {
            previous = new Float32Array(2 ** Math.ceil(Math.log2(size)));
            previousSize = previousSerial = 0;
          }
          let first = 0,
            last = size;
          const common = Math.min(previousSize, size);
          while (first < common && v[first] === previous[first]) first++;
          if (previousSize === size)
            while (last > first && v[last - 1] === previous[last - 1]) last--;
          const bytes = (last - first) * 4;
          // If nearly everything changes, rotate streamed buffers rather
          // than comparing and shadowing the same moving run every frame.
          if (previousSerial && size >= 3072 && last - first > size * 0.95) {
            streamUntil = serial + 24;
            previousSerial = previousSize = 0;
          } else {
            let verts;
            if (bytes) {
              const buf = takeStream(bytes);
              verts = new Float32Array(buf, 0, last - first);
              verts.set(v.subarray(first, last));
              previous.set(verts, first);
              frame.transfer.push(buf);
            }
            frame.ops.push({ n, verts, baseSerial: previousSerial, offset: first });
            previousSize = size;
            previousSerial = serial;
            stats.motionDeltaBytes += bytes;
            stats.motionDeltaSaved += size * 4 - bytes;
            if (bytes !== size * 4) stats.motionDeltaFrames++;
            return;
          }
        }
        frame.dynamic = true;
        stats.motionDynamicFrames++;
        // Seed a fresh base after the streaming interval.
      }
      const buf = takeStream(n * 48);
      const verts = new Float32Array(buf, 0, n * 12);
      verts.set(v.subarray(0, n * 12));
      frame.transfer.push(buf);
      frame.ops.push({
        n,
        verts,
        src: src?.region
          ? capture(src.region, src.left, src.top, src.width, src.height, false, true)
          : src && capture(src, 0, 0, src.width, src.height, consume),
      });
    },
    finish() {
      if (!frame) return;
      for (const group of batches.values()) sendGroup(group);
      batches.clear();
      const transfer = frame.transfer;
      let pixels = 0;
      for (const op of frame.ops) {
        const bitmap = op.map || op.src;
        if (bitmap) pixels += bitmap.width * bitmap.height;
      }
      if (frame.ground) pixels += frame.ground.width * frame.ground.height;
      if (frame.terrain?.updates)
        for (const piece of frame.terrain.updates) pixels += piece.map.width * piece.map.height;
      stats.motionUploadPixels = pixels;
      delete frame.transfer;
      worker.postMessage(frame, transfer);
      frame = null;
      stats.motionPackets++;
    },
    stop() {
      previous = null;
      previousSize = previousSerial = streamUntil = 0;
      batches.clear();
      if (alarm) clearTimeout(alarm);
      alarm = guardUntil = fastRefreshes = 0;
      lastScale = 0;
      effects = null;
      surfaces.free.length = strips.free.length = 0;
      surfaces.pixels = strips.pixels = 0;
      if (live) worker.postMessage({ stop: true, epoch: ++epoch });
      resume();
    },
  };
}

// The producer owns the game clock. Submit each complete scene and HUD in order.
export function runDirectWorker(scope, createDevice, makeHud, makeLayers) {
  let layers,
    retainedSerial = 0,
    retainedSize = 0,
    epoch = 1;
  let hudPlayer, stripPlayer;
  let send = scope.postMessage.bind(scope);
  let front, display, device, canvas;
  let frames = 0,
    missed = 0,
    dropped = 0,
    since = 0,
    prev = 0;
  const period = 1000 / 165;
  let presented = 0,
    rateStart = 0,
    initialFrames = 0,
    initialPackets = 0,
    inputFps = 0,
    outputFps = 0;
  function markPresented(time, serial) {
    presented++;
    if (!rateStart || time - rateStart >= 1000) {
      if (rateStart) {
        outputFps = ((presented - initialFrames) * 1000) / (time - rateStart);
        inputFps = ((serial - initialPackets) * 1000) / (time - rateStart);
      }
      rateStart = time;
      initialPackets = serial;
      initialFrames = presented;
    }
  }
  function release(packet) {
    if (!packet) return;
    packet.ground?.close();
    if (packet.terrain?.updates) for (const piece of packet.terrain.updates) piece.map.close();
    packet.overlay?.close();
    const recycle = [];
    let vectorBuffers;
    for (const op of packet.ops) {
      if (op.map) op.map.close();
      if (op.src) op.src.close();
      if (op.vector) (vectorBuffers ??= []).push(op.vector.v.buffer);
      if (op.verts) recycle.push(op.verts.buffer);
    }
    const hudBuffer = packet.hud?.v.buffer;
    if (vectorBuffers) {
      const transfer = recycle.concat(vectorBuffers);
      if (hudBuffer) transfer.push(hudBuffer);
      send({ recycle, done: packet.serial, hudBuffer, vectorBuffers }, transfer);
    } else if (hudBuffer)
      send({ recycle, done: packet.serial, hudBuffer }, [...recycle, hudBuffer]);
    else send({ recycle, done: packet.serial }, recycle);
  }
  function compose(f) {
    device.begin(f.w, f.h, f.x, f.y, f.z);
    layers?.begin();
    device.background(f.ground, f.w, f.h, false, f.terrain);
    if (f.terrain?.updates) {
      for (const piece of f.terrain.updates) piece.map.close();
      f.terrain.updates = null;
    }
    if (f.ground) {
      f.ground.close();
      f.ground = null;
    }
    for (const op of f.ops) {
      if (op.vector) {
        const stripImage = stripPlayer.renderStrip(op.w, op.h, op.vector);
        if (stripImage)
          try {
            device.upload(0, 1792, op.w, op.h, stripImage);
          } finally {
            stripImage.close();
          }
      }
      if (op.map) {
        device.upload(op.x, op.y, op.w, op.h, op.map);
      }
      if (!op.n) continue;
      if (op.offset !== undefined) {
        const end = op.offset + (op.verts?.length ?? 0),
          size = op.n * 12;
        if (
          !Number.isInteger(op.offset) ||
          op.offset < 0 ||
          end > size ||
          size > 8192 * 12 ||
          (op.baseSerial
            ? op.baseSerial !== retainedSerial ||
              op.offset > retainedSize ||
              (size > retainedSize && end !== size)
            : op.offset !== 0 || end !== size)
        )
          throw Error('Missing WebGL instance base');
        retainedSerial = f.serial;
        retainedSize = size;
      }
      device.draw(op.verts, op.n, op.src, true, false, op.offset);
    }
    if (f.hud) f.overlay = hudPlayer.render(f.w, f.h, f.hud);
    if (f.overlay || !f.hud) device.background(f.overlay, f.w, f.h, true);
    if (f.overlay) {
      f.overlay.close();
      f.overlay = null;
    }
  }
  // Only completed images wait for the display. Keep one extra for jitter.
  const readyImages = [];
  let showPending = false;
  function showGameFrame(time) {
    const f = readyImages.shift();
    if (!f) {
      showPending = false;
      return;
    }
    if (front.width !== f.image.width) front.width = f.image.width;
    if (front.height !== f.image.height) front.height = f.image.height;
    display.transferFromImageBitmap(f.image);
    markPresented(time, f.serial);
    if (readyImages.length) scope.requestAnimationFrame(showGameFrame);
    else showPending = false;
  }
  // The game loop owns rAF. Each arriving frame is complete. Execute
  // it in order, with no second scheduler or extrapolation.
  function submitGameFrame(f) {
    if (canvas.width !== f.w) canvas.width = f.w;
    if (canvas.height !== f.h) canvas.height = f.h;
    compose(f);
    if (display) {
      if (readyImages.length >= 2) {
        readyImages.shift().image.close();
        dropped++;
      }
      if (!showPending) {
        showPending = true;
        scope.requestAnimationFrame(showGameFrame);
      }
      readyImages.push({ image: canvas.transferToImageBitmap(), serial: f.serial });
    }
    const now = scope.performance.now();
    frames++;
    if (prev) missed += Math.max(0, Math.round((now - prev) / period) - 1);
    prev = now;
    if (!since) since = now;
    if (now - since >= 250) {
      send({
        telemetry: {
          ...device.imageStats,
          ...layers?.stats,
          motionFrames: frames,
          motionFresh: frames,
          motionMissed: missed,
          motionTime: now,
          motionDropped: dropped,
          motionPresented: presented,
          motionFps: outputFps,
          motionInputFps: inputFps,
        },
      });
      since = now;
    }
    release(f);
  }

  let waiting = false,
    lost = false,
    fontReady = false,
    timeout;
  function enableHud() {
    if (!device || !fontReady || lost || waiting) return;
    hudPlayer = makeHud(layers);
    stripPlayer = makeHud(layers);
    send({ hudReady: true });
  }
  function initialize(restored) {
    if (lost || waiting) return;
    if (timeout) clearTimeout(timeout);
    try {
      device = createDevice(canvas, 3072);
      if (!device || !scope.requestAnimationFrame) throw Error('WebGL2 unavailable');
      if (makeLayers) layers = makeLayers(device);
      enableHud();
      send({ ready: true, retained: !!device.gl, restored });
    } catch (error) {
      send({ error: String(error) });
    }
  }
  function suspend(e) {
    e.preventDefault();
    if (lost) return;
    lost = waiting = true;
    hudPlayer?.stop();
    stripPlayer?.stop();
    while (readyImages.length) readyImages.pop().image.close();
    hudPlayer = stripPlayer = layers = device = null;
    retainedSerial = retainedSize = prev = since = rateStart = 0;
    send({ suspended: true });
    timeout = setTimeout(() => send({ error: 'WebGL2 restore timeout' }), 8000);
  }
  scope.onmessage = ({ data: p }) => {
    if (p.link) {
      p.link.onmessage = scope.onmessage;
      send = p.link.postMessage.bind(p.link);
      return;
    }
    if (p.canvas) {
      // Wait for the same font as the original client before sending HUD commands.
      if (makeHud && scope.fonts && typeof FontFace === 'function') {
        const face = new FontFace('Game', "url('/Ubuntu-B.ttf')", { weight: '700' });
        scope.fonts.add(face);
        face
          .load()
          .then(() => {
            fontReady = true;
            enableHud();
          })
          .catch(() => {});
      }
      front = p.canvas;
      display = front.getContext?.('bitmaprenderer');
      canvas = display ? new OffscreenCanvas(front.width, front.height) : front;
      canvas.addEventListener('webglcontextlost', suspend);
      canvas.addEventListener('webglcontextrestored', () => {
        if (!lost) return;
        lost = false;
        initialize(true);
      });
      initialize(false);
    } else if (p.resume) {
      if (!waiting || p.epoch <= epoch) return;
      epoch = p.epoch;
      waiting = false;
      initialize(true);
    } else if (p.stop) {
      if (p.epoch !== undefined && p.epoch <= epoch) return;
      epoch = p.epoch ?? epoch + 1;
      retainedSerial = retainedSize = 0;
      hudPlayer?.stop();
      stripPlayer?.stop();
      layers?.stop();
      while (readyImages.length) readyImages.pop().image.close();
      device?.releaseImages?.();
      prev = 0;
      rateStart = since = 0;
    } else {
      if (
        lost ||
        waiting ||
        device?.gl?.isContextLost?.() ||
        (p.epoch !== undefined && p.epoch !== epoch)
      ) {
        // A queued transfer from a retired world must never rebind a slot.
        for (const change of p.hud?.changes ?? []) change.bitmap?.close();
        release(p);
        if (p.epoch > epoch) send({ error: 'Missing world reset' });
        return;
      }
      try {
        submitGameFrame(p);
      } catch (err) {
        // transferToImageBitmap may observe device loss before its event.
        if (device?.gl?.isContextLost?.()) release(p);
        else send({ error: String(err) });
      }
    }
  };
}
