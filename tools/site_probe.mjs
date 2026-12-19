// Diagnose ads on a specific website with the extension loaded.
// Run: node tools/site_probe.mjs <url> [waitMs]
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME =
  process.env.CHROME_PATH ||
  'C:/Users/minhd/AppData/Local/ms-playwright/chromium-1208/chrome-win64/chrome.exe';
const DEBUG_PORT = 9340;
const url = process.argv[2] || 'https://motchill.win/';
const waitMs = Number(process.argv[3] || 10000);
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
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || 'eval error');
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
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'abvn-site-'));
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
      await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/new?${encodeURIComponent(url)}`, {
        method: 'PUT',
      })
    ).json();
    pageCdp = new Cdp(tab.webSocketDebuggerUrl);
    await pageCdp.connect();
    await pageCdp.send('Runtime.enable');
    await pageCdp.send('Network.enable');
    await sleep(waitMs);

    const info = await pageCdp.eval(`(() => {
      const isVisible = (el) => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) > 0.01;
      };
      const adRe = /(^|[-_\\s])(ad|ads|adv|advert|advertisement|banner|popup|pop-up|sponsor|sponsored|quang|quangcao|qc|overlay|modal|float|sticky|affiliate|promo)([-_\\s]|$)/i;
      const hits = [];
      const seen = new Set();
      for (const el of document.querySelectorAll('body *')) {
        const cls = (typeof el.className === 'string' ? el.className : '') || '';
        const id = el.id || '';
        const text = id + ' ' + cls;
        if (!adRe.test(text)) continue;
        if (seen.has(el)) continue;
        seen.add(el);
        if (hits.length >= 120) break;
        const r = el.getBoundingClientRect();
        hits.push({
          tag: el.tagName.toLowerCase(),
          id: id.slice(0, 60),
          cls: cls.slice(0, 90),
          w: Math.round(r.width),
          h: Math.round(r.height),
          visible: isVisible(el),
          display: getComputedStyle(el).display,
          src: (el.tagName === 'IFRAME' || el.tagName === 'SCRIPT' || el.tagName === 'IMG') ? (el.src || el.getAttribute('src') || '').slice(0, 160) : undefined,
          text: (el.innerText || '').trim().slice(0, 60).replace(/\\s+/g, ' ')
        });
      }
      const iframes = [...document.querySelectorAll('iframe')].map((f) => ({
        src: (f.src || f.getAttribute('src') || '').slice(0, 180),
        display: getComputedStyle(f).display,
        w: Math.round(f.getBoundingClientRect().width),
        h: Math.round(f.getBoundingClientRect().height)
      }));
      const scripts = [...document.querySelectorAll('script[src]')].map((s) => s.src).filter((u) => !u.includes(location.hostname)).slice(0, 80);
      const style = document.getElementById('__adblock_vn_style__');
      let matchedByOurCss = 0;
      const hiddenByUs = [];
      if (style) {
        for (const sel of style.textContent.split('\\n')) {
          const s = sel.replace(/\\{display:none!important\\}$/, '');
          try {
            const els = document.querySelectorAll(s);
            if (els.length) {
              matchedByOurCss += els.length;
              hiddenByUs.push(s + ' => ' + els.length);
            }
          } catch {}
        }
      }
      const fixedEls = [];
      for (const el of document.querySelectorAll('body *')) {
        const cs = getComputedStyle(el);
        if (cs.position !== 'fixed' && cs.position !== 'sticky') continue;
        const z = Number(cs.zIndex) || 0;
        if (z < 40) continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        fixedEls.push({
          tag: el.tagName.toLowerCase(),
          id: el.id || '',
          cls: (typeof el.className === 'string' ? el.className : '').slice(0, 120),
          z,
          pos: cs.position,
          w: Math.round(r.width),
          h: Math.round(r.height),
          top: Math.round(r.top),
          text: (el.innerText || '').trim().slice(0, 80).replace(/\\s+/g, ' ')
        });
        if (fixedEls.length >= 60) break;
      }
      const externalAnchors = [];
      const seenA = new Set();
      for (const a of document.querySelectorAll('a[href]')) {
        let u;
        try { u = new URL(a.href); } catch { continue; }
        if (u.hostname === location.hostname) continue;
        if (seenA.has(a.href)) continue;
        seenA.add(a.href);
        const r = a.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        externalAnchors.push({
          href: a.href.slice(0, 160),
          text: (a.innerText || '').trim().slice(0, 60).replace(/\\s+/g, ' '),
          cls: (typeof a.className === 'string' ? a.className : '').slice(0, 100),
          parentCls: (typeof a.parentElement?.className === 'string' ? a.parentElement.className : '').slice(0, 100),
          target: a.target || ''
        });
        if (externalAnchors.length >= 60) break;
      }
      const reviveEls = [];
      for (const el of document.querySelectorAll('[id^="revive"], [class*="revive"], [data-placement], [data-zone-id]')) {
        const r = el.getBoundingClientRect();
        reviveEls.push({
          tag: el.tagName.toLowerCase(),
          id: el.id || '',
          cls: (typeof el.className === 'string' ? el.className : '').slice(0, 120),
          placement: el.getAttribute('data-placement') || '',
          zone: el.getAttribute('data-zone-id') || '',
          w: Math.round(r.width),
          h: Math.round(r.height),
          display: getComputedStyle(el).display,
          parentCls: (typeof el.parentElement?.className === 'string' ? el.parentElement.className : '').slice(0, 100),
          parentId: el.parentElement?.id || ''
        });
        if (reviveEls.length >= 60) break;
      }
      return {
        title: document.title,
        href: location.href,
        hasStyle: !!style,
        matchedByOurCss,
        hiddenByUs,
        iframes,
        externalScripts: scripts,
        hits,
        fixedEls,
        externalAnchors,
        reviveEls
      };
    })()`);

    console.log('TITLE:', info.title);
    console.log('HREF:', info.href);
    console.log('hasStyle:', info.hasStyle, 'matchedByOurCss:', info.matchedByOurCss);
    console.log('\n--- Matched by our CSS ---');
    for (const h of info.hiddenByUs) console.log(' ', h);
    console.log('\n--- Iframes ---');
    for (const f of info.iframes) console.log(JSON.stringify(f));
    console.log('\n--- External scripts ---');
    for (const s of info.externalScripts) console.log(' ', s);
    console.log('\n--- Ad-like elements (visible only) ---');
    for (const h of info.hits.filter((x) => x.visible)) console.log(JSON.stringify(h));
    console.log('\n--- Ad-like elements (hidden/non-visible, first 30) ---');
    for (const h of info.hits.filter((x) => !x.visible).slice(0, 30)) console.log(JSON.stringify(h));
    console.log('\n--- Fixed/sticky elements (z >= 40) ---');
    for (const f of info.fixedEls) console.log(JSON.stringify(f));
    console.log('\n--- Visible external anchors ---');
    for (const a of info.externalAnchors) console.log(JSON.stringify(a));
    console.log('\n--- Revive / placement elements ---');
    for (const r of info.reviveEls) console.log(JSON.stringify(r));

    const allReqs = pageCdp.events
      .filter((e) => e.method === 'Network.requestWillBeSent')
      .map((e) => e.params.request.url);
    const hosts = {};
    for (const u of allReqs) {
      try {
        const h = new URL(u).hostname;
        hosts[h] = hosts[h] || { count: 0, samples: [] };
        hosts[h].count++;
        if (hosts[h].samples.length < 5) hosts[h].samples.push(u.slice(0, 200));
      } catch {}
    }
    console.log('\n--- Request hosts ---');
    for (const [h, info] of Object.entries(hosts).sort((a, b) => b[1].count - a[1].count)) {
      console.log(info.count, h);
      if (h !== 'motchill.win') for (const s of info.samples) console.log('   ', s);
    }

    const reqById = new Map();
    for (const e of pageCdp.events) {
      if (e.method === 'Network.requestWillBeSent') reqById.set(e.params.requestId, e.params.request.url);
    }
    console.log('\n--- Blocked/failed requests ---');
    for (const e of pageCdp.events.filter((x) => x.method === 'Network.loadingFailed')) {
      console.log(e.params.errorText, e.params.blockedReason || '', (reqById.get(e.params.requestId) || '').slice(0, 180));
    }

    const ytTabId = await swCdp.eval(
      `chrome.tabs.query({}).then((tabs) => { const t = tabs.find((x) => (x.url || '').startsWith('https://motchill')); return t ? t.id : -1; })`
    );
    if (ytTabId >= 0) {
      const state = await swCdp.eval(
        `getPopupState({ tabId: ${ytTabId}, url: ${JSON.stringify(url)} }).then((s) => JSON.stringify(s))`
      );
      console.log('\n--- Popup state ---\n', state);
    }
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
