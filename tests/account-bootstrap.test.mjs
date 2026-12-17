import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../web/bootstrap.js', import.meta.url), 'utf8');
const token = 'a1'.repeat(32);
function boot(
  url,
  {
    fetch = async () => ({ ok: true }),
    allowGuests = true,
    policy = async () => ({ ok: true, json: async () => ({ allowGuests }) }),
    storedToken = 'previous-account',
    blockedStorage = false,
    blockedRead = false,
  } = {},
) {
  const storage = new Map([['other-setting', 'preserved']]);
  if (storedToken !== null) storage.set('cp6_player_id', storedToken);
  const scripts = [];
  const events = [];
  const elements = new Map(
    ['loading', 'canvas', 'errorDialog'].map((id) => [id, { style: {}, textContent: '' }]),
  );
  const window = {
    location: {
      href: url,
      replace(value) {
        events.push('register');
        window.location.href = new URL(value, window.location.href).href;
      },
    },
    fetch: async (...args) => {
      if (args[0] === '/world/accounts/policy') {
        events.push('policy');
        return policy(...args);
      }
      events.push('verify');
      return fetch(...args);
    },
    localStorage: {
      setItem(key, value) {
        if (blockedStorage) throw new Error('Storage blocked');
        events.push('store');
        storage.set(key, value);
      },
      getItem(key) {
        if (blockedRead) throw new Error('Storage blocked');
        return storage.get(key);
      },
    },
    history: {
      replaceState(_state, _unused, value) {
        events.push('history');
        window.location.href = new URL(value, window.location.href).href;
      },
    },
    document: {
      getElementById: (id) => elements.get(id),
      createElement: () => ({}),
      body: {
        appendChild(script) {
          events.push('client');
          scripts.push({ ...script, tokenAtStartup: storage.get('cp6_player_id') });
        },
      },
    },
  };
  const done = vm.runInNewContext(source, { window, URL });
  return { done, window, scripts, storage, elements, events };
}

test('the root uses the game worker after verification regardless of old renderer options', async () => {
  for (const [query, supported, expected] of [
    ['', true, '/game-host.js'],
    ['', false, '/client.js'],
    ['renderer=direct&game=worker', true, '/game-host.js'],
    ['renderer=direct&game=page', true, '/game-host.js'],
    ['renderer=legacy&motion=0', true, '/game-host.js'],
    ['renderer=scene', true, '/game-host.js'],
    ['renderer=direct', false, '/client.js'],
  ]) {
    const runtime = boot('http://localhost:8490/?' + query + '&token=' + token);
    Object.assign(runtime.window, {
      Worker: class {},
      OffscreenCanvas: class {},
      MessageChannel: class {},
      HTMLCanvasElement: { prototype: { transferControlToOffscreen: supported } },
    });
    await runtime.done;
    assert.equal(runtime.scripts[0].src, expected);
    assert.equal(runtime.scripts[0].tokenAtStartup, token);
    assert.equal(
      runtime.window.location.href,
      'http://localhost:8490/' + (query ? '?' + query : ''),
    );
  }
});

test('an unsuccessful canvas transfer retries in the page without a legacy URL', async () => {
  const runtime = boot('http://localhost:8490/');
  Object.assign(runtime.window, {
    Worker: class {},
    MessageChannel: class {},
    OffscreenCanvas: class {},
    HTMLCanvasElement: { prototype: { transferControlToOffscreen() {} } },
  });
  runtime.window.history.state = { worldPage: true };
  await runtime.done;
  assert.equal(runtime.scripts[0].src, '/client.js');
  assert.equal(runtime.window.location.href, 'http://localhost:8490/');
  assert.ok(runtime.events.includes('history'));
});

