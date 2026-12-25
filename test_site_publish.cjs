const assert = require('node:assert/strict');
const {test} = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {randomUUID} = require('node:crypto');
const {chromium} = require('./local_tools/dxm-uploader/_internal/playwright/driver/package');

const EXT = 'browser_extension/';
const background = fs.readFileSync(EXT + 'site-publish-background.js', 'utf8');
const GLOBAL = 'https://agentseller.temu.com';
const US = 'https://agentseller-us.temu.com';
const HISTORY = 'sitePublishHistory.v1';
const PENDING = 'sitePublishPending.v1';
const config = {delay: 0, retry: 0, concurrency: 3, windowMode: 'tiled'};
const prefix = 'SITE_PUBLISH_';

function coordinator({origin = GLOBAL, saved = {}, extraTabs = []} = {}) {
  const tabs = new Map([[1, {id: 1, windowId: 10, cookieStoreId: 'firefox-container-2',
    url: origin + (origin === GLOBAL ? '/goods/list' : '/main/flux-analysis')}], ...extraTabs.map(tab => [tab.id, tab])]);
  const shops = new Map([[US, '12345'], [GLOBAL, '12345']]);
  const created = [];
  const windows = [];
  const removed = [];
  const broadcasts = [];
  const cookieReads = [];
  let time = 0;
  let nextTab = 20;
  let nextWindow = 200;
  let listen, onRemoved;
  async function createTab(options) {
    const tab = {...options, id: nextTab++};
    tabs.set(tab.id, tab);
    created.push(tab);
    return tab;
  }
  async function removeTab(id) {
    if (!tabs.delete(id)) return;
    removed.push(id);
    onRemoved?.(id);
  }
  const chrome = {
    runtime: {id: 'test-extension', onMessage: {addListener: handler => { listen = handler; }}},
    storage: {local: {
      get: async keys => structuredClone(keys === null ? saved : Object.fromEntries(keys.map(key => [key, saved[key]]))),
      set: async changes => Object.assign(saved, structuredClone(changes))
    }},
    cookies: {get: async options => {
      cookieReads.push(options);
      const value = shops.get(new URL(options.url).origin);
      return value ? {value} : null;
    }},
    tabs: {
      onRemoved: {addListener: handler => { onRemoved = handler; }},
      get: async id => tabs.get(id),
      query: async ({windowId} = {}) => [...tabs.values()].filter(tab => !windowId || windowId === tab.windowId),
      create: createTab,
      remove: removeTab,
      sendMessage: async (id, message) => broadcasts.push({id, message})
    },
    windows: {
      create: async options => {
        windows.push(options);
        const id = nextWindow++;
        const tab = options.tabId ? tabs.get(options.tabId) : await createTab(options);
        tab.windowId = id;
        return {id, tabs: [tab]};
      },
      remove: async id => {
        for (const tab of tabs.values()) if (tab.windowId === id) await removeTab(tab.id);
      }
    }
  };
  const scope = vm.createContext({chrome, URL, crypto: {randomUUID},
    Date: class extends Date { static now() { return Date.now() + time; } }});
  vm.runInContext(background, scope);
  function send(type, payload = {}, tabId = 1) {
    return new Promise((resolve, reject) => {
      const accepted = listen({type: prefix + type, ...payload},
        {id: chrome.runtime.id, tab: tabs.get(tabId), frameId: 0}, value => resolve(structuredClone(value)));
      if (!accepted) reject(Error('Message not accepted: ' + type));
    });
  }
  function session(runId) {
    return (type, payload = {}, tabId = 1) => send(type, {runId, workerInstance: 'instance-' + tabId, ...payload}, tabId);
  }
  async function start(ids, options = {}) {
    const startConfig = {...config, ...options.config};
    const request = {ids, config: startConfig, dryRun: options.dryRun === true};
    const preview = await send('PREVIEW', request);
    assert.equal(preview.ok, true, preview.error);
    const run = await send('START', {...request, mallId: preview.mallId, screen: {width: 1800, height: 800}});
    assert.equal(run.ok, true, run.error);
    return {run, call: session(run.runId)};
  }
  return {tabs, shops, created, windows, removed, broadcasts, cookieReads, saved, send, start, session,
    advance: ms => { time += ms; }, sweep: scope.wbCleanSitePublishOrphanTabs};
}

test('US preview checks the same Firefox container and starts three tiled global workers with exclusive IDs', async () => {
  const app = coordinator({origin: US});
  const {run, call} = await app.start(['4111', '4222', '4333', '4111']);
  assert.equal(run.single, false);
  assert.deepEqual(app.windows.map(w => [w.type, w.left, w.width]), [['popup', 0, 600], ['popup', 600, 600], ['popup', 1200, 600]]);
  assert.equal(app.created.length, 3);
  for (const [index, tab] of app.created.entries()) {
    const url = new URL(tab.url);
    assert.equal(url.origin + url.pathname, GLOBAL + '/goods/list');
    assert.equal(url.searchParams.get('wb_site_publish_worker'), String(index + 1));
    assert.equal(url.searchParams.get('wb_site_publish_run'), run.runId);
    assert.equal(tab.cookieStoreId, 'firefox-container-2');
    assert.equal((await call('STATUS', {}, tab.id)).ok, false);
    assert.equal((await call('WORKER_REGISTER', {}, tab.id)).ok, true);
  }
  assert(app.cookieReads.every(read => read.storeId === 'firefox-container-2'));
  const claims = await Promise.all(app.created.map(tab => call('WORKER_CLAIM', {}, tab.id)));
  assert.deepEqual(claims.map(claim => claim.id), ['4111', '4222', '4333']);
  for (const [index, tab] of app.created.entries()) {
    const id = claims[index].id;
    assert.equal((await call('WORKER_GATE', {id, phase: 'consult'}, tab.id)).permitted, true);
    assert.equal((await call('WORKER_GATE', {id, phase: 'consult'}, tab.id)).ok, false);
    assert.equal((await call('WORKER_REPORT', {id, ok: true}, tab.id)).ok, true);
  }
  assert.equal((await call('STATUS')).status.completed, 3);
  assert.deepEqual(app.saved[PENDING], []);
  assert.equal(app.saved['sitePublishSuccess.v1.12345.4333'], true);
});

