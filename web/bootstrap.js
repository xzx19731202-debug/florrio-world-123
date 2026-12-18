// The original runtime may read cp6_player_id as soon as its script executes.
(() => {
  'use strict';
  async function start() {
    const policyResponse = await window.fetch('/world/accounts/policy', {
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
    if (!policyResponse.ok) {
      throw new Error('Account policy unavailable. Please reload to retry.');
    }
    const policy = await policyResponse.json();
    if (typeof policy.allowGuests !== 'boolean') {
      throw new Error('Account policy unavailable. Please reload to retry.');
    }
    // A failed transfer leaves the canvas unusable. Consume the retry
    // marker once so a later normal reload can try the game worker again.
    const retryOnPage = window.history.state?.worldPage === true;
    if (retryOnPage) window.history.replaceState(null, '', window.location.href);
    const url = new URL(window.location.href);
    const linked = url.searchParams.has('token');
    let token;
    let valid;
    if (linked) {
      const tokens = url.searchParams.getAll('token');
      token = tokens[0];
      valid = tokens.length === 1 && /^[0-9a-f]{64}$/.test(token);
    } else if (!policy.allowGuests) {
      try {
        token = window.localStorage.getItem('cp6_player_id');
      } catch {}
      valid = typeof token === 'string' && /^[0-9a-f]{64}$/.test(token);
    }
    if (linked || !policy.allowGuests) {
      if (!valid) {
        if (!policy.allowGuests) {
          window.location.replace('/register');
          return;
        }
        throw new Error('Invalid account token.');
      }
      const response = await window.fetch('/world/accounts/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
        cache: 'no-store',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
      });
      if (!response.ok) {
        if (response.status === 401 && !policy.allowGuests) {
          window.location.replace('/register');
          return;
        }
        throw new Error(
          response.status === 401
            ? 'Account token not found. Get your login link from /register.'
            : 'Account verification unavailable. Please reload to retry.',
        );
      }
      if (linked) {
        try {
          window.localStorage.setItem('cp6_player_id', token);
          if (window.localStorage.getItem('cp6_player_id') !== token) {
            throw new Error('Storage write failed');
          }
        } catch {
          throw new Error('Unable to save your account token. Please allow local storage.');
        }
        url.searchParams.delete('token');
        window.history.replaceState(null, '', url.pathname + url.search + url.hash);
      }
    }
    window.document.worldGraphicsError = (reason) => {
      console.warn('World graphics unavailable', reason);
      for (const el of window.document.querySelectorAll('canvas')) el.hidden = true;
      const message = window.navigator?.language?.startsWith('zh')
        ? '游戏需要 WebGL2。请检查浏览器的图形加速和显卡驱动，然后刷新页面。'
        : 'WebGL2 is required. Check graphics acceleration and your display driver, then reload.';
      fail(new Error(message));
    };
    const script = window.document.createElement('script');
    const separate =
      !retryOnPage &&
      window.Worker &&
      window.MessageChannel &&
      window.OffscreenCanvas &&
      window.HTMLCanvasElement &&
      window.HTMLCanvasElement.prototype.transferControlToOffscreen;
    script.src = separate ? '/game-host.js' : '/client.js';
    script.onerror = () => fail(new Error('Client could not load. Please reload to retry.'));
    window.document.body.appendChild(script);
  }
  function fail(error) {
    window.document.getElementById('loading').style.display = 'none';
    window.document.getElementById('canvas').style.display = 'none';
    const message = window.document.getElementById('errorDialog');
    message.textContent = error.message;
    message.style.display = 'block';
  }
  return start().catch(fail);
})();
