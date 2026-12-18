// The same native runtime uses the page's transferred canvas and a second
// worker for presentation. No simulated clock or synthetic input loop.
(() => {
  'use strict';
  const send = (m) => postMessage(m);
  const nodes = new Map(),
    images = new Map();
  let next = 0,
    win,
    doc,
    canvas,
    updatingInput = false;
  function mirror(obj, prop, deliver) {
    let value = obj[prop];
    Object.defineProperty(obj, prop, {
      configurable: true,
      get() {
        return value;
      },
      set(v) {
        if (v !== value) {
          value = v;
          if (!updatingInput) deliver(v);
        }
      },
    });
  }
  function watch(node, id, attrs, styles) {
    for (const key of attrs)
      mirror(node, key, (value) => send({ node: id, state: { [key]: value } }));
    for (const key of styles)
      mirror(node.style, key, (value) => send({ node: id, style: { [key]: value } }));
    mirror(node.dataset, 'fakeLandscape', (value) =>
      send({ node: id, dataset: { fakeLandscape: value } }),
    );
  }
  function decorate(node, id) {
    node.id = id;
    node.ownerDocument = doc;
    node.style = {};
    node.dataset = {};
    node.setAttribute = (k, v) => {
      if (k === 'id') node.id = v;
    };
    node.getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      width: innerWidth,
      height: innerHeight,
    });
    if (id) nodes.set(id, node);
    return node;
  }
  function input() {
    const id = 'game-input-' + ++next;
    const el = decorate(new EventTarget(), id);
    el.className = 'textInput';
    el.focus = () => {
      send({ node: id, focus: true });
    };
    el.blur = () => {
      send({ node: id, focus: false });
    };
    send({ create: id });
    watch(
      el,
      id,
      ['value', 'disabled', 'maxLength', 'selectionStart', 'selectionEnd', 'selectionDirection'],
      [
        'left',
        'top',
        'width',
        'height',
        'fontSize',
        'color',
        'paddingLeft',
        'paddingRight',
        'textAlign',
      ],
    );
    return el;
  }
  let pads = [];
  function viewport(m) {
    const { hidden, ...size } = m;
    Object.assign(self, size);
    Object.assign(win, size);
    doc.hidden = hidden;
    doc.visibilityState = hidden ? 'hidden' : 'visible';
    for (const n of [doc.body, doc.documentElement, canvas]) {
      n.clientWidth = innerWidth;
      n.clientHeight = innerHeight;
    }
  }
  function route(e) {
    const target = nodes.get(e.target) || canvas;
    const clipboardData = {
      getData: () => e.paste || '',
      setData: (mime, value) => send({ clipboard: value }),
    };
    for (const current of [win, doc, target]) {
      const evt = new Event(e.type, { cancelable: true });
      Object.defineProperty(evt, 'target', { value: target });
      for (const [k, v] of Object.entries(e))
        if (!['target', 'type', 'timeStamp'].includes(k)) evt[k] = v;
      evt.clipboardData = clipboardData;
      current.dispatchEvent(evt);
    }
  }
  function storageProxy(data) {
    const dataStore = Object.assign(Object.create(null), data);
    const set = (k, v) => {
      dataStore[k] = String(v);
      send({ store: k, value: String(v) });
      return true;
    };
    const del = (k) => {
      delete dataStore[k];
      send({ store: k, value: null });
      return true;
    };
    return new Proxy(dataStore, {
      get: (t, k) =>
        k === 'setItem'
          ? set
          : k === 'removeItem'
            ? del
            : k === 'getItem'
              ? (k) => t[k] ?? null
              : t[k],
      set: (t, k, v) => set(k, v),
      deleteProperty: (t, k) => del(k),
    });
  }
  // The archived startup code expects synchronous canvas.toDataURL().
  // OffscreenCanvas only exposes asynchronous blob encoding. Use stored
  // DEFLATE blocks for the small RGBA startup image, never during rendering.
  function encodePng() {
    const { width: w, height: h } = this;
    if (!w || !h) return 'data:,';
    const pixels = this.getContext('2d').getImageData(0, 0, w, h).data;
    const raw = new Uint8Array((4 * w + 1) * h);
    for (let i = 0; i < h; i++)
      raw.set(pixels.subarray(4 * w * i, 4 * w * (i + 1)), (4 * w + 1) * i + 1);
    const bytes = new Uint8Array(raw.length + Math.ceil(raw.length / 65535) * 5 + 63);
    const view = new DataView(bytes.buffer);
    bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
    let p = 8;
    function start(name, len) {
      view.setUint32(p, len);
      p += 4;
      const base = p;
      for (const ch of name) bytes[p++] = ch.charCodeAt(0);
      return base;
    }
    function finish(base) {
      let crc = -1;
      for (let i = base; i < p; i++) {
        crc ^= bytes[i];
        for (let b = 0; b < 8; b++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
      }
      view.setUint32(p, ~crc);
      p += 4;
    }
    let a = start('IHDR', 13);
    view.setUint32(p, w);
    view.setUint32(p + 4, h);
    bytes[p + 8] = 8;
    bytes[p + 9] = 6;
    p += 13;
    finish(a);
    a = start('IDAT', bytes.length - p - 24);
    bytes[p++] = 120;
    bytes[p++] = 1;
    for (let i = 0; i < raw.length; i += 65535) {
      const n = Math.min(65535, raw.length - i);
      bytes[p++] = +(i + n === raw.length);
      view.setUint16(p, n, true);
      view.setUint16(p + 2, ~n, true);
      p += 4;
      bytes.set(raw.subarray(i, i + n), p);
      p += n;
    }
    let u = 1,
      v = 0;
    for (const x of raw) {
      u = (u + x) % 65521;
      v = (v + u) % 65521;
    }
    view.setUint32(p, (v << 16) | u);
    p += 4;
    finish(a);
    finish(start('IEND', 0));
    let binary = '';
    for (let i = 0; i < bytes.length; i += 8192)
      binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return 'data:image/png;base64,' + btoa(binary);
  }
  // A first rotated translucent blit can synchronously build a GPU
  // pipeline during zoom. Exercise the same operation once while loading.
  // Neither scratch surface is attached to the game or sent for display.
  function prepareImageBlend() {
    try {
      const src = new OffscreenCanvas(128, 128);
      const dst = new OffscreenCanvas(128, 128);
      const brush = src.getContext('2d');
      const ctx = dst.getContext('2d');
      if (!brush || !ctx) return;
      brush.fillStyle = 'rgba(66,66,66,0.5)';
      brush.fillRect(0, 0, 128, 128);
      ctx.globalAlpha = 0.5;
      ctx.setTransform(0.5, 0.25, -0.25, 0.5, 42.75, 16);
      ctx.drawImage(src, 0, 0);
      dst.transferToImageBitmap().close();
    } catch {
      // Optional. A lost scratch context must not prevent startup.
    }
  }
  async function start(m) {
    OffscreenCanvas.prototype.toDataURL = encodePng;
    const [hud, overlay, world] = m.layers;
    win = self.window = new EventTarget();
    win.CanvasRenderingContext2D = OffscreenCanvasRenderingContext2D;
    doc = self.document = new EventTarget();
    Object.assign(win, {
      document: doc,
      navigator,
      URL,
      Intl,
      TextMetrics: self.TextMetrics,
      location: new URL(m.href),
      cp6: {},
      versionHash: m.versionHash,
      baseHref: '/',
      scrollX: 0,
      scrollY: 0,
      localStorage: storageProxy(m.storage),
    });
    win.location.reload = () => send({ reload: true });
    win.top = win.parent = win;
    Object.assign(navigator, m.browser);
    navigator.getGamepads = () => pads;
    self.cp6 = win.cp6;
    self.localStorage = win.localStorage;
    self.versionHash = m.versionHash;
    self.baseHref = '/';
    doc.referrer = '';
    doc.fonts = self.fonts;
    doc.worldGraphicsError = (reason) => send({ graphicsError: reason });
    doc.currentScript = { src: new URL('/client.js', m.href).href };
    doc.getElementById = (id) => nodes.get(id) || null;
    doc.getElementsByClassName = (key) =>
      [...nodes.values(), ...m.classes.map((className) => ({ className }))].filter((n) =>
        n.className?.split(/\s+/).includes(key),
      );
    doc.querySelector = (s) => nodes.get(s.replace(/^#/, '')) || null;
    // Only this private socket consumer owns the received ArrayBuffer.
    // The native queue holds a WASM copy. Drop large backing stores now
    // instead of carrying many seconds of packet data until a major GC.
    if (typeof ArrayBuffer.prototype.transfer === 'function') {
      doc.releaseSocketInput = (buffer) => {
        if (buffer.byteLength >= 4096) buffer.transfer(0);
      };
    }
    doc.createTileCanvas = () => new OffscreenCanvas(1, 1);
    doc.createElement = (tag) =>
      tag === 'canvas'
        ? decorate(new OffscreenCanvas(300, 150), '')
        : tag === 'input'
          ? input()
          : decorate(new EventTarget(), '');
    doc.body = decorate(new EventTarget(), 'body');
    doc.documentElement = decorate(new EventTarget(), 'root');
    doc.body.insertBefore = () => {};
    mirror(doc, 'title', (title) => send({ title }));
    for (const id of [
      'textInputContainer',
      'loading',
      'unsupported',
      'errorDialog',
      'local-network-status',
      'xsolla-container',
      'xsolla-container2',
    ]) {
      const n = decorate(new EventTarget(), id);
      n.appendChild = () => {};
      n.removeChild = (el) => {
        nodes.delete(el.id);
        send({ remove: el.id });
      };
      watch(n, id, ['hidden', 'textContent'], ['display']);
    }
    canvas = decorate(hud, 'canvas');
    canvas.parentNode = doc.body;
    watch(canvas, 'canvas', [], ['cursor', 'display']);
    decorate(overlay, 'canvasOverlay');
    let count = 0;
    canvas.before = (layer) => {
      if (++count === 2) {
        layer.id = 'surface';
        layer.gameLink = m.link;
        layer.transferControlToOffscreen = () => world;
        watch(layer, 'surface', ['hidden'], []);
        layer.cloneNode = () => doc.createElement('canvas');
        layer.replaceWith = () => send({ error: 'Presentation context lost' });
      }
    };
    viewport(m.viewport);
    self.Image = class extends OffscreenCanvas {
      constructor() {
        super(1, 1);
      }
      set src(src) {
        this.url = src;
        const id = ++next;
        images.set(id, this);
        send({ image: id, src });
      }
      get src() {
        return this.url;
      }
    };
    const font = new FontFace('Game', "url('/Ubuntu-B.ttf')", { weight: '700' });
    fonts.add(font);
    const loading = font.load();
    prepareImageBlend();
    await loading;
    doc.gameFont = font;
    self.Module = win.Module = {
      canvas,
      locateFile: (name) => '/' + name,
      onRuntimeInitialized: () => send({ ready: true }),
      onAbort: (err) => send({ error: String(err || 'runtime stopped') }),
    };
    importScripts('/local.js', '/client.js');
    setInterval(() => {
      const stats = {};
      for (const [k, v] of Object.entries(win.__worldRender || {}))
        if (typeof v === 'number' || typeof v === 'string') stats[k] = v;
      send({ stats });
    }, 500);
  }
  self.onmessage = ({ data: m }) => {
    if (m.init) {
      start(m).catch((e) => send({ error: String(e.stack || e) }));
      return;
    }
    if (m.pads) pads = m.pads;
    if (m.viewport) viewport(m.viewport);
    if (m.event) route(m.event);
    if (m.image) {
      const target = images.get(m.image);
      images.delete(m.image);
      if (!m.bitmap || !target) {
        m.bitmap?.close();
        target?.onerror?.();
        return;
      }
      target.hudVersion = (target.hudVersion || 0) + 1;
      target.width = m.bitmap.width;
      target.height = m.bitmap.height;
      target.getContext('2d').drawImage(m.bitmap, 0, 0);
      m.bitmap.close();
      target.complete = true;
      target.onload?.();
    }
    if (m.input) {
      const node = nodes.get(m.input);
      if (!node) return;
      updatingInput = true;
      try {
        node.value = m.value;
        node.selectionStart = m.start;
        node.selectionEnd = m.end;
        node.selectionDirection = m.dir;
      } finally {
        updatingInput = false;
      }
      if (m.focused && doc.activeElement !== node) {
        doc.activeElement = node;
        node.onfocus?.();
      } else if (!m.focused && doc.activeElement === node) doc.activeElement = null;
    }
  };
})();