test('US single route uses a global tab; dry run keeps a single global window and writes no history', async () => {
  const single = coordinator({origin: US});
  const {run} = await single.start(['4111', '4222'], {config: {concurrency: 1, windowMode: 'tabs'}});
  assert.equal(run.single, false);
  assert.equal(single.created[0].active, false);
  assert.equal(new URL(single.created[0].url).origin, GLOBAL);

  const dry = coordinator({origin: US});
  const {run: rehearsal, call} = await dry.start(['4111', '4222'], {dryRun: true});
  assert.equal(rehearsal.single, false);
  assert.equal(dry.created.length, 1);
  const tab = dry.created[0];
  assert.equal(new URL(tab.url).origin, GLOBAL);
  assert.equal((await call('WORKER_REGISTER', {}, tab.id)).dryRun, true);
  assert.equal((await call('WORKER_CLAIM', {}, tab.id)).id, '4111');
  assert.equal((await call('WORKER_GATE', {id: '4111', phase: 'consult'}, tab.id)).ok, false);
  await call('WORKER_REPORT', {id: '4111', ok: true}, tab.id);
  assert.equal((await call('STATUS')).status.done, true);
  assert.equal(dry.tabs.has(tab.id), true);
  assert.deepEqual(dry.saved, {});
});

test('missing and different global shops block preview and start, and switching a worker shop blocks consult', async () => {
  const app = coordinator({origin: US});
  for (const [shop, error] of [['', /尚未登录 Temu 全球站/], ['77777', /不是同一家店铺/]]) {
    app.shops.set(GLOBAL, shop);
    const data = {ids: ['4111'], mallId: '12345'};
    assert.match((await app.send('PREVIEW', data)).error, error);
    assert.match((await app.send('START', data)).error, error);
    assert.equal((await app.send('PREVIEW', {...data, historyOnly: true})).ok, true);
  }
  assert.equal(app.created.length, 0);
  app.shops.set(GLOBAL, '12345');
  const {call} = await app.start(['4111'], {config: {concurrency: 1}});
  const worker = app.created[0].id;
  await call('WORKER_REGISTER', {}, worker);
  await call('WORKER_CLAIM', {}, worker);
  app.shops.set(GLOBAL, '77777');
  assert.equal((await call('WORKER_GATE', {id: '4111', phase: 'consult'}, worker)).stop, true);
  assert.equal(app.saved[PENDING], undefined);
});

test('history keys are shop-scoped, repeat is opt-in, and pending survives restart even with repeat enabled', async () => {
  const app = coordinator();
  const {call} = await app.start(['4111']);
  await call('WORKER_CLAIM');
  await call('WORKER_GATE', {id: '4111', phase: 'consult'});
  await call('WORKER_REPORT', {id: '4111', ok: true});
  assert.deepEqual((await app.send('PREVIEW', {ids: ['4111']})).known, ['4111']);
  const second = await app.start(['4111'], {config: {skipCompleted: false}});
  assert.equal((await second.call('WORKER_CLAIM')).id, '4111');
  assert.equal((await second.call('WORKER_GATE', {id: '4111', phase: 'consult'})).permitted, true);
  await second.call('WORKER_REPORT', {id: '4111', ok: false});
  const restarted = coordinator({saved: app.saved});
  assert.deepEqual((await restarted.send('PREVIEW', {ids: ['4111'], config: {skipCompleted: false}})).blocked, ['4111']);
  assert.equal((await restarted.send('HISTORY_READ')).completedCount, 1);

  restarted.shops.set(GLOBAL, '77777');
  assert.deepEqual((await restarted.send('PREVIEW', {ids: ['4111']})).ids, ['4111']);
  assert.equal((await restarted.send('HISTORY_READ')).completedCount, 0);
  assert.deepEqual((await restarted.send('HISTORY_READ')).pendingIds, []);
  assert.match((await restarted.send('CLEAR_HISTORY', {mallId: '12345'})).error, /店铺已变化/);
  assert.equal((await restarted.send('CLEAR_HISTORY', {mallId: '77777'})).ok, true);
  assert.equal((await restarted.send('CLEAR_PENDING', {mallId: '77777'})).ok, true);
  assert.equal(restarted.saved['sitePublishSuccess.v1.12345.4111'], true);
  assert.equal(restarted.saved[PENDING].length, 1);
  restarted.shops.set(GLOBAL, '12345');
  assert.equal((await restarted.send('CLEAR_PENDING', {mallId: '12345'})).ok, true);
  assert.deepEqual((await restarted.send('PREVIEW', {ids: ['4111'], config: {skipCompleted: false}})).ids, ['4111']);
});

