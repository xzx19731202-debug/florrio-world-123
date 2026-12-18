// Paint state for the two original client canvases. A new drawing packet
// always starts with the actual context, never the last packet's state.
// Paths, clipping, text shaping, image contents and rasterization stay native.
export function createPaintStack(ctx, stats) {
  const fields = [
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
  const matrix = 1 << fields.length;
  const all = (matrix << 1) - 1;
  const bit = (name) => 1 << fields.indexOf(name);
  const common = matrix | bit('globalAlpha') | bit('globalCompositeOperation');
  const fill = common | bit('fillStyle');
  const stroke =
    common |
    bit('strokeStyle') |
    bit('lineWidth') |
    bit('lineCap') |
    bit('lineJoin') |
    bit('lineDashOffset') |
    bit('miterLimit');
  const text = bit('textAlign') | bit('font') | bit('direction') | bit('textBaseline');
  const image = common | bit('imageSmoothingEnabled');
  function state() {
    return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0, style: new Array(fields.length), changed: 0 };
  }
  const stack = [state()],
    applied = state();
  let depth = 0,
    real = 0,
    dirty = 0,
    current = stack[0];
  function copyMatrix(dst, src) {
    dst.a = src.a;
    dst.b = src.b;
    dst.c = src.c;
    dst.d = src.d;
    dst.e = src.e;
    dst.f = src.f;
  }
  function copy(dst, src) {
    copyMatrix(dst, src);
    for (let i = 0; i < fields.length; i++) dst.style[i] = src.style[i];
  }
  // The two native surfaces can survive a viewport resize or be reused
  // outside the world pass. Do not keep their paint state across calls.
  let filter;
  function read() {
    // No filter operation exists in the packet. A restore across a
    // packet boundary re-reads this together with the other attributes.
    filter = ctx.filter;
    copyMatrix(current, ctx.getTransform());
    for (let i = 0; i < fields.length; i++) current.style[i] = ctx[fields[i]];
    copy(applied, current);
    dirty = current.changed = 0;
  }
  function transform(s) {
    if (
      s.a !== applied.a ||
      s.b !== applied.b ||
      s.c !== applied.c ||
      s.d !== applied.d ||
      s.e !== applied.e ||
      s.f !== applied.f
    ) {
      ctx.setTransform(s.a, s.b, s.c, s.d, s.e, s.f);
      copyMatrix(applied, s);
    }
    dirty &= ~matrix;
  }
  // A restore followed by another assignment often needs no native
  // setter at all. Flush only fields the consumer actually reads.
  function sync(s, what) {
    let mask = dirty & what;
    if (!mask) return;
    if (mask & matrix) {
      transform(s);
      mask ^= matrix;
    }
    dirty &= ~mask;
    while (mask) {
      const i = 31 - Math.clz32(mask);
      const v = s.style[i];
      if (applied.style[i] !== v) ctx[fields[i]] = applied.style[i] = v;
      mask ^= 1 << i;
    }
  }
  // Each arm ends with beginPath/restore on the same surface. A clip in
  // this scope is removed before the next save, dash, layer or handoff.
  // Leave parent paint states lazy. The original decoder executes the
  // enclosed draws, including texture invalidation, in their usual order.
  let localClip = 0;
  const previous = state();
  function op(v, p, code, id) {
    return v.getUint8(p) === code && v.getUint32(p + 1, true) === id;
  }
  // Cooldown mask in the native hotbar. The outer arc never enters this
  // 50x50 square, so only its two rays and intervening corners are visible.
  // Keep the actual start/end angles and draw in local coordinates. This
  // avoids cloning the entire browser paint state for each moving sector.
  const turn = Math.PI * 2;
  const corner = [
    Math.atan2(30, 25),
    Math.atan2(30, -25),
    turn + Math.atan2(-20, -25),
    turn + Math.atan2(-20, 25),
  ];
  function ray(angle) {
    const x = Math.cos(angle),
      y = Math.sin(angle);
    const distance = Math.min(25 / Math.abs(x), (y < 0 ? 20 : 30) / Math.abs(y));
    ctx.lineTo(distance * x, -5 + distance * y);
  }
  function cooldown(v, p, color) {
    if (
      p + 93 > v.byteLength ||
      !op(v, p, 3, 2) ||
      !op(v, p + 5, 14, 2) ||
      !op(v, p + 10, 26, 2) ||
      !op(v, p + 23, 31, 2) ||
      !op(v, p + 49, 12, 2) ||
      !op(v, p + 54, 21, 2) ||
      !op(v, p + 62, 19, 2) ||
      !op(v, p + 83, 14, 2) ||
      !op(v, p + 88, 4, 2) ||
      v.getFloat32(p + 15, true) !== 0 ||
      v.getFloat32(p + 19, true) !== -5 ||
      v.getFloat32(p + 28, true) !== 0 ||
      v.getFloat32(p + 32, true) !== -5 ||
      v.getFloat32(p + 36, true) !== 120 ||
      v.getUint8(p + 48) !== 0 ||
      v.getFloat32(p + 67, true) !== -25 ||
      v.getFloat32(p + 71, true) !== -25 ||
      v.getFloat32(p + 75, true) !== 50 ||
      v.getFloat32(p + 79, true) !== 50 ||
      pen.globalCompositeOperation !== 'source-over' ||
      ctx.shadowBlur ||
      ctx.shadowOffsetX ||
      ctx.shadowOffsetY ||
      ctx.shadowColor !== 'rgba(0, 0, 0, 0)' ||
      filter !== 'none'
    )
      return false;
    const from = v.getFloat32(p + 40, true),
      span = v.getFloat32(p + 44, true) - from;
    if (!(span > 0 && span <= turn + 0.001 && Math.abs(from) < 4096)) return false;
    save();
    pen.fillStyle = color(v.getUint8(p + 59), v.getUint8(p + 60), v.getUint8(p + 61));
    sync(current, fill);
    if (span >= turn) ctx.fillRect(-25, -25, 50, 50);
    else {
      const start = ((from % turn) + turn) % turn,
        end = start + span;
      ctx.beginPath();
      ctx.moveTo(0, -5);
      ray(start);
      let i = 0;
      while (i < 4 && corner[i] <= start) i++;
      for (; i < 8 && corner[i & 3] + (i < 4 ? 0 : turn) < end; i++)
        ctx.lineTo((i + 1) & 2 ? -25 : 25, i & 2 ? -25 : 25);
      ray(end);
      ctx.fill();
    }
    ctx.beginPath();
    restore();
    stats.directCooldownMasks++;
    return true;
  }
  // The native iris transition clips a full-screen, solid scratch image
  // through a rectangle and a counterclockwise arc. Keep the original
  // clip and source writes. Only replace the final image with its fill
  // when this packet proves the scratch pixels are completely covered.
  function transition(v, end, id, src, w, h) {
    const p = end - 184;
    if (
      ctx === native ||
      p < 0 ||
      end > v.byteLength ||
      id <= 4 ||
      !op(v, p, 17, id) ||
      !op(v, p + 5, 3, id) ||
      !op(v, p + 10, 17, id) ||
      !op(v, p + 15, 21, id) ||
      !op(v, p + 23, 6, id) ||
      !op(v, p + 52, 19, id) ||
      !op(v, p + 73, 14, 0) ||
      !op(v, p + 78, 6, 0) ||
      !op(v, p + 107, 16, 0) ||
      !op(v, p + 128, 31, 0) ||
      !op(v, p + 154, 12, 0) ||
      !op(v, p + 159, 35, 0) ||
      v.getUint32(p + 164, true) !== id ||
      !src ||
      src.worldClipped ||
      src.globalAlpha !== 1 ||
      src.globalCompositeOperation !== 'source-over' ||
      src.filter !== 'none' ||
      src.shadowColor !== 'rgba(0, 0, 0, 0)' ||
      src.isContextLost?.() ||
      filter !== 'none' ||
      ctx.shadowColor !== 'rgba(0, 0, 0, 0)' ||
      pen.globalCompositeOperation !== 'source-over' ||
      current.b ||
      current.c ||
      current.e ||
      current.f
    )
      return false;
    const f = (offset) => v.getFloat32(p + offset, true);
    const width = src.canvas.width,
      height = src.canvas.height;
    if (
      !width ||
      !height ||
      width !== native.canvas.width ||
      height !== native.canvas.height ||
      !(w > 0 && h > 0 && current.a > 0 && current.d > 0) ||
      f(32) !== 0 ||
      f(36) !== 0 ||
      f(44) !== 0 ||
      f(48) !== 0 ||
      f(28) !== current.a ||
      f(40) !== current.d ||
      f(57) !== 0 ||
      f(61) !== 0 ||
      f(65) !== w ||
      f(69) !== h ||
      // Logical viewport sizes round outward. A solid source can
      // overfill the viewport but must never leave an uncovered row.
      Math.fround(current.a * w) < width ||
      Math.fround(current.d * h) < height
    )
      return false;
    save();
    pen.fillStyle = src.fillStyle;
    pen.fillRect(0, 0, w, h);
    restore();
    stats.directTransitions++;
    return true;
  }
  function shortClip(v, p, id) {
    if (!depth || p + 10 > v.byteLength) return false;
    if (op(v, p, 14, id) && op(v, p + 5, 4, id)) {
      stats.directEmptyClips++;
      return true;
    }
    if (depth <= real + 1 || (id !== 2 && id !== 0) || !op(v, p, 21, id)) return false;
    if (p + 39 <= v.byteLength && op(v, p + 8, 19, id)) {
      // Cooldown sectors.
      p += 29;
    } else if (
      p + 83 <= v.byteLength &&
      op(v, p + 8, 14, id) &&
      op(v, p + 13, 6, id) &&
      op(v, p + 42, 31, id) &&
      op(v, p + 68, 8, id)
    ) {
      // Pupils in the portrait.
      p += 73;
    } else return false;
    if (!op(v, p, 14, id) || !op(v, p + 5, 4, id)) return false;
    path();
    copy(previous, applied);
    ctx.save();
    localClip = depth;
    stats.directPaintNativeSaves++;
    stats.directLocalClips++;
    ctx.clip();
    return true;
  }
  function endClip() {
    ctx.restore();
    localClip = 0;
    copy(applied, previous);
    dirty = all;
  }
  // An irreversible clip or line dash must be scoped in Chrome. Reify
  // the unsaved ancestors in order, leaving existing clips intact.
  function commit() {
    while (real < depth) {
      dirty = all;
      sync(stack[real++], all);
      ctx.save();
      stats.directPaintNativeSaves++;
      dirty = all;
    }
    sync(current, all);
  }
  function save() {
    const s = (stack[++depth] ??= state());
    copy(s, current);
    s.changed = 0;
    current = s;
    stats.directPaintSaves++;
  }
  function restore() {
    if (!depth) {
      sync(current, all);
      ctx.restore();
      read();
      return;
    }
    if (depth === localClip) endClip();
    const child = current;
    current = stack[depth - 1];
    const saved = depth === real;
    depth--;
    if (saved) {
      ctx.restore();
      real--;
      copy(applied, current);
      dirty = 0;
    } else dirty |= child.changed;
  }
  function setTransform(a, b, c, d, e, f) {
    if (typeof a === 'object') {
      const m = a;
      a = m.a;
      b = m.b;
      c = m.c;
      d = m.d;
      e = m.e;
      f = m.f;
    }
    if (!Number.isFinite(a + b + c + d + e + f)) return;
    current.a = a;
    current.b = b;
    current.c = c;
    current.d = d;
    current.e = e;
    current.f = f;
    current.changed |= matrix;
    dirty |= matrix;
  }
  function path() {
    if (dirty & matrix) transform(current);
  }
  const native = ctx,
    preHud = state();
  const pen = {
    hudSource: native,
    canRecordHud() {
      return (
        ctx === native &&
        real === 0 &&
        !localClip &&
        (!filter || filter === 'none') &&
        !native.shadowBlur &&
        !native.shadowOffsetX &&
        !native.shadowOffsetY &&
        applied.style.every((v) => v !== undefined && typeof v !== 'object')
      );
    },
    balancedHud() {
      return !depth && !real && !localClip;
    },
    redirectHud(target) {
      copy(preHud, applied);
      ctx = target;
      ctx.setTransform(applied.a, applied.b, applied.c, applied.d, applied.e, applied.f);
      for (let i = 0; i < fields.length; i++) ctx[fields[i]] = applied.style[i];
    },
    detachHud(done) {
      ctx = native;
      if (done) {
        copy(applied, preHud);
        dirty = all;
        ctx.beginPath();
      }
    },
    save,
    restore,
    setTransform,
    begin() {
      depth = real = 0;
      current = stack[0];
      read();
      return pen;
    },
    // Unbalanced saves are allowed to span packets. Materialize those
    // before handing the context back to the original decoder.
    releasePaint() {
      if (ctx !== native) ctx.abort();
      // Only a thrown draw can bypass a checked trailing restore.
      if (localClip) restore();
      commit();
      return ctx;
    },
    resetTransform() {
      setTransform(1, 0, 0, 1, 0, 0);
    },
    getTransform() {
      path();
      return ctx.getTransform();
    },
    get canvas() {
      return ctx.canvas;
    },
    get shadowColor() {
      return ctx.shadowColor;
    },
    get filter() {
      return filter;
    },
    get shadowBlur() {
      return ctx.shadowBlur;
    },
    get shadowOffsetX() {
      return ctx.shadowOffsetX;
    },
    get shadowOffsetY() {
      return ctx.shadowOffsetY;
    },
    getLineDash() {
      return ctx.getLineDash();
    },
    setLineDash(v) {
      commit();
      ctx.setLineDash(v);
    },
    cooldown,
    transition,
    shortClip,
    clip(p) {
      commit();
      if (p) ctx.clip(p);
      else ctx.clip();
    },
    damagePair(src, w, h, x, y, dw, dh) {
      if (dirty) sync(current, image);
      // A rejected image can detach this recorder during the call.
      // The caller then replays both draws on the active native target.
      return ctx.damagePair?.(src, w, h, x, y, dw, dh);
    },
    drawImage(src, a, b, c, d, e, f, g, h) {
      if (dirty) sync(current, image);
      if (h !== undefined) ctx.drawImage(src, a, b, c, d, e, f, g, h);
      else if (d !== undefined) ctx.drawImage(src, a, b, c, d);
      else ctx.drawImage(src, a, b);
    },
    fill(p, rule) {
      if (dirty) sync(current, fill);
      if (p) ctx.fill(p, rule);
      else ctx.fill();
    },
    stroke(p) {
      if (dirty) sync(current, stroke);
      if (p) ctx.stroke(p);
      else ctx.stroke();
    },
    beginPath() {
      ctx.beginPath();
    },
    closePath() {
      ctx.closePath();
    },
    rect(a, b, c, d) {
      path();
      ctx.rect(a, b, c, d);
    },
    clearRect(a, b, c, d) {
      path();
      ctx.clearRect(a, b, c, d);
    },
    fillRect(a, b, c, d) {
      if (dirty) sync(current, fill);
      ctx.fillRect(a, b, c, d);
    },
    strokeRect(a, b, c, d) {
      if (dirty) sync(current, stroke);
      ctx.strokeRect(a, b, c, d);
    },
    moveTo(a, b) {
      path();
      ctx.moveTo(a, b);
    },
    lineTo(a, b) {
      path();
      ctx.lineTo(a, b);
    },
    quadraticCurveTo(a, b, c, d) {
      path();
      ctx.quadraticCurveTo(a, b, c, d);
    },
    bezierCurveTo(a, b, c, d, e, f) {
      path();
      ctx.bezierCurveTo(a, b, c, d, e, f);
    },
    roundRect(a, b, c, d, e) {
      path();
      // Four equal native radii have exactly the scalar roundRect form.
      // Avoid four separate Web IDL conversions per HUD button.
      if (
        e?.length === 4 &&
        typeof e[0] === 'number' &&
        e[0] === e[1] &&
        e[0] === e[2] &&
        e[0] === e[3]
      )
        e = e[0];
      ctx.roundRect(a, b, c, d, e);
    },
    arc(a, b, c, d, e, f) {
      path();
      ctx.arc(a, b, c, d, e, f);
    },
    ellipse(a, b, c, d, e, f, g, h) {
      path();
      ctx.ellipse(a, b, c, d, e, f, g, h);
    },
    fillText(a, b, c) {
      if (dirty) sync(current, fill | text);
      ctx.fillText(a, b, c);
    },
    strokeText(a, b, c) {
      if (dirty) sync(current, stroke | text);
      ctx.strokeText(a, b, c);
    },
    measureText(a) {
      if (dirty) sync(current, text);
      return ctx.measureText(a);
    },
    createPattern(a, b) {
      return ctx.createPattern(a, b);
    },
    createLinearGradient(a, b, c, d) {
      path();
      return ctx.createLinearGradient(a, b, c, d);
    },
    createRadialGradient(a, b, c, d, e, f) {
      path();
      return ctx.createRadialGradient(a, b, c, d, e, f);
    },
    createConicGradient(a, b, c) {
      path();
      return ctx.createConicGradient(a, b, c);
    },
    putImageData(a, b, c) {
      ctx.putImageData(a, b, c);
    },
    isContextLost() {
      return ctx.isContextLost();
    },
  };
  for (let i = 0; i < fields.length; i++) {
    const flag = 1 << i,
      name = fields[i];
    const positive = name === 'lineWidth' || name === 'miterLimit';
    Object.defineProperty(pen, name, {
      get() {
        return current.style[i];
      },
      set(v) {
        if (current.style[i] === v) return;
        if (name === 'globalAlpha' && !(v >= 0 && v <= 1)) return;
        if (positive && !(v > 0 && Number.isFinite(v))) return;
        if (name === 'lineDashOffset' && !Number.isFinite(v)) return;
        current.style[i] = v;
        current.changed |= flag;
        dirty |= flag;
      },
    });
  }
  return pen;
}
