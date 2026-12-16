// The native renderer already keeps a scrolling terrain surface. Cache
// repeated vector cells only when the client fills a newly exposed strip.
// Never retain the viewport, fog layer, camera coordinates or entity pixels.
export function createTerrainCache(document, stats, color) {
  const cells = new Map();
  const paths = new Set();
  let terrain = 0,
    remaining = 0;
  stats.mapReuse = stats.mapUpdate = stats.tileHits = stats.tileBuilds = 0;
  function begin(bytes, a, b, late = false) {
    terrain = 0;
    if (b < 56 || bytes[a] !== 17 || bytes[a + 5] !== 3 || bytes[a + 10] !== 3) return;
    const v = new DataView(bytes.buffer, bytes.byteOffset + a, b);
    if (v.getUint32(1, true) || v.getUint32(6, true) || v.getUint32(11, true)) return;
    if (bytes[a + 15] === 36 && !v.getUint32(16, true)) {
      stats.mapReuse++;
      return;
    }
    // A copy-mode scroll starts with the terrain context. Ignore UI
    // buffers and retain the native scroll itself, including its clip.
    if (bytes[a + 15] !== 50 || bytes[a + 20] !== 7) return;
    terrain = v.getUint32(16, true);
    if (!terrain) return;
    remaining = late ? 0 : 6;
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
      p + 101 > v.byteLength ||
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
        size >= 32 &&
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
      // The terrain paths in this snapshot use 256-unit cell coordinates.
      if (path < 77 || path > 170 || !ma[path]) return 0;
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
    if (count < 4 || count >= 32) return 0;
    const key = (v.getUint32(p + 42, true) << 9) + size;
    let cell = cells.get(key);
    if (cell) {
      if (cell.length !== end - p || cell.first !== v.getUint32(p + 5, true)) cell = null;
      else
        for (let i = 37; i < end - p; i++)
          if (cell.bytes[i] !== v.getUint8(p + i)) {
            cell = null;
            break;
          }
    }
    if (!cell) {
      if (!remaining) return 0;
      remaining--;
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = size;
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
      cell = {
        canvas,
        lastColor,
        length: end - p,
        first: v.getUint32(p + 5, true),
        bytes: new Uint8Array(v.buffer, v.byteOffset + p, end - p).slice(),
      };
      if (cells.size >= 64) cells.delete(cells.keys().next().value);
      cells.set(key, cell);
      canvas.oncontextlost = () => {
        if (cells.get(key) === cell) cells.delete(key);
      };
      stats.tileBuilds++;
    } else stats.tileHits++;
    ctx.setTransform(a, b, c, d, x, y);
    ctx.drawImage(cell.canvas, 0, 0, 256, 256);
    ctx.fillStyle = cell.lastColor;
    return end - p;
  }
  return { begin, draw, invalidate };
}