test('pre-consult limit waits 3/6/10 seconds, auto-resumes, and safely stops after six limits', async () => {
  const app = coordinator();
  const {call} = await app.start(['4111']);
  for (const [index, cooldown] of [3000, 6000, 10000, 10000, 10000, 0].entries()) {
    assert.equal((await call('WORKER_CLAIM')).id, '4111');
    const {status} = await call('WORKER_REPORT', {id: '4111', ok: false, code: 'rateLimited'});
    if (index === 5) {
      assert.equal(status.done, true);
      assert.match(status.reason, /限流 6 次/);
      assert.deepEqual(status.remainingIds, ['4111']);
    } else {
      assert(status.cooldownMs > cooldown - 100 && status.cooldownMs <= cooldown);
      assert.equal((await call('WORKER_CLAIM')).paused, true);
      app.advance(cooldown + 50);
      assert.equal((await call('WORKER_PING')).paused, false);
    }
  }
  assert.equal(app.saved[PENDING], undefined);
});

test('a worker retires after three failures and five consecutive failures halt concurrent dispatch', async () => {
  const app = coordinator();
  const {call} = await app.start(['4111', '4222', '4333', '4444', '4555', '4666']);
  const [first, second] = app.created.map(tab => tab.id);
  for (const tab of app.created) await call('WORKER_REGISTER', {}, tab.id);
  let status;
  for (const worker of [first, first, first, second, second]) {
    const {id} = await call('WORKER_CLAIM', {}, worker);
    ({status} = await call('WORKER_REPORT', {id, ok: false}, worker));
    if (status.failed === 3) assert(app.removed.includes(first));
  }
  assert.match(status.reason, /连续失败 5 次/);
  assert.deepEqual(status.remainingIds, ['4666']);
  assert.equal(status.done, true);
});

test('orphan sweep removes only site-publish worker tabs and retains a completed dry-run window', async () => {
  const worker = GLOBAL + '/goods/list?wb_site_publish_worker=1&wb_site_publish_run=orphan';
  const app = coordinator({extraTabs: [
    {id: 2, url: worker}, {id: 3, url: worker + '&wb_site_publish_dry_complete=1'},
    {id: 4, url: GLOBAL + '/goods/list?wb_delist_worker=1'}, {id: 5, url: GLOBAL + '/goods/list'}
  ]});
  await app.sweep();
  assert.deepEqual(app.removed, [2]);
  assert.equal((await app.send('PREVIEW', {ids: ['4111']}, 4)).ok, false);
});

const fixtureHtml = `<!doctype html><html><body>
  <aside class="sidebar"><button id="sidebar">客服中心</button><button id="sidebar-exact">客服</button></aside>
  <header><button id="top-service">客服</button></header>
  <form id="native-search"><input placeholder="原生查询"><button type="button">查询</button></form>
  <section id="contact" role="dialog" hidden><h2>官方客服</h2><button>联系官方客服</button></section>
  <section id="chat" data-chat class="chat-panel" hidden>
    <h2>官方客服 官方</h2>
    <div id="messages">
      <p data-message>商品下架</p>
      <p data-message>历史消息：系统繁忙</p>
      <div class="bubble"><a href="#" id="old-delisting">发商品</a></div>
      <p data-message>商品发布到站点</p>
    </div>
    <button id="tools">自助工具</button>
    <textarea placeholder="请输入消息"></textarea><button id="send">发送</button>
  </section>
  <div id="tools-menu" role="menu" hidden><button>商品发布到站点</button><button>商品下架</button></div>
  <section id="search" role="dialog" hidden>
    <button id="close-search" aria-label="关闭">×</button>
    <input placeholder="请输入完整SKC ID"><button id="query">查询</button>
    <div id="results"></div>
    <div id="empty" hidden>暂无相关商品</div>
    <div id="loading" role="progressbar" hidden>查询中</div>
  </section>
  <section id="wrong" role="dialog" hidden><h3>发送下架商品信息</h3>
    <button id="close-wrong" aria-label="关闭">×</button><button>申请下架</button>
  </section>
  <div id="toast" role="alert" hidden></div>
</body></html>`;

