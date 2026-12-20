// YouTube E2E: check ad hiding selectors + video ad skipping.
// Requires network. Run: node tools/e2e_youtube.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME =
  process.env.CHROME_PATH ||
  'C:/Users/minhd/AppData/Local/ms-playwright/chromium-1208/chrome-win64/chrome.exe';
const DEBUG_PORT = 9339;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Cdp {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
  }
  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    });
  }
  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        'eval error: ' + (res.exceptionDetails.exception?.description || 'unknown')
      );
    }
    return res.result.value;
  }
  close() {
    try {
      this.ws.close();
    } catch {}
  }
}

async function waitFor(fn, timeout = 15000, label = 'condition') {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {}
    await sleep(200);
  }
  throw new Error('Timeout: ' + label);
}

async function main() {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'abvn-yt-e2e-'));
  const chrome = spawn(
    CHROME,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--autoplay-policy=no-user-gesture-required',
      `--user-data-dir=${profile}`,
      `--remote-debugging-port=${DEBUG_PORT}`,
      `--disable-extensions-except=${ROOT}`,
      `--load-extension=${ROOT}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--lang=vi-VN',
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'ignore'] }
  );
  let swCdp;
  let pageCdp;
  try {
    const swTarget = await waitFor(async () => {
      const list = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json();
      return list.find(
        (t) => t.type === 'service_worker' && t.url.endsWith('/background/service-worker.js')
      );
    }, 15000, 'service worker');
    swCdp = new Cdp(swTarget.webSocketDebuggerUrl);
    await swCdp.connect();
    await swCdp.send('Runtime.enable');

    const tab = await (
      await fetch(
        `http://127.0.0.1:${DEBUG_PORT}/json/new?${encodeURIComponent(
          'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
        )}`,
        { method: 'PUT' }
      )
    ).json();
    pageCdp = new Cdp(tab.webSocketDebuggerUrl);
    await pageCdp.connect();
    await pageCdp.send('Runtime.enable');

    await waitFor(
      async () => {
        const state = await pageCdp.eval(`(() => {
          const v = document.querySelector('#movie_player video');
          return !!(v && document.readyState === 'complete' && document.getElementById('__adblock_vn_style__'));
        })()`);
        return state;
      },
      25000,
      'youtube player + style'
    );
    await sleep(1500);

    const styleText = await pageCdp.eval(
      "document.getElementById('__adblock_vn_style__').textContent"
    );
    assert.ok(styleText.includes('ytd-ad-slot-renderer'), 'style must include YouTube selectors');
    assert.ok(styleText.includes('.video-ads'), 'style must include .video-ads');
    assert.ok(styleText.includes('ytd-in-feed-ad-layout-renderer'), 'style must include feed ad selector');
    assert.ok(styleText.includes('.ytp-ad-underlay'), 'style must include underlay ad selector');
    assert.ok(styleText.includes('ytd-app #masthead-ad'), 'YouTube hide rules must be scoped to ytd-app');
    assert.ok(
      !styleText.includes('ytd-enforcement-message-view-model'),
      'must not hide the enforcement message dialog'
    );
    console.log('1. YouTube selectors injected OK');

    const stripper = await pageCdp.eval(`(() => {
      const pr = window.ytInitialPlayerResponse;
      const adKeys = pr ? ['adSlots'].filter((k) => k in pr) : [];
      const placements = pr && Array.isArray(pr.adPlacements)
        ? pr.adPlacements.map((p) => ({
            kind: p?.adPlacementRenderer?.config?.adPlacementConfig?.kind,
            renderer: Object.keys(p?.adPlacementRenderer?.renderer || {})[0],
          }))
        : null;
      return {
        hasPr: !!pr,
        adKeys,
        placements,
        fetchHook: String(window.fetch).includes('isPlayerUrl'),
      };
    })()`);
    assert.ok(stripper.fetchHook, 'YouTube MAIN-world fetch hook must be installed');
    if (stripper.hasPr) {
      assert.deepEqual(stripper.adKeys, [], 'initial player response must have adSlots stripped');
      if (stripper.placements) {
        for (const placement of stripper.placements) {
          assert.equal(
            placement.kind,
            'AD_PLACEMENT_KIND_START',
            'adPlacements must be replaced with a START placeholder'
          );
          assert.equal(
            placement.renderer,
            'clientForecastingAdRenderer',
            'adPlacements placeholder must use clientForecastingAdRenderer'
          );
        }
      }
    }
    console.log('1b. YouTube ad response stripper OK:', JSON.stringify(stripper));

    const hiddenCheck = await pageCdp.eval(`(() => {
      const app = document.querySelector('ytd-app');
      const real = document.createElement('ytd-ad-slot-renderer');
      real.id = 'fake-ad-slot';
      app.appendChild(real);
      const insideDisplay = getComputedStyle(real).display;
      real.remove();
      const bait = document.createElement('ytd-ad-slot-renderer');
      bait.id = 'fake-ad-bait';
      document.body.appendChild(bait);
      const baitDisplay = getComputedStyle(bait).display;
      bait.remove();
      const videoAds = document.querySelector('.video-ads');
      return {
        insideDisplay,
        baitDisplay,
        videoAds: videoAds ? getComputedStyle(videoAds).display : null,
      };
    })()`);
    assert.equal(hiddenCheck.insideDisplay, 'none', 'real ytd-ad-slot-renderer inside ytd-app must be hidden');
    assert.notEqual(
      hiddenCheck.baitDisplay,
      'none',
      'ad bait appended to document.body must not be hidden'
    );
    assert.ok(
      hiddenCheck.videoAds === null || hiddenCheck.videoAds === 'none',
      '.video-ads must be hidden or absent'
    );
    console.log('2. YouTube cosmetic hide OK');

    // Simulate a video ad: add ad-showing class + a fake skip button. The
    // extension must NOT click the skip button or seek the ad (YouTube detects
    // untrusted clicks and ad seeking/fast-forwarding and blocks playback).
    const setup = await pageCdp.eval(`(() => {
      const player = document.querySelector('#movie_player');
      const video = player.querySelector('video');
      window.__fakeSkipClicked = false;
      const btn = document.createElement('button');
      btn.className = 'ytp-ad-skip-button';
      btn.id = 'fake-skip-btn';
      btn.addEventListener('click', () => { window.__fakeSkipClicked = true; });
      player.appendChild(btn);
      video.pause();
      video.currentTime = 0;
      player.classList.add('ad-showing');
      return { duration: video.duration, before: video.currentTime };
    })()`);
    await sleep(1200);
    const afterAd = await pageCdp.eval(`(() => {
      const player = document.querySelector('#movie_player');
      const video = player.querySelector('video');
      return {
        currentTime: video.currentTime,
        duration: video.duration,
        skipClicked: window.__fakeSkipClicked,
        adShowing: player.classList.contains('ad-showing')
      };
    })()`);
    assert.equal(afterAd.skipClicked, false, 'skip button must not be clicked');
    assert.ok(
      afterAd.currentTime < 1,
      `ad video must not be seeked (currentTime=${afterAd.currentTime})`
    );
    console.log('3. YouTube ad not interacted with OK:', JSON.stringify(afterAd));

    // Remove simulation: content video must not be seeked.
    await pageCdp.eval(`(() => {
      const player = document.querySelector('#movie_player');
      const video = player.querySelector('video');
      player.classList.remove('ad-showing');
      const btn = document.getElementById('fake-skip-btn');
      if (btn) btn.remove();
      video.currentTime = 0;
    })()`);
    await sleep(900);
    const contentTime = await pageCdp.eval(
      "document.querySelector('#movie_player video').currentTime"
    );
    assert.ok(contentTime < 5, `content video must not be seeked (currentTime=${contentTime})`);
    console.log('4. Content video not seeked OK:', contentTime.toFixed(2));

    // Simulate a live stream ad: live players report the stream uptime as the
    // video duration, so the ad skipper must not seek to the end (that makes
    // YouTube reload the live stream in a loop).
    await pageCdp.eval(`(() => {
      const player = document.querySelector('#movie_player');
      const video = player.querySelector('video');
      const badge = document.createElement('button');
      badge.className = 'ytp-live-badge ytp-live-badge-is-livehead ytp-button';
      badge.id = 'fake-live-badge';
      badge.textContent = 'LIVE';
      player.appendChild(badge);
      video.currentTime = 0;
    })()`);
    await sleep(500);
    await pageCdp.eval(`(() => {
      const player = document.querySelector('#movie_player');
      const video = player.querySelector('video');
      video.pause();
      video.currentTime = 0;
      player.classList.add('ad-showing');
    })()`);
    await sleep(1200);
    const liveAd = await pageCdp.eval(`(() => {
      const player = document.querySelector('#movie_player');
      const video = player.querySelector('video');
      const out = { currentTime: video.currentTime, duration: video.duration };
      player.classList.remove('ad-showing');
      const badge = document.getElementById('fake-live-badge');
      if (badge) badge.remove();
      video.currentTime = 0;
      return out;
    })()`);
    assert.ok(
      liveAd.currentTime < 5,
      `live stream must not be seeked to the end (currentTime=${liveAd.currentTime}, duration=${liveAd.duration})`
    );
    console.log('5. Live stream ad not seeked OK:', liveAd.currentTime.toFixed(2));

    const ytTabId = await swCdp.eval(
      `chrome.tabs.query({}).then((tabs) => { const t = tabs.find((x) => (x.url || '').includes('youtube.com/watch')); return t ? t.id : -1; })`
    );
    const state = JSON.parse(
      await swCdp.eval(
        `getPopupState({ tabId: ${ytTabId}, url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }).then((s) => JSON.stringify(s))`
      )
    );
    assert.ok(state.counts.total > 0, 'must count blocked items on YouTube');
    console.log('6. Counters YouTube OK:', JSON.stringify(state.counts));

    console.log('E2E YouTube OK');
  } catch (err) {
    console.error('E2E YouTube FAILED:', err.message);
    process.exitCode = 1;
  } finally {
    swCdp?.close();
    pageCdp?.close();
    chrome.kill();
    await sleep(400);
    await fs.rm(profile, { recursive: true, force: true }).catch(() => {});
  }
}

main();
