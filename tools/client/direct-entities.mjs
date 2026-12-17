// Build ordered instances at f1558's post-cull boundary. On a miss none
// of the native animation fields or the draw stream may have changed.
export function createDirectEntities(runtime, document, stats) {
  const length = 4648944 >>> 2,
    capacity = 8192;
  const offsets = new Uint32Array(capacity),
    tiles = new Array(capacity);
  const instances = new Float32Array(capacity * 4);
  const identities = new Uint32Array(capacity);
  const handles = new Uint32Array(32768),
    angles = new Float64Array(32768),
    basis = new Float32Array(32768 * 2);
  const bits = new Int32Array(1),
    elapsed = new Float32Array(bits.buffer);
  const baseRadius = new Float32Array(256);
  baseRadius[21] = 17;
  baseRadius[42] = 17.5;
  baseRadius[52] = 20;
  baseRadius[53] = 25;
  baseRadius[80] = 30;
  baseRadius[81] = 50;
  let renderer,
    ctx,
    z,
    tx,
    ty,
    scene,
    count = 0;
  let lastDelta = -1,
    walkingRate,
    wingRate;
  const visits = new Uint32Array(256),
    direct = new Uint32Array(256);
  Object.assign(stats, {
    directEntityVisits: 0,
    directBatchVisits: 0,
    directBatchCulls: 0,
    directBounds: 0,
    directDropScopes: 0,
    directMobVisits: 0,
    directWebVisits: 0,
    directPlayerVisits: 0,
    directPetalVisits: 0,
    directDropVisits: 0,
    directOtherVisits: 0,
    directMobGpu: 0,
    directPoseGpu: 0,
    directWebGpu: 0,
    directWebSeeds: 0,
    directWebTierHits: 0,
    directPairs: 0,
    directWings: 0,
    directWebHits: 0,
    directLeafCanvas: 0,
    directLeaves: 0,
    directEligible: 0,
    directReused: 0,
  });
  // Keep the hot path allocation free. Generate per-kind telemetry only
  // when someone inspects the renderer in a console or benchmark.
  Object.defineProperty(stats, 'directKinds', {
    enumerable: true,
    get() {
      const out = {};
      for (let i = 0; i < 256; i++) if (visits[i]) out[i] = { visits: visits[i], early: direct[i] };
      return out;
    },
  });
  // Reading counters never schedules a frame. Optional baseline is a plain
  // snapshot of the counters, e.g. { ...window.__worldRender }.
  Object.defineProperty(stats, 'directCoverage', {
    value(before = {}) {
      const n = (key) => stats[key] - (before[key] ?? 0);
      const row = (visits, gpu = 0, early = 0, late = 0) => ({
        visits,
        directGpu: gpu,
        original: visits - early,
        poseGpuWithinOriginal: late,
        canvasAfterBypass: early - gpu,
        directPct: visits ? +((100 * gpu) / visits).toFixed(2) : null,
      });
      const mobs = n('directMobGpu'),
        nets = n('directWebGpu'),
        leaves = n('directLeaves'),
        hits = n('directWebHits'),
        late = n('directPoseGpu');
      return {
        mob: row(n('directMobVisits'), mobs, leaves, late),
        web: row(n('directWebVisits'), nets, hits),
        player: row(n('directPlayerVisits')),
        petal: row(n('directPetalVisits')),
        drop: row(n('directDropVisits')),
        other: row(n('directOtherVisits')),
        total: row(n('directEntityVisits'), mobs + nets, leaves + hits, late),
      };
    },
  });
  // f531 orders render components by effective layer, world Y, then the
  // low 15 handle bits. Reproject last frame's permutation onto the live
  // list. Never reuse old keys, addresses or visibility across a tick.
  const rank = new Uint16Array(32768),
    ids = new Uint16Array(32768),
    byId = new Uint32Array(32768),
    seen = new Uint32Array(32768),
    keys = new Float64Array(32768),
    layers = new Uint8Array(32768),
    tail = new Uint32Array(32768);
  let serial = 0,
    previous = 0;
  stats.directSorted = stats.directSortNative = stats.directInversions = 0;
  stats.directSortMerges = 0;
  function before(a, b) {
    return (
      layers[a] < layers[b] ||
      (layers[a] === layers[b] && (keys[a] < keys[b] || (keys[a] === keys[b] && a < b)))
    );
  }
  // The end of tail is unused by the special layers, and big enough for
  // the entire ordinary list. Copy only the right run, then merge in place
  // from the back. Equal Y still resolves by the current handle slot.
  function merge(lo, mid, hi, base) {
    if (lo === mid || mid === hi || !before(ids[mid], ids[mid - 1])) return 0;
    let right = base;
    for (let i = mid; i < hi; i++) tail[right++] = ids[i];
    let left = mid,
      out = hi,
      moves = 0;
    while (right > base) {
      if (left > lo && before(tail[right - 1], ids[left - 1])) {
        ids[--out] = ids[--left];
        moves += right - base;
      } else ids[--out] = tail[--right];
    }
    return moves;
  }
  function sortRun(lo, hi, base) {
    if (hi - lo < 2) return 0;
    const mid = (lo + hi) >>> 1;
    return sortRun(lo, mid, base) + sortRun(mid, hi, base) + merge(lo, mid, hi, base);
  }
  function sort(system) {
    const w = runtime.HEAPU32,
      u = runtime.HEAPU8,
      d = runtime.HEAPF64;
    const sys = system >>> 2,
      n = w[sys + 38],
      start = w[sys + 40],
      list = start >>> 2;
    stats.directSortNative++;
    if (n < 96 || n > 32768 || !start || start & 3 || list + n > w.length) return 0;
    if (++serial === 0xffffffff) {
      seen.fill(0);
      serial = 1;
    }
    let next = previous,
      suffix = 0;
    for (let j = list; j < list + n; j++) {
      const s = w[j],
        entity = w[s >>> 2],
        e = entity >>> 2,
        t = w[e + 21];
      if (!entity) return 0;
      const y = d[(t + 368) >>> 3],
        slot = w[e + 7] & 32767,
        special = w[e + 24];
      if (seen[slot] === serial) return 0;
      let layer = u[s + 12];
      if (special && u[special + 12] & 8) layer = 5;
      // Keep the native comparator for the player, selected petals and UI.
      // Their effective layer depends on the selection list and can be 15..18.
      if (layer >= 15) {
        tail[suffix++] = s;
        continue;
      }
      if (!t || !u[t + 352] || !Number.isFinite(y)) return 0;
      seen[slot] = serial;
      keys[slot] = y;
      layers[slot] = layer;
      byId[slot] = s;
      if (!rank[slot]) {
        if (next === ids.length) return 0;
        ids[next++] = slot;
      }
    }
    let count = 0,
      moves = 0;
    for (let i = 0; i < next; i++) {
      const id = ids[i];
      rank[id] = 0;
      if (seen[id] !== serial) continue;
      ids[count++] = id;
    }
    // On the first frame and after an invalid list, let the archive sort
    // seed the next pass. Nothing has been written to WASM memory yet.
    if (count !== n - suffix || !previous) return 0;
    // New handles arrive at the end in arbitrary draw order. Keep the
    // sorted prefix instead of re-sorting all live entries on every burst.
    const fresh = next - previous;
    let split = fresh >= 6 ? count - fresh : count;
    for (let i = 1; i < split; i++) {
      const id = ids[i],
        layer = layers[id],
        y = keys[id];
      let j = i;
      while (j) {
        const prev = ids[j - 1];
        if (
          layer > layers[prev] ||
          (layer === layers[prev] && (y > keys[prev] || (y === keys[prev] && id >= prev)))
        )
          break;
        ids[j--] = prev;
      }
      ids[j] = id;
      moves += i - j;
      if (moves > n * 2) {
        split = i + 1;
        break;
      }
    }
    if (split < count) {
      moves += sortRun(split, count, suffix) + merge(0, split, count, suffix);
      stats.directSortMerges++;
    }
    for (let i = 0; i < count; i++) {
      const id = ids[i];
      w[list + i] = byId[id];
      rank[id] = i + 1;
    }
    for (let i = 0; i < suffix; i++) w[list + count + i] = tail[i];
    previous = count;
    stats.directInversions += moves;
    stats.directSorted++;
    stats.directSortNative--;
    return start + count * 4;
  }
  function seedOrder(system) {
    const w = runtime.HEAPU32,
      sys = system >>> 2;
    const n = w[sys + 38],
      list = w[sys + 40] >>> 2;
    rank.fill(0);
    previous = 0;
    if (!list || n < 96 || n > ids.length || n + list > w.length) return;
    for (let i = 0; i < n; i++) {
      const id = w[(w[w[list + i] >>> 2] >>> 2) + 7] & 32767;
      ids[i] = id;
      rank[id] = i + 1;
    }
    previous = n;
  }
  function reset() {
    tiles.fill(null, 0, count);
    count = 0;
    for (let i = 0; i < seeds; i++) pending[requests[i].key] = false;
    seeds = 0;
  }
  // The native unordered_multimap also has a single forward chain. Index
  // it once at the start of the traversal instead of hashing every web,
  // drop and parent. Incomplete chains keep the checked bucket lookup.
  const parentSeen = new Uint32Array(32768),
    parents = new Uint32Array(32768),
    children = new Int32Array(32768),
    componentIndex = new Uint32Array(32768),
    componentSig = new Uint8Array(32768);
  let attachEpoch = 0,
    indexed = false;
  function indexAttachments(w) {
    indexed = false;
    const n = w[renderer + 31];
    if (!w[renderer + 29] || !n || n > 32768) return;
    if (++attachEpoch >= 0xffffffff) {
      parentSeen.fill(0);
      attachEpoch = 1;
    }
    let p = w[renderer + 30] >>> 2;
    for (let i = 0; i < n; i++) {
      if (!p || p + 3 >= w.length) return;
      const entity = w[p + 2],
        slot = w[(entity >>> 2) + 7] & 32767;
      if (parentSeen[slot] === attachEpoch) {
        if (parents[slot] !== entity) return;
        children[slot] = -1;
      } else {
        parentSeen[slot] = attachEpoch;
        parents[slot] = entity;
        children[slot] = w[p + 3] || -1;
      }
      p = w[p] >>> 2;
    }
    indexed = !p;
  }
  // An early rendering pass over the same dense component list as f2421.
  // Only set native validity flags for ordinary, unparented leaf entities.
  // All remaining records, including attachment hierarchies, wrapped angles
  // and map changes, go through the unmodified f1250 loop immediately after.
  function bounds(root, system) {
    const w = runtime.HEAPU32,
      f = runtime.HEAPF32,
      u = runtime.HEAPU8,
      d = runtime.HEAPF64;
    const n = w[(root + 172) >>> 2],
      list = w[(root + 180) >>> 2] >>> 2;
    if (
      n < 96 ||
      n > 32768 ||
      !list ||
      list + n > w.length ||
      !u[6236056] ||
      !w[(root + 520) >>> 2]
    )
      return;
    const frameTime = d[6236048 >>> 3],
      camera = w[w[(root + 528) >>> 2] >>> 2];
    if (!camera || !w[(root + 576) >>> 2]) return;
    const group = w[w[(root + 584) >>> 2] >>> 2];
    if (!group) return;
    const player = w[(group + 12) >>> 2];
    renderer = system >>> 2;
    indexAttachments(w);
    if (!indexed && w[renderer + 31]) return;
    let done = 0,
      map = 0;
    // f2548 relinks a changed map. Only share its already-verified lookup
    // within this call. The selected player's camera correction stays native.
    for (let i = 0; i < n; i++) {
      const r = w[list + i],
        e = w[r >>> 2],
        t = w[(e + 84) >>> 2];
      if (
        !r ||
        !e ||
        !t ||
        u[r + 48] ||
        u[t + 352] ||
        e === player ||
        w[e >>> 2] !== root ||
        (u[e + 60] & 4 && w[(e + 136) >>> 2]) ||
        (indexed && parentSeen[w[(e + 28) >>> 2] & 32767] === attachEpoch)
      )
        continue;
      const ptr = w[(t + 292) >>> 2];
      if (!ptr) continue;
      if (ptr !== map) {
        if (
          !(u[ptr + 58] & 4) ||
          w[ptr >>> 2] !== root ||
          component(w, u, root, w[(ptr + 28) >>> 2], 496) !== camera
        )
          continue;
        map = ptr;
      }
      // f375 returns the frame sample while 6236056 is set. Reproduce
      // f2548's double-precision tracks and f452's final angle rounding.
      const p = t >>> 3;
      let x = d[p + 9],
        y = d[p + 13],
        theta = d[p + 17];
      if (u[t + 88])
        x = (x - d[p + 8]) * Math.max(0, Math.min(1, (frameTime - d[p + 10]) / 120)) + d[p + 8];
      if (u[t + 120])
        y = (y - d[p + 12]) * Math.max(0, Math.min(1, (frameTime - d[p + 14]) / 120)) + d[p + 12];
      if (u[t + 152]) {
        const a = d[p + 16],
          b = theta;
        if (!(Math.abs(a) <= Math.PI && Math.abs(b) <= Math.PI && Math.abs(b - a) < Math.PI))
          continue;
        theta = (b - a) * Math.max(0, Math.min(1, (frameTime - d[p + 18]) / 120)) + a;
      }
      // f1250 subtracts the radius endpoints at f32 precision before
      // interpolation. Preserve its final four f32 stores for the culler.
      const q = r >>> 2;
      let radius = f[q + 4];
      if (u[r + 32])
        radius = Math.fround(
          Math.fround(radius - f[q + 5]) *
            Math.max(0, Math.min(1, (frameTime - d[(r + 24) >>> 3]) / 120)) +
            f[q + 5],
        );
      radius = Math.fround(radius * f[q + 23]);
      if (!(radius >= 0 && Number.isFinite(x + y + theta + radius))) continue;
      u[t + 352] = 1;
      d[p + 45] = 0 + x;
      d[p + 46] = 0 + y;
      d[p + 47] = (w[(t + 384) >>> 2] & 1 ? -0 : 0) + Math.fround(theta);
      u[r + 48] = 1;
      f[q + 13] = Math.fround(x) - radius;
      f[q + 14] = Math.fround(y) - radius;
      f[q + 15] = f[q + 16] = radius + radius;
      done++;
    }
    stats.directBounds += done;
  }
  let trackNative = false;
  function begin(system, context, materials, remote = false) {
    trackNative = remote;
    renderer = system >>> 2;
    indexAttachments(runtime.HEAPU32);
    ctx = context >>> 2;
    scene = materials;
    // f2391 invalidates native web sources when this rendering mode changes.
    const style = runtime.HEAPU8[4649505] & 1;
    if (style !== webStyle) {
      webStyle = style;
      webs.fill(null);
    }
    const f = runtime.HEAPF32;
    z = f[ctx];
    tx = f[ctx + 4];
    ty = f[ctx + 5];
  }
  // Both component tables use eight control bytes per probe. Verify the
  // complete entity handle even when a fingerprint matches a recycled slot.
  function component(w, u, root, handle, offset) {
    const ctrl = w[(root + offset) >>> 2],
      entries = w[(root + offset + 4) >>> 2],
      mask = w[(root + offset + 12) >>> 2];
    if (!ctrl || !entries || mask > 0x1ffff) return 0;
    // Validate against the current table and live handle even on a hit.
    const slot = handle & 32767,
      hit = componentIndex[slot],
      table = entries >>> 2;
    if (
      hit >= table &&
      hit <= table + 2 * mask &&
      w[hit] === handle &&
      u[ctrl + ((hit - table) >>> 1)] === componentSig[slot]
    )
      return w[hit + 1];
    // The folded 17-bit key times the 32-bit multiplier fits exactly in a double.
    const product = ((handle & 32767) ^ (handle >>> 15)) * 3432918353;
    const hash = (product ^ Math.floor(product / 4294967296)) >>> 0;
    const sig = hash & 127;
    let group = hash >>> 7;
    for (let step = 8; step <= mask + 8; step += 8) {
      group &= mask;
      for (let i = 0; i < 8; i++) {
        if (u[ctrl + group + i] !== sig) continue;
        const j = (entries >>> 2) + (((group + i) & mask) << 1);
        if (w[j] === handle) {
          componentIndex[slot] = j;
          componentSig[slot] = sig;
          return w[j + 1];
        }
      }
      group += step;
    }
    return 0;
  }

  // The multimap chains all children of the same parent contiguously.
  // Return -1 for a group that still requires the full native traversal.
  function attachment(w, entity) {
    if (indexed) {
      const slot = w[(entity >>> 2) + 7] & 32767;
      if (parentSeen[slot] !== attachEpoch) return 0;
      if (parents[slot] === entity) return children[slot];
    }
    const n = w[renderer + 29];
    if (!n) return 0;
    let h = Math.imul(entity, 1540483477);
    h = Math.imul(h ^ (h >>> 24), 1540483477) ^ 1866966612;
    h = Math.imul(h ^ (h >>> 13), 1540483477);
    h = (h ^ (h >>> 15)) >>> 0;
    const b = h % n,
      head = w[(w[renderer + 28] >>> 2) + b];
    if (!head) return 0;
    for (let p = w[head >>> 2] >>> 2; p && w[p + 1] % n === b; p = w[p] >>> 2) {
      if (w[p + 2] !== entity) continue;
      const next = w[p] >>> 2;
      return next && w[next + 2] === entity ? -1 : w[p + 3] || -1;
    }
    return 0;
  }
  function stable(w, u, f, e, s, t, r, layer, flags) {
    return (
      s &&
      t &&
      r &&
      u[t + 352] &&
      u[s + 12] === layer &&
      u[s + 13] === flags &&
      !u[s + 24] &&
      !u[s + 25] &&
      !w[(s + 68) >>> 2] &&
      (flags === 8 || f[(s + 80) >>> 2] === 1) &&
      !w[e + 24] &&
      !w[e + 26] &&
      (!u[r + 32] || f[(r + 16) >>> 2] === f[(r + 20) >>> 2])
    );
  }
  // Carry the validated WASM rows through the call. Boxing four doubles
  // per visible body creates a burst of garbage on dense ET frames. Tile
  // lookup and the animation clocks above never write these transforms.
  function push(tile, type, handle, d, f, t, r, offset) {
    const x = d[(t + 360) >>> 3],
      y = d[(t + 368) >>> 3],
      angle = d[(t + 376) >>> 3],
      scale = f[(r + 16) >>> 2] / baseRadius[type];
    const slot = handle & 32767;
    if (
      handles[slot] !== handle ||
      angles[slot] !== angle ||
      (!basis[slot * 2] && !basis[slot * 2 + 1])
    ) {
      handles[slot] = handle;
      angles[slot] = angle;
      basis[slot * 2] = Math.cos(angle);
      basis[slot * 2 + 1] = Math.sin(angle);
    } else stats.directReused++;
    identities[count] = handle;
    offsets[count] = offset;
    tiles[count] = tile;
    const j = count++ * 4;
    instances[j] = scale * basis[slot * 2];
    instances[j + 1] = scale * basis[slot * 2 + 1];
    instances[j + 2] = x;
    instances[j + 3] = y;
    stats.directLeaves++;
    direct[type]++;
  }
  // The only flattened attachment is a single rear 81 on an 80. Its world
  // transform and expanded bounds have already been updated by f1250.
  // Keep native recursion near the culling boundary or for any new shape.
  function rear(w, u, f, d, child) {
    const e = child >>> 2,
      m = w[e + 25],
      s = w[e + 20],
      t = w[e + 21],
      r = w[e + 19];
    if (
      !m ||
      u[m + 12] !== 81 ||
      !w[(m + 32) >>> 2] ||
      !stable(w, u, f, e, s, t, r, 9, 0) ||
      !u[r + 48] ||
      attachment(w, child)
    )
      return false;
    const left = f[renderer + 8],
      top = f[renderer + 9],
      q = r >>> 2;
    if (
      !(
        f[q + 13] + f[q + 15] >= left &&
        f[q + 13] <= left + f[renderer + 10] &&
        f[q + 14] + f[q + 16] >= top &&
        f[q + 14] <= top + f[renderer + 11]
      )
    )
      return false;
    const x = d[(t + 360) >>> 3],
      y = d[(t + 368) >>> 3],
      angle = d[(t + 376) >>> 3];
    const scale = f[q + 4] / 50,
      handle = w[e + 7];
    if (!(scale > 0) || !Number.isFinite(x + y + angle + scale)) return false;
    const tile = scene.lookup(81, handle, scale * z * 124, 0);
    if (!tile) return false;
    push(tile, 81, handle, d, f, t, r, w[length]);
    stats.directPairs++;
    stats.directMobVisits++;
    stats.directEntityVisits++;
    visits[81]++;
    return true;
  }
  // f1558's player and selected-entity exceptions override viewport culling.
  // Never consume those in the outer part of a run. Only known ordinary
  // creature types can pass here, so its type 34/35/68 exceptions cannot apply.
  function ordinary(w, u, entity, e, m) {
    if (w[e + 17] || w[e + 24] || (m && !baseRadius[u[m + 12]])) return false;
    const system = w[renderer - 6234] >>> 2;
    if (!system) return false;
    if (!w[system + 144]) return true;
    const p = w[system + 146],
      first = p && w[p >>> 2];
    if (!first) return true;
    const group = first >>> 2;
    if (w[group + 3] === entity) return false;
    const n = w[group + 20],
      start = w[group + 22] >>> 2;
    if (n > 128 || (n && !start)) return false;
    for (let i = 0; i < n; i++) if (w[start + 3 * i] === entity) return false;
    return true;
  }
  // f2421's sorted array contains pointers to render components. It has
  // already prepared world transforms and f1250 bounds. Stop before
  // crossing a layer, unconfirmed bounds, or an entity needing native
  // effects. The caller resumes at the first unconsumed pointer.
  function batch(start, end, dt) {
    const w = runtime.HEAPU32,
      u = runtime.HEAPU8,
      f = runtime.HEAPF32,
      d = runtime.HEAPF64;
    if (!start || start >= end || (start | end) & 3 || end > u.length || !rootState(f, d)) return 0;
    const layer = u[w[start >>> 2] + 12];
    const net = layer === 2,
      drop = layer === 10;
    if (!net && !drop && layer !== 9 && layer !== 12) return 0;
    // Leave 1 unit of the native 100-unit culling margin to f1558.
    // Its forced-visible cases and edge rounding must remain authoritative.
    const left = f[renderer + 8] - 99,
      top = f[renderer + 9] - 99,
      right = left + f[renderer + 10] + 198,
      bottom = top + f[renderer + 11] + 198;
    let p = start,
      culled = 0;
    while (p < end && count < capacity) {
      const s = w[p >>> 2],
        entity = w[s >>> 2],
        e = entity >>> 2;
      if (!entity || w[e + 20] !== s || u[s + 12] !== layer) break;
      const r = w[e + 19],
        q = r >>> 2;
      if (!r || !u[r + 48]) break;
      const m = w[e + 25];
      const x = f[q + 13],
        y = f[q + 14],
        x2 = x + f[q + 15],
        y2 = y + f[q + 16];
      if (!(x2 >= left && x <= right && y2 >= top && y <= bottom)) {
        if (
          !(x2 < left - 2 || x > right + 2 || y2 < top - 2 || y > bottom + 2) ||
          !ordinary(w, u, entity, e, m)
        )
          break;
        culled++;
        p += 4;
        continue;
      }
      if (net) {
        if (
          m ||
          w[e + 17] ||
          w[e + 18] ||
          w[e + 22] ||
          !(u[entity + 58] & 128) ||
          !web(w, u, f, d, entity, e, dt)
        )
          break;
        stats.directWebVisits++;
      } else if (drop) {
        // f2409 draws the actual item in a different pass. For an ordinary
        // drop f1558 emits only save / beginPath / restore. Never remove
        // a scope if it can carry another component or attachment.
        if (
          !w[e + 22] ||
          m ||
          w[e + 17] ||
          w[e + 18] ||
          w[e + 24] ||
          w[e + 26] ||
          u[s + 13] ||
          u[s + 24] ||
          u[s + 25] ||
          u[entity + 58] & 128 ||
          u[entity + 59] & 8 ||
          !w[e + 21] ||
          !u[w[e + 21] + 352] ||
          w[(s + 68) >>> 2] ||
          attachment(w, entity)
        )
          break;
        stats.directDropVisits++;
        stats.directDropScopes++;
      } else {
        if (!m || !mob(w, u, f, d, entity, e, m, dt, true)) break;
        stats.directMobVisits++;
        visits[u[m + 12]]++;
      }
      p += 4;
    }
    const n = ((p - start) >>> 2) - culled;
    stats.directBatchCulls += culled;
    stats.directEntityVisits += n;
    stats.directBatchVisits += n;
    return p - start;
  }
  function visit(entity, dt) {
    const w = runtime.HEAPU32,
      u = runtime.HEAPU8,
      f = runtime.HEAPF32,
      d = runtime.HEAPF64,
      e = entity >>> 2;
    const m = w[e + 25];
    stats.directEntityVisits++;
    if (!m) {
      if (w[e + 17]) {
        stats.directPlayerVisits++;
      } else if (w[e + 18]) {
        stats.directPetalVisits++;
      } else if (w[e + 22]) stats.directDropVisits++;
      else if (u[entity + 58] & 128) {
        stats.directWebVisits++;
        if (count < capacity && rootState(f, d)) return web(w, u, f, d, entity, e, dt);
      } else stats.directOtherVisits++;
      return 0;
    }
    stats.directMobVisits++;
    visits[u[m + 12]]++;
    return mob(w, u, f, d, entity, e, m, dt, false);
  }
  function mob(w, u, f, d, entity, e, m, dt, scanning) {
    const type = u[m + 12],
      unit = baseRadius[type];
    if (!unit || !scene || count === capacity || (!scanning && !rootState(f, d))) return 0;
    const s = w[e + 20],
      t = w[e + 21],
      r = w[e + 19],
      rid = w[(m + 32) >>> 2];
    if (!rid || !stable(w, u, f, e, s, t, r, type === 81 ? 9 : 12, 0)) return 0;
    const child = attachment(w, entity);
    if (child && (type !== 80 || child < 0 || count + 2 > capacity)) return 0;
    const x = d[(t + 360) >>> 3],
      y = d[(t + 368) >>> 3],
      angle = d[(t + 376) >>> 3];
    const scale = f[(r + 16) >>> 2] / unit,
      handle = w[e + 7];
    if (!(scale > 0) || !Number.isFinite(x + y + angle + scale)) return 0;
    if (!scanning) stats.directEligible++;
    const wing = type === 42 || type === 53,
      walk = type === 21 || type === 80;
    let clock = 0,
      speed = 0,
      mix = 0,
      delta = 0;
    const clockAt = (rid + (type === 42 ? 16 : 8)) >>> 3;
    const mixAt = (rid + (type === 42 ? 8 : 16)) >>> 2;
    const pos = (rid + (type === 21 ? 24 : 16)) >>> 2;
    if (wing || walk) {
      delta = interval(dt);
      if (!(delta > 0 && delta < 500)) return 0;
      clock = d[clockAt];
      if (wing) {
        // f7428 and f7475 blend two wing frequencies based on bit 0 of
        // the current ECS animation state. Re-resolve it after rehashes.
        const anim = component(w, u, w[e], handle, 428);
        if (!anim) return 0;
        const old = f[mixAt];
        mix = Math.fround(old + ((u[anim + 12] & 1) - old) * wingRate);
        clock += delta;
      } else {
        if (!u[(pos << 2) + 8]) return 0;
        const dx = f[pos] - x,
          dy = f[pos + 1] - y,
          prev = f[pos + 3];
        speed = Math.fround(prev + (Math.sqrt(dx * dx + dy * dy) / delta - prev) * walkingRate);
        clock += Math.fround(speed * 4 * delta);
      }
      if (!Number.isFinite(clock + mix)) return 0;
    }
    const tile = scene.lookup(type, handle, scale * z * scene.extent(type), clock, mix);
    if (!tile) return 0;
    if (child && !rear(w, u, f, d, child)) return 0;
    // From here on the entire group is committed. The cold/native path
    // must never advance the same oscillator for a second time.
    if (wing) {
      d[clockAt] = clock;
      f[mixAt] = mix;
      stats.directWings++;
    } else if (walk) {
      f[pos] = x;
      f[pos + 1] = y;
      f[pos + 3] = speed;
      d[clockAt] = clock;
      if (type === 21) {
        d[(rid + 16) >>> 3] += Math.fround(Math.fround(speed * 6) * delta);
        d[(rid + 16) >>> 3] += delta * 0.3;
      }
    }
    if (scanning) stats.directEligible++;
    push(tile, type, handle, d, f, t, r, w[length]);
    return 1;
  }
  function rootState(f, d) {
    return (
      f[ctx] === z &&
      !f[ctx + 1] &&
      f[ctx + 4] === tx &&
      f[ctx + 5] === ty &&
      d[(ctx + 42) >>> 1] === 1
    );
  }
  // Keep private copies of verified native web crops. The original handles
  // are short lived and can be recycled independently of the atlas. Two
  // styles x 32 quarter-octave bins at most, with at most two seeds/frame.
  const webs = new Array(64),
    pending = new Uint8Array(64),
    requests = [{}, {}];
  let seeds = 0,
    base = 0,
    webStyle = -1;
  function interval(dt) {
    if (dt !== lastDelta) {
      bits[0] = dt;
      lastDelta = dt;
      walkingRate = -Math.expm1(-0.030649537425959442 * elapsed[0]);
      wingRate = -Math.expm1(-0.021400496636323946 * elapsed[0]);
    }
    return elapsed[0];
  }
  function web(w, u, f, d, entity, e, dt) {
    const s = w[e + 20],
      t = w[e + 21],
      r = w[e + 19];
    // For style bit 8, f2549 exits before applying the spawn scale.
    if (!stable(w, u, f, e, s, t, r, 2, 8) || d[(t + 376) >>> 3] !== 0 || attachment(w, entity))
      return 0;
    const ptr = component(w, u, w[e], w[e + 7], 732);
    if (!ptr || w[ptr >>> 2] !== entity || u[ptr + 12] > 1) return 0;
    // Native f1558 advances the growth and fade-in before drawing.
    // Commit only after a material hit so cold webs are never advanced twice.
    const fade = (ptr + 20) >>> 2,
      previous = f[fade];
    let opacity = previous;
    if (previous !== 1) {
      const delta = interval(dt);
      if (!(delta > 0 && delta < 500 && previous >= 0 && previous < 1)) return 0;
      opacity = Math.fround(previous + (1 - previous) * wingRate);
    }
    const scale = Math.fround((opacity * f[(r + 16) >>> 2]) / 50);
    const width = scale * 120 * z;
    const x = d[(t + 360) >>> 3],
      y = d[(t + 368) >>> 3];
    if (!(opacity > 0 && opacity <= 1 && width >= 1 && width <= 96 && Number.isFinite(x + y)))
      return 0;
    const key = u[ptr + 12] * 32 + Math.floor(Math.log2(width) * 4);
    let tile = webs[key];
    if (!tile) {
      if (seeds < requests.length && !pending[key]) {
        const req = requests[seeds++];
        pending[key] = seeds;
        req.key = key;
        req.offset = w[length];
        req.x = x * z + tx;
        req.y = y * z + ty;
        req.alpha = opacity / 2;
        req.scale = scale * z;
        req.entity = entity;
        return 0;
      }
      // The first web asks for a native crop. While waiting for the new
      // tier, use an already verified crop of the same style, up to one
      // octave larger. Keep the current native transform and opacity.
      // The batch probe and the native visit can see the same entity.
      // Its own fallback must still generate the outstanding crop.
      if (!trackNative || (pending[key] && requests[pending[key] - 1].entity === entity)) return 0;
      const end = Math.min(key + 4, key | 31);
      for (let j = key + 1; j <= end; j++) {
        if (webs[j]) {
          tile = webs[j];
          break;
        }
      }
      if (!tile) return 0;
      stats.directWebTierHits++;
    }
    const j = count * 4;
    offsets[count] = w[length];
    tiles[count++] = tile;
    instances[j] = scale * 120;
    instances[j + 1] = opacity / 2;
    instances[j + 2] = x;
    instances[j + 3] = y;
    if (opacity !== previous) f[fade] = opacity;
    stats.directWebHits++;
    return 1;
  }
  function capture(v, p, src, crop, x, y, scale, alpha) {
    for (let i = 0; i < seeds; i++) {
      const req = requests[i];
      if (
        req.offset !== v.byteOffset + p - base ||
        webs[req.key] ||
        Math.abs(req.x - x) > 0.02 ||
        Math.abs(req.y - y) > 0.02 ||
        Math.abs(req.scale - scale) > 1e-5 ||
        Math.abs(req.alpha - alpha) > 1e-5 ||
        !(crop > 0 && crop <= 128 && crop <= src.width && crop <= src.height)
      )
        continue;
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = Math.ceil(crop);
      const paint = canvas.getContext('2d');
      if (!paint) continue;
      paint.drawImage(src, 0, 0);
      const tile = { canvas, crop };
      // Requests are reused on the next frame. Capture the slot itself.
      const key = req.key;
      canvas.oncontextlost = () => {
        if (webs[key] === tile) webs[key] = null;
      };
      webs[key] = tile;
      stats.directWebSeeds++;
    }
  }
  function prepare(a, gpu) {
    base = a;
    if (gpu?.rectangles) gpu.rectangles.capture = seeds ? capture : null;
  }
  function draw(i, gpu, top) {
    const t = tiles[i],
      j = i * 4;
    if (gpu?.leaf) {
      gpu.leaf(t, instances, j);
      return;
    }
    const x = instances[j + 2],
      y = instances[j + 3],
      c = instances[j],
      s = instances[j + 1];
    if (gpu) {
      if (t.crop) {
        gpu.web(t, c, s, x, y);
        stats.directWebGpu++;
      } else {
        gpu.body(t, c, s, x, y, true, identities[i]);
        stats.directMobGpu++;
      }
    } else {
      top.save();
      if (t.crop) {
        top.setTransform(z, 0, 0, z, x * z + tx, y * z + ty);
        top.globalAlpha = s;
        top.drawImage(t.canvas, 0, 0, t.crop, t.crop, -c / 2, -c / 2, c, c);
      } else {
        top.setTransform(c * z, s * z, -s * z, c * z, x * z + tx, y * z + ty);
        top.drawImage(t.canvas, t.x, t.y, t.side, t.side);
      }
      top.restore();
      stats.directLeafCanvas++;
    }
  }
  return {
    offsets,
    sort,
    seedOrder,
    bounds,
    begin,
    reset,
    visit,
    batch,
    prepare,
    draw,
    get count() {
      return count;
    },
  };
}
