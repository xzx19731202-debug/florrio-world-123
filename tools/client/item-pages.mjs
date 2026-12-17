// A small native loot texture is normally allocated, painted once, then
// cropped repeatedly until its handle is deleted. Store such handles in
// pages instead. Unknown uses are converted back to an ordinary canvas.
export function createItemPages(document, sprites, direct = false) {
  const stats = sprites.stats;
  const small = { size: 32, limit: 16, free: [], pages: 0 };
  const medium = { size: 64, limit: 16, free: [], pages: 0 };
  let scratch;
  const pending = new Map();
  const decoder = new TextDecoder();
  const textScratch = {};
  let lastFont;
  function watch(source, item) {
    let list = pending.get(source);
    if (!list) pending.set(source, (list = new Set()));
    list.add(item);
  }
  function unwatch(source, item) {
    const list = pending.get(source);
    list.delete(item);
    if (!list.size) pending.delete(source);
  }
  // An item references two native images. If either image is about to
  // change, freeze the old result before its handle can be recycled.
  function invalidate(id) {
    const list = pending.get(id);
    if (list) for (const item of list) item.bake();
  }
  // All lengths include the opcode. Reject nested allocations, path handles,
  // unbalanced saves and anything that could change a different surface.
  const sizes = new Uint8Array(46);
  for (const op of [3, 4, 8, 14]) sizes[op] = 5;
  for (const op of [43, 44, 45]) sizes[op] = 6;
  sizes[6] = 29;
  sizes[21] = sizes[22] = 8;
  sizes[25] = sizes[33] = sizes[42] = 9;
  sizes[30] = 37;
  sizes[36] = 41;
  sizes[40] = sizes[41] = 14;
  function span(v, start, id, contexts) {
    lastFont = 0;
    let p = start + 67,
      depth = 0,
      images = 0,
      labels = 0;
    const end = Math.min(start + 1024, v.byteLength);
    do {
      if (p + 5 > end) return 0;
      const op = v.getUint8(p),
        size = sizes[op];
      if (!size || p + size > end) return 0;
      const target = v.getUint32(p + 1, true);
      if (target !== id && !(target === 4 && op === 42 && contexts[4])) return 0;
      if (target === 4) lastFont = v.getFloat32(p + 5, true);
      if (op === 3) depth++;
      else if (op === 4) depth--;
      else if (op === 36) {
        const source = v.getUint32(p + 5, true);
        if (
          !source ||
          source > 65535 ||
          source === id ||
          !contexts[source] ||
          contexts[source] instanceof Item ||
          p !== start + (images === 0 ? 180 : 250)
        )
          return 0;
        images++;
      }
      p += size;
      if (op === 40 || op === 41) {
        if (op === 40) labels++;
        while (p <= end && v.getUint8(p - 1)) p++;
        if (p > end) return 0;
      }
    } while (depth);
    return images === 2 && labels > 0 && labels <= 2 && v.getUint8(p - 10) === 14 ? p - start : 0;
  }
  function surface(size) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    // Direct sends page crops to GPU textures. Keep scratch and page on
    // the same path as that transfer, even for a three-pixel drop.
    return canvas.getContext('2d', { alpha: true, willReadFrequently: !direct });
  }
  function grow(pool) {
    if (pool.pages >= pool.limit) return false;
    const page = surface(256);
    if (!page) return false;
    pool.pages++;
    const cells = 256 / pool.size;
    const slots = [];
    for (let i = 0; i < cells * cells; i++) {
      const slot = {
        page,
        pool,
        left: (i % cells) * pool.size + 2,
        top: Math.floor(i / cells) * pool.size + 2,
        owner: null,
      };
      slots.push(slot);
      pool.free.push(slot);
    }
    page.canvas.addEventListener('contextlost', () => {
      for (const slot of slots) if (slot.owner) slot.owner.lost();
    });
    page.canvas.addEventListener('contextrestored', () => {
      for (const slot of slots) if (slot.owner) slot.owner.restored();
    });
    return true;
  }
  class Item {
    constructor(id, slot, width, height, contexts, onContext) {
      this.id = id;
      this.slot = slot;
      this.width = width;
      this.height = height;
      this.contexts = contexts;
      this.lost = () => onContext(id, false);
      this.restored = () => onContext(id, true);
      slot.owner = this;
    }
    blit(ctx, sx, sy, sw, sh, x, y, w, h) {
      this.bake();
      const { page, left, top } = this.slot;
      ctx.drawImage(page.canvas, left + sx, top + sy, sw, sh, x, y, w, h);
    }
    discard() {
      if (!this.commands) return;
      unwatch(this.bg, this);
      unwatch(this.icon, this);
      this.commands = null;
    }
    bake() {
      const commands = this.commands;
      if (!commands) return;
      const { id, contexts, slot, width, height } = this;
      const fontContext = contexts[4];
      this.discard();
      contexts[id] = scratch;
      contexts[4] = textScratch;
      try {
        this.play(0, commands.length, 0, 0, commands, (p, n) =>
          decoder.decode(commands.subarray(p, p + n)),
        );
      } finally {
        contexts[id] = this;
        contexts[4] = fontContext;
      }
      const { page, left, top } = slot;
      page.clearRect(left, top, slot.pool.size - 4, slot.pool.size - 4);
      page.canvas.hudVersion = (page.canvas.hudVersion || 0) + 1;
      page.drawImage(scratch.canvas, 0, 0, width, height, left, top, width, height);
      stats.baked++;
    }
    get canvas() {
      return this.materialize().canvas;
    }
    materialize() {
      const ctx = sprites.acquire(this.width, this.height, 3) ?? surface(this.width);
      if (ctx.canvas.height !== this.height) ctx.canvas.height = this.height;
      this.blit(ctx, 0, 0, this.width, this.height, 0, 0, this.width, this.height);
      ctx.direction = 'ltr';
      ctx.font = '700 10px Game, Microsoft YaHei, sans-serif';
      ctx.canvas.oncontextlost = this.lost;
      ctx.canvas.oncontextrestored = this.restored;
      this.release();
      this.contexts[this.id] = ctx;
      return ctx;
    }
    release() {
      if (this.commands) {
        stats.skippedItems++;
        this.discard();
      }
      this.slot.owner = null;
      this.slot.pool.free.push(this.slot);
      this.contexts[this.id] = null;
    }
  }
  function capture(v, start, contexts, play, onContext) {
    if (start + 291 > v.byteLength || v.getUint8(start + 13) !== 3) return 0;
    const id = v.getUint32(start + 1, true);
    const width = v.getUint32(start + 5, true),
      height = v.getUint32(start + 9, true);
    const minimum = direct ? 1 : 2;
    if (id <= 4 || id > 65535 || width < minimum || height < minimum || width > 60 || height > 60)
      return 0;
    const op = (p, code) =>
      v.getUint8(start + p) === code && v.getUint32(start + p + 1, true) === id;
    const f = (p) => v.getFloat32(start + p, true);
    if (
      !op(14, 2) ||
      v.getUint8(start + 19) !== 1 ||
      !op(20, 25) ||
      f(25) !== 1 ||
      !op(29, 33) ||
      f(34) !== 1 ||
      !op(38, 46) ||
      f(43) !== 10 ||
      !op(47, 42) ||
      f(52) !== 10 ||
      !op(56, 52) ||
      v.getUint8(start + 61) !== 1 ||
      !op(62, 17) ||
      !op(67, 3) ||
      !op(72, 25) ||
      !op(81, 14) ||
      !op(86, 6) ||
      !op(115, 30) ||
      !op(180, 36) ||
      f(205) !== -41 ||
      !op(221, 6) ||
      !op(250, 36) ||
      f(275) !== -30
    )
      return 0;
    const length = span(v, start, id, contexts);
    if (!length || v.getUint32(start + 185, true) === v.getUint32(start + 255, true)) return 0;
    if (!scratch) {
      scratch = surface(64);
      if (!scratch) return 0;
      sprites.small.add(scratch);
      scratch.direction = 'ltr';
      scratch.font = '700 10px Game, Microsoft YaHei, sans-serif';
    }
    const pool = width <= 28 && height <= 28 ? small : medium;
    const free = pool.free;
    if (scratch.isContextLost?.() || (!free.length && !grow(pool))) return 0;
    const slot = free[free.length - 1];
    if (slot.page.isContextLost?.()) return 0;
    // Wasm reuses the packet memory immediately. Copy a bounded recipe,
    // not the heap or the whole frame. Do not rasterize until first blit.
    const item = new Item(id, free.pop(), width, height, contexts, onContext);
    item.play = play;
    item.commands = new Uint8Array(v.buffer, v.byteOffset + start + 62, length - 62).slice();
    item.bg = v.getUint32(start + 185, true);
    item.icon = v.getUint32(start + 255, true);
    watch(item.bg, item);
    watch(item.icon, item);
    contexts[id] = item;
    if (lastFont)
      contexts[4].font =
        '700 ' + ((2048 * lastFont) | 0) / 2048 + 'px Game, Microsoft YaHei, sans-serif';
    stats.packed++;
    return length;
  }
  return { capture, Item, invalidate };
}