test('a token link verifies and replaces an existing account before any client code starts', async () => {
  let release;
  let verifying;
  const started = new Promise((resolve) => (verifying = resolve));
  const calls = [];
  const runtime = boot(`http://localhost:8490/?other=1&token=${token}#settings`, {
    fetch: (...args) => {
      calls.push(args);
      verifying();
      return new Promise((resolve) => (release = resolve));
    },
  });
  assert.equal(runtime.storage.get('cp6_player_id'), 'previous-account');
  assert.equal(runtime.scripts.length, 0);
  await started;
  assert.equal(calls[0][0], '/world/accounts/verify');
  assert.deepEqual(JSON.parse(calls[0][1].body), { token });
  release({ ok: true });
  await runtime.done;
  assert.equal(runtime.scripts.length, 1);
  assert.equal(runtime.scripts[0].src, '/client.js');
  assert.equal(runtime.scripts[0].tokenAtStartup, token);
  assert.equal(runtime.storage.get('other-setting'), 'preserved');
  assert.equal(runtime.window.location.href, 'http://localhost:8490/?other=1#settings');
  assert.deepEqual(runtime.events, ['policy', 'verify', 'store', 'history', 'client']);
});

test('ordinary visits retain the existing account and startup path', async () => {
  const runtime = boot('http://localhost:8490/?other=1');
  await runtime.done;
  assert.equal(runtime.scripts[0].tokenAtStartup, 'previous-account');
  assert.deepEqual(runtime.events, ['policy', 'client']);
});

test('empty, malformed and ambiguous token links never start a different account', async () => {
  for (const query of ['', 'unknown', 'A'.repeat(64), `${token}&token=${token}`]) {
    const runtime = boot(`http://localhost:8490/?token=${query}`);
    await runtime.done;
    assert.equal(runtime.scripts.length, 0);
    assert.equal(runtime.storage.get('cp6_player_id'), 'previous-account');
    assert.equal(runtime.elements.get('errorDialog').style.display, 'block');
    assert.deepEqual(runtime.events, ['policy']);
  }
});

test('unknown tokens and backend failures stop before storage or client startup', async () => {
  for (const fetch of [
    async () => ({ ok: false, status: 401 }),
    async () => ({ ok: false, status: 503 }),
    async () => {
      throw new Error('Network unavailable');
    },
  ]) {
    const runtime = boot(`http://localhost:8490/?token=${token}`, { fetch });
    await runtime.done;
    assert.equal(runtime.scripts.length, 0);
    assert.equal(runtime.storage.get('cp6_player_id'), 'previous-account');
    assert.equal(runtime.elements.get('canvas').style.display, 'none');
    assert.equal(runtime.elements.get('errorDialog').style.display, 'block');
    assert.deepEqual(runtime.events, ['policy', 'verify']);
  }
});

test('blocked local storage prevents the original client from using the previous account', async () => {
  const runtime = boot(`http://localhost:8490/?token=${token}`, { blockedStorage: true });
  await runtime.done;
  assert.equal(runtime.scripts.length, 0);
  assert.equal(runtime.elements.get('errorDialog').style.display, 'block');
  assert.match(runtime.window.location.href, /token=/);
});

test('the policy must load before the original client starts', async () => {
  let release;
  const runtime = boot('http://localhost:8490/', {
    policy: () => new Promise((resolve) => (release = resolve)),
  });
  assert.deepEqual(runtime.events, ['policy']);
  assert.equal(runtime.scripts.length, 0);
  release({ ok: true, json: async () => ({ allowGuests: true }) });
  await runtime.done;
  assert.equal(runtime.scripts.length, 1);
});

test('disabled guests redirect missing or malformed local identities before loading client code', async () => {
  for (const storedToken of [null, '', 'unknown', 'A'.repeat(64)]) {
    const runtime = boot('http://localhost:8490/', { allowGuests: false, storedToken });
    await runtime.done;
    assert.equal(runtime.window.location.href, 'http://localhost:8490/register');
    assert.equal(runtime.scripts.length, 0);
    assert.deepEqual(runtime.events, ['policy', 'register']);
  }
  const blocked = boot('http://localhost:8490/', { allowGuests: false, blockedRead: true });
  await blocked.done;
  assert.deepEqual(blocked.events, ['policy', 'register']);
});

