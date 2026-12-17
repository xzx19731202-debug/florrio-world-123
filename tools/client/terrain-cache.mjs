// The native renderer already keeps a scrolling terrain surface. Cache
// repeated vector cells only when the client fills a newly exposed strip.
// Never retain the viewport, fog layer, camera coordinates or entity pixels.
export function createTerrainCache(document, stats, color, insideCell) {
  const cells = new Map();
  const paths = new Set();
  let terrain = 0,
    remaining = 0;
  stats.tileBatched = 0;
  stats.mapReuse = stats.mapUpdate = stats.tileHits = stats.tileBuilds = 0;
  function begin(bytes, a, b, late = false) {
    terrain = 0;
    if (b < 56 || bytes[a] !== 17 || bytes[a + 5] !== 3 || bytes[a + 10] !== 3) return;
    const v = new DataView(bytes.buffer, bytes.byteOffset + a, b);
    if (v.getUint32(1, true) || v.getUint32(6, true) || v.getUint32(11, true)) return;
    if (bytes[a + 15] === 21 && b >= 63 && bytes[a + 23] === 6 && bytes[a + 52] === 10) {
      terrain = v.getUint32(16, true);
      if (terrain) {
        remaining = 2;
        stats.mapUpdate++;
      }
      return;
    }
    if (bytes[a + 15] === 36 && !v.getUint32(16, true)) {
      stats.mapReuse++;
      return;
    }
    // A copy-mode scroll starts with the terrain context. Ignore UI
    // buffers and retain the native scroll itself, including its clip.
    const resizing =
      bytes[a + 15] === 7 &&
      b >= 75 &&
      bytes[a + 28] === 2 &&
      v.getUint32(29, true) === v.getUint32(16, true) &&
      bytes[a + 34] === 25;
    if (!resizing && (bytes[a + 15] !== 50 || bytes[a + 20] !== 7)) return;
    terrain = v.getUint32(16, true);
    if (!terrain) return;
    remaining = resizing ? 12 : late ? (insideCell ? 2 : 0) : 6;
    stats.mapUpdate++;
  }
  function invalidate(id) {
    if (!paths.has(id)) return;
    cells.clear();
    paths.clear();
  }
  function draw(v, p, ctx, id, ma) {
    if (
      !terrain ||
      id !== terrain ||
      p + 47 > v.byteLength ||
      v.getUint32(p + 9, true) !== id ||
      ctx.globalAlpha !== 1 ||
      ctx.globalCompositeOperation !== 'source-over'
    )
      return 0;
    const a = v.getFloat32(p + 13, true),
      b = v.getFloat32(p + 17, true),
      c = v.getFloat32(p + 21, true),
      d = v.getFloat32(p + 25, true),
      x = v.getFloat32(p + 29, true),
      y = v.getFloat32(p + 33, true);
    const scale = Math.abs(a || b),
      size = 256 * scale;
    if (
      !(
        Number.isInteger(size) &&
        size >= 8 &&
        size <= 256 &&
        Number.isInteger(x) &&
        Number.isInteger(y)
      ) ||
      !(
        (a === 0 && d === 0 && Math.abs(c) === scale) ||
        (b === 0 && c === 0 && Math.abs(d) === scale)
      )
    )
      return 0;
    // Each layer is a fill color and a persistent Path2D. The first
    // color precedes setTransform. Never consume an alpha or clip change.
    let end = p + 37,
      count = 0;
    while (
      end + 10 <= v.byteLength &&
      count < 32 &&
      v.getUint8(end) === 10 &&
      v.getUint32(end + 1, true) === id
    ) {
      const path = v.getUint32(end + 5, true);
      // Handle numbers vary across map loads. Verify that the entire
      // vector fits the cell before cropping it to a shared bitmap.
      if (!ma[path] || (insideCell ? !insideCell(path) : path < 77 || path > 170)) return 0;
      ++count;
      end += 10;
      if (
        end + 18 > v.byteLength ||
        v.getUint8(end) !== 21 ||
        v.getUint32(end + 1, true) !== id ||
        v.getUint8(end + 8) !== 10 ||
        v.getUint32(end + 9, true) !== id
      )
        break;
      end += 8;
    }
    if (count >= 32 || (count < 4 && !(insideCell && size <= 64 && count === 1))) return 0;
    const key = (v.getUint32(p + 42, true) * 32 + count) * 512 + size;
    let cell = cells.get(key);
    if (cell) {
      if (cell.length !== end - p || cell.first !== v.getUint32(p + 5, true)) cell = null;
      else {
        // Both scroll surfaces can use the same brush. Target ids and
        // opcodes have already been checked, compare the remaining data.
        for (let i = 37; i < end - p; i += 18)
          if (
            cell.ref.getUint32(i + 5, true) !== v.getUint32(p + i + 5, true) ||
            cell.ref.getUint8(i + 9) !== v.getUint8(p + i + 9) ||
            (i > 37 && cell.ref.getUint32(i - 3, true) !== v.getUint32(p + i - 3, true))
          ) {
            cell = null;
            break;
          }
      }
    }
    if (!cell) {
      if (!remaining) return 0;
      remaining--;
      const canvas = document.createElement('canvas');
      const copies =
        insideCell && size <= 64 && a === scale && d === scale && !b && !c
          ? Math.min(32, Math.floor(512 / size))
          : 1;
      canvas.width = copies * size;
      canvas.height = size;
      const brush = canvas.getContext('2d');
      if (!brush) return 0;
      brush.setTransform(scale, 0, 0, scale, 0, 0);
      let lastColor;
      for (let i = p + 37; i < end; i += 18) {
        const at = i === p + 37 ? p + 5 : i - 3;
        const path = v.getUint32(i + 5, true);
        paths.add(path);
        brush.fillStyle = lastColor = color(v.getUint8(at), v.getUint8(at + 1), v.getUint8(at + 2));
        brush.fill(ma[path], v.getUint8(i + 9) & 1 ? 'nonzero' : 'evenodd');
      }
      if (copies > 1) {
        brush.setTransform(1, 0, 0, 1, 0, 0);
        for (let i = 1; i < copies; i *= 2) {
          const w = Math.min(copies - i, i) * size;
          brush.drawImage(canvas, 0, 0, w, size, i * size, 0, w, size);
        }
      }
      cell = {
        canvas,
        copies,
        lastColor,
        length: end - p,
        first: v.getUint32(p + 5, true),
        ref: new DataView(v.buffer.slice(v.byteOffset + p, v.byteOffset + end)),
      };
      if (cells.size >= 64) cells.delete(cells.keys().next().value);
      cells.set(key, cell);
      canvas.oncontextlost = () => {
        if (cells.get(key) === cell) cells.delete(key);
      };
      stats.tileBuilds++;
    } else stats.tileHits++;
    let run = 1;
    const span = end - p;
    // The native map encoder emits horizontal stretches of identical
    // cells. Compare every paint and matrix byte except the X translation.
    // A different transform or fill ends the run without consuming it.
    if (cell.copies > 1 && a === scale && d === scale && !b && !c) {
      outer: while (run < cell.copies && end + span <= v.byteLength) {
        if (v.getFloat32(end + 29, true) !== x + run * size) break;
        for (let j = 0; j < 28; j += 4)
          if (v.getUint32(p + j, true) !== v.getUint32(end + j, true)) break outer;
        if (v.getUint8(p + 28) !== v.getUint8(end + 28)) break;
        for (let j = 33; j + 4 <= span; j += 4)
          if (v.getUint32(p + j, true) !== v.getUint32(end + j, true)) break outer;
        if (v.getUint32(p + span - 4, true) !== v.getUint32(end + span - 4, true)) break;
        end += span;
        run++;
      }
    }
    ctx.setTransform(a, b, c, d, x, y);
    if (cell.copies === 1) ctx.drawImage(cell.canvas, 0, 0, 256, 256);
    else ctx.drawImage(cell.canvas, 0, 0, size * run, size, 0, 0, 256 * run, 256);
    if (run > 1) {
      stats.tileHits += run - 1;
      stats.tileBatched += run - 1;
      ctx.setTransform(a, b, c, d, x + size * (run - 1), y);
    }
    ctx.fillStyle = cell.lastColor;
    return end - p;
  }
  return { begin, draw, invalidate };
}
