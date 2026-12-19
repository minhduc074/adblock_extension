// Probe YouTube trong Chromium headless voi extension da load.
// Chay: node tools/yt_probe.mjs [url] [waitMs]
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME =
  process.env.CHROME_PATH ||
  'C:/Users/minhd/AppData/Local/ms-playwright/chromium-1208/chrome-win64/chrome.exe';
const DEBUG_PORT = 9338;
const url = process.argv[2] || 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
const waitMs = Number(process.argv[3] || 9000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Cdp {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.events = [];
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
      } else if (msg.method) {
        this.events.push(msg);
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
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description || 'eval error');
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
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'abvn-yt-'));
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
      return list.find((t) => t.type === 'service_worker' && t.url.endsWith('/background/service-worker.js'));
    }, 15000, 'service worker');
    swCdp = new Cdp(swTarget.webSocketDebuggerUrl);
    await swCdp.connect();
    await swCdp.send('Runtime.enable');

    const tab = await (
      await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })
    ).json();
    pageCdp = new Cdp(tab.webSocketDebuggerUrl);
    await pageCdp.connect();
    await pageCdp.send('Runtime.enable');
    await pageCdp.send('Network.enable');
    await sleep(waitMs);

    const info = await pageCdp.eval(`(() => {
      const q = (s) => document.querySelectorAll(s).length;
      const visible = (s) => [...document.querySelectorAll(s)].filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      }).length;
      const selectors = [
        '#masthead-ad', 'ytd-ad-slot-renderer', 'ytd-display-ad-renderer',
        'ytd-promoted-sparkles-web-renderer', 'ytd-in-feed-ad-layout-renderer',
        'ytd-companion-slot-renderer', '.video-ads', '.ytp-ad-module',
        '.ytp-ad-player-overlay', 'ytd-banner-promo-renderer', 'ytd-statement-banner-renderer',
        '#player-ads', '.ytp-ad-skip-button', '.ytp-ad-skip-button-modern', '.ytp-skip-ad-button',
        'ytd-reel-video-renderer:has(ytd-ad-slot-renderer)'
      ];
      const counts = {};
      for (const s of selectors) counts[s] = q(s) + ' (visible ' + visible(s) + ')';
      const player = document.querySelector('#movie_player');
      const video = document.querySelector('#movie_player video') || document.querySelector('video');
      return {
        title: document.title,
        href: location.href,
        hasStyle: !!document.getElementById('__adblock_vn_style__'),
        consent: !!document.querySelector('form[action*="consent"], ytd-consent-bump-v2-lightbox, tp-yt-paper-dialog'),
        playerClass: player ? player.className : null,
        videoCount: q('video'),
        videoState: video ? { currentTime: video.currentTime, duration: video.duration, paused: video.paused } : null,
        adShowing: !!document.querySelector('.ad-showing, .ad-interrupting'),
        counts,
        bodyText: document.body ? document.body.innerText.slice(0, 300) : ''
      };
    })()`);
    console.log(JSON.stringify(info, null, 2));

    const netReqs = pageCdp.events
      .filter((e) => e.method === 'Network.requestWillBeSent')
      .map((e) => e.params.request.url)
      .filter((u) => /pagead|doubleclick|googlesyndication|youtube\.com\/api\/stats|\/ptracking|get_midroll|ad_break|adunit/i.test(u));
    console.log('\n--- Ad-like network requests seen by page ---');
    for (const u of [...new Set(netReqs)]) console.log(u.slice(0, 200));

    const failed = pageCdp.events
      .filter((e) => e.method === 'Network.loadingFailed')
      .map((e) => ({ id: e.params.requestId, err: e.params.errorText, blocked: e.params.blockedReason }));
    const reqById = new Map();
    for (const e of pageCdp.events) {
      if (e.method === 'Network.requestWillBeSent') reqById.set(e.params.requestId, e.params.request.url);
    }
    console.log('\n--- Failed / blocked requests ---');
    for (const f of failed) console.log(f.err, f.blocked || '', (reqById.get(f.id) || '').slice(0, 180));

    const rulesMatched = await swCdp.eval(
      `chrome.declarativeNetRequest.getMatchedRules({ tabId: ${tab.id} }).then((r) => JSON.stringify(r.rulesMatchedInfo || r)).catch((e) => JSON.stringify({error: String(e)}))`
    );
    console.log('\n--- getMatchedRules (tab) ---\n', rulesMatched.slice(0, 1000));
  } catch (err) {
    console.error('PROBE ERROR:', err.message);
  } finally {
    swCdp?.close();
    pageCdp?.close();
    chrome.kill();
    await sleep(400);
    await fs.rm(profile, { recursive: true, force: true }).catch(() => {});
  }
}

main();
