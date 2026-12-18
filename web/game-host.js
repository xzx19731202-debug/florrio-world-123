// DOM endpoint of the desktop client. The page owns browser controls. The
// game thread owns the archived WASM, its socket and both native canvases.
(() => {
  'use strict';
  const canvas = Module.canvas;
  const overlay = document.createElement('canvas');
  overlay.id = 'canvasOverlay';
  canvas.after(overlay);
  const layer = document.createElement('canvas');
  layer.className = 'world-layer';
  layer.setAttribute('aria-hidden', 'true');
  layer.hidden = true;
  canvas.before(layer);
  let thread,
    graphics,
    failed = false;
  try {
    thread = new Worker('/game-thread.js' + location.search, { name: 'world-game' });
    const post = (message, transfers) => thread.postMessage(message, transfers);
    // Only workers created by a Window have an animation frame source.
    // Give the two workers a direct link so scene traffic never visits the DOM.
    graphics = new Worker('/direct-worker.js', { name: 'world-gpu' });
    const { port1, port2 } = new MessageChannel();
    graphics.postMessage({ link: port1 }, [port1]);
    thread.onerror = graphics.onerror = (e) => fail(e.message);
    const viewport = () => ({
      innerWidth,
      innerHeight,
      outerWidth,
      outerHeight,
      devicePixelRatio,
      screen: { width: screen.width, height: screen.height },
      hidden: document.hidden,
    });
    const storage = Object.fromEntries(
      Object.keys(localStorage)
        .filter((k) => /^(cp6|florrio)/.test(k))
        .map((k) => [k, localStorage.getItem(k)]),
    );
    const layers = [canvas, overlay, layer].map((c) => c.transferControlToOffscreen());
    const fields = [
      'key',
      'code',
      'charCode',
      'keyCode',
      'which',
      'location',
      'repeat',
      'shiftKey',
      'altKey',
      'ctrlKey',
      'metaKey',
      'isComposing',
      'button',
      'buttons',
      'clientX',
      'clientY',
      'pageX',
      'pageY',
      'screenX',
      'screenY',
      'movementX',
      'movementY',
      'deltaX',
      'deltaY',
      'deltaZ',
      'deltaMode',
      'wheelDeltaY',
      'detail',
      'timeStamp',
    ];
    const inputs = new Map();
    function sendInput(e) {
      const type = e.type;
      const input = e.target?.classList?.contains('textInput');
      const event = { type, target: input ? e.target.id : e.target === canvas ? 'canvas' : '' };
      for (const key of fields)
        if (typeof e[key] === 'number' || typeof e[key] === 'string' || typeof e[key] === 'boolean')
          event[key] = e[key];
      if (e.touches)
        for (const k of ['touches', 'targetTouches', 'changedTouches'])
          event[k] = Array.from(e[k], (p) => ({
            identifier: p.identifier,
            clientX: p.clientX,
            clientY: p.clientY,
            pageX: p.pageX,
            pageY: p.pageY,
            screenX: p.screenX,
            screenY: p.screenY,
          }));
      if (type === 'paste' && !input) event.paste = e.clipboardData.getData('text/plain');
      if (
        (!input &&
          (type === 'wheel' ||
            type.startsWith('touch') ||
            type === 'paste' ||
            (type === 'keydown' &&
              !e.ctrlKey &&
              !e.metaKey &&
              !['F5', 'F11', 'F12'].includes(e.key)))) ||
        type === 'dragstart'
      )
        e.preventDefault();
      post({ event });
    }
    for (const type of [
      'keydown',
      'keyup',
      'keypress',
      'mousedown',
      'mouseup',
      'mousemove',
      'mouseenter',
      'mouseleave',
      'click',
      'dblclick',
      'wheel',
      'touchstart',
      'touchmove',
      'touchend',
      'touchcancel',
      'paste',
      'copy',
      'cut',
      'dragstart',
      'focus',
      'blur',
      'resize',
    ])
      window.addEventListener(
        type,
        (e) => {
          if ((type === 'mouseenter' || type === 'mouseleave') && e.target !== canvas) return;
          if ((type === 'focus' || type === 'blur') && e.target !== window) return;
          if (type === 'resize') post({ viewport: viewport() });
          sendInput(e);
        },
        { capture: true, passive: false },
      );
    document.addEventListener('visibilitychange', () =>
      post({ viewport: viewport(), event: { type: 'visibilitychange' } }),
    );
    function addInput(id) {
      const node = document.createElement('input');
      node.className = 'textInput';
      node.style.position = 'fixed';
      node.id = id;
      const sync = () =>
        post({
          input: id,
          value: node.value,
          start: node.selectionStart,
          end: node.selectionEnd,
          dir: node.selectionDirection,
          focused: document.activeElement === node,
        });
      for (const type of ['input', 'select', 'selectionchange', 'focus', 'blur'])
        node.addEventListener(type, sync);
      inputs.set(id, node);
      document.getElementById('textInputContainer').appendChild(node);
    }
    async function decode({ image, src }) {
      try {
        const img = new Image();
        img.src = src;
        await img.decode();
        const bitmap = await createImageBitmap(img);
        post({ image, bitmap }, [bitmap]);
      } catch {
        post({ image });
      }
    }
    let polling = false;
    function checkPads() {
      const pads = Array.from(
        navigator.getGamepads(),
        (p) =>
          p && {
            id: p.id,
            index: p.index,
            mapping: p.mapping,
            connected: p.connected,
            timestamp: p.timestamp,
            axes: [...p.axes],
            buttons: p.buttons.map((b) => ({ pressed: b.pressed, value: b.value })),
          },
      );
      post({ pads });
      polling = pads.some(Boolean);
      if (polling) requestAnimationFrame(checkPads);
    }
    window.addEventListener('gamepadconnected', () => {
      if (!polling) checkPads();
    });
    window.__worldRender = { mode: 'direct', gameThread: true };
    thread.onmessage = ({ data: m }) => {
      if (m.graphicsError) {
        failed = true;
        thread.terminate();
        graphics.terminate();
        document.worldGraphicsError(m.graphicsError);
      } else if (m.ready) {
        Module.onRuntimeInitialized();
      } else if (m.error) fail(m.error);
      else if (m.image) decode(m);
      else if (m.stats) Object.assign(window.__worldRender, m.stats);
      else if (m.store) {
        if (m.value === null) localStorage.removeItem(m.store);
        else localStorage.setItem(m.store, m.value);
      } else if (m.create) addInput(m.create);
      else if (m.remove) {
        inputs.get(m.remove)?.remove();
        inputs.delete(m.remove);
      } else if (m.node) {
        const node = m.node === 'surface' ? layer : document.getElementById(m.node);
        if (!node) return;
        if (m.style) Object.assign(node.style, m.style);
        if (m.state) {
          if (m.state.maxLength === null) node.removeAttribute('maxlength');
          else Object.assign(node, m.state);
        }
        if (m.dataset) Object.assign(node.dataset, m.dataset);
        if (m.focus === true) node.focus();
        else if (m.focus === false) node.blur();
      } else if (m.title) document.title = m.title;
      else if (m.clipboard) navigator.clipboard?.writeText(m.clipboard).catch(() => {});
      else if (m.reload) location.reload();
    };
    try {
      if (navigator.getGamepads?.().some(Boolean) && !polling) checkPads();
    } catch {
      /* Gamepad access can be disabled by the embedding page. */
    }
    post(
      {
        init: true,
        link: port2,
        classes: Array.from(document.querySelectorAll('[class]'), (n) => n.className),
        browser: {
          plugins: Array.from(navigator.plugins, (p) => ({ name: p.name })),
          mimeTypes: Array.from(navigator.mimeTypes, (m) => ({ type: m.type })),
          vendor: navigator.vendor,
        },
        layers,
        viewport: viewport(),
        storage,
        href: location.href,
        versionHash,
      },
      [...layers, port2],
    );
  } catch (error) {
    fail(error);
  }
  function fail(error) {
    if (failed) return;
    failed = true;
    console.warn('Game thread unavailable', error);
    thread?.terminate();
    graphics?.terminate();
    history.replaceState({ worldPage: true }, '');
    location.reload();
  }
})();