async function fixture(browser, app, tabId, options = {}) {
  const context = await browser.newContext({viewport: options.viewport});
  const page = await context.newPage();
  await context.route('https://**.temu.com/**', route => route.fulfill({
    status: 200, contentType: 'text/html; charset=utf-8', body: fixtureHtml
  }));
  await page.exposeFunction('mockMessage', async message => {
    if (message.type === 'WB_SLEEP') return {ok: true};
    const {type, ...data} = message;
    return app.send(type.slice(prefix.length), data, tabId);
  });
  await page.goto(app.tabs.get(tabId).url);
  await page.evaluate(({expire = false, missing = '', failure = '', closureOnly = '', wrongFirst = false, fallback = false,
    keepOpen = [], emptyIds = [], unmatched = ''}) => {
    const steps = [];
    const consulted = [];
    const queried = [];
    const sends = [];
    const replies = [];
    window.fixture = {steps, consulted, queried, sends, replies, nativeQueries: 0, queryTimes: [], consultTimes: []};
    window.chrome = {runtime: {
      id: 'test-extension', getManifest: () => ({version: '0.33.0'}),
      sendMessage: async message => {
        sends.push(message);
        const response = await window.mockMessage(message);
        replies.push(message.type);
        return response;
      }
    }, storage: {onChanged: {addListener() {}}, local: {get: async () => ({}), set: async () => {}}}};
    window.confirm = () => true;
    document.cookie = 'mallid=12345';
    const get = id => document.getElementById(id);
    const input = get('search').querySelector('input');
    let commandCount = 0;
    let clicks = 0;
    get('native-search').querySelector('button').onclick = () => { window.fixture.nativeQueries++; };
    for (const id of ['sidebar', 'sidebar-exact']) get(id).onclick = () => steps.push('sidebar');
    get('top-service').onclick = () => { steps.push('客服'); get('contact').hidden = false; };
    get('contact').querySelector('button').onclick = () => {
      steps.push('联系官方客服'); get('contact').hidden = true; get('chat').hidden = false;
    };
    get('old-delisting').onclick = event => {
      event.preventDefault(); steps.push('旧下架链接'); get('wrong').hidden = false;
    };
    get('close-wrong').onclick = () => { steps.push('关闭下架弹窗'); get('wrong').hidden = true; };
    get('close-search').onclick = () => { steps.push('关闭搜索'); get('search').hidden = true; };
    function issueCommand(channel) {
      commandCount++;
      const number = commandCount;
      steps.push(channel);
      get('tools-menu').hidden = true;
      const link = document.createElement('a');
      link.href = '#';
      link.textContent = '发商品';
      link.onclick = event => {
        event.preventDefault();
        clicks++;
        if (wrongFirst && number === 1) { get('wrong').hidden = false; return; }
        if (expire && number === 1 && clicks >= 3) { steps.push('催加站链接过期'); return; }
        steps.push('发商品');
        get('search').hidden = false;
      };
      const bubble = document.createElement('p');
      bubble.textContent = '请发送商品信息给客服，可以更快为您处理哦。';
      bubble.append(link);
      get('messages').append(bubble);
    }
    if (fallback) get('tools').hidden = true;
    get('tools').onclick = () => { steps.push('自助工具'); get('tools-menu').hidden = false; };
    get('tools-menu').firstElementChild.onclick = () => issueCommand('商品发布到站点');
    get('send').onclick = () => issueCommand('发送：' + get('chat').querySelector('textarea').value);
    function row(id) {
      const card = document.createElement('article');
      const badge = document.createElement('span');
      badge.textContent = 'SKC ID: ' + id;
      const action = document.createElement('button');
      action.textContent = '咨询';
      action.onclick = () => {
        consulted.push(id);
        window.fixture.consultTimes.push(performance.now());
        if (keepOpen.includes(id)) {
          if (id === keepOpen[0]) {
            get('toast').textContent = '请勿重复咨询';
            get('toast').hidden = false;
          }
          return;
        }
        if (id === failure) {
          get('query').disabled = true;
          input.disabled = true;
          setTimeout(() => {
            get('toast').textContent = '咨询失败';
            get('toast').hidden = false;
          }, 400);
          return;
        }
        get('search').hidden = true;
        if (id === closureOnly) return;
        const message = document.createElement('p');
        message.setAttribute('data-message', '');
        message.textContent = 'SKC ID: ' + id;
        get('messages').append(message);
      };
      card.append(badge, action);
      return card;
    }
    get('query').onclick = () => {
      const id = input.value;
      queried.push(id);
      window.fixture.queryTimes.push(performance.now());
      get('empty').hidden = true;
      get('loading').hidden = false;
      // Previous results stay visible until the new query resolves.
      setTimeout(() => {
        get('results').replaceChildren(row('1' + id));
        if (id === missing || emptyIds.includes(id)) get('empty').hidden = false;
        else if (id !== unmatched) get('results').append(row(id));
        get('loading').hidden = true;
      }, 150);
    };
  }, options);
  if (options.nativeEmpty) {
    await page.evaluate(() => {
      const form = document.querySelector('#native-search');
      form.querySelector('input').placeholder = '请输入SKC ID';
      form.insertAdjacentHTML('beforeend', '<button type="button" class="clear">×</button>');
      form.querySelector('button').addEventListener('click', () => {
        form.querySelector('div')?.remove();
        form.insertAdjacentHTML('beforeend', '<div>暂无数据</div>');
      });
    });
  }
  if (options.toolbox) {
    await page.addScriptTag({path: EXT + 'workbench-panel-drag.js'});
    await page.addScriptTag({path: EXT + 'workbench-panel-manager.js'});
  }
  await page.addScriptTag({path: EXT + 'site-publish-assistant.js'});
  await page.addScriptTag({path: EXT + 'enter-query.js'});
  return {page, close: () => context.close()};
}

async function withChrome(callback) {
  const browser = await chromium.launch({
    executablePath: process.env.WORKBENCH_TEST_CHROME || path.resolve('runtime/gpt-chrome/chrome-win64/chrome.exe'),
    headless: true
  });
  try { await callback(browser); } finally { await browser.close(); }
}

async function startPanel(page, ids, dryRun = false, concurrency = 1, retry = 0) {
  await page.locator('#wbSitePublishRoot [data-act="show"]').click();
  await page.locator('#wbsp-ids').fill(ids.join('\n'));
  await page.locator('#wbsp-concurrency').fill(String(concurrency));
  await page.locator('#wbsp-delay').fill('0');
  await page.locator('#wbsp-retry').fill(String(retry));
  await page.locator('#wbsp-dry-run').setChecked(dryRun);
  await page.locator('#wbSitePublishRoot [data-act="start"]').click();
}

async function waitForCompletion(page) {
  await page.waitForFunction(() =>
    document.querySelector('#wbSitePublishRoot [data-role="status-text"]').textContent.includes('处理完成'));
  return page.evaluate(() => window.fixture);
}

