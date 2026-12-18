// The game thread still interprets the archived client's program. The
// graphics thread only receives the resulting Canvas calls. Bit 7 selects
// the private UI surface. The shared decoder is also the synchronous
// fallback when a packet needs an operation that cannot be deferred.
export function replayHud(tape, primary, ui, assets) {
  const a = tape.v,
    str = tape.strings;
  let i = 0;
  while (i < tape.n) {
    const tag = a[i++],
      ctx = tag & 128 ? ui : primary;
    switch (tag & 127) {
      case 1:
        ctx.save();
        break;
      case 2:
        ctx.restore();
        break;
      case 3:
        ctx.setTransform(a[i], a[i + 1], a[i + 2], a[i + 3], a[i + 4], a[i + 5]);
        i += 6;
        break;
      case 4:
        ctx.beginPath();
        break;
      case 5:
        ctx.closePath();
        break;
      case 6:
        ctx.rect(a[i], a[i + 1], a[i + 2], a[i + 3]);
        i += 4;
        break;
      case 7:
        ctx.roundRect(a[i], a[i + 1], a[i + 2], a[i + 3], a[i + 4]);
        i += 5;
        break;
      case 8:
        ctx.fillRect(a[i], a[i + 1], a[i + 2], a[i + 3]);
        i += 4;
        break;
      case 9:
        ctx.strokeRect(a[i], a[i + 1], a[i + 2], a[i + 3]);
        i += 4;
        break;
      case 10:
        ctx.clearRect(a[i], a[i + 1], a[i + 2], a[i + 3]);
        i += 4;
        break;
      case 11:
        ctx.moveTo(a[i], a[i + 1]);
        i += 2;
        break;
      case 12:
        ctx.lineTo(a[i], a[i + 1]);
        i += 2;
        break;
      case 13:
        ctx.quadraticCurveTo(a[i], a[i + 1], a[i + 2], a[i + 3]);
        i += 4;
        break;
      case 14:
        ctx.bezierCurveTo(a[i], a[i + 1], a[i + 2], a[i + 3], a[i + 4], a[i + 5]);
        i += 6;
        break;
      case 15:
        ctx.arc(a[i], a[i + 1], a[i + 2], a[i + 3], a[i + 4], !!a[i + 5]);
        i += 6;
        break;
      case 16:
        ctx.fill();
        break;
      case 17:
        ctx.stroke();
        break;
      case 18:
        ctx.clip();
        break;
      case 19:
        ctx.fillText(str[a[i]], a[i + 1], a[i + 2]);
        i += 3;
        break;
      case 20:
        ctx.strokeText(str[a[i]], a[i + 1], a[i + 2]);
        i += 3;
        break;
      case 21:
        ctx.fill(assets[a[i]], a[i + 1] ? 'evenodd' : 'nonzero');
        i += 2;
        break;
      case 22:
        ctx.stroke(assets[a[i++]]);
        break;
      case 23:
        ctx.clip(assets[a[i++]]);
        break;
      case 24:
        ctx.drawImage(a[i] === -1 ? ui.canvas : assets[a[i]], a[i + 1], a[i + 2]);
        i += 3;
        break;
      case 25:
        ctx.drawImage(
          a[i] === -1 ? ui.canvas : assets[a[i]],
          a[i + 1],
          a[i + 2],
          a[i + 3],
          a[i + 4],
        );
        i += 5;
        break;
      case 26:
        ctx.drawImage(
          a[i] === -1 ? ui.canvas : assets[a[i]],
          a[i + 1],
          a[i + 2],
          a[i + 3],
          a[i + 4],
          a[i + 5],
          a[i + 6],
          a[i + 7],
          a[i + 8],
        );
        i += 9;
        break;
      case 27:
        ctx.globalAlpha = a[i++];
        break;
      case 28:
        ctx.fillStyle = str[a[i++]];
        break;
      case 29:
        ctx.strokeStyle = str[a[i++]];
        break;
      case 30:
        ctx.lineWidth = a[i++];
        break;
      case 31:
        ctx.lineCap = str[a[i++]];
        break;
      case 32:
        ctx.lineJoin = str[a[i++]];
        break;
      case 33:
        ctx.textAlign = str[a[i++]];
        break;
      case 34:
        ctx.font = str[a[i++]];
        break;
      case 35:
        ctx.imageSmoothingEnabled = !!a[i++];
        break;
      case 36:
        ctx.globalCompositeOperation = str[a[i++]];
        break;
      case 37:
        ctx.miterLimit = a[i++];
        break;
      case 38:
        ctx.lineDashOffset = a[i++];
        break;
      case 39:
        ctx.direction = str[a[i++]];
        break;
      case 40:
        ctx.textBaseline = str[a[i++]];
        break;
      case 41: {
        // Same destination, separate outline and fill. A translucent hit
        // must still blend twice, in exactly the client's paint order.
        const src = assets[a[i]],
          w = a[i + 1],
          h = a[i + 2],
          x = a[i + 3],
          y = a[i + 4],
          dw = a[i + 5],
          dh = a[i + 6];
        ctx.drawImage(src, 0, 0, w, h, x, y, dw, dh);
        ctx.drawImage(src, 0, h, w, h, x, y, dw, dh);
        i += 7;
        break;
      }
      case 42:
        ctx.ellipse(a[i], a[i + 1], a[i + 2], a[i + 3], a[i + 4], a[i + 5], a[i + 6], !!a[i + 7]);
        i += 8;
        break;
      default:
        throw Error('Unknown HUD operation ' + tag);
    }
  }
}

