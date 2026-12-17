// Decode only a native terrain blit followed by a bounded ground-effects
// pass. Keep the client in charge of both the rolling source and all paint.
// Unknown commands, clips and transforms use the complete native bitmap.
export function directTerrainPatch(bytes, at, length, width, height, insideCell) {
  if (
    at < 0 ||
    length < 56 ||
    at + length > bytes.byteLength ||
    bytes[at] !== 17 ||
    bytes[at + 5] !== 3 ||
    bytes[at + 10] !== 3 ||
    !(width > 0 && height > 0)
  )
    return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset + at, length);
  if (v.getUint32(1, true) || v.getUint32(6, true) || v.getUint32(11, true)) return null;
  // The sewer tiles along a boundary can include a separate, clipped
  // layer. This is an offscreen save/begin/transform/rect/clip, followed
  // by native path fills and a matching restore on that same surface.
  // Return the first byte after a complete group. Nothing is skipped by
  // the native painter, this only describes the pixels to upload.
  function clippedEnd(start, target, end) {
    const op = (k, code) => v.getUint8(k) === code && v.getUint32(k + 1, true) === target;
    if (start + 46 > end || !op(start + 5, 14)) return 0;
    const rect = start + (op(start + 10, 6) ? 39 : 10);
    if (
      rect + 36 > end ||
      !op(rect, 16) ||
      !op(rect + 21, 12) ||
      v.getFloat32(rect + 5, true) !== 0 ||
      v.getFloat32(rect + 9, true) !== 0 ||
      v.getFloat32(rect + 13, true) !== 256 ||
      v.getFloat32(rect + 17, true) !== 256
    )
      return 0;
    let painted = false;
    for (let j = rect + 26; j + 10 <= end; ) {
      if (op(j, 25)) j += 9;
      else if (op(j, 21)) j += 8;
      else if (op(j, 10)) {
        j += 10;
        painted = true;
      } else return painted && op(j, 14) && op(j + 5, 4) ? j + 10 : 0;
    }
    return 0;
  }
  let p = 15;
  // Scroll and populate the offscreen map before referencing its pixels.
  while (p + 5 <= length && v.getUint32(p + 1, true)) {
    switch (v.getUint8(p)) {
      case 3: {
        const end = clippedEnd(p, v.getUint32(p + 1, true), length);
        if (!end) return null;
        p = end;
        break;
      }
      case 50:
        p += 6;
        break;
      case 7:
        p += 13;
        break;
      case 21:
        p += 8;
        break;
      case 25:
        p += 9;
        break;
      case 6:
        p += 29;
        break;
      case 10:
        p += 10;
        break;
      case 36:
        p += 41;
        break;
      case 16:
        p += 21;
        break;
      default:
        return null;
    }
  }
  if (p + 41 > length || v.getUint8(p) !== 36 || v.getUint32(p + 1, true)) return null;
  const f = (i) => v.getFloat32(p + i, true);
  const blit = p,
    id = v.getUint32(p + 5, true),
    sw = f(17),
    sh = f(21),
    dx = f(25),
    dy = f(29),
    dw = f(33),
    dh = f(37);
  if (
    !id ||
    !Number.isInteger(sw) ||
    !Number.isInteger(sh) ||
    f(9) !== 0 ||
    f(13) !== 0 ||
    !(
      sw > 0 &&
      sh > 0 &&
      sw <= 8192 &&
      sh <= 8192 &&
      dx <= 0 &&
      dy <= 0 &&
      dx + dw >= width - 0.01 &&
      dy + dh >= height - 0.01 &&
      Number.isFinite(dw + dh)
    )
  )
    return null;
  let left = width,
    top = height,
    right = 0,
    bottom = 0;
  let z = 0,
    x = 0,
    y = 0,
    line = 0,
    depth = 0,
    path = false,
    arc = false;
  p += 41;
  while (p < length) {
    if (p + 5 > length || v.getUint32(p + 1, true)) return null;
    const op = v.getUint8(p);
    switch (op) {
      case 3:
        depth++;
        p += 5;
        break;
      case 4:
        if (--depth < 0) return null;
        z = line = 0;
        p += 5;
        break;
      case 6:
        if (p + 29 > length || !(f(5) > 0 && f(5) === f(17)) || f(9) !== 0 || f(13) !== 0)
          return null;
        z = f(5);
        x = f(21);
        y = f(25);
        p += 29;
        break;
      case 8:
      case 9:
        if (!path || (op === 9 && (!line || arc))) return null;
        p += 5;
        break;
      case 14:
        path = true;
        arc = false;
        p += 5;
        break;
      case 21:
      case 22:
        p += 8;
        break;
      case 25:
        if (p + 9 > length || !(f(5) >= 0 && f(5) <= 1)) return null;
        p += 9;
        break;
      case 26:
      case 27:
      case 31: {
        const stride = op === 31 ? 26 : 13;
        if (!path || !z || p + stride > length || (op !== 31 && !line)) return null;
        if (op === 31) {
          if (!(f(13) >= 0) || !Number.isFinite(f(17) + f(21))) return null;
          arc = true;
        }
        const u = x + z * f(5),
          w = y + z * f(9);
        const radius = 2 + z * (op === 31 ? Math.abs(f(13)) : line * 5);
        if (!Number.isFinite(u + w + radius)) return null;
        left = Math.min(left, u - radius);
        top = Math.min(top, w - radius);
        right = Math.max(right, u + radius);
        bottom = Math.max(bottom, w + radius);
        p += stride;
        break;
      }
      case 33:
        if (p + 9 > length || !(f(5) > 0)) return null;
        line = f(5);
        p += 9;
        break;
      case 44:
      case 45:
        if (p + 6 > length || v.getUint8(p + 5) > 2) return null;
        p += 6;
        break;
      default:
        return null;
    }
  }
  if (p !== length || depth !== 1) return null;
  left = Math.max(0, Math.floor(left / 32) * 32);
  top = Math.max(0, Math.floor(top / 32) * 32);
  right = Math.min(width, Math.ceil(right / 32) * 32);
  bottom = Math.min(height, Math.ceil(bottom / 32) * 32);
  if (right <= left || bottom <= top) left = top = right = bottom = 0;
  if ((right - left) * (bottom - top) > width * height * 0.6) return null;
  const patch = {
    blit,
    id,
    sw,
    sh,
    dx,
    dy,
    dw,
    dh,
    left,
    top,
    width: right - left,
    height: bottom - top,
  };
  // A contraction of the scrolling map sometimes only copies a smaller
  // rectangle to (0,0). Admit exactly copy, optional identity, self-blit,
  // source-over. Newly painted edge cells always require a fresh upload.
  if (blit === 68 || blit === 97) {
    const at = blit - 47;
    const op = (k, code) => v.getUint8(k) === code && v.getUint32(k + 1, true) === id;
    const val = (k) => v.getFloat32(k, true);
    const sx = val(at + 9),
      sy = val(at + 13);
    if (
      op(15, 50) &&
      v.getUint8(20) === 7 &&
      (at === 21 ||
        (op(21, 6) &&
          val(26) === 1 &&
          val(30) === 0 &&
          val(34) === 0 &&
          val(38) === 1 &&
          val(42) === 0 &&
          val(46) === 0)) &&
      op(at, 36) &&
      v.getUint32(at + 5, true) === id &&
      Number.isInteger(sx) &&
      sx >= 0 &&
      Number.isInteger(sy) &&
      sy >= 0 &&
      val(at + 17) === sw &&
      val(at + 21) === sh &&
      val(at + 25) === 0 &&
      val(at + 29) === 0 &&
      val(at + 33) === sw &&
      val(at + 37) === sh &&
      op(blit - 6, 50) &&
      v.getUint8(blit - 1) === 0
    )
      patch.scroll = { x: sx, y: sy };
  }
  // A single exposed row or column can be updated in-place. Verify that
  // the native self-copy is unscaled and every subsequent path remains
  // outside the copied area. A new path type simply uses a full upload.
  // While the view settles the client also fills new cells on the
  // existing map, without any scroll. Both cases share the same bounds
  // checks and the same texture update path.
  const repaint = blit > 15 && v.getUint8(15) === 21;
  if (insideCell && (repaint || (blit > 97 && v.getUint8(15) === 50 && v.getUint8(20) === 7))) {
    const matches = (i, op) =>
      i + 5 <= blit && v.getUint8(i) === op && v.getUint32(i + 1, true) === id;
    const val = (i) => v.getFloat32(i, true);
    let i = 21;
    let sx, sy, cw, ch, tx, ty, identity;
    let x = 0,
      y = 0,
      w = sw,
      h = sh;
    if (repaint) i = 15;
    else {
      if (!matches(15, 50)) return patch;
      identity = matches(i, 6);
      if (identity) {
        if (
          val(26) !== 1 ||
          val(30) !== 0 ||
          val(34) !== 0 ||
          val(38) !== 1 ||
          val(42) !== 0 ||
          val(46) !== 0
        )
          return patch;
        i += 29;
      }
      if (
        !matches(i, 36) ||
        v.getUint32(i + 5, true) !== id ||
        !matches(i + 41, 50) ||
        v.getUint8(i + 46) !== 0
      )
        return patch;
      sx = val(i + 9);
      sy = val(i + 13);
      cw = val(i + 17);
      ch = val(i + 21);
      tx = val(i + 25);
      ty = val(i + 29);
      if (
        ![sx, sy, cw, ch, tx, ty].every(Number.isInteger) ||
        sx < 0 ||
        sy < 0 ||
        cw <= 0 ||
        ch <= 0 ||
        cw !== val(i + 33) ||
        ch !== val(i + 37)
      )
        return patch;
      const addX = sw - cw,
        addY = sh - ch;
      if (
        !((addX > 0 && addX <= 128 && !addY) || (addY > 0 && addY <= 128 && !addX)) ||
        (tx !== 0 && tx !== addX) ||
        (ty !== 0 && ty !== addY)
      )
        return patch;
      x = addX && !tx ? cw : 0;
      y = addY && !ty ? ch : 0;
      w = addX || sw;
      h = addY || sh;
      i += 47;
    }
    let bounded = false,
      painted = false,
      minX = sw,
      minY = sh,
      maxX = 0,
      maxY = 0;
    while (i < blit) {
      let clip = 0;
      if (matches(i, 3)) {
        clip = clippedEnd(i, id, blit);
        if (!clip) return patch;
        // A repeated tile transform is omitted by the native encoder.
        // Only inherit one already checked against this update's bounds.
        if (matches(i + 10, 16)) {
          if (!bounded) return patch;
          painted = true;
          i = clip;
          continue;
        }
        i += 10;
      }
      if (matches(i, 21)) i += 8;
      else if (matches(i, 25)) i += 9;
      else if (matches(i, 6) && i + 29 <= blit) {
        const a = val(i + 5),
          b = val(i + 9),
          c = val(i + 13),
          d = val(i + 17),
          ex = val(i + 21),
          ey = val(i + 25);
        if (
          !((!a && !d && b && c) || (!b && !c && a && d)) ||
          ![a * 256, b * 256, c * 256, d * 256, ex, ey].every(Number.isInteger)
        )
          return patch;
        const rx = ex + (a + c) * 256,
          ry = ey + (b + d) * 256;
        if (
          Math.min(ex, rx) < x ||
          Math.max(ex, rx) > x + w ||
          Math.min(ey, ry) < y ||
          Math.max(ey, ry) > y + h
        )
          return patch;
        if (repaint) {
          minX = Math.min(minX, ex, rx);
          minY = Math.min(minY, ey, ry);
          maxX = Math.max(maxX, ex, rx);
          maxY = Math.max(maxY, ey, ry);
        }
        if (clip) {
          // The integer-aligned hard clip contains every path, even
          // artwork whose geometry crosses the tile. Restore retains
          // the preceding transform and its original bounds proof.
          painted = true;
          i = clip;
        } else {
          bounded = true;
          i += 29;
        }
      } else if (
        bounded &&
        matches(i, 10) &&
        i + 10 <= blit &&
        insideCell(v.getUint32(i + 5, true))
      ) {
        painted = true;
        i += 10;
      } else return patch;
    }
    if (i === blit && painted) {
      if (repaint) {
        // Include an antialiasing margin. Keep the copy small enough to
        // justify splitting at the boundaries of a wrapped texture.
        const x0 = Math.max(0, minX - 1),
          y0 = Math.max(0, minY - 1);
        const rw = Math.min(sw, maxX + 1) - x0,
          rh = Math.min(sh, maxY + 1) - y0;
        if (rw * rh < sw * sh * 0.6)
          patch.scroll = { x: 0, y: 0, repaint: true, edge: { x: x0, y: y0, w: rw, h: rh } };
      } else patch.scroll = { x: sx, y: sy, cw, ch, tx, ty, identity, edge: { x, y, w, h } };
    }
  }
  return patch;
}