test('640px goods list filters never take the place of the customer service SKC popup', async () => {
  await withChrome(async browser => {
    const {page} = await fixture(browser, coordinator(), 1);
    await page.setViewportSize({width: 640, height: 800});
    assert.equal(new URL(page.url()).pathname, '/goods/list');
    await page.evaluate(() => {
      const form = document.querySelector('#native-search');
      form.querySelector('input').placeholder = '请输入SKC ID';
      form.insertAdjacentHTML('beforeend', '<button type="button" class="clear">×</button><table><tr><td hidden>暂无数据</td></tr></table>');
      form.querySelector('.clear').onclick = () => window.fixture.steps.push('清空筛选');
      form.querySelector('button').addEventListener('click', () => { form.querySelector('td').hidden = false; });
    });
    await startPanel(page, ['574510702238', '573860520141']);
    const result = await waitForCompletion(page);
    assert.equal(result.nativeQueries, 0);
    assert.equal(await page.locator('#native-search input').inputValue(), '');
    assert.deepEqual(result.steps, ['客服', '联系官方客服', '自助工具', '商品发布到站点', '发商品', '发商品']);
    assert.deepEqual(result.consulted, ['574510702238', '573860520141']);
  });
});

test('chat-dialog history with a delisting title and close button is left intact', async () => {
  await withChrome(async browser => {
    const {page} = await fixture(browser, coordinator(), 1);
    await page.evaluate(() => {
      document.querySelector('#chat').hidden = false;
      const messages = document.querySelector('#messages');
      messages.insertAdjacentHTML('beforeend',
        '<div class="chat-dialog"><span>发送下架商品信息</span><button>×</button>申请下架</div>');
      messages.querySelector('button').onclick = () => window.fixture.steps.push('关闭历史');
    });
    await startPanel(page, ['578933861948']);
    const result = await waitForCompletion(page);
    assert.deepEqual(result.steps, ['自助工具', '商品发布到站点', '发商品']);
    assert.deepEqual(result.consulted, ['578933861948']);
  });
});

test('unusable SKC fields and multi-field filter dialogs cannot intercept a search', async () => {
  await withChrome(async browser => {
    const {page} = await fixture(browser, coordinator(), 1);
    await page.evaluate(() => {
      document.querySelector('#chat').hidden = false;
      const decoys = [
        '<input readonly placeholder="请输入完整SKC ID">',
        '<input disabled placeholder="请输入SKC ID">',
        '<input placeholder="请输入SKC ID"><input><input>',
        '<div class="goods-filter"><input placeholder="请输入SKC ID"></div>'
      ];
      for (const fields of decoys) {
        const dialog = document.createElement('section');
        dialog.setAttribute('role', 'dialog');
        dialog.innerHTML = fields + '<button>查询</button><button>×</button>';
        dialog.onclick = () => window.fixture.steps.push('误点');
        document.body.prepend(dialog);
      }
    });
    await startPanel(page, ['4333']);
    const result = await waitForCompletion(page);
    assert.deepEqual(result.steps, ['自助工具', '商品发布到站点', '发商品']);
    assert.deepEqual(result.consulted, ['4333']);
  });
});

test('Beast MDL search stays open after a miss and never clicks the SVG or input clear icon', async () => {
  await withChrome(async browser => {
    const {page} = await fixture(browser, coordinator(), 1, {missing: '4333'});
    await page.evaluate(() => {
      const dialog = document.querySelector('#search');
      dialog.removeAttribute('role');
      dialog.className = 'MDL_container';
      dialog.style.position = 'relative';
      document.querySelector('#close-search').remove();
      document.querySelector('#query').textContent = '搜索';
      const input = dialog.querySelector('input');
      input.insertAdjacentHTML('afterend', '<button hidden class="IPT_clear close">×</button>');
      input.oninput = () => { input.nextElementSibling.hidden = false; };
      input.nextElementSibling.onclick = () => window.fixture.steps.push('清空输入');
      dialog.insertAdjacentHTML('beforeend', `<svg data-testid="beast-core-icon-close" width="18" height="18"
        style="position:absolute;top:0;right:0"><path d="M0 0L18 18"/></svg>`);
      dialog.querySelector('svg').addEventListener('click', () => {
        window.fixture.steps.push('关闭 SVG');
        dialog.hidden = true;
      });
    });
    await startPanel(page, ['4333', '4444']);
    const result = await waitForCompletion(page);
    assert.deepEqual(result.steps.slice(4), ['发商品']);
    assert.deepEqual(result.consulted, ['4444']);
    assert.match(await page.locator('#wbSitePublishRoot [data-role="log"]').textContent(), /未查到 SKC 4333（暂无相关商品）/);
  });
});

test('a stuck search preserves the missing SKC and waits past an old empty state on reuse', async () => {
  await withChrome(async browser => {
    const {page} = await fixture(browser, coordinator(), 1, {missing: '4333'});
    await page.evaluate(() => {
      document.querySelector('#close-search').onclick = () => window.fixture.steps.push('关闭无效');
      const query = document.querySelector('#query');
      const original = query.onclick;
      query.onclick = () => {
        if (window.fixture.queried.length === 0) return original();
        // No loading indicator. The same empty node stays on screen until the response.
        setTimeout(original, 1150);
      };
    });
    await startPanel(page, ['4333', '4444']);
    const result = await waitForCompletion(page);
    assert.match(await page.locator('#wbSitePublishRoot [data-role="log"]').textContent(), /未查到 SKC 4333（暂无相关商品）/);
    assert.deepEqual(result.steps.slice(4), ['发商品']);
    assert.deepEqual(result.consulted, ['4444']);
  });
});

