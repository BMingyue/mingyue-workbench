const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = __dirname;
const EXT = path.join(ROOT, 'browser_extension');

function loadServiceWorkerHarness(overrides = {}) {
  const storage = {};
  const listeners = [];
  const reloadedTabs = [];
  let runtimeReloadScheduled = false;
  const nativeCalls = [];
  const fetchCalls = [];
  let lastError = null;

  const chrome = {
    runtime: {
      id: 'ext-id-123',
      get lastError() { return lastError; },
      getManifest: () => ({ version: overrides.extVersion || '0.33.15' }),
      onInstalled: { addListener: () => {} },
      onStartup: { addListener: () => {} },
      onMessage: { addListener: (fn) => listeners.push(fn) },
      sendNativeMessage: (host, payload, cb) => {
        nativeCalls.push({ host, payload });
        if (overrides.nativeError) {
          lastError = { message: overrides.nativeError };
          cb(undefined);
          lastError = null;
          return;
        }
        lastError = null;
        cb(overrides.nativeResponse);
      },
      reload: () => { runtimeReloadScheduled = true; },
    },
    storage: {
      local: {
        get: async (key) => ({ [key]: storage[key] }),
        set: async (obj) => { Object.assign(storage, obj); },
        remove: async (key) => { delete storage[key]; },
      },
    },
    tabs: {
      query: async () => overrides.tabs || [{ id: 101, url: 'http://127.0.0.1:5173/' }],
      reload: async (id) => { reloadedTabs.push(id); },
      get: async () => null,
      update: async () => ({}),
      create: async () => ({}),
      remove: async () => {},
      sendMessage: async () => ({}),
      onUpdated: { addListener: () => {} },
      onRemoved: { addListener: () => {} },
    },
    scripting: { executeScript: async () => [] },
    webRequest: {
      onBeforeRequest: { addListener: () => {} },
      onBeforeSendHeaders: { addListener: () => {} },
    },
    cookies: { get: async () => null },
  };

  const timers = [];
  const sandbox = {
    chrome,
    URL,
    AbortSignal,
    Date,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Map,
    Set,
    Promise,
    Error,
    console,
    setTimeout: (fn, ms) => {
      if (ms === 1500) {
        timers.push({ fn, ms });
        return 1;
      }
      fn();
      return 0;
    },
    clearTimeout: () => {},
    fetch: async (url, opts) => {
      fetchCalls.push({ url, opts });
      if (typeof overrides.fetch === 'function') return overrides.fetch(url, opts);
      throw new Error('fetch not mocked');
    },
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  const code = fs.readFileSync(path.join(EXT, 'service-worker.js'), 'utf8');
  vm.runInContext(code, sandbox, { filename: 'service-worker.js' });

  const dispatch = (message, sender = { id: 'ext-id-123' }) => new Promise((resolve) => {
    for (const fn of listeners) {
      let called = false;
      const keep = fn(message, sender, (resp) => {
        called = true;
        resolve(resp);
      });
      if (called || keep) return;
    }
    resolve(undefined);
  });

  return {
    dispatch,
    storage,
    nativeCalls,
    fetchCalls,
    reloadedTabs,
    timers,
    get runtimeReloaded() { return runtimeReloadScheduled; },
  };
}

async function runUnitTests() {
  // 1. Native host success with extension update -> reloads workbench tab + schedules extension reload
  {
    const h = loadServiceWorkerHarness({
      extVersion: '0.33.15',
      nativeResponse: {
        ok: true,
        state: 'done',
        updated: true,
        already_latest: false,
        before_commit: 'aaaa111',
        after_commit: 'bbbb222',
        commit_count: 2,
        extension_changed: true,
        extension_version: '0.33.16',
        restarted: true,
        message: '已更新 2 条记录（aaaa111 → bbbb222 · 扩展 v0.33.16），服务已重启，正在自动重载扩展',
      },
    });
    const res = await h.dispatch({ type: 'WORKBENCH_PULL_UPDATE' });
    assert.equal(res.ok, true);
    assert.equal(res.state, 'done');
    assert.equal(res.reloading_extension, true);
    assert.equal(h.nativeCalls.length, 1);
    assert.equal(h.nativeCalls[0].payload.action, 'pull_update');
    assert.deepEqual(h.reloadedTabs, [101]);
    assert.equal(h.timers.length, 1);
    h.timers[0].fn();
    assert.equal(h.runtimeReloaded, true);
    const statusResp = await h.dispatch({ type: 'WORKBENCH_UPDATE_STATUS' });
    assert.equal(statusResp.ok, true);
    assert.equal(statusResp.running, false);
    assert.equal(statusResp.status.after_commit, 'bbbb222');
  }

  // 2. Native host fails -> falls back to HTTP POST /api/bridge/pull-update + polls /api/bridge/update-status (surviving restart error)
  {
    let pollStep = 0;
    const h = loadServiceWorkerHarness({
      extVersion: '0.33.16',
      nativeError: 'Specified native messaging host not found.',
      fetch: async (url) => {
        if (url.endsWith('/api/bridge/pull-update')) {
          return { ok: true, status: 200, json: async () => ({ ok: true, started: true, message: '已开始拉取最新更新' }) };
        }
        if (url.endsWith('/api/bridge/update-status')) {
          pollStep += 1;
          if (pollStep === 1) {
            return { ok: true, status: 200, json: async () => ({ ok: false, state: 'running', stage: 'fetching', message: '正在拉取最新代码…' }) };
          }
          if (pollStep === 2) {
            throw new Error('ECONNREFUSED during backend restart');
          }
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              state: 'done',
              updated: false,
              already_latest: true,
              before_commit: 'bbbb222',
              after_commit: 'bbbb222',
              commit_count: 0,
              extension_changed: false,
              extension_version: '0.33.16',
              restarted: false,
              message: '当前已是最新版本（bbbb222 · 扩展 v0.33.16），无需更新。',
            }),
          };
        }
        throw new Error('Unexpected URL: ' + url);
      },
    });
    const res = await h.dispatch({ type: 'WORKBENCH_PULL_UPDATE' });
    assert.equal(res.ok, true);
    assert.equal(res.already_latest, true);
    assert.equal(res.reloading_extension, false);
    assert.equal(h.reloadedTabs.length, 0);
    assert.equal(h.timers.length, 0);
    assert.ok(h.fetchCalls.some((c) => c.url.endsWith('/api/bridge/pull-update')));
    assert.ok(h.fetchCalls.filter((c) => c.url.endsWith('/api/bridge/update-status')).length >= 3);
  }

  // 3. Rejects foreign sender ID
  {
    const h = loadServiceWorkerHarness();
    const res = await h.dispatch({ type: 'WORKBENCH_PULL_UPDATE' }, { id: 'evil-ext' });
    assert.equal(res.ok, false);
    assert.equal(h.nativeCalls.length, 0);
  }
}

