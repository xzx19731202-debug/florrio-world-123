import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deriveDirectRenderer } from '../tools/client/direct-wasm.mjs';
import { runtimeLayout } from '../tools/client/runtime-layout.mjs';

// Test only. Borrow a void() export for f462 on a private copy. Run the
// actual constructors, locale data and sort, without starting the game.
function build(binary) {
  const bytes = Buffer.from(binary);
  const site = bytes.indexOf(Buffer.from([2, 82, 102, 0, 205, 54]));
  assert.equal(site, 11661);
  bytes.set([206, 3], site + 4);
  return new WebAssembly.Module(bytes);
}

function order(mod, locale) {
  let app;
  const api = runtimeLayout.exports;
  const view = () => new Uint8Array(app[api.memory].buffer);
  const imports = { a: {} };
  for (const { module, name } of WebAssembly.Module.imports(mod)) {
    assert.equal(module, 'a');
    imports.a[name] = () => assert.fail('Unexpected import ' + name);
  }
  const language = Buffer.from(locale + '\0');
  Object.assign(imports.a, {
    Ja(a, b) {
      const m = new DataView(view().buffer);
      m.setUint32(a, 0, true);
      m.setUint32(b, 0, true);
      return 0;
    },
    Ia() {
      return 0;
    },
    // Some locales emit a missing translation warning to fd_write.
    La(fd, vec, n, written) {
      const m = new DataView(view().buffer);
      let total = 0;
      for (let j = 0; j < n; j++) total += m.getUint32(vec + 8 * j + 4, true);
      m.setUint32(written, total, true);
      return 0;
    },
    Ka(dst, src, len) {
      view().copyWithin(dst, src, src + len);
    },
    a(id) {
      if (id === 4632952) {
        const ptr = app[api.allocate](language.length);
        view().set(language, ptr);
        return ptr;
      }
      if ([4632807, 4625006, 4633018, 4614215, 4633091].includes(id)) return 0;
      assert.fail('Unexpected startup callback ' + id);
    },
    c() {
      return 0;
    },
  });
  app = new WebAssembly.Instance(mod, imports).exports;
  app[api.constructors]();
  const read = () => view().slice(5721066, 5721184);
  app.Rf();
  const expected = read();
  assert.equal(new Set(expected).size, 118);
  assert.equal(view()[5721048], 0);
  for (let i = 0; i < 3; i++) {
    view()[5721048] = 1;
    app.Rf();
    assert.deepEqual(read(), expected);
  }
  return expected;
}

test('native petal ordering and repeated invalidation match the archived client in all languages', () => {
  const raw = readFileSync(new URL('../reference/52618cae/client.wasm', import.meta.url));
  const before = build(raw),
    after = build(deriveDirectRenderer(raw)),
    unique = new Set();
  for (const locale of ['en-US', 'zh-CN', 'zh-TW', 'ja-JP', 'pt-BR', 'vi-VN', 'ru-RU']) {
    const expected = order(before, locale);
    unique.add(expected.toString());
    assert.deepEqual(order(after, locale), expected, locale);
  }
  assert.equal(unique.size, 7);
});