test('unchanged empty results settle without a spinner and leave every close control untouched', async () => {
  await withChrome(async browser => {
    const {page} = await fixture(browser, coordinator(), 1);
    await page.evaluate(() => {
      const dialog = document.querySelector('#search');
      document.querySelector('#empty').hidden = false;
      document.querySelector('#query').onclick = () => window.fixture.queried.push(dialog.querySelector('input').value);
      dialog.insertAdjacentHTML('beforeend', `<button id="first-close">
        <svg data-testid="beast-core-modal-icon-close" width="20" height="20"></svg></button>`);
      document.querySelector('#first-close').onclick = () => window.fixture.steps.push('首次关闭无效');
      dialog.querySelector('input').insertAdjacentHTML('afterend', '<button id="adjacent">×</button>');
      document.querySelector('#adjacent').onclick = () => window.fixture.steps.push('误清空');
    });
    await startPanel(page, ['4333']);
    const result = await waitForCompletion(page);
    assert.deepEqual(result.steps.slice(4), ['发商品']);
    assert.deepEqual(result.queried, ['4333']);
    assert.deepEqual(result.consulted, []);
    assert.match(await page.locator('#wbSitePublishRoot [data-role="log"]').textContent(), /未查到 SKC 4333（暂无相关商品）/);
  });
});

test('duplicate and silent consultations reuse one search and ignore an old exact row for the next SKC', async () => {
  await withChrome(async browser => {
    const app = coordinator();
    const ids = ['6111', '16111', '161112'];
    const {page} = await fixture(browser, app, 1, {keepOpen: ids.slice(0, 2)});
    await page.evaluate(() => {
      const query = document.querySelector('#query');
      const original = query.onclick;
      query.onclick = () => {
        if (window.fixture.queried.length !== 1) return original();
        // The first response also contained 16111. Do not consult it while the new request is starting.
        document.querySelector('#results button').onclick = () => window.fixture.steps.push('误点旧行');
        setTimeout(original, 700);
      };
    });
    await startPanel(page, ids);
    const result = await waitForCompletion(page);
    assert.deepEqual(result.steps.slice(4), ['发商品']);
    assert.deepEqual(result.queried, ids);
    assert.deepEqual(result.consulted, ids);
    assert(result.queryTimes[1] - result.consultTimes[0] < 2000);
    assert(result.queryTimes[2] - result.consultTimes[1] < 1200);
    assert.deepEqual(app.saved[PENDING], []);
    assert.deepEqual(app.saved[HISTORY].filter(item => item.ok).map(item => item.id).sort(), [...ids].sort());
  });
});

test('six empty or unmatched SKCs skip once each with retries enabled and the seventh is consulted', async () => {
  await withChrome(async browser => {
    const app = coordinator();
    const ids = ['5401', '5402', '5403', '5404', '5405', '5406', '5407'];
    const {page} = await fixture(browser, app, 1, {emptyIds: ids.slice(0, 5), unmatched: ids[5]});
    await startPanel(page, ids, false, 1, 2);
    const result = await waitForCompletion(page);
    assert.deepEqual(result.steps.slice(4), ['发商品']);
    assert.deepEqual(result.queried, ids);
    assert.deepEqual(result.consulted, ['5407']);
    assert(result.queryTimes[6] - result.queryTimes[5] < 2600);
    const reports = result.sends.filter(entry => entry.type === prefix + 'WORKER_REPORT');
    assert.deepEqual(reports.filter(entry => entry.code === 'skipped').map(entry => entry.id), ids.slice(0, 6));
    assert.deepEqual(app.saved[PENDING], []);
    await page.locator('#wbSitePublishRoot [data-act="keep-failed"]').click();
    assert.equal(await page.locator('#wbsp-ids').inputValue(), ids.slice(0, 6).join('\n'));
  });
});

test('post-consult shop changes, disconnects and rate limits override a duplicate prompt and retain the lock', async () => {
  await withChrome(async browser => {
    for (const [code, prompt] of [['shopChanged', '检测到店铺已切换'], ['disconnected', '客服已断开'], ['rateLimited', '访问过于频繁']]) {
      const app = coordinator();
      const {page, close} = await fixture(browser, app, 1, {keepOpen: ['5201']});
      await page.evaluate(prompt => {
        document.querySelector('#results').addEventListener('click', () => {
          setTimeout(() => { document.querySelector('#toast').textContent = '咨询失败，' + prompt; }, 150);
        });
      }, prompt);
      await startPanel(page, ['5201', '5202']);
      await page.waitForFunction(() => window.fixture.replies.includes('SITE_PUBLISH_WORKER_REPORT'), null, {timeout: 5000});
      const result = await page.evaluate(() => window.fixture);
      const report = result.sends.find(item => item.type === 'SITE_PUBLISH_WORKER_REPORT');
      assert.equal(report.code, code);
      assert.deepEqual(result.consulted, ['5201']);
      assert.deepEqual(app.saved[PENDING].map(item => item.id), ['5201']);
      const {status} = await app.session(report.runId)('STATUS');
      assert.equal(code === 'rateLimited' ? status.paused : status.stopping, true);
      assert.deepEqual(status.remainingIds, ['5202']);
      await close();
    }
  });
});