test('disabled guests verify stored identities and retain a valid account without rewriting it', async () => {
  const runtime = boot('http://localhost:8490/?other=1#settings', {
    allowGuests: false,
    storedToken: token,
    fetch: async (route, options) => {
      assert.equal(route, '/world/accounts/verify');
      assert.deepEqual(JSON.parse(options.body), { token });
      assert.equal(options.cache, 'no-store');
      return { ok: true };
    },
  });
  await runtime.done;
  assert.equal(runtime.scripts[0].tokenAtStartup, token);
  assert.equal(runtime.window.location.href, 'http://localhost:8490/?other=1#settings');
  assert.deepEqual(runtime.events, ['policy', 'verify', 'client']);
});

test('disabled guests accept a verified login link before starting the original client', async () => {
  const runtime = boot(`http://localhost:8490/?token=${token}`, { allowGuests: false });
  await runtime.done;
  assert.equal(runtime.scripts[0].tokenAtStartup, token);
  assert.equal(runtime.window.location.href, 'http://localhost:8490/');
  assert.deepEqual(runtime.events, ['policy', 'verify', 'store', 'history', 'client']);
});

test('disabled guests redirect unknown tokens without replacing a previous account', async () => {
  for (const query of ['', `?token=${'b'.repeat(64)}`]) {
    const runtime = boot('http://localhost:8490/' + query, {
      allowGuests: false,
      storedToken: token,
      fetch: async () => ({ ok: false, status: 401 }),
    });
    await runtime.done;
    assert.equal(runtime.window.location.href, 'http://localhost:8490/register');
    assert.equal(runtime.storage.get('cp6_player_id'), token);
    assert.equal(runtime.scripts.length, 0);
    assert.deepEqual(runtime.events, ['policy', 'verify', 'register']);
  }
});

test('disabled guests redirect malformed login links instead of falling back to a stored account', async () => {
  for (const query of ['', 'unknown', 'A'.repeat(64), `${token}&token=${token}`]) {
    const runtime = boot(`http://localhost:8490/?token=${query}`, {
      allowGuests: false,
      storedToken: token,
    });
    await runtime.done;
    assert.equal(runtime.window.location.href, 'http://localhost:8490/register');
    assert.equal(runtime.scripts.length, 0);
    assert.equal(runtime.storage.get('cp6_player_id'), token);
    assert.deepEqual(runtime.events, ['policy', 'register']);
  }
});

test('policy failures stop startup and allow retry without redirecting to registration', async () => {
  for (const policy of [
    async () => ({ ok: false, status: 503 }),
    async () => ({ ok: true, json: async () => ({ allowGuests: 'false' }) }),
    async () => ({ ok: true, json: async () => ({}) }),
    async () => {
      throw new Error('Network unavailable');
    },
  ]) {
    const runtime = boot('http://localhost:8490/', { policy });
    await runtime.done;
    assert.equal(runtime.scripts.length, 0);
    assert.equal(runtime.elements.get('errorDialog').style.display, 'block');
    assert.deepEqual(runtime.events, ['policy']);
  }
});

test('verification service failures never create a guest or redirect a valid-looking account', async () => {
  for (const fetch of [
    async () => ({ ok: false, status: 429 }),
    async () => ({ ok: false, status: 503 }),
    async () => {
      throw new Error('Network unavailable');
    },
  ]) {
    const runtime = boot('http://localhost:8490/', {
      allowGuests: false,
      storedToken: token,
      fetch,
    });
    await runtime.done;
    assert.equal(runtime.scripts.length, 0);
    assert.equal(runtime.window.location.href, 'http://localhost:8490/');
    assert.equal(runtime.elements.get('errorDialog').style.display, 'block');
    assert.deepEqual(runtime.events, ['policy', 'verify']);
  }
});
