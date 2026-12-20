// E2E smoke test: load the extension into headless Chromium (Playwright build or CHROME_PATH),
// check static ruleset, dynamic rules, content script, allowlist, options and popup.
// Run: node tools/e2e_smoke.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME =
  process.env.CHROME_PATH ||
  'C:/Users/minhd/AppData/Local/ms-playwright/chromium-1208/chrome-win64/chrome.exe';
const DEBUG_PORT = 9337;
const PAGE_PORT = 8123;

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
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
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
        'eval error: ' +
          (res.exceptionDetails.exception?.description || JSON.stringify(res.exceptionDetails))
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

async function waitFor(fn, { timeout = 10000, interval = 150, label = 'condition' } = {}) {
  const start = Date.now();
  let lastErr;
  while (Date.now() - start < timeout) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastErr = err;
    }
    await sleep(interval);
  }
  throw new Error(`Timeout cho ${label}${lastErr ? ': ' + lastErr.message : ''}`);
}

async function openTab(url) {
  const res = await fetch(
    `http://127.0.0.1:${DEBUG_PORT}/json/new?${encodeURIComponent(url)}`,
    { method: 'PUT' }
  );
  if (!res.ok) throw new Error('Could not open tab: HTTP ' + res.status);
  return res.json();
}

async function main() {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    if (req.url === '/blocked-by-filter.js') {
      res.writeHead(200, { 'content-type': 'application/javascript' });
      res.end('window.__blockedScriptRan = true;');
      return;
    }
    if (req.url === '/' || req.url.startsWith('/?')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
<html><head><meta charset="utf-8"><style>.adsbygoogle{display:block;width:300px;height:250px}</style></head>
<body>
<div id="normal-content">hello</div>
<ins class="adsbygoogle" style="display:block;width:300px;height:250px">ad</ins>
<div class="ad-banner">ad banner</div>
<script src="/blocked-by-filter.js"></script>
</body></html>`);
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });
  await new Promise((resolve) => server.listen(PAGE_PORT, '127.0.0.1', resolve));

  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'abvn-e2e-'));
  const chrome = spawn(
    CHROME,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      `--user-data-dir=${profile}`,
      `--remote-debugging-port=${DEBUG_PORT}`,
      `--disable-extensions-except=${ROOT}`,
      `--load-extension=${ROOT}`,
      '--no-first-run',
      '--no-default-browser-check',
      'about:blank',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );
  let chromeErr = '';
  chrome.stderr.on('data', (d) => (chromeErr += d.toString()));

  let swCdp;
  const extraCdps = [];
  try {
    const swTarget = await waitFor(
      async () => {
        const res = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`);
        const list = await res.json();
        return list.find(
          (t) => t.type === 'service_worker' && t.url.endsWith('/background/service-worker.js')
        );
      },
      { timeout: 15000, label: 'extension service worker' }
    );
    const extId = new URL(swTarget.url).host;
    console.log('Extension ID:', extId);

    swCdp = new Cdp(swTarget.webSocketDebuggerUrl);
    await swCdp.connect();
    await swCdp.send('Runtime.enable');

    // 1. Static ruleset + dynamic rules initially
    const enabled = await swCdp.eval('chrome.declarativeNetRequest.getEnabledRulesets()');
    assert.deepEqual(enabled, ['easylist'], 'easylist ruleset must be enabled');
    const dynInitial = JSON.parse(
      await swCdp.eval(
        'chrome.declarativeNetRequest.getDynamicRules().then((r) => JSON.stringify(r))'
      )
    );
    assert.equal(dynInitial.length, 8, 'dynamic rules must start with 8 YouTube probe allow rules');
    for (const rule of dynInitial) {
      assert.equal(rule.action.type, 'allow');
      assert.ok(rule.condition.initiatorDomains.includes('youtube.com'));
    }
    const manifestName = await swCdp.eval('chrome.runtime.getManifest().name');
    assert.match(manifestName, /AdBlock VN/);
    console.log('1. Static ruleset OK:', enabled);

    // 2. Options page: load + save custom filter via UI
    const optionsTarget = await openTab(`chrome-extension://${extId}/options/options.html`);
    const optionsCdp = new Cdp(optionsTarget.webSocketDebuggerUrl);
    extraCdps.push(optionsCdp);
    await optionsCdp.connect();
    await optionsCdp.send('Runtime.enable');
    await waitFor(
      async () => /rule/i.test(await optionsCdp.eval("document.getElementById('ruleInfo').textContent")),
      { label: 'options ruleInfo' }
    );
    await waitFor(
      async () => await optionsCdp.eval("document.getElementById('optEnabled').checked === true"),
      { label: 'options form loaded' }
    );
    await optionsCdp.eval(`(() => {
      const input = document.getElementById('filtersInput');
      input.value = 'blocked-by-filter.js';
      input.dispatchEvent(new Event('input'));
      document.getElementById('saveBtn').click();
    })()`);
    await waitFor(
      async () => (await optionsCdp.eval("document.getElementById('statusMsg').textContent")).toLowerCase().includes('saved'),
      { label: 'options save' }
    );
    const summaryText = await optionsCdp.eval(
      "document.getElementById('filterSummary').textContent"
    );
    assert.match(summaryText, /1 network block rule/);
    console.log('2. Options save OK:', summaryText);

    const dynRules = await swCdp.eval(
      'chrome.declarativeNetRequest.getDynamicRules().then((r) => JSON.stringify(r))'
    );
    const dyn = JSON.parse(dynRules);
    const customBlockRules = dyn.filter((r) => r.action.type === 'block');
    assert.equal(customBlockRules.length, 1);
    assert.equal(customBlockRules[0].condition.urlFilter, 'blocked-by-filter.js');
    assert.equal(dyn.length, 9, '8 probe allow rules + 1 custom block rule');

    // 3. Test page: content script hides ads + DNR blocks script
    const pageTarget = await openTab(`http://localhost:${PAGE_PORT}/`);
    const pageCdp = new Cdp(pageTarget.webSocketDebuggerUrl);
    extraCdps.push(pageCdp);
    await pageCdp.connect();
    await pageCdp.send('Runtime.enable');
    await waitFor(
      async () => (await pageCdp.eval("document.readyState")) === 'complete',
      { label: 'page load' }
    );
    await sleep(800);
    const styleInjected = await pageCdp.eval(
      "document.getElementById('__adblock_vn_style__') !== null"
    );
    assert.ok(styleInjected, 'must inject ad hiding style');
    const adDisplay = await pageCdp.eval(
      "getComputedStyle(document.querySelector('.adsbygoogle')).display"
    );
    assert.equal(adDisplay, 'none', '.adsbygoogle must be hidden');
    const bannerDisplay = await pageCdp.eval(
      "getComputedStyle(document.querySelector('.ad-banner')).display"
    );
    assert.equal(bannerDisplay, 'none', '.ad-banner must be hidden');
    const normalDisplay = await pageCdp.eval(
      "getComputedStyle(document.getElementById('normal-content')).display"
    );
    assert.notEqual(normalDisplay, 'none', '#normal-content must stay visible');
    const blockedRan = await pageCdp.eval('typeof window.__blockedScriptRan');
    assert.equal(blockedRan, 'undefined', 'script matching the filter must be blocked');
    assert.ok(
      !requests.includes('/blocked-by-filter.js'),
      'server must not receive blocked-by-filter.js'
    );
    console.log('3. Content script + DNR block OK');

    // 4. Popup state counters + badge
    const tabId = await swCdp.eval(
      `chrome.tabs.query({}).then((tabs) => { const t = tabs.find((x) => (x.url || '').startsWith('http://localhost:${PAGE_PORT}')); return t ? t.id : -1; })`
    );
    assert.ok(tabId >= 0, 'tim thay tab test');
    await waitFor(
      async () => {
        const raw = await swCdp.eval(
          `getPopupState({ tabId: ${tabId}, url: 'http://localhost:${PAGE_PORT}/' }).then((s) => JSON.stringify(s))`
        );
        const state = JSON.parse(raw);
        return state.counts.total >= 3 ? state : null;
      },
      { timeout: 8000, label: 'counters' }
    ).then((state) => {
      console.log(
        '4. Counters OK: net=%d cosmetic=%d total=%d',
        state.counts.net,
        state.counts.cosmetic,
        state.totalBlocked
      );
      assert.ok(state.counts.net >= 1, 'must count blocked network requests');
      assert.ok(state.counts.cosmetic >= 2, 'must count hidden ad elements');
      assert.equal(state.countMode, 'debug');
    });

    // 5. Allowlist: add localhost -> style removed, script allowed after reload
    const allowRes = await optionsCdp.eval(
      `chrome.runtime.sendMessage({ type: 'setSiteAllowed', hostname: 'localhost', allowed: true }).then((r) => JSON.stringify(r))`
    );
    const allowParsed = JSON.parse(allowRes);
    assert.equal(allowParsed.allowed, true);
    await waitFor(
      async () =>
        (await pageCdp.eval("document.getElementById('__adblock_vn_style__') === null")),
      { label: 'style removed when allowlisted' }
    );
    const dynAfterAllow = JSON.parse(
      await swCdp.eval('chrome.declarativeNetRequest.getDynamicRules().then((r) => JSON.stringify(r))')
    );
    assert.ok(
      dynAfterAllow.some((r) => r.action.type === 'allowAllRequests' && r.condition.urlFilter === '||localhost^'),
      'must add allowAllRequests rule for localhost'
    );
    requests.length = 0;
    await pageCdp.send('Page.reload');
    await waitFor(
      async () => (await pageCdp.eval("document.readyState")) === 'complete',
      { label: 'page reload' }
    );
    await sleep(800);
    const allowedRan = await pageCdp.eval('window.__blockedScriptRan');
    assert.equal(allowedRan, true, 'allowlisted site must load the script');
    assert.ok(requests.includes('/blocked-by-filter.js'), 'server must receive request after allowlisting');
    const styleAfterReload = await pageCdp.eval(
      "document.getElementById('__adblock_vn_style__') === null"
    );
    assert.ok(styleAfterReload, 'allowlisted page must not get the injected style');
    console.log('5. Allowlist OK');

    // 6. Master off -> disable static ruleset + clear dynamic rules
    await optionsCdp.eval(`(() => {
      const el = document.getElementById('optEnabled');
      el.checked = false;
      el.dispatchEvent(new Event('change'));
    })()`);
    await waitFor(
      async () =>
        (await swCdp.eval('chrome.declarativeNetRequest.getEnabledRulesets().then((r) => r.length)')) === 0,
      { label: 'disable ruleset' }
    );
    const dynAfterOff = await swCdp.eval(
      'chrome.declarativeNetRequest.getDynamicRules().then((r) => r.length)'
    );
    assert.equal(dynAfterOff, 0);
    console.log('6. Master off OK');

    // 7. Popup renders without JS errors
    const popupTarget = await openTab(`chrome-extension://${extId}/popup/popup.html`);
    const popupCdp = new Cdp(popupTarget.webSocketDebuggerUrl);
    extraCdps.push(popupCdp);
    await popupCdp.connect();
    await popupCdp.send('Runtime.enable');
    await waitFor(
      async () => (await popupCdp.eval("document.getElementById('statusText').textContent")) === 'Protection off',
      { label: 'popup status' }
    );
    console.log('7. Popup render OK');

    console.log('E2E OK');
  } catch (err) {
    console.error('E2E FAILED:', err.message);
    if (chromeErr) console.error('--- chrome stderr (tail) ---\n' + chromeErr.slice(-1500));
    process.exitCode = 1;
  } finally {
    swCdp?.close();
    for (const c of extraCdps) c.close();
    chrome.kill();
    server.close();
    await sleep(400);
    await fs.rm(profile, { recursive: true, force: true }).catch(() => {});
  }
}

main();