test('three narrow workers process 29 SKCs once each without touching the goods list search', async () => {
  await withChrome(async browser => {
    const app = coordinator();
    const {page} = await fixture(browser, app, 1);
    const ids = Array.from({length: 29}, (_, index) => String(574510702238 + index));
    await startPanel(page, ids, false, 3);
    await page.waitForFunction(() => window.fixture.replies.includes('SITE_PUBLISH_START'));
    assert.equal(app.created.length, 3);
    const workers = await Promise.all(app.created.map(tab => fixture(browser, app, tab.id, {
      viewport: {width: 640, height: 800}, nativeEmpty: true
    })));
    await waitForCompletion(page);
    const results = await Promise.all(workers.map(worker => worker.page.evaluate(() => window.fixture)));
    assert.deepEqual(results.map(result => result.nativeQueries), [0, 0, 0]);
    assert.deepEqual(results.flatMap(result => result.queried).sort(), ids);
    assert.deepEqual(results.flatMap(result => result.consulted).sort(), ids);
    assert.deepEqual(app.saved[PENDING], []);
  });
});

test('five failures across three workers keep all 29 IDs available without flooding the log', async () => {
  await withChrome(async browser => {
    const app = coordinator();
    const {page} = await fixture(browser, app, 1);
    const ids = Array.from({length: 29}, (_, index) => String(574510702238 + index));
    await startPanel(page, ids, false, 3);
    await page.waitForFunction(() => window.fixture.replies.includes('SITE_PUBLISH_START'));
    assert.equal(app.created.length, 3);
    const runId = new URL(app.created[0].url).searchParams.get('wb_site_publish_run');
    const call = app.session(runId);
    for (const tab of app.created) await call('WORKER_REGISTER', {}, tab.id);
    for (const index of [0, 1, 2, 0, 1]) {
      const tab = app.created[index];
      const {id} = await call('WORKER_CLAIM', {}, tab.id);
      await call('WORKER_REPORT', {id, ok: false, message: `SKC ${id} 搜索小窗未打开`}, tab.id);
    }
    await page.locator('#wbSitePublishRoot [data-act="keep-failed"]').click();
    const log = await page.locator('#wbSitePublishRoot [data-role="log"]').textContent();
    assert.match(log, /连续失败 5 次/);
    for (const id of ids.slice(0, 5)) assert.ok(log.includes(`SKC ${id} 搜索小窗未打开`));
    assert.ok(!log.includes(ids.at(-1)));
    assert.deepEqual((await page.locator('#wbsp-ids').inputValue()).split('\n'), ids);
  });
});

test('Chrome follows the official self-help flow, validates each SKC and recovers an expired link', async () => {
  await withChrome(async browser => {
    const app = coordinator();
    const {page} = await fixture(browser, app, 1, {expire: true, missing: '4333', closureOnly: '4222'});
    await startPanel(page, ['4111', '4222', '4333', '4444']);
    await page.waitForFunction(() => document.querySelector('#wbSitePublishRoot [data-role="status-text"]').textContent.includes('处理完成'));
    const result = await page.evaluate(() => window.fixture);
    assert.deepEqual(result.queried, ['4111', '4222', '4333', '4444']);
    assert.deepEqual(result.consulted, ['4111', '4222', '4444']);
    assert.deepEqual(result.steps, ['客服', '联系官方客服', '自助工具', '商品发布到站点', '发商品', '发商品',
      '催加站链接过期', '自助工具', '商品发布到站点', '发商品']);
    const consultedGates = result.sends.filter(entry => entry.type === prefix + 'WORKER_GATE' && entry.phase === 'consult');
    assert.deepEqual(consultedGates.map(entry => entry.id), result.consulted);
    assert.match(await page.locator('#wbSitePublishRoot [data-role="log"]').textContent(), /未查到 SKC 4333（暂无相关商品）/);
    await page.waitForFunction(() => document.querySelector('#wbSitePublishRoot [data-role="history-info"]').textContent.includes('本店铺已催 3 个'));
    await page.locator('#wbSitePublishRoot [data-act="keep-failed"]').click();
    assert.equal(await page.locator('#wbsp-ids').inputValue(), '4333');
  });
});

test('Chrome US dry run preserves the global search and pressing Enter in panel fields avoids native query', async () => {
  await withChrome(async browser => {
    const app = coordinator({origin: US});
    const {page: owner} = await fixture(browser, app, 1);
    await startPanel(owner, ['5111', '5222'], true);
    await owner.waitForFunction(() => window.fixture.replies.includes('SITE_PUBLISH_START'));
    const [tab] = app.created;
    assert.equal(new URL(tab.url).origin, GLOBAL);
    const {page: worker} = await fixture(browser, app, tab.id);
    await worker.waitForFunction(() => document.getElementById('wbSitePublishWorker').textContent.includes('演练完成'));
    assert.equal(await worker.locator('#search').isVisible(), true);
    const result = await worker.evaluate(() => window.fixture);
    assert.deepEqual(result.queried, ['5111']);
    assert.deepEqual(result.consulted, []);
    assert.equal(result.sends.some(entry => entry.phase === 'consult'), false);
    assert(app.tabs.has(tab.id));
    assert.deepEqual(app.saved, {});
    tab.url = worker.url();
    await app.sweep();
    assert(app.tabs.has(tab.id));
    await owner.locator('#wbsp-delay').press('Enter');
    await owner.locator('#wbsp-ids').press('Enter');
    assert.equal(await owner.evaluate(() => window.fixture.nativeQueries), 0);
    await owner.locator('#native-search input').press('Enter');
    assert.equal(await owner.evaluate(() => window.fixture.nativeQueries), 1);
  });
});