// Rebuild each path once from the native little-endian records, including
// the direction bit of arcs. The resulting path stays local to this worker.
export function createHudPlayer(replay, layers) {
  let primary, ui;
  const assets = [];
  const strips = new Map();
  function path(bytes) {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const t = new Path2D();
    let i = 0;
    const number = () => v.getFloat32((i += 4) - 4, true);
    while (i < v.byteLength) {
      const k = v.getUint8(i);
      i += 5;
      switch (k) {
        case 63:
          t.moveTo(number(), number());
          break;
        case 64:
          t.lineTo(number(), number());
          break;
        case 65:
          t.rect(number(), number(), number(), number());
          break;
        case 66:
          t.arc(number(), number(), number(), number(), number(), !!(v.getUint8(i++) & 1));
          break;
        case 67:
          t.ellipse(
            number(),
            number(),
            number(),
            number(),
            number(),
            number(),
            number(),
            !!(v.getUint8(i++) & 1),
          );
          break;
        case 68:
          t.quadraticCurveTo(number(), number(), number(), number());
          break;
        case 69:
          t.bezierCurveTo(number(), number(), number(), number(), number(), number());
          break;
        case 70:
          t.closePath();
          break;
        default:
          throw Error('Unknown native HUD path command');
      }
    }
    layers?.pathInfo(t, bytes);
    return t;
  }
  function apply(packet) {
    if (packet.remove) for (const id of packet.remove) release(id);
    for (const item of packet.changes) {
      release(item.id);
      assets[item.id] = item.bitmap || path(item.path);
    }
  }
  function release(id) {
    assets[id]?.close?.();
    assets[id] = null;
  }
  return {
    stop() {
      for (let i = 0; i < assets.length; i++) release(i);
      for (const ctx of strips.values()) ctx.canvas.width = 0;
      strips.clear();
      if (primary) {
        primary.canvas.width = ui.canvas.width = 0;
        primary = ui = null;
      }
    },
    renderStrip(w, h, packet) {
      apply(packet);
      if (layers?.render(w, h, packet, assets, true)) return null;
      // Match the atlas upload exactly. Asking WebGL for a partial
      // ImageBitmap crop can cause a synchronous driver readback.
      const key = w * 1024 + h;
      let brush = strips.get(key);
      if (brush) strips.delete(key);
      else if (strips.size >= 8) {
        const oldest = strips.keys().next().value;
        strips.get(oldest).canvas.width = 0;
        strips.delete(oldest);
      }
      if (!brush || brush.isContextLost?.()) brush = new OffscreenCanvas(w, h).getContext('2d');
      if (!brush || brush.isContextLost?.()) throw Error('Vector strip context lost');
      strips.set(key, brush);
      brush.beginPath();
      replay(packet, brush, brush, assets);
      return brush.canvas.transferToImageBitmap();
    },
    render(w, h, packet) {
      apply(packet);
      if (layers?.render(w, h, packet, assets, false)) return null;
      if (!primary || primary.canvas.width !== w || primary.canvas.height !== h) {
        if (primary) {
          primary.canvas.width = ui.canvas.width = 0;
        }
        primary = new OffscreenCanvas(w, h).getContext('2d');
        ui = new OffscreenCanvas(w, h).getContext('2d');
      }
      if (!primary || !ui || primary.isContextLost?.() || ui.isContextLost?.())
        throw Error('HUD context lost');
      primary.beginPath();
      ui.beginPath();
      replay(packet, primary, ui, assets);
      return primary.canvas.transferToImageBitmap();
    },
  };
}

