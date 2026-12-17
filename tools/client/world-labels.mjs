// Build 52618cae calls these two formatters through the exported table
// for each native world label (f1554 -> f5381 / f5384). Both take a u16
// localization key and do nothing when the destination string already
// contains the formatted bytes. Avoid the formatting, never the drawing.
export function createWorldLabels(runtime, stats, enabled) {
  stats.labelHits = stats.labelFormats = 0;
  stats.labelCache = false;
  let epoch = 0,
    active = false;
  // One entry per hash bucket, tagged by the full key and frame. These
  // buffers never reference the native heap or survive a language change
  // as valid entries. Long strings go through the original callback.
  function memoize(original, pointer, offset) {
    const epochs = new Uint32Array(1024),
      keys = new Uint16Array(1024),
      lengths = new Uint8Array(1024),
      text = new Uint8Array(1024 * 48);
    return (owner, input) => {
      if (!active) return original(owner, input);
      const u32 = runtime.HEAPU32,
        u8 = runtime.HEAPU8;
      const key = runtime.HEAPU16[input >>> 1],
        slot = Math.imul(key, 0x9e3779b1) >>> 22;
      const dest = u32[(u32[owner >>> 2] + pointer) >>> 2] + offset;
      const base = slot * 48;
      if (epochs[slot] === epoch && keys[slot] === key) {
        const tag = u8[dest + 11];
        const n = tag < 128 ? tag : u32[(dest + 4) >>> 2];
        if (n === lengths[slot]) {
          const p = tag < 128 ? dest : u32[dest >>> 2];
          let j = 0;
          while (j < n && u8[p + j] === text[base + j]) j++;
          if (j === n) {
            stats.labelHits++;
            return;
          }
        }
      }
      stats.labelFormats++;
      original(owner, input);
      // The formatter can allocate. Reacquire views, including libc++'s
      // long-string pointer, only after the native operation has finished.
      const bytes = runtime.HEAPU8,
        words = runtime.HEAPU32,
        tag = bytes[dest + 11];
      const n = tag < 128 ? tag : words[(dest + 4) >>> 2];
      const p = tag < 128 ? dest : words[dest >>> 2];
      if (!(n > 0 && n <= 48 && p + n <= bytes.length)) {
        epochs[slot] = 0;
        return;
      }
      for (let i = 0; i < n; i++) text[base + i] = bytes[p + i];
      epochs[slot] = epoch;
      keys[slot] = key;
      lengths[slot] = n;
    };
  }

  function install(table) {
    if (!enabled || stats.labelCache || !table || table.length <= 2647) return;
    const words = runtime.HEAPU32;
    if (words[4428420 >>> 2] !== 2644 || words[4428432 >>> 2] !== 2647) return;
    const name = table.get(2644),
      rarity = table.get(2647);
    if (typeof name !== 'function' || typeof rarity !== 'function') return;
    try {
      // A funcref table requires typed functions. This tiny adapter has
      // no executable body and no memory. It only re-exports its import:
      // (module (import "a" "b" (func (param i32 i32))) (export "call" (func 0)))
      const signature = new WebAssembly.Module(
        new Uint8Array([
          0, 97, 115, 109, 1, 0, 0, 0, 1, 6, 1, 96, 2, 127, 127, 0, 2, 7, 1, 1, 97, 1, 98, 0, 0, 7,
          8, 1, 4, 99, 97, 108, 108, 0, 0,
        ]),
      );
      const typed = (b) => new WebAssembly.Instance(signature, { a: { b } }).exports.call;
      const first = typed(memoize(name, 4, 48)),
        second = typed(memoize(rarity, 8, 144));
      table.set(2644, first);
      try {
        table.set(2647, second);
      } catch {
        table.set(2644, name);
        return;
      }
      stats.labelCache = true;
    } catch {
      // Keep the original table if typed adapters are unavailable.
    }
  }
  return {
    install,
    begin() {
      epoch++;
      active = true;
    },
    end() {
      active = false;
    },
  };
}