test('Chrome closes the wrong product dialog, falls back to typing and releases a rejected consultation', async () => {
  await withChrome(async browser => {
    const app = coordinator();
    const {page} = await fixture(browser, app, 1, {wrongFirst: true, fallback: true, failure: '6111'});
    await startPanel(page, ['6111']);
    await page.waitForFunction(() => document.querySelector('#wbSitePublishRoot [data-role="status-text"]').textContent.includes('处理完成'));
    const result = await page.evaluate(() => window.fixture);
    assert.deepEqual(result.steps, ['客服', '联系官方客服', '发送：商品发布到站点', '关闭下架弹窗', '发送：商品发布到站点', '发商品']);
    assert.deepEqual(result.consulted, ['6111']);
    assert.equal(app.saved[HISTORY][0].ok, false);
    assert.deepEqual(app.saved[PENDING], []);
    assert.match(app.saved[HISTORY][0].message, /已跳过.*咨询失败/);
    assert.match(await page.locator('#wbSitePublishRoot [data-role="status-text"]').textContent(), /待核实 0/);
  });
});

test('Chrome toolbox reveals the independent turquoise assistant and global dry run stays on the current page', async () => {
  await withChrome(async browser => {
    const app = coordinator();
    const {page} = await fixture(browser, app, 1, {toolbox: true});
    const panel = page.locator('#wbSitePublishRoot');
    await page.waitForFunction(() => document.getElementById('wbSitePublishRoot').hasAttribute('data-wb-manager-hidden'));
    assert.equal(await panel.locator('[data-act="show"]').isVisible(), false);
    await page.locator('#wbPanelManager .fab').click();
    await page.locator('#wbPanelManager [data-key="sitePublish"]').check();
    await page.locator('#wbPanelManager .close').click();
    assert.equal(await panel.locator('[data-act="show"]').evaluate(button => getComputedStyle(button).backgroundColor), 'rgb(15, 118, 110)');
    await startPanel(page, ['7111', '7222'], true);
    assert.match(await panel.locator('header').textContent(), /商品批量催加站助手.*工作台版 0\.33\.0/);
    await page.waitForFunction(() => document.querySelector('#wbSitePublishRoot [data-role="status-text"]').textContent.includes('演练完成'));
    assert.equal(await page.locator('#search input').inputValue(), '7111');
    assert.deepEqual(await page.evaluate(() => window.fixture.consulted), []);
    assert.equal(app.created.length, 0);
  });
});

test('deleted-product top warning toast skips immediately without stalling on an unclosed popup', async () => {
  await withChrome(async browser => {
    const app = coordinator();
    const {page} = await fixture(browser, app, 1);
    await page.evaluate(() => {
      const query = document.querySelector('#query');
      const original = query.onclick;
      query.onclick = () => {
        const id = document.querySelector('#search input').value;
        if (id === '432787842169') {
          window.fixture.queried.push(id);
          window.fixture.queryTimes.push(Date.now());
          document.querySelector('#results').innerHTML = '';
          document.querySelector('#empty').hidden = true;
          const banner = document.createElement('div');
          banner.className = 'beast_hashed_warn_box';
          banner.style.cssText = 'position:fixed;top:48px;left:180px;padding:8px 14px;background:#fef3c7;z-index:9999;';
          banner.textContent = '商品已删除，暂不支持相关操作';
          document.body.appendChild(banner);
          setTimeout(() => banner.remove(), 1200);
          return;
        }
        return original();
      };
    });
    const startedAt = Date.now();
    await startPanel(page, ['432787842169', '432787842170']);
    const result = await waitForCompletion(page);
    const elapsed = Date.now() - startedAt;
    assert(elapsed < 2600, `expected instant toast skip, took ${elapsed}ms`);
    assert.deepEqual(result.queried, ['432787842169', '432787842170']);
    assert.deepEqual(result.consulted, ['432787842170']);
    assert.deepEqual(app.saved[PENDING], []);
    assert.match(await page.locator('#wbSitePublishRoot [data-role="log"]').textContent(), /商品已删除，暂不支持相关操作/);
  });
});

test('wedged unclosed search popup auto-dismisses, reopens fresh search, and succeeds on the next SKC', async () => {
  await withChrome(async browser => {
    const app = coordinator();
    const {page} = await fixture(browser, app, 1, {keepOpen: ['414278122271']});
    await page.evaluate(() => {
      let wedged = false;
      const closeBtn = document.querySelector('#close-search');
      const origClose = closeBtn.onclick;
      closeBtn.onclick = () => {
        wedged = false;
        window.fixture.steps.push('自动关闭卡死弹窗');
        return origClose();
      };
      const query = document.querySelector('#query');
      const original = query.onclick;
      document.querySelector('#results').addEventListener('click', (event) => {
        if (event.target.closest('button') && document.querySelector('#search input').value === '414278122271') {
          wedged = true;
        }
      }, true);
      query.onclick = () => {
        const id = document.querySelector('#search input').value;
        if (wedged) {
          window.fixture.queried.push(id + ':wedged');
          document.querySelector('#results').innerHTML = '';
          document.querySelector('#empty').hidden = true;
          return;
        }
        return original();
      };
    });
    await startPanel(page, ['414278122271', '414278122272']);
    const result = await waitForCompletion(page);
    assert.deepEqual(result.consulted, ['414278122271', '414278122272']);
    assert(result.steps.includes('自动关闭卡死弹窗'), `expected auto-dismiss step, got ${JSON.stringify(result.steps)}`);
    assert.deepEqual(app.saved[PENDING], []);
  });
});