async function runPopupBrowserTest() {
  const playwrightPath = path.join(ROOT, 'local_tools/dxm-uploader/_internal/playwright/driver/package');
  const { chromium } = require(process.env.WORKBENCH_TEST_PLAYWRIGHT || (fs.existsSync(playwrightPath) ? playwrightPath : 'playwright'));
  const chromePath = process.env.WORKBENCH_TEST_CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  const evidenceDir = path.join(ROOT, 'data', 'verification', '20261225-popup-update');
  fs.mkdirSync(evidenceDir, { recursive: true });

  const browser = await chromium.launch({
    executablePath: fs.existsSync(chromePath) ? chromePath : undefined,
    headless: true,
  });
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 640 } });
    const errors = [];
    page.on('pageerror', (err) => errors.push(String(err)));

    await page.addInitScript(() => {
      const store = {};
      window.__sentMessages = [];
      window.chrome = {
        runtime: {
          getManifest: () => ({ version: '0.33.16' }),
          sendMessage: async (msg) => {
            window.__sentMessages.push(msg);
            if (msg.type === 'WORKBENCH_UPDATE_STATUS') {
              return { ok: true, running: false, status: store['mingyue.update.v1'] || null };
            }
            if (msg.type === 'WORKBENCH_PULL_UPDATE') {
              await new Promise((r) => setTimeout(r, 80));
              const done = {
                ok: true,
                state: 'done',
                updated: true,
                message: '已更新 2 条记录（07d3da7 → 99aa111 · 扩展 v0.33.16），服务已重启',
                updatedAt: Date.now(),
              };
              store['mingyue.update.v1'] = done;
              return done;
            }
            return {};
          },
        },
        storage: {
          local: {
            get: async (k) => ({ [k]: store[k] }),
            set: async (o) => { Object.assign(store, o); },
          },
          onChanged: { addListener: () => {} },
        },
        tabs: { query: async () => [] },
      };
      window.fetch = async (url) => {
        if (String(url).includes('/api/health')) {
          return { ok: true, status: 200, json: async () => ({ ok: true, version: '2026.12.09.1' }) };
        }
        return { ok: true, status: 200, json: async () => ({ state: 'idle' }) };
      };
    });

    await page.goto('file:///' + path.join(EXT, 'popup.html').replace(/\\/g, '/'));
    await page.waitForSelector('#workbench-update');
    assert.equal(await page.locator('#workbench-update strong').textContent(), '一键更新工作台');
    const noOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    assert.equal(noOverflow, true);
    const noBackdrop = await page.evaluate(() => {
      for (const el of document.querySelectorAll('*')) {
        const bf = getComputedStyle(el).backdropFilter;
        if (bf && bf !== 'none') return false;
      }
      return true;
    });
    assert.equal(noBackdrop, true);

    await page.screenshot({ path: path.join(evidenceDir, 'popup-idle.png'), fullPage: true });
    await page.click('#workbench-update');
    await page.waitForFunction(() => document.getElementById('action-status')?.textContent?.includes('已更新 2 条记录'));
    const toneOk = await page.locator('#action-status').evaluate((el) => el.classList.contains('ok'));
    assert.equal(toneOk, true);
    await page.screenshot({ path: path.join(evidenceDir, 'popup-updated.png'), fullPage: true });
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}

(async () => {
  await runUnitTests();
  await runPopupBrowserTest();
  console.log(JSON.stringify({ passed: true, checks: 6 }));
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