export function createHudSender(stats, replay, paths = new WeakMap()) {
  const names = [
    'globalAlpha',
    'fillStyle',
    'strokeStyle',
    'lineWidth',
    'lineCap',
    'lineJoin',
    'textAlign',
    'font',
    'imageSmoothingEnabled',
    'globalCompositeOperation',
    'miterLimit',
    'lineDashOffset',
    'direction',
    'textBaseline',
  ];
  const sources = [],
    refs = new WeakMap(),
    pool = [],
    records = new Array(512),
    remove = new Set(),
    changes = [],
    strings = [],
    seen = new Map();
  const capacity = 2 * 1024 * 1024;
  let frame = 0,
    data,
    i = 0,
    top,
    small,
    first,
    second,
    active = false,
    pixels = 0,
    scratch = 0,
    now = 0,
    sweep = 0,
    clean = false,
    retryAt = 0,
    rejects = 0,
    uploads = 0;
  stats.hudPackets =
    stats.hudReject =
    stats.hudDeferred =
    stats.hudPrepared =
    stats.hudWords =
    stats.hudScratchCreated =
    stats.hudScratchResized =
    stats.hudSources =
    stats.hudPixels =
    stats.hudNewPaths =
    stats.hudDamagePairs =
    stats.hudReused =
    stats.hudEvictions =
      0;
  // A resize, a readback or a pathological group can occur at any point
  // in the stream. Drain both targets before the unsupported operation.
  function abort(reason = 'state') {
    if (!active) return;
    stats.hudRejectReason = reason;
    active = false;
    stats.hudReject++;
    // Full-screen transitions can need a readback or a large mutable
    // texture for many frames. Continue painting locally during a short
    // backoff. A single exceptional packet never delays the next attempt.
    if (++rejects >= 2) retryAt = now + Math.min(180, 12 << Math.min(4, rejects - 2));
    first.detachHud(false);
    second?.detachHud(false);
    replay({ v: data, n: i, strings }, top, small, sources);
    for (const x of changes) x.bitmap?.close();
    changes.length = 0;
    sources.length = 0;
  }
  function invalidate(src) {
    if (!src) return;
    const item = refs.get(src);
    if (!item) return;
    if (active && item.at === frame) abort('sourceChanged');
    if (records[item.id] === item) evict(item);
    refs.delete(src);
  }
  // Commands 63..70 that follow the initial contiguous run may edit a
  // path later. Copy bytes out of the WASM heap before it can be reused.
  const sizes = [13, 13, 21, 26, 34, 21, 29, 5];
  function path(src, v, p, n) {
    if (!src) return;
    if (n !== undefined) {
      if (n > 16384) return;
      const bytes = new Uint8Array(Math.max(64, n));
      paths.set(src, { bytes, length: n });
      if (n) bytes.set(new Uint8Array(v.buffer, v.byteOffset + p, n));
      return;
    }
    const shape = paths.get(src);
    if (!shape) return;
    invalidate(src);
    n = sizes[v.getUint8(p) - 63];
    const total = shape.length + n;
    if (!n || total > 16384 || p + n > v.byteLength) {
      paths.delete(src);
      return;
    }
    if (shape.bytes.length < total) {
      const bytes = new Uint8Array(Math.min(16384, Math.max(2 * shape.bytes.length, total)));
      bytes.set(shape.bytes);
      shape.bytes = bytes;
    }
    shape.bytes.set(new Uint8Array(v.buffer, v.byteOffset + p, n), shape.length);
    shape.length = total;
  }
  function evict(item) {
    remove.add(item.id);
    records[item.id] = null;
    pixels -= item.area;
    stats.hudEvictions++;
  }
  // One replacement list for images and paths. Do not evict a resource
  // already used in this frame. An eviction only reaches the worker when
  // the complete packet is committed, even after a local fallback.
  function reserve(src, area) {
    let id = -1,
      retired = 0;
    while (true) {
      let victim;
      for (let j = 0; j < records.length; j++) {
        const x = records[j];
        if (!x) {
          id = j;
          if (pixels + area <= capacity) break;
        } else if (
          x.at !== frame &&
          (x.area || pixels + area <= capacity) &&
          (!victim || x.used < victim.used)
        )
          victim = x;
      }
      if (id >= 0 && pixels + area <= capacity) break;
      if (!victim || ++retired > 4) return;
      id = victim.id;
      evict(victim);
    }
    const item = { id, at: 0, used: now, version: src.hudVersion, ready: false, area };
    records[id] = item;
    refs.set(src, item);
    pixels += area;
    return item;
  }
  // transferToImageBitmap clears the scratch pixels. The source remains
  // available to the game for future frames and synchronous fallback.
  function snapshot(src) {
    const w = src.width,
      h = src.height;
    const area = w * h;
    const full = pool.length >= 24 || scratch + area > capacity;
    let c, donor;
    for (const cell of pool) {
      if (cell.width === w && cell.height === h) {
        c = cell;
        break;
      }
      if (
        full &&
        scratch + area - cell.width * cell.height <= capacity &&
        (!donor || cell.used < donor.used)
      )
        donor = cell;
    }
    if (!c && donor) {
      // The previous transfer detached its pixels. Reuse the least
      // recently used empty staging context, never a live source image.
      c = donor;
      scratch += area - c.width * c.height;
      if (c.width > w) c.width = w;
      if (c.height !== h) c.height = h;
      if (c.width !== w) c.width = w;
      stats.hudScratchResized++;
    }
    if (!c) {
      c = new OffscreenCanvas(w, h);
      stats.hudScratchCreated++;
      if (!full) {
        pool.push(c);
        scratch += area;
      }
    }
    c.used = now;
    let bitmap;
    try {
      const ctx = c.getContext('2d');
      if (!ctx || ctx.isContextLost?.()) return;
      ctx.drawImage(src, 0, 0);
      bitmap = c.transferToImageBitmap();
      return bitmap;
    } finally {
      // Failed transfers leave pixels behind. Never reuse a dirty surface.
      if (!bitmap) {
        const index = pool.indexOf(c);
        if (index !== -1) {
          scratch -= area;
          pool.splice(index, 1);
        }
      }
    }
  }
  function alloc(src) {
    if (!active || !src || src === top.canvas || src === small.canvas) return -2;
    let item = refs.get(src);
    if (!item || records[item.id] !== item || item.version !== src.hudVersion) {
      if (item && records[item.id] === item && item.at !== frame) evict(item);
      const shape = paths.get(src);
      if (!second && !shape) return -2;
      const area = shape ? 0 : src.width * src.height;
      if (!shape && (!(area > 0 && area <= 1048576) || src.blit)) return -2;
      item = reserve(src, area);
      if (!item) return -2;
    }
    if (item.at === frame || item.ready) stats.hudReused++;
    else {
      const id = item.id;
      if (!item.area) {
        const shape = paths.get(src);
        if (!shape) return -2;
        changes.push({ id, path: shape.bytes.subarray(0, shape.length) });
        stats.hudNewPaths++;
      } else {
        uploads += item.area;
        if (uploads > capacity) return -2;
        let bitmap;
        try {
          bitmap = snapshot(src);
        } catch {
          return -2;
        }
        if (!bitmap) return -2;
        changes.push({ id, bitmap });
        stats.hudSources++;
        stats.hudPixels += item.area;
      }
    }
    item.at = frame;
    item.used = now;
    sources[item.id] = src;
    return item.id;
  }

  function str(s) {
    const id = seen.get(s);
    if (id !== undefined) return id;
    seen.set(s, strings.length);
    return strings.push(s) - 1;
  }
  function target(off) {
    let raw, identity;
    function head(tag) {
      if (!active || i > data.length - 14 || (off && !clean && tag > 4 && tag < 27 && tag !== 10)) {
        abort(i > data.length - 14 ? 'capacity' : 'uncleared');
        return false;
      }
      data[i++] = tag + off;
      return true;
    }
    const x = {
      init(c) {
        raw = c;
      },
      abort,
      resetTransform() {
        this.setTransform(1, 0, 0, 1, 0, 0);
      },
      ellipse(a, b, c, d, e, f, g, h) {
        if (off && !clean) abort();
        if (!head(42)) return raw.ellipse(a, b, c, d, e, f, g, h);
        data[i++] = a;
        data[i++] = b;
        data[i++] = c;
        data[i++] = d;
        data[i++] = e;
        data[i++] = f;
        data[i++] = g;
        data[i++] = +!!h;
      },
      get canvas() {
        return raw.canvas;
      },
      get shadowBlur() {
        return raw.shadowBlur;
      },
      get shadowColor() {
        return raw.shadowColor;
      },
      get shadowOffsetX() {
        return raw.shadowOffsetX;
      },
      get shadowOffsetY() {
        return raw.shadowOffsetY;
      },
      get filter() {
        return raw.filter;
      },
      save() {
        if (!head(1)) raw.save();
      },
      restore() {
        if (!head(2)) raw.restore();
      },
      setTransform(a, b, c, d, e, f) {
        identity = a === 1 && b === 0 && c === 0 && d === 1 && e === 0 && f === 0;
        if (!head(3)) return raw.setTransform(a, b, c, d, e, f);
        data[i++] = a;
        data[i++] = b;
        data[i++] = c;
        data[i++] = d;
        data[i++] = e;
        data[i++] = f;
      },
      beginPath() {
        if (!head(4)) raw.beginPath();
      },
      closePath() {
        if (!head(5)) raw.closePath();
      },
      rect(a, b, c, d) {
        if (!head(6)) return raw.rect(a, b, c, d);
        data[i++] = a;
        data[i++] = b;
        data[i++] = c;
        data[i++] = d;
      },
      roundRect(a, b, c, d, r) {
        if (typeof r !== 'number') abort();
        if (!head(7)) return raw.roundRect(a, b, c, d, r);
        data[i++] = a;
        data[i++] = b;
        data[i++] = c;
        data[i++] = d;
        data[i++] = r;
      },
      fillRect(a, b, c, d) {
        if (!head(8)) return raw.fillRect(a, b, c, d);
        data[i++] = a;
        data[i++] = b;
        data[i++] = c;
        data[i++] = d;
      },
      strokeRect(a, b, c, d) {
        if (!head(9)) return raw.strokeRect(a, b, c, d);
        data[i++] = a;
        data[i++] = b;
        data[i++] = c;
        data[i++] = d;
      },
      clearRect(a, b, c, d) {
        if (
          off &&
          a === 0 &&
          b === 0 &&
          c === small.canvas.width &&
          d === small.canvas.height &&
          identity
        )
          clean = true;
        if (!head(10)) return raw.clearRect(a, b, c, d);
        data[i++] = a;
        data[i++] = b;
        data[i++] = c;
        data[i++] = d;
      },
      moveTo(a, b) {
        if (!head(11)) return raw.moveTo(a, b);
        data[i++] = a;
        data[i++] = b;
      },
      lineTo(a, b) {
        if (!head(12)) return raw.lineTo(a, b);
        data[i++] = a;
        data[i++] = b;
      },
      quadraticCurveTo(a, b, c, d) {
        if (!head(13)) return raw.quadraticCurveTo(a, b, c, d);
        data[i++] = a;
        data[i++] = b;
        data[i++] = c;
        data[i++] = d;
      },
      bezierCurveTo(a, b, c, d, e, f) {
        if (!head(14)) return raw.bezierCurveTo(a, b, c, d, e, f);
        data[i++] = a;
        data[i++] = b;
        data[i++] = c;
        data[i++] = d;
        data[i++] = e;
        data[i++] = f;
      },
      arc(a, b, c, d, e, f) {
        if (!head(15)) return raw.arc(a, b, c, d, e, f);
        data[i++] = a;
        data[i++] = b;
        data[i++] = c;
        data[i++] = d;
        data[i++] = e;
        data[i++] = +f;
      },
      fill(p, k) {
        if (p) {
          let j = alloc(p);
          if (j === -2) abort('path');
          if (!head(21)) return raw.fill(p, k);
          data[i++] = j;
          data[i++] = +(k === 'evenodd');
        } else if (!head(16)) raw.fill();
      },
      stroke(p) {
        if (p) {
          let j = alloc(p);
          if (j === -2) abort('path');
          if (!head(22)) return raw.stroke(p);
          data[i++] = j;
        } else if (!head(17)) raw.stroke();
      },
      clip(p) {
        if (p) {
          let j = alloc(p);
          if (j === -2) abort('path');
          if (!head(23)) return raw.clip(p);
          data[i++] = j;
        } else if (!head(18)) raw.clip();
      },
      fillText(s, a, b) {
        if (!head(19)) return raw.fillText(s, a, b);
        data[i++] = str(s);
        data[i++] = a;
        data[i++] = b;
      },
      strokeText(s, a, b) {
        if (!head(20)) return raw.strokeText(s, a, b);
        data[i++] = str(s);
        data[i++] = a;
        data[i++] = b;
      },
      damagePair(src, w, h, x, y, dw, dh) {
        if (!active || (off && !clean)) return false;
        const id = alloc(src);
        if (id === -2) abort('image');
        if (!head(41)) return false;
        data[i++] = id;
        data[i++] = w;
        data[i++] = h;
        data[i++] = x;
        data[i++] = y;
        data[i++] = dw;
        data[i++] = dh;
        stats.hudDamagePairs++;
        return true;
      },
      drawImage(src, a, b, c, d, e, f, g, h) {
        const id = src === small.canvas && !off && clean ? -1 : alloc(src);
        if (id === -2) abort('image');
        if (!head(h !== undefined ? 26 : d !== undefined ? 25 : 24)) {
          if (h !== undefined) return raw.drawImage(src, a, b, c, d, e, f, g, h);
          if (d !== undefined) return raw.drawImage(src, a, b, c, d);
          return raw.drawImage(src, a, b);
        }
        data[i++] = id;
        data[i++] = a;
        data[i++] = b;
        if (d !== undefined) {
          data[i++] = c;
          data[i++] = d;
          if (h !== undefined) {
            data[i++] = e;
            data[i++] = f;
            data[i++] = g;
            data[i++] = h;
          }
        }
      },
    };
    for (let name of [
      'getTransform',
      'fillRule',
      'getLineDash',
      'setLineDash',
      'measureText',
      'createPattern',
      'createLinearGradient',
      'createRadialGradient',
      'createConicGradient',
      'putImageData',
      'isContextLost',
    ])
      x[name] = function () {
        abort(name);
        return raw[name](...arguments);
      };
    for (let j = 0; j < names.length; j++) {
      const k = names[j];
      Object.defineProperty(x, k, {
        get() {
          abort();
          return raw[k];
        },
        set(v) {
          if (typeof v === 'object' || v === undefined) abort(k);
          if (!head(27 + j)) {
            raw[k] = v;
            return;
          }
          data[i++] = typeof v === 'string' ? str(v) : +v;
        },
      });
    }
    return x;
  }

  const a = target(0),
    b = target(128);
  const buffers = [];
  function stop() {
    abort();
    for (let j = 0; j < records.length; j++) records[j] = null;
    pixels = scratch = sweep = rejects = retryAt = 0;
    first = second = top = small = null;
    a.init(null);
    b.init(null);
    seen.clear();
    strings.length = changes.length = 0;
    pool.length = buffers.length = 0;
    remove.clear();
  }
  return {
    path,
    invalidate,
    abort,
    stop,
    // Passing null for lower selects an isolated, write-only vector
    // strip. Its groups were already checked by the world decoder.
    start(upper, lower, clock) {
      if (clock < retryAt) {
        stats.hudDeferred++;
        return;
      }
      if (!upper?.canRecordHud() || (lower !== null && !lower?.canRecordHud())) return;
      first = upper;
      second = lower;
      top = upper.hudSource;
      small = lower?.hudSource ?? top;
      if (top.canvas.width !== small.canvas.width || top.canvas.height !== small.canvas.height)
        return;
      now = clock;
      if (now >= sweep) {
        sweep = now + 500;
        let left = 8;
        for (const item of records)
          if (item && item.used < now - 15000) {
            evict(item);
            if (!--left) break;
          }
        for (let j = 0; j < pool.length; j++)
          if (pool[j].used < now - 15000) {
            const c = pool[j];
            scratch -= c.width * c.height;
            c.width = 0;
            pool.splice(j, 1);
            break;
          }
      }
      active = true;
      clean = !lower;
      frame++;
      i = uploads = 0;
      seen.clear();
      strings.length = changes.length = 0;
      data ??= buffers.pop() || new Float64Array(16384);
      a.init(top);
      b.init(small);
      upper.redirectHud(a);
      if (active) lower?.redirectHud(b);
      stats.hudPrepared++;
    },
    recycle(buffer) {
      if (buffers.length < 3 && buffer.byteLength === 16384 * 8)
        buffers.push(new Float64Array(buffer));
    },
    end() {
      if (!active) return;
      if (!clean || !first.balancedHud() || (second && !second.balancedHud()))
        return abort('unbalanced');
      active = false;
      first.detachHud(true);
      second?.detachHud(true);
      for (const x of changes) records[x.id].ready = true;
      rejects = retryAt = 0;
      stats.hudPackets++;
      stats.hudWords += i;
      const packet = {
        v: data,
        n: i,
        // One world frame can flush multiple strips. Later starts
        // must not overwrite a pending packet's strings or path list.
        strings: second ? strings : strings.slice(),
        changes: second ? changes : changes.slice(),
        remove: remove.size ? Array.from(remove) : null,
      };
      data = null;
      sources.length = 0;
      remove.clear();
      return packet;
    },
  };
}
