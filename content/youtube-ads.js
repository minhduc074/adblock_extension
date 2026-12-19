(() => {
  'use strict';

  // Runs in the page's MAIN world at document_start. Strips ad scheduling data
  // (adPlacements, adSlots, playerAds) from YouTube player responses before the
  // player sees it. This prevents live side-by-side/underlay ads (which have no
  // skip button) and other video ads from being scheduled at all.
  if (window.__adblockVnYtAdsPatched) return;
  try {
    Object.defineProperty(window, '__adblockVnYtAdsPatched', { value: true });
  } catch {
    window.__adblockVnYtAdsPatched = true;
  }

  const AD_KEYS = ['adPlacements', 'adSlots', 'playerAds', 'adBreakHeartbeatParams'];
  const PLAYER_URL_RE = /\/youtubei\/v1\/(?:player|get_watch)(?:\/|\?|$)/;

  function stripAds(value, depth = 0) {
    if (!value || typeof value !== 'object' || depth > 6) return false;
    let changed = false;
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) {
        if (stripAds(value[i], depth + 1)) changed = true;
      }
      return changed;
    }
    for (const key of AD_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
      const item = value[key];
      if (Array.isArray(item)) {
        try {
          item.length = 0;
        } catch {
          // ignore
        }
      }
      try {
        delete value[key];
        changed = true;
      } catch {
        // ignore
      }
    }
    if (value.playerConfig && typeof value.playerConfig === 'object') {
      for (const key of ['adPlacementConfig', 'adSignalsConfig']) {
        if (Object.prototype.hasOwnProperty.call(value.playerConfig, key)) {
          try {
            delete value.playerConfig[key];
            changed = true;
          } catch {
            // ignore
          }
        }
      }
    }
    for (const key of Object.keys(value)) {
      if (AD_KEYS.includes(key)) continue;
      if (stripAds(value[key], depth + 1)) changed = true;
    }
    return changed;
  }

  try {
    if (window.ytInitialPlayerResponse) stripAds(window.ytInitialPlayerResponse);
    let initialResponse = window.ytInitialPlayerResponse;
    Object.defineProperty(window, 'ytInitialPlayerResponse', {
      configurable: true,
      enumerable: true,
      get() {
        return initialResponse;
      },
      set(value) {
        if (value && typeof value === 'object') stripAds(value);
        initialResponse = value;
      },
    });
  } catch {
    // ignore
  }

  function isPlayerUrl(url) {
    return typeof url === 'string' && PLAYER_URL_RE.test(url);
  }

  function rewriteResponse(response) {
    try {
      if (!response || !response.ok) return Promise.resolve(response);
      const type = (response.headers.get('content-type') || '').toLowerCase();
      if (!type.includes('json')) return Promise.resolve(response);
      return response
        .clone()
        .text()
        .then((text) => {
          let data;
          try {
            data = JSON.parse(text);
          } catch {
            return response;
          }
          if (!stripAds(data)) return response;
          const headers = new Headers(response.headers);
          headers.delete('content-length');
          headers.delete('content-encoding');
          return new Response(JSON.stringify(data), {
            status: response.status,
            statusText: response.statusText,
            headers,
          });
        })
        .catch(() => response);
    } catch {
      return Promise.resolve(response);
    }
  }

  const originalFetch = window.fetch;
  if (typeof originalFetch === 'function') {
    window.fetch = function (input, init) {
      const url =
        typeof input === 'string'
          ? input
          : input && typeof input === 'object'
            ? input.url || input.href || ''
            : '';
      const result = originalFetch.apply(this, arguments);
      if (!isPlayerUrl(url)) return result;
      return result.then(rewriteResponse);
    };
  }

  const xhrProto = window.XMLHttpRequest && window.XMLHttpRequest.prototype;
  if (xhrProto && typeof xhrProto.open === 'function') {
    const rawOpen = xhrProto.open;
    const responseDesc = Object.getOwnPropertyDescriptor(xhrProto, 'response');
    const textDesc = Object.getOwnPropertyDescriptor(xhrProto, 'responseText');

    const patchXhr = (xhr) => {
      if (xhr.__adblockVnPatched) return;
      try {
        Object.defineProperty(xhr, '__adblockVnPatched', { value: true });
      } catch {
        return;
      }
      let cachedRaw = null;
      let cachedValue = null;
      const rewriteRaw = (raw) => {
        if (raw == null) return raw;
        if (raw === cachedRaw) return cachedValue;
        if (typeof raw === 'string') {
          try {
            const data = JSON.parse(raw);
            cachedRaw = raw;
            cachedValue = stripAds(data) ? JSON.stringify(data) : raw;
            return cachedValue;
          } catch {
            return raw;
          }
        }
        if (
          typeof raw === 'object' &&
          (Array.isArray(raw) || Object.getPrototypeOf(raw) === Object.prototype)
        ) {
          stripAds(raw);
          cachedRaw = raw;
          cachedValue = raw;
          return raw;
        }
        return raw;
      };
      const wrapGetter = (prop, desc) => {
        if (!desc || typeof desc.get !== 'function') return;
        try {
          Object.defineProperty(xhr, prop, {
            configurable: true,
            enumerable: desc.enumerable,
            get() {
              return rewriteRaw(desc.get.call(this));
            },
          });
        } catch {
          // ignore
        }
      };
      wrapGetter('responseText', textDesc);
      wrapGetter('response', responseDesc);
    };

    xhrProto.open = function (method, url) {
      try {
        const href =
          typeof url === 'string'
            ? url
            : url && typeof url === 'object'
              ? url.href || url.url || ''
              : String(url || '');
        if (isPlayerUrl(href)) patchXhr(this);
      } catch {
        // ignore
      }
      return rawOpen.apply(this, arguments);
    };
  }
})();
