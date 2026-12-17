import { chromium } from 'playwright-core';
import { observeNativeUi } from './native-ui.mjs';

export const defaultBrowser =
  process.env.WORLD_BROWSER || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

export async function launchBrowser(
  executablePath = defaultBrowser,
  { allowedHosts = [], headless = true } = {},
) {
  const hosts = new Set(['localhost', '127.0.0.1', '::1', ...allowedHosts]);
  return chromium.launch({
    executablePath,
    headless,
    args: [
      '--no-proxy-server',
      '--host-resolver-rules=MAP * ~NOTFOUND, ' +
        [...hosts].map((host) => `EXCLUDE ${host}`).join(', '),
    ],
  });
}

// Observation only: every byte is copied before returning to the original bridge.
export function installObserver() {
  // These protocol probes inspect Module.HEAPU8 and hook the page's
  // WebSocket constructor. Use the current engine's in-page fallback.
  if (location.pathname === '/') history.replaceState({ worldPage: true }, '');
  const started = performance.now();
  const state = (window.__worldProbe = {
    events: [],
    labels: [],
    labelLastSeen: {},
    connections: 0,
    dropped: 0,
    canvasDraws: 0,
    canvasLastDraw: 0,
  });
  const record = (event) => {
    if (state.events.length === 20000) {
      state.dropped++;
      return;
    }
    state.events.push({
      sequence: state.events.length + 1,
      relativeMs: performance.now() - started,
      ...event,
    });
  };
  const copy = (data) => {
    if (typeof data === 'string') return { text: data, length: data.length };
    const bytes =
      data instanceof ArrayBuffer
        ? new Uint8Array(data)
        : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    const owned = bytes.slice();
    return {
      hex: Array.from(owned, (b) => b.toString(16).padStart(2, '0')).join(''),
      length: owned.length,
    };
  };
  const Original = window.WebSocket;
  window.WebSocket = class ObservedWebSocket extends Original {
    constructor(url, protocols) {
      super(url, protocols);
      const connection = ++state.connections;
      this.__worldConnection = connection;
      record({ event: 'socket-create', connection, url: String(url) });
      this.addEventListener('open', () => record({ event: 'socket-open', connection }));
      this.addEventListener('error', () => record({ event: 'socket-error', connection }));
      this.addEventListener('close', (e) =>
        record({ event: 'socket-close', connection, code: e.code, reason: e.reason }),
      );
      this.addEventListener('message', (e) =>
        record({ event: 'frame', connection, direction: 'server-to-client', ...copy(e.data) }),
      );
    }
    send(data) {
      record({
        event: 'frame',
        connection: this.__worldConnection,
        direction: 'client-to-server',
        ...copy(data),
      });
      return super.send(data);
    }
  };
  const labels = new Set();
  const originalText = CanvasRenderingContext2D.prototype.fillText;
  CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
    const value = String(text);
    if (!labels.has(value) && labels.size < 10000) {
      labels.add(value);
      state.labels.push(value);
    }
    if (labels.has(value)) state.labelLastSeen[value] = performance.now();
    return originalText.call(this, text, ...args);
  };
  const originalImage = CanvasRenderingContext2D.prototype.drawImage;
  CanvasRenderingContext2D.prototype.drawImage = function (...args) {
    if (this.canvas.id === 'canvas') {
      ++state.canvasDraws;
      state.canvasLastDraw = performance.now();
    }
    return originalImage.apply(this, args);
  };
  window.addEventListener('error', (e) => record({ event: 'error', message: e.message }));
  window.addEventListener('unhandledrejection', (e) =>
    record({ event: 'rejection', message: String(e.reason) }),
  );
}

export async function observedPage(browser, origin, { storageState } = {}) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    locale: 'en-US',
    serviceWorkers: 'block',
    storageState,
  });
  const external = [];
  const errors = [];
  const requests = [];
  await context.route('**/*', async (route) => {
    const url = route.request().url();
    requests.push({ url, method: route.request().method(), type: route.request().resourceType() });
    if (new URL(url).origin === new URL(origin).origin) await route.continue();
    else {
      external.push(url);
      await route.abort('blockedbyclient');
    }
  });
  await context.addInitScript(installObserver);
  const page = await context.newPage();
  await observeNativeUi(page);
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(origin, { waitUntil: 'load', timeout: 20000 });
  const deadline = Date.now() + 20000;
  while (
    !(await page.evaluate(() =>
      Boolean(
        window.Module?.calledRun &&
          window.Module?.HEAPU8 &&
          document.querySelector('#canvas')?.width > 0,
      ),
    ))
  ) {
    if (Date.now() >= deadline) throw new Error('Original runtime initialization timed out');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  await page.evaluate(() => document.fonts.ready);
  return { page, context, external, errors, requests };
}

export async function readRuntime(page) {
  return page.evaluate(() => ({
    calledRun: Module.calledRun,
    heapType: Module.HEAPU8.constructor.name,
    heapBytes: Module.HEAPU8.length,
    exports: Object.keys(Module.asm).sort(),
    canvas: { width: Module.canvas.width, height: Module.canvas.height },
    loading: getComputedStyle(document.querySelector('#loading')).display !== 'none',
    errorDialog: getComputedStyle(document.querySelector('#errorDialog')).display !== 'none',
    now: performance.now(),
    localPlayerId: localStorage.getItem('cp6_player_id'),
    observer: window.__worldProbe,
  }));
}
