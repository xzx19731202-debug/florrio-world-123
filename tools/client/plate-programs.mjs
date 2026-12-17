// Native renderer 52618cae. Instance records are scoped to one packet.
// Direct can rebind validated full bars and damaged-bar labels from the canvas cache.
export function createPlatePrograms(runtime, stats, enabled, cache) {
  const slots = new Array(1024);
  // Damaged instances reuse the link field as a packet-local index.
  // Both endpoints are copied before the next native update can move them.
  let health,
    used = 0,
    lastDelta = -1,
    redRate,
    greenRate;
  function rates(dt) {
    if (!(dt > 0 && dt < 500)) return false;
    if (dt === lastDelta) return true;
    lastDelta = dt;
    greenRate = -Math.expm1(Math.log(0.8) * 0.06 * dt);
    redRate = -Math.expm1(Math.log(0.9) * 0.06 * dt);
    return true;
  }
  // Native byte vector (used bytes, capacity, base pointer). The preceding
  // word requests an encoder reset and must remain clear.
  const length = 4648944 >> 2,
    capacity = length + 1,
    base = length + 2;
  let epoch = 0,
    active = false,
    scaleLimit = 0.2,
    pending,
    view;
  const live = [];
  stats.plateBatchCalls = stats.plateBatchHits = stats.plateDamageHits = 0;
  stats.plateBytesSaved = stats.plateReplays = 0;
  stats.plateCopies = stats.plateSeeds = stats.plateRetained = 0;
  function begin() {
    active = enabled;
    scaleLimit = stats.mode === 'direct' ? cache().maxDirectPlateScale : 0.2;
    epoch++;
  }
  function flush() {
    for (const t of live) t.layout = null;
    live.length = 0;
    used = 0;
    pending = null;
    epoch++;
  }
  function end() {
    active = false;
    flush();
  }
  function matches(bytes, p, text, n) {
    if (bytes[p + 11] !== n) return false;
    for (let i = 0; i < n; i++) if (bytes[p + i] !== text[i]) return false;
    return true;
  }
  function settled(u, w, f, owner, b, color, damaged) {
    return !(
      // Damage may change the two endpoints. Opacity and all other tracks must be settled.
      (
        (damaged
          ? !(f[b] >= 1 / 30 && f[b] <= 1 && f[b + 1] >= 1 / 30 && f[b + 1] <= 1)
          : f[b] !== 1 || f[b + 1] !== 1) ||
        w[b + 2] ||
        f[b + 3] !== 1 ||
        w[b + 4] ||
        w[b + 5] ||
        w[b + 6] ||
        // Dirty flags, extra line, text and outline styles for the two labels.
        u[owner + 32] ||
        u[owner + 44] ||
        u[owner + 107] ||
        u[owner + 128] ||
        u[owner + 140] ||
        w[b + 15] !== 0xffffff ||
        w[b + 16] & 65535 ||
        w[b + 17] !== 0x3df5c28f ||
        f[b + 18] !== 16 ||
        w[b + 39] !== color ||
        w[b + 40] & 65535 ||
        w[b + 41] !== 0x3df5c28f ||
        f[b + 42] !== 14
      )
    );
  }
  function ready(w, f, a) {
    return !(
      // Main target, round caps, green final stroke, alpha 1, no rotation.
      (
        w[a + 57] ||
        w[a + 12] !== 1 ||
        w[a + 13] !== 1 ||
        f[a + 15] !== 7 ||
        w[a + 16] !== 0x75ffffff ||
        w[a + 17] !== 0x34dd ||
        w[a + 42] ||
        w[a + 43] !== 0x3ff00000 ||
        w[length - 1] ||
        w[a + 1] ||
        w[a + 2] ||
        w[a] !== w[a + 3]
      )
    );
  }
  // In f2409 the first candidate has already passed f803's map test.
  // Only advance through entities sharing the same transform root. A
  // different root, an unsettled label, or a cold layout ends the run.
  function mapRoot(w, u, entity) {
    let t = w[(entity >>> 2) + 21];
    for (let i = 0; i < 4 && t; i++) {
      if (!(u[entity + 60] & 4)) return w[(t >>> 2) + 5];
      entity = w[(entity >>> 2) + 34];
      if (!entity) break;
      t = w[(entity >>> 2) + 21];
    }
    return 0;
  }
  // Bind the validated layout once per packet, even when its first user
  // is inside a batch. Never reuse an old heap offset or atlas page.
  function retain(t, scale) {
    const l = cache().retainedLayout(t.layoutSlot, t.layoutSerial);
    if (!l) return false;
    t.epoch = epoch;
    t.layout = l;
    t.scale = scale;
    t.minLength = 0;
    t.pageSerial = -1;
    live.push(t);
    stats.plateRetained++;
    return true;
  }
  function batch(frame, index) {
    if (!active) return 0;
    const direct = stats.mode === 'direct';
    if (!direct && !live.length) return 0;
    const w = runtime.HEAPU32,
      u = runtime.HEAPU8,
      f = runtime.HEAPF32,
      d = runtime.HEAPF64;
    const p = frame >>> 2,
      ctx = w[w[p] >>> 2],
      a = ctx >>> 2,
      scale = f[a];
    if (!ctx || !(scale > 0 && scale <= scaleLimit) || !ready(w, f, a) || !w[base] || !w[length])
      return 0;
    const root = w[(w[p + 2] - 24936) >>> 2] >>> 2;
    const table = root + (w[root + 82] > w[root + 10] ? 10 : 82);
    const end = w[table],
      list = w[table + 2] >>> 2;
    if (!list || index >= end || end > 32768) return 0;
    const exclude = w[(w[w[p + 3] >>> 2] >>> 2) + 3],
      src = w[base],
      start = w[length],
      limit = Math.min(w[capacity], u.length - src);
    const tx = f[a + 4],
      ty = f[a + 5];
    if (!view || view.buffer !== u.buffer) view = new DataView(u.buffer);
    let n = start,
      skipped = 0,
      // Keep the last submitted transform numeric in the hot loop.
      x = 0,
      y = 0,
      shared = 0,
      saved = 0,
      damagedCount = 0;
    stats.plateBatchCalls++;
    for (let i = index; i < end && n + 16 <= limit; i++) {
      const entity = w[w[list + i] >>> 2],
        e = entity >>> 2;
      if (!entity) break;
      const hp = w[e + 16];
      // Mirror f2409's component mask, local-player and hidden checks.
      // These advance the input cursor only. Do not count them as draws
      // or touch their animation state. The first item came from WASM.
      if ((u[entity + 57] & 65) !== 65 || entity === exclude || (hp && !(u[hp + 14] & 2))) {
        if (i === index) break;
        skipped++;
        continue;
      }
      if (w[e + 24] || w[e + 17]) break;
      const m = w[e + 25],
        t = w[e + 21],
        r = w[e + 19],
        s = w[e + 20];
      if (
        !hp ||
        !m ||
        !t ||
        !r ||
        !s ||
        !u[t + 352] ||
        (!direct && u[s + 24]) ||
        !u[hp + 12] ||
        u[hp + 13] ||
        u[m + 14] & 1
      )
        break;
      const id = u[m + 12],
        rarity = u[m + 13];
      if (id !== 21 && id !== 42 && id !== 52 && id !== 53 && id !== 80 && id !== 81) break;
      const map = mapRoot(w, u, entity);
      if (!map || (shared && shared !== map)) break;
      shared = map;
      const radius = f[(r + 16) >>> 2];
      if (u[r + 32] && radius !== f[(r + 20) >>> 2]) break;
      const damaged = u[hp + 12] !== 255;
      const key = id | (rarity << 8),
        slot = (Math.imul(key, 0x9e3779b1) >>> 22) ^ (damaged ? 512 : 0);
      const tile = slots[slot],
        owner = hp + 172;
      if (
        !tile ||
        tile.id !== key ||
        tile.damaged !== damaged ||
        !tile.size ||
        tile.width !== 80 + 10 * rarity ||
        tile.offset !== Math.fround(Math.fround(radius * f[(r + 92) >>> 2]) + 30) ||
        !settled(u, w, f, owner, owner >>> 2, tile.color, damaged) ||
        !matches(u, owner + 48, tile.name, tile.n) ||
        !matches(u, owner + 144, tile.rarity, tile.m)
      )
        break;
      const cx = Math.fround(tx + Math.fround(scale * Math.fround(d[(t + 360) >>> 3])));
      const cy = Math.fround(ty + Math.fround(scale * Math.fround(d[(t + 368) >>> 3])));
      if (!Number.isFinite(cx + cy)) break;
      if (tile.epoch !== epoch) {
        if (!direct || !retain(tile, scale)) break;
      } else if (tile.scale !== scale || start < tile.minLength) break;
      let link = 0;
      if (damaged) {
        // f1247 supplies hp/255. f1554 advances the green endpoint first.
        // The delayed red endpoint only advances once the gap falls below
        // 0.001. Preserve both f32 stores and the rounding of mul then add.
        // f1247 copies the instant flag to descriptor byte 23. f1554
        // then sets both rates to one and skips the red delay.
        const instant = u[s + 24];
        if (used >= 8192 || (!instant && (!w[p + 1] || !rates(d[w[p + 1] >>> 3])))) break;
        const b = owner >>> 2;
        const target = Math.fround(u[hp + 12] / 255);
        const green = instant ? target : Math.fround(f[b + 1] + (target - f[b + 1]) * greenRate);
        const red = instant
          ? target
          : Math.fround(green - target) < 0.001
            ? Math.fround(f[b] + (target - f[b]) * redRate)
            : f[b];
        // Native performs separate alpha changes below this threshold.
        if (green < 1 / 30 || red < 1 / 30) break;
        health ??= new Float32Array(8192);
        link = used << 10;
        health[used++] = Math.fround(tile.width * red) - tile.width / 2;
        health[used++] = Math.fround(tile.width * green) - tile.width / 2;
        f[b] = red;
        f[b + 1] = green;
        damagedCount++;
      } else if (stats.motionState === 'ready') {
        link = ((w[e + 7] & 32767) + 1) << 10;
      }
      x = cx;
      y = cy;
      const at = src + n;
      view.setUint32(at, 254, true);
      view.setUint32(at + 4, slot | link, true);
      view.setFloat32(at + 8, x, true);
      view.setFloat32(at + 12, y, true);
      n += 16;
      saved += tile.size - 16;
    }
    const count = (n - start) >>> 4;
    if (count) {
      // Restore the final submitted transform, and f2409's dirty flag.
      w[length] = n;
      w[a + 6] = w[a + 9] = w[a];
      w[a + 7] = w[a + 8] = 0;
      f[a + 10] = x;
      f[a + 11] = y;
      u[ctx + 48] = 1;
      stats.plateCopies += count;
      stats.plateBatchHits += count;
      stats.plateDamageHits += damagedCount;
      stats.plateBytesSaved += saved;
    }
    return count + skipped;
  }
  function enter(ctx, owner, desc) {
    if (!active) return 0;
    const u = runtime.HEAPU8,
      w = runtime.HEAPU32,
      f = runtime.HEAPF32;
    const a = ctx >>> 2,
      b = owner >>> 2,
      c = desc >>> 2;
    // f1554 seeds the labels and the exact command layout for each
    // material. Only the checked f2409 traversal may animate a damaged bar.
    const damaged = f[c] !== 1;
    if (
      u[desc + 84] !== 1 ||
      u[desc + 44] !== 1 ||
      u[desc + 64] !== 2 ||
      w[c + 20] ||
      w[c + 13] ||
      u[desc + 32] ||
      (damaged && !(stats.mode === 'direct' && f[c] > 0 && f[c] < 1 && !u[desc + 23])) ||
      w[c + 1] ||
      f[c + 2] !== 10 ||
      (w[c + 5] & 0xffffff) !== 65537 ||
      u[desc + 25] ||
      w[c + 7] ||
      f[c + 18] !== -4 ||
      w[c + 19] ||
      w[c + 9] !== w[c + 14] ||
      !settled(u, w, f, owner, b, w[c + 17], damaged) ||
      !ready(w, f, a)
    )
      return 0;
    const scale = f[a],
      x = f[a + 4],
      y = f[a + 5],
      id = w[c + 9],
      width = f[c + 3],
      offset = f[c + 4],
      color = w[c + 17],
      len = w[length];
    if (
      !(
        scale > 0 &&
        scale <= scaleLimit &&
        width > 0 &&
        width <= 320 &&
        Number.isFinite(x + y + offset)
      ) ||
      !len
    )
      return 0;
    const slot = (Math.imul(id, 0x9e3779b1) >>> 22) ^ (damaged ? 512 : 0);
    let t = slots[slot];
    // The descriptor has passed the same native readiness checks as a
    // new seed. Keep only the slot and generation between frames. Never
    // pin a retired canvas or replay an address from a previous packet.
    if (
      t &&
      t.epoch !== epoch &&
      t.size &&
      t.id === id &&
      t.damaged === damaged &&
      stats.mode === 'direct' &&
      t.width === width &&
      t.offset === offset &&
      t.color === color &&
      matches(u, owner + 48, t.name, t.n) &&
      matches(u, owner + 144, t.rarity, t.m)
    ) {
      retain(t, scale);
    }
    if (!t || t.epoch !== epoch) {
      if (!t) t = slots[slot] = { name: new Uint8Array(11), rarity: new Uint8Array(11) };
      t.epoch = epoch;
      t.id = id;
      t.damaged = damaged;
      t.color = color;
      t.width = width;
      t.offset = offset;
      t.scale = scale;
      t.start = len;
      t.size = 0;
      pending = t;
      return -1;
    }
    if (
      damaged ||
      t.damaged ||
      !t.size ||
      t.id !== id ||
      width !== t.width ||
      offset !== t.offset ||
      scale !== t.scale ||
      color !== t.color ||
      len < t.minLength ||
      len + 16 > w[capacity] ||
      !w[base] ||
      w[base] + len + 16 > u.length ||
      !matches(u, owner + 48, t.name, t.n) ||
      !matches(u, owner + 144, t.rarity, t.m)
    )
      return 0;
    if (!view || view.buffer !== u.buffer) view = new DataView(u.buffer);
    const p = w[base] + len;
    // Opcode 254 is private to the derived stream. One complete native
    // plate (including its trailing alpha reset) becomes one instance.
    view.setUint32(p, 254, true);
    view.setUint32(p + 4, slot, true);
    view.setFloat32(p + 8, x, true);
    view.setFloat32(p + 12, y, true);
    w[length] = len + 16;
    stats.plateBytesSaved += t.size - 16;
    // f368 copied the current transform to its last submitted matrix.
    w[a + 6] = w[a];
    w[a + 7] = 0;
    w[a + 8] = 0;
    w[a + 9] = w[a];
    w[a + 10] = w[a + 4];
    w[a + 11] = w[a + 5];
    stats.plateCopies++;
    return 1;
  }
  function leave(owner) {
    const t = pending;
    pending = null;
    if (!t) return 0;
    const u = runtime.HEAPU8,
      w = runtime.HEAPU32;
    const n = u[owner + 59],
      m = u[owner + 155],
      size = w[length] - t.start;
    // Short strings live inline in this libc++ build. Each appears twice,
    // once for the stroke and once for the fill.
    if (
      !n ||
      !m ||
      n > 11 ||
      m > 11 ||
      size !== 514 + 2 * (n + m) ||
      !w[base] ||
      w[base] + w[length] > u.length
    )
      return 0;
    if (!view || view.buffer !== u.buffer) view = new DataView(u.buffer);
    const p = w[base] + t.start,
      second = 383 + n * 2;
    if (
      u[p] !== 33 ||
      u[p + 14] !== 6 ||
      u[p + 206] !== 42 ||
      u[p + 238] !== 6 ||
      u[p + second] !== 6 ||
      u[p + size - 9] !== 25 ||
      view.getFloat32(p + size - 4, true) !== 1 ||
      view.getFloat32(p + 19, true) !== t.scale ||
      view.getFloat32(p + 52, true) !== t.offset ||
      view.getFloat32(p + 61, true) !== t.width / 2 ||
      (!t.damaged &&
        (view.getFloat32(p + 114, true) !== t.width / 2 ||
          view.getFloat32(p + 176, true) !== t.width / 2))
    )
      return 0;
    const l = cache().layoutAt(view, p, t.scale);
    if (!l || !!l.damaged !== t.damaged || l.length + 9 !== size || l.second !== second + 5)
      return 0;
    t.pageSerial = -1;
    t.layout = l;
    t.minLength = t.start + size;
    t.layoutSlot = l.slot;
    t.layoutSerial = l.serial;
    live.push(t);
    for (let i = 0; i < n; i++) t.name[i] = u[owner + 48 + i];
    for (let i = 0; i < m; i++) t.rarity[i] = u[owner + 144 + i];
    t.n = n;
    t.m = m;
    t.size = size;
    stats.plateSeeds++;
    return 0;
  }
  function get(v, p) {
    return slots[v.getUint32(p + 4, true) & 1023];
  }
  function replay(v, p, play) {
    // Retain an exact fallback for a lost tile or a nonstandard canvas
    // state. Replay a private copy, never edit the original native packet.
    const t = get(v, p),
      l = t.layout;
    const raw = new Uint8Array(l.length + 9),
      dv = new DataView(raw.buffer);
    raw.set(new Uint8Array(l.ref.buffer, l.ref.byteOffset, l.length));
    raw[l.length] = 25;
    dv.setFloat32(l.length + 5, 1, true);
    const x = v.getFloat32(p + 8, true),
      y = v.getFloat32(p + 12, true);
    for (const [pos, dx, dy] of [
      [19, 0, 0],
      [243, l.x1, l.y1],
      [l.second, l.x2, l.y2],
    ]) {
      dv.setFloat32(pos, t.scale, true);
      dv.setFloat32(pos + 12, t.scale, true);
      dv.setFloat32(pos + 16, x + dx * t.scale, true);
      dv.setFloat32(pos + 20, y + dy * t.scale, true);
    }
    if (t.damaged) {
      const i = v.getUint32(p + 4, true) >>> 10;
      dv.setFloat32(114, health[i], true);
      dv.setFloat32(176, health[i + 1], true);
    }
    const decoder = new TextDecoder();
    play(0, raw.length, 0, 0, raw, (i, n) => decoder.decode(raw.subarray(i, i + n)));
    stats.plateReplays++;
  }
  return {
    enter,
    leave,
    batch,
    begin,
    end,
    flush,
    get,
    replay,
    get health() {
      return health;
    },
  };
}
