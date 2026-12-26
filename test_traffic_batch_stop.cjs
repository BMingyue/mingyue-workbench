const assert = require('node:assert/strict');
const {test} = require('node:test');
const {readFileSync} = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const {chromium} = require('./local_tools/dxm-uploader/_internal/playwright/driver/package');

const rulesSource = readFileSync(path.join(__dirname, 'browser_extension/traffic/rules.js'), 'utf8');
const adapterSource = readFileSync(path.join(__dirname, 'browser_extension/traffic/adapter.js'), 'utf8');
const scanSource = readFileSync(path.join(__dirname, 'browser_extension/traffic/scan-only.js'), 'utf8');
const runnerSource = readFileSync(path.join(__dirname, 'browser_extension/traffic/runner.js'), 'utf8');
const backgroundSource = readFileSync(path.join(__dirname, 'browser_extension/traffic-background.js'), 'utf8');
const target = 'https://agentseller-us.temu.com/main/flux-analysis';

test('stop matching is independent of an activity plan and rejects rows without 查看效果', () => {
  const context = vm.createContext({});
  vm.runInContext(rulesSource, context);
  const matched = context.TrafficRules.matchStopProduct({id:'1001', canStop:true});
  assert.equal(matched.ok, true);
  assert.equal(matched.reason, '当前商品存在流量加速关闭入口');
  assert.equal(context.TrafficRules.matchStopProduct({id:'1001', canStop:false}).ok, false);
  assert.equal(context.TrafficRules.matchStopProduct({id:'bad', canStop:true}).ok, false);
});

test('scan-only stop mode runs without plan and supports folded 查看效\\n果', async () => {
  const products = [
    {id:'1001', goodsId:'2001', key:'2001', title:'第一件', category:'类目', tags:[], canStop:true},
    {id:'1002', goodsId:'2002', key:'2002', title:'第二件', category:'类目', tags:[], canStop:false}
  ];
  const context = vm.createContext({
    document:{visibilityState:'visible'}, Date, setTimeout, clearTimeout,
    TrafficRules: undefined, TrafficDOM: undefined
  });
  vm.runInContext(rulesSource, context);
  const calls = [];
  context.TrafficDOM = {
    sleep: async () => {}, allowedPage: () => true, serverProblem: () => '', pauseUpdater: async () => true,
    restoreUpdater: async () => {}, loading: () => false, revealRows: async () => {}, refreshIdentities: async () => {},
    pageInfo: () => ({current:1,total:2,pageSize:2,last:true,expected:2,next:null}), products: () => products
  };
  vm.runInContext(scanSource, context);
  const summary = await context.TrafficScanOnly.run({mode:'stop',maxPages:2,timeoutMs:500,scanPageDelayMs:0}, {
    mode:'stop', allowCompletedRemoval:true, onPage: async ({items}) => calls.push(items), gate: async () => {}
  });
  assert.equal(summary.complete, true);
  assert.equal(calls[0][0].matched, true);
  assert.equal(calls[0][1].matched, false);
  assert.match(calls[0][1].reason, /关闭/);
});

test('adapter recognizes a folded 查看效\\n果 card and the 商品数据分析 stop drawer', async () => {
  const browser = await chromium.launch({headless:true, executablePath:process.env.WORKBENCH_TEST_CHROME || path.resolve('runtime/gpt-chrome/chrome-win64/chrome.exe')});
  try {
    const page = await browser.newPage({viewport:{width:375,height:640}});
    await page.setContent(`
      <table><tbody><tr data-testid="beast-core-table-body-tr">
        <td>商品一</td><td>流量增长中<br><a href="#">查看效<br>果</a></td><td>SPU ID: 1001</td>
      </tr></tbody></table>
      <div role="dialog" style="display:none"><h2>商品数据分析</h2><p>SPU ID: 1001</p><a>停止流量加速</a></div>`);
    await page.addScriptTag({content:rulesSource});
    await page.addScriptTag({content:adapterSource});
    const value = await page.evaluate(() => ({product:TrafficDOM.products()[0], drawer:!!TrafficDOM.stopDrawer()}));
    assert.equal(value.product.canStop, true);
    assert.equal(value.drawer, false);
    await page.locator('[role="dialog"]').evaluate(el => { el.style.display = 'block'; });
    assert.equal(await page.evaluate(() => !!TrafficDOM.stopDrawer()), true);
  } finally {
    await browser.close();
  }
});

function extract(from, to) {
  const start = runnerSource.indexOf(from);
  const end = runnerSource.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `${from} boundary`);
  return runnerSource.slice(start, end);
}

function stopProductHarness(action) {
  const product = {id:'1001',goodsId:'2001',key:'2001',title:'fixture',category:'类目',tags:[],canStop:true};
  const events = [], records = [];
  let ticks = 0;
  const drawer = {}, confirmation = {};
  const D = {
    refreshIdentities: async () => {}, products: () => [product],
    stopDrawer: () => drawer, drawer: () => drawer, stopConfirmation: () => ticks >= 3 && ticks < 4 ? confirmation : null,
    stopControl: () => drawer.stopDisabled ? null : {kind:'stop'}, stopTab: () => null,
    stopStatus: () => drawer.status || '进行中', disabled: () => drawer.stopDisabled === true,
    verifyIdentity: () => {}, control: () => ({kind:'view'}), click: element => {
      events.push(element.kind);
      if (element.kind === 'view') return;
      drawer.status = action === 'success' ? '已停止' : '进行中';
    }, hasVisibleSuccessNotice: () => ticks < 2,
    stopOutcomeTracker: () => ({arm:() => events.push('arm'), read:() => action === 'success' ? (ticks++ > 4 ? {kind:'success',message:'操作成功'} : null) : action === 'failure' ? (ticks++ > 4 ? {kind:'failed',message:'停止失败'} : null) : null, close:() => events.push('tracker-close')}),
    sleep: async () => { ticks++; },
  };
  const context = vm.createContext({
    state:{worker:false,step:''}, product, D, R:{matchStopProduct:() => ({ok:true})}, activeConfig:{timeoutMs:100,resultTimeoutMs:80},
    setStatus:() => {}, act:async element => D.click(element), waitFor:async fn => {
      const deadline = Date.now() + 150;
      while (Date.now() < deadline) { const result = fn(); if (result) return result; await D.sleep(1); }
      throw Error('结果等待超时');
    }, cleanupStop:async() => events.push('cleanup'), record:async(item,result,reason) => records.push({item,result,reason}), log:() => {},
    document:{dispatchEvent:() => {}}, KeyboardEvent: function () {}
  });
  vm.runInContext(extract('  async function stopProduct(product, options = {}) {', '\n  async function processProduct(product)'), context);
  return {context,events,records,product};
}

test('single-item success waits past the old toast, arms a fresh tracker, and cleans up', async () => {
  const h = stopProductHarness('success');
  await h.context.stopProduct(h.product);
  assert.deepEqual(h.records.map(item => item.result), ['success']);
  assert.ok(h.events.indexOf('arm') > h.events.indexOf('view'));
  assert.ok(h.events.includes('cleanup'));
});

test('failure toast and bounded timeout become per-item skips while the next item can run', async () => {
  for (const action of ['failure','timeout']) {
    const h = stopProductHarness(action);
    await h.context.stopProduct(h.product);
    assert.equal(h.records.length, 1);
    assert.equal(h.records[0].result, 'failed');
    assert.ok(h.events.includes('cleanup'));
  }
});

test('runner keeps the existing apply extraction boundaries and contains stop UI, CSV, and safety branches', () => {
  for (const marker of ['version = \'2.1.3\'', 'STOP_SCAN_LIMIT = 100', 'id="batchStop"', 'id="clearProtection"', 'protectionCount', 'async function clearConfirmedProtection', 'async function cleanupStop', 'async function waitForStopProduct', 'async function stopProduct(product, options = {})', 'taskKind:state.mode', '关闭成功', 'temu-批量关闭加速结果-']) {
    assert.ok(runnerSource.includes(marker), marker);
  }
  const boundaries = [
    ['updateSinglePending(', 'function populate('], ['checkSubmissionContext(', 'async function waitFor('],
    ['async function waitFor(', 'async function settle('], ['prepareWorkerSubmission(', 'async function applyOne('],
    ['async function applyOne(', 'async function applySingleCandidates('], ['async function processProduct(product)', 'async function run(mode)']
  ];
  for (const [from,to] of boundaries) assert.ok(runnerSource.indexOf(from) < runnerSource.indexOf(to));
  assert.doesNotMatch(runnerSource + readFileSync(path.join(__dirname,'browser_extension/traffic-background.js'),'utf8'), /backdrop-filter\s*:/);
});

test('background stop protocol accepts a task without a plan and does not apply protection filtering', () => {
  assert.match(backgroundSource, /taskKind === 'stop' \? \{\} : await chrome\.storage\.local\.get\(protectionKeys\)/);
  assert.match(backgroundSource, /if \(run\.taskKind === 'stop'\)/);
  assert.match(backgroundSource, /message\.mode === 'apply' \|\| message\.mode === 'scan' \|\| message\.mode === 'stop'/);
  assert.match(backgroundSource, /item\.canStop !== true/);
});

test('static and shrinking list pagination keep stop-specific de-duplication and continue after removals', () => {
  assert.match(scanSource, /stopMode=options\.mode==='stop'/);
  assert.match(scanSource, /if\(stopMode&&\(after\.total===0\|\|after\.current<startPage\)\)return summary\(true\)/);
  assert.match(scanSource, /if\(mutable&&after\.total<info\.total\)/);
  assert.match(scanSource, /seen\.add\(product\.key\)/);
});

test('two-lane stop reports failed items without halting and still keeps hard stop controls', () => {
  assert.match(backgroundSource, /if \(run\.taskKind === 'stop'\)/);
  assert.match(backgroundSource, /const stopResult = \['success', 'skipped'\]\.includes\(reported\) \? reported : 'failed'/);
  assert.match(backgroundSource, /TRAFFIC_PARALLEL_CONTROL.*action === 'stop'/s);
  assert.match(runnerSource, /if \(problem && state\.mode !== 'stop'\)/);
});

test('panel keeps the four Mingyue themes and narrow-screen stop layout', () => {
  const theme = readFileSync(path.join(__dirname, 'browser_extension/workbench-panel-theme.js'), 'utf8');
  for (const name of ['celadon-soft','parchment-warm','moon-ivory','ink-night']) assert.match(theme, new RegExp(name));
  assert.match(runnerSource, /@media\(max-width:380px\)/);
  assert.match(runnerSource, /\.stopAction\{width:100%/);
  assert.match(runnerSource, /关闭成功/);
  assert.match(runnerSource, /异常跳过/);
  assert.match(runnerSource, /temu-批量关闭加速结果-/);
});

test('real Chromium loads the stop runner, processes a two-page fixture, and exports results', async () => {
  const browser = await chromium.launch({headless:true, executablePath:process.env.WORKBENCH_TEST_CHROME || path.resolve('runtime/gpt-chrome/chrome-win64/chrome.exe')});
  try {
    const context = await browser.newContext({viewport:{width:375,height:640}, acceptDownloads:true});
    await context.route('https://agentseller-us.temu.com/**', route => route.fulfill({status:200,contentType:'text/html',body:'<!doctype html><html><body></body></html>'}));
    const page = await context.newPage();
    await page.goto(target, {waitUntil:'domcontentloaded'});
    await page.setContent(`
      <div id="fixture"></div><button id="next">下一页</button>
      <script>window.__fixturePage=1;window.__fixtureTotal=2;</script>`);
    await page.evaluate(() => { document.cookie = 'mallid=1; path=/'; });
    await page.addScriptTag({content:`window.chrome={runtime:{id:'fixture',sendMessage:async message=>{
      if(message.type==='WB_SLEEP')return {ok:true};
      if(message.type==='TRAFFIC_FETCH_WORKBENCH_PLAN')return {ok:false,error:'工作台活动计划接口失败'};
      if(message.trafficLock==='acquire')return {ok:true,mallId:'1'};
      if(message.trafficLock==='release'||message.trafficLock==='heartbeat')return {ok:true};
      if(message.type==='WORKBENCH_AUTO_STATUS')return {ok:true,enabled:false};
      if(message.type==='WORKBENCH_AUTO_ENABLE')return {ok:true,enabled:false};
      return {ok:true};},onMessage:{addListener(){}}},storage:{local:{get:async()=>(window.__localStorage || (window.__localStorage={
         trafficConfig:{markupCents:100,maxPages:2,delayMs:80,scanPageDelayMs:0,concurrency:1,windowMode:'tabs',timeoutMs:1000,resultTimeoutMs:500},
         trafficPending:[{id:'9901',key:'spu:9901'}],trafficConfirmedSuccess:[{id:'9902',key:'spu:9902',expiresAt:new Date(Date.now()+86400000).toISOString()}]
       })),set:async patch=>{Object.assign(window.__localStorage || {},patch);window.__storagePatch=patch;}},session:{get:async()=>({}),set:async()=>{},remove:async()=>{}}}};`});
    await page.addScriptTag({content:readFileSync(path.join(__dirname,'browser_extension/traffic/identity-reader.js'),'utf8')});
    await page.addScriptTag({content:rulesSource});
    await page.addScriptTag({content:adapterSource});
    await page.addScriptTag({content:scanSource});
    await page.evaluate(() => {
      const fixture = document.getElementById('fixture');
      const rows = {
        1: `<table><tbody><tr><td>正常商品</td><td>流量增长中 <a data-action="view">查看效果</a></td><td>SPU ID: 1001</td></tr></tbody></table>`,
        2: `<table><tbody><tr><td>已停商品</td><td>长期加速 <a data-action="view">查看效果</a></td><td>SPU ID: 1002</td></tr></tbody></table>`
      };
      const render = () => { fixture.innerHTML = rows[window.__fixturePage];
        fixture.querySelector('[data-action="view"]').onclick = () => {
          const id = window.__fixturePage === 1 ? '1001' : '1002';
          const drawer = document.createElement('div'); drawer.setAttribute('role','dialog'); drawer.innerHTML = `<button aria-label="关闭">×</button><h2>商品数据分析</h2><p>SPU ID: ${id}</p><p>SPU销量增长效果</p><p>流量加速状态：${id === '1002' ? '已停止' : '进行中'}</p>${id === '1001' ? '<button data-stop>停止流量加速</button>' : ''}`;
          document.body.append(drawer);
          drawer.querySelector('[aria-label="关闭"]').onclick = () => drawer.remove();
          drawer.querySelector('[data-stop]')?.addEventListener('click', () => {
            const confirmation = document.createElement('div'); confirmation.setAttribute('role','dialog'); confirmation.innerHTML = '<h2>确定停止流量加速吗?</h2><button data-confirm>停止</button><button>我再想想</button>'; document.body.append(confirmation);
            confirmation.querySelector('[data-confirm]').onclick = () => { confirmation.remove(); drawer.querySelector('[data-stop]')?.remove(); drawer.querySelector('p:nth-of-type(2)').textContent = '流量加速状态：已停止'; };
          });
        };
      };
      render();
      document.getElementById('next').onclick = () => { window.__fixturePage = 2; render(); };
      const D = TrafficDOM;
      D.pauseUpdater = async () => false; D.restoreUpdater = async () => {};
      D.refreshIdentities = async () => {}; D.loading = () => false; D.serverProblem = () => '';
      D.revealRows = async () => {}; D.scrollArea = () => null;
      D.pageInfo = () => ({current:window.__fixturePage,total:window.__fixtureTotal,pageSize:1,last:window.__fixturePage===2,expected:1,next:window.__fixturePage===1?document.getElementById('next'):null});
      D.firstPage = () => { window.__fixturePage=1; };
      const originalClick = D.click; D.click = element => { originalClick(element); };
    });
    await page.addScriptTag({content:readFileSync(path.join(__dirname,'browser_extension/workbench-panel-theme.js'),'utf8')});
    await page.addScriptTag({content:readFileSync(path.join(__dirname,'browser_extension/workbench-panel-drag.js'),'utf8')});
    await page.addScriptTag({content:runnerSource});
    await page.waitForFunction(() => document.querySelector('[data-traffic-assistant]')?.shadowRoot?.getElementById('batchStop'));
    await page.waitForFunction(() => document.querySelector('[data-traffic-assistant]')?.shadowRoot?.getElementById('clearProtection'));
    const protectionBefore = await page.evaluate(() => {
      const root = document.querySelector('[data-traffic-assistant]').shadowRoot;
      return {count:root.getElementById('protectionCount').textContent, disabled:root.getElementById('clearProtection').disabled};
    });
    assert.equal(protectionBefore.count, '1');
    assert.equal(protectionBefore.disabled, false);
    await page.evaluate(() => document.querySelector('[data-traffic-assistant]').shadowRoot.getElementById('clearProtection').click());
    await page.waitForFunction(() => window.__storagePatch?.trafficConfirmedSuccess?.length === 0);
    const protectionAfter = await page.evaluate(() => ({
      count:document.querySelector('[data-traffic-assistant]').shadowRoot.getElementById('protectionCount').textContent,
      pending:window.__storagePatch?.trafficPending
    }));
    assert.equal(protectionAfter.count, '0');
    assert.equal(protectionAfter.pending, undefined);
    for (const preset of ['celadon-soft','parchment-warm','moon-ivory','ink-night']) {
      const bounds = await page.evaluate(theme => {
        const host = document.querySelector('[data-traffic-assistant]'); host.dataset.moonUi='traffic'; host.dataset.moonPreset=theme;
        const button = host.shadowRoot.getElementById('batchStop'); const rect = button.getBoundingClientRect();
        return {width:rect.width,height:rect.height,right:rect.right,bottom:rect.bottom,viewport:[innerWidth,innerHeight]};
      }, preset);
      assert.ok(bounds.width > 0 && bounds.height > 0, preset);
      assert.ok(bounds.right <= bounds.viewport[0] && bounds.bottom <= bounds.viewport[1], preset + ' overflow');
    }
    const panel = page.locator('[data-traffic-assistant]').locator('xpath=.');
    await page.evaluate(() => document.querySelector('[data-traffic-assistant]').shadowRoot.getElementById('concurrency').value = '1');
    await page.evaluate(() => document.querySelector('[data-traffic-assistant]').shadowRoot.getElementById('delayMs').value = '80');
    await page.evaluate(() => document.querySelector('[data-traffic-assistant]').shadowRoot.getElementById('batchStop').click());
    await page.waitForFunction(() => /处理完成|已停止|任务已停止/.test(document.querySelector('[data-traffic-assistant]')?.shadowRoot?.getElementById('status')?.textContent || ''), null, {timeout:15000});
    const state = await page.evaluate(() => ({
      status:document.querySelector('[data-traffic-assistant]').shadowRoot.getElementById('status').textContent,
      records:globalThis.__temuTrafficAssistant.state.records,
      pending:window.__storagePatch?.trafficPending,
      success:window.__storagePatch?.trafficConfirmedSuccess
    }));
    assert.match(state.status, /处理完成|已停止|任务已停止/);
    assert.ok(state.records.length >= 2, JSON.stringify(state));
    const download = page.waitForEvent('download');
    await page.evaluate(() => document.querySelector('[data-traffic-assistant]').shadowRoot.getElementById('exportResults').click());
    assert.match((await download).suggestedFilename(), /^temu-批量关闭加速结果-/);
  } finally { await browser.close(); }
});

test('real VM coordinator accepts two-lane stop successes without prepare and keeps apply strict', async () => {
  const tabs = new Map([[1,{id:1,windowId:1,url:target,status:'complete'}]]);
  const local = {trafficPending:[{id:'9001',key:'spu:9001'}],trafficConfirmedSuccess:[{id:'1001',key:'2001',expiresAt:new Date(Date.now()+86400000).toISOString()},{id:'9002',key:'spu:9002',expiresAt:new Date(Date.now()+86400000).toISOString()}]};
  const session = {}; const listeners = {}; let nextTab = 1;
  const select = (data, keys) => Object.fromEntries([keys].flat().map(key => [key, structuredClone(data[key])]));
  const chrome = {
    runtime:{id:'vm-stop',onMessage:{addListener:fn => { listeners.message = fn; }}},
    storage:{session:{get:async keys=>select(session,keys),set:async patch=>Object.assign(session,structuredClone(patch)),remove:async key=>delete session[key]},local:{get:async keys=>select(local,keys),set:async patch=>Object.assign(local,structuredClone(patch))}},
    tabs:{query:async()=>[...tabs.values()],get:async id=>tabs.get(id),create:async ({url,windowId})=>{const tab={id:++nextTab,windowId:windowId||1,url,status:'complete'};tabs.set(tab.id,tab);return tab;},remove:async id=>tabs.delete(id),sendMessage:async()=>{},onRemoved:{addListener(){}},onUpdated:{addListener(){}}},
    windows:{create:async ({tabId})=>({id:1,tabs:[tabs.get(tabId)]})},
    scripting:{executeScript:async()=>[{result:{left:0,top:0,width:1200,height:800}}]}
  };
  const context = vm.createContext({chrome,URL,Date,setTimeout,clearTimeout,wbSellerIdentity:async()=>({current_mall_id:'1',store_name:'fixture'}),wbSellerMallCookie:async()=> '1',wbAutoCall:async()=>({matches:true})});
  vm.runInContext(rulesSource + '\n' + backgroundSource, context);
  const send = (message, tab) => new Promise(resolve => listeners.message({...message,runId:'vm-stop-run-1'},{id:'vm-stop',tab:tab || tabs.get(1),frameId:0},resolve));
  const config = {mode:'stop',markupCents:100,maxPages:2,delayMs:80,scanPageDelayMs:0,concurrency:2,windowMode:'tabs',timeoutMs:1000,resultTimeoutMs:500};
  const candidates = ['1001','1002','1003','1004'].map((id,index)=>({id,goodsId:String(2001+index),key:String(2001+index),title:'fixture',category:'fixture',tags:[],page:1,canStop:true}));
  assert.equal((await send({trafficLock:'acquire',mode:'stop'})).ok,true);
  const started = await send({type:'TRAFFIC_PARALLEL_START',taskKind:'stop',config,candidates,concurrency:2,windowMode:'tabs',mallId:'1'});
  assert.equal(started.ok,true);
  await new Promise(resolve => setTimeout(resolve,20));
  const workers = [...tabs.values()].filter(tab=>tab.id!==1);
  assert.equal(workers.length,2);
  for (const tab of workers) { assert.equal((await send({type:'TRAFFIC_WORKER_REGISTER'},tab)).ok,true); assert.equal((await send({type:'TRAFFIC_WORKER_READY'},tab)).ok,true); }
  const claims = await Promise.all(workers.map(tab=>send({type:'TRAFFIC_WORKER_CLAIM'},tab)));
  assert.ok(claims.every(item=>item.state==='claimed'));
  const before = structuredClone(local);
  const stopResults = [['success','failed'],['success','skipped']];
  for (const [index,tab] of workers.entries()) for (const [itemIndex,item] of claims[index].candidates.entries()) {
    const reply = await send({type:'TRAFFIC_WORKER_REPORT',key:item.key,result:stopResults[index][itemIndex],reason:'真实 VM 单件回报'},tab);
    assert.equal(reply.ok,true,JSON.stringify(reply));
  }
  for (let i=0;i<20;i++) { const status=await send({type:'TRAFFIC_PARALLEL_STATUS'}); if(status.status?.phase==='finished') break; await new Promise(resolve=>setTimeout(resolve,10)); }
  const finished = (await send({type:'TRAFFIC_PARALLEL_STATUS'})).status;
  assert.equal(finished.phase,'finished');
  assert.equal(finished.records.filter(item => item.result === 'success').length,2);
  assert.equal(finished.records.filter(item => item.result === 'failed').length,1);
  assert.equal(finished.records.filter(item => item.result === 'skipped').length,1);
  assert.deepEqual(local.trafficPending, before.trafficPending);
  assert.deepEqual(local.trafficConfirmedSuccess, [before.trafficConfirmedSuccess[1]]);
  await send({trafficLock:'release'});

  const second = await send({trafficLock:'acquire',mode:'stop'});
  assert.equal(second.ok,true);
  const startedAgain = await send({type:'TRAFFIC_PARALLEL_START',taskKind:'stop',config,candidates,concurrency:2,windowMode:'tabs',mallId:'1'});
  assert.equal(startedAgain.ok,true);
  await new Promise(resolve=>setTimeout(resolve,20));
  const newWorkers=[...tabs.values()].filter(tab=>tab.id!==1);
  for(const tab of newWorkers){await send({type:'TRAFFIC_WORKER_REGISTER'},tab);await send({type:'TRAFFIC_WORKER_READY'},tab);}
  const terminalReply=await send({type:'TRAFFIC_WORKER_REPORT',result:'fatalServer',terminal:true,reason:'切店'},newWorkers[0]);
  assert.equal(terminalReply.continueRun,false);
  assert.equal((await send({type:'TRAFFIC_PARALLEL_STATUS'})).status.phase,'finished');

  await send({trafficLock:'release'});
  local.trafficPending = null;
  local.trafficConfirmedSuccess = [];
  const applyBefore = structuredClone(local);
  const applyConfig = {...config,mode:'workbench',plan:{mallId:'1',products:{}}};
  assert.equal((await send({trafficLock:'acquire',mode:'apply'})).ok,true);
  const applyStarted = await send({type:'TRAFFIC_PARALLEL_START',taskKind:'apply',config:applyConfig,candidates,concurrency:2,windowMode:'tabs',mallId:'1'});
  assert.equal(applyStarted.ok,true,JSON.stringify(applyStarted));
  await new Promise(resolve=>setTimeout(resolve,20));
  const applyWorkers=[...tabs.values()].filter(tab=>tab.id!==1);
  for(const tab of applyWorkers){await send({type:'TRAFFIC_WORKER_REGISTER'},tab);await send({type:'TRAFFIC_WORKER_READY'},tab);}
  const applyClaim = await send({type:'TRAFFIC_WORKER_CLAIM'},applyWorkers[0]);
  assert.equal(applyClaim.state,'claimed');
  const applyReply = await send({type:'TRAFFIC_WORKER_REPORT',key:applyClaim.candidates[0].key,result:'success',reason:'未准备即回报'},applyWorkers[0]);
  assert.equal(applyReply.ok,false);
  assert.match(applyReply.message,/提交尚未持久化，不能登记成功/);
  assert.deepEqual(local,applyBefore);
  await send({trafficLock:'release'});
});

test('real Chromium concurrent workers wait for delayed stop cards and quickly skip explicit alternatives', async () => {
  const browser = await chromium.launch({headless:true, executablePath:process.env.WORKBENCH_TEST_CHROME || path.resolve('runtime/gpt-chrome/chrome-win64/chrome.exe')});
  try {
    const context = await browser.newContext({viewport:{width:1280,height:800}});
    await context.route('https://agentseller-us.temu.com/**', route => route.fulfill({status:200,contentType:'text/html',body:'<!doctype html><html><body></body></html>'}));
    const setupWorker = async ({workerId,runId,id,delay,alternative}) => {
      const page = await context.newPage();
      await page.goto(`${target}?wb_traffic_worker=${workerId}&wb_traffic_run=${runId}`, {waitUntil:'domcontentloaded'});
      await page.setContent('<div id="fixture"></div>');
      await page.evaluate(() => { document.cookie = 'mallid=1; path=/'; });
      const mock = `window.__workerMock={claims:0,reports:[],started:performance.now()};window.chrome={runtime:{id:'${workerId}',onMessage:{addListener(){}},sendMessage:async message=>{const state=window.__workerMock;if(message.type==='WB_SLEEP')return {ok:true};if(message.type==='TRAFFIC_FETCH_WORKBENCH_PLAN')return {ok:false,error:'stop mode'};if(message.type==='TRAFFIC_WORKER_REGISTER')return {ok:true,config:{mode:'stop',markupCents:100,maxPages:2,delayMs:80,scanPageDelayMs:0,concurrency:1,windowMode:'tabs',timeoutMs:1000,resultTimeoutMs:800},mallId:'1',workerNumber:1};if(message.type==='TRAFFIC_WORKER_READY'||message.type==='TRAFFIC_WORKER_GATE')return {ok:true,state:'running'};if(message.type==='TRAFFIC_WORKER_CLAIM'){if(state.claims++===0)return {ok:true,state:'claimed',candidates:[{id:'${id}',goodsId:'${id}',key:'${id}',title:'fixture',category:'fixture',tags:[],canStop:true,page:1}]};return {ok:true,state:'done'};}if(message.type==='TRAFFIC_WORKER_REPORT'){state.reports.push({result:message.result,reason:message.reason,time:performance.now()-state.started});return {ok:true,continueRun:true,state:'running'};}if(message.type==='TRAFFIC_WORKER_EXIT'||message.trafficLock)return {ok:true};return {ok:true};}},storage:{local:{get:async()=>({trafficConfig:{markupCents:100,maxPages:2,delayMs:80,scanPageDelayMs:0,concurrency:1,windowMode:'tabs',timeoutMs:1000,resultTimeoutMs:800}}),set:async()=>{}},session:{get:async()=>({}),set:async()=>{},remove:async()=>{}}}};`;
      await page.addScriptTag({content:mock});
      await page.addScriptTag({content:rulesSource});
      await page.addScriptTag({content:adapterSource});
      await page.addScriptTag({content:scanSource});
      await page.evaluate(({id,delay,alternative}) => {
        let cardReady = false, drawerOpen = false, confirmationOpen = false, confirmed = false;
        const row = document.createElement('div');
        row.textContent = 'SPU ID: ' + id;
        document.body.append(row);
        const product = () => ({id,goodsId:id,key:id,title:'fixture',category:'fixture',tags:[],canStop:cardReady && !alternative,element:row});
        const D = TrafficDOM;
        D.allowedPage = () => true;
        D.searchControls = () => ({});
        D.searchBySpuIds = async () => {
          cardReady = false;
          row.textContent = 'SPU ID: ' + id;
          setTimeout(() => { cardReady = true; row.textContent = 'SPU ID: ' + id + (alternative ? ' 立即开启 优化建议' : ' 流量增长中 查看效果'); }, delay);
        };
        D.refreshIdentities = async () => {};
        D.products = () => [product()];
        D.sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
        D.serverProblem = () => '';
        D.control = (scope, labels) => labels.includes('查看效果') ? {kind:'view'} : {kind:'confirm'};
        D.click = element => {
          if (element.kind === 'view') drawerOpen = true;
          else if (element.kind === 'stop') confirmationOpen = true;
          else if (element.kind === 'confirm') { confirmationOpen = false; confirmed = true; }
        };
        D.stopDrawer = () => drawerOpen ? {} : null;
        D.drawer = () => drawerOpen ? {} : null;
        D.stopDrawerState = () => ({loading:false,statusText:'进行中',alreadyStopped:false,control:drawerOpen ? {kind:'stop'} : null,disabled:false,contentReady:true});
        D.stopConfirmation = () => confirmationOpen ? {} : null;
        D.stopCancelControl = () => null;
        D.stopControl = () => drawerOpen ? {kind:'stop'} : null;
        D.stopTab = () => null;
        D.stopStatus = () => '进行中';
        D.verifyIdentity = () => {};
        D.disabled = () => false;
        D.closeDrawer = () => { drawerOpen = false; };
        D.stopOutcomeTracker = () => ({arm(){},read(){return confirmed ? {kind:'success',message:'操作成功'} : null;},close(){}});
        D.hasVisibleStopSuccessNotice = () => false;
      }, {id,delay,alternative});
      await page.addScriptTag({content:runnerSource});
      return page;
    };
    const [delayedPage,alternativePage] = await Promise.all([
      setupWorker({workerId:'worker-delay',runId:'run-delay-1234',id:'7101',delay:350,alternative:false}),
      setupWorker({workerId:'worker-alt',runId:'run-alt-12345',id:'7102',delay:0,alternative:true})
    ]);
    await Promise.all([
      delayedPage.waitForFunction(() => window.__workerMock.reports.length > 0, null, {timeout:10000}),
      alternativePage.waitForFunction(() => window.__workerMock.reports.length > 0, null, {timeout:10000})
    ]);
    const result = await delayedPage.evaluate(() => window.__workerMock.reports[0]);
    const alternativeResult = await alternativePage.evaluate(() => window.__workerMock.reports[0]);
    assert.equal(result.result,'success',JSON.stringify(result));
    assert.ok(result.time - 0 >= 300, JSON.stringify(result));
    assert.equal(alternativeResult.result,'skipped',JSON.stringify(alternativeResult));
    assert.match(alternativeResult.reason,/当前商品没有可关闭的流量加速入口/);
    assert.ok(alternativeResult.time < 1800, JSON.stringify(alternativeResult));
    await delayedPage.close();
    await alternativePage.close();
  } finally {
    await browser.close();
  }
});

test('real Chromium cleanupStop closes confirmation and drawer in separate bounded stages', async () => {
  const browser = await chromium.launch({headless:true, executablePath:process.env.WORKBENCH_TEST_CHROME || path.resolve('runtime/gpt-chrome/chrome-win64/chrome.exe')});
  try {
    const context = await browser.newContext({viewport:{width:375,height:640}});
    await context.route('https://agentseller-us.temu.com/**', route => route.fulfill({status:200,contentType:'text/html',body:'<!doctype html><html><body></body></html>'}));
    const page = await context.newPage(); await page.goto(target); await page.evaluate(() => { document.cookie='mallid=1; path=/'; });
    await page.addScriptTag({content:`window.chrome={runtime:{id:'cleanup',sendMessage:async()=>({ok:true}),onMessage:{addListener(){}}},storage:{local:{get:async()=>({trafficConfig:{markupCents:100}}),set:async()=>{}},session:{get:async()=>({}),set:async()=>{},remove:async()=>{}}}};`});
    await page.addScriptTag({content:rulesSource}); await page.addScriptTag({content:adapterSource}); await page.addScriptTag({content:scanSource}); await page.addScriptTag({content:runnerSource});
    await page.evaluate(() => {
      const confirmation=document.createElement('div'); confirmation.setAttribute('role','dialog'); confirmation.innerHTML='<h2>确定停止流量加速吗?</h2><button>我再想想</button>'; document.body.append(confirmation);
      confirmation.querySelector('button').onclick=()=>confirmation.remove();
      const drawer=document.createElement('div'); drawer.setAttribute('role','dialog'); drawer.innerHTML='<button aria-label="关闭">×</button><h2>商品数据分析</h2><p>SPU ID: 1001</p><p>SPU销量增长效果</p><p>流量加速状态：进行中</p>'; document.body.append(drawer);
      drawer.querySelector('[aria-label="关闭"]').onclick=()=>drawer.remove();
    });
    await page.evaluate(() => globalThis.__temuTrafficAssistant.cleanupStop());
    assert.equal(await page.evaluate(() => Boolean(TrafficDOM.stopConfirmation() || TrafficDOM.stopDrawer() || TrafficDOM.drawer())), false);
  } finally { await browser.close(); }
});

test('real Chromium handles mixed failures, stale toast, async stop button, shrinking list, and CSV labels', async () => {
  const browser = await chromium.launch({headless:true, executablePath:process.env.WORKBENCH_TEST_CHROME || path.resolve('runtime/gpt-chrome/chrome-win64/chrome.exe')});
  try {
    const context = await browser.newContext({viewport:{width:1280,height:800}, acceptDownloads:true});
    await context.route('https://agentseller-us.temu.com/**', route => route.fulfill({status:200,contentType:'text/html',body:'<!doctype html><html><body></body></html>'}));
    const page = await context.newPage();
    await page.goto(target, {waitUntil:'domcontentloaded'});
    await page.setContent('<div id="fixture"></div><div id="toasts"></div><button id="next">下一页</button>');
    await page.evaluate(() => { document.cookie = 'mallid=1; path=/'; });
    await page.addScriptTag({content:`window.chrome={runtime:{id:'mixed-stop',sendMessage:async message=>{
      if(message.type==='WB_SLEEP')return {ok:true};
      if(message.type==='TRAFFIC_FETCH_WORKBENCH_PLAN')return {ok:false,error:'offline'};
      if(message.trafficLock==='acquire')return {ok:true,mallId:'1'};
      if(message.trafficLock==='release'||message.trafficLock==='heartbeat')return {ok:true};
      if(message.type==='WORKBENCH_AUTO_STATUS')return {ok:true,enabled:false};
      if(message.type==='WORKBENCH_AUTO_ENABLE')return {ok:true,enabled:false};
      return {ok:true};},onMessage:{addListener(){}}},storage:{local:{get:async()=>({
        trafficConfig:{markupCents:100,maxPages:5,delayMs:80,scanPageDelayMs:0,concurrency:1,windowMode:'tabs',timeoutMs:1500,resultTimeoutMs:600}
      }),set:async patch=>{window.__storagePatch=patch;}},session:{get:async()=>({}),set:async()=>{},remove:async()=>{}}}};`});
    await page.addScriptTag({content:readFileSync(path.join(__dirname,'browser_extension/traffic/identity-reader.js'),'utf8')});
    await page.addScriptTag({content:rulesSource});
    await page.addScriptTag({content:adapterSource});
    await page.addScriptTag({content:scanSource});
    await page.evaluate(() => {
      // Dynamic shrinking dataset: 5 items across 2 pages (pageSize=3).
      // 3001: normal async button (200ms) + title contains "已结束" (must NOT falsely trigger alreadyStopped!) -> removes row on stop
      // 3002: red card without 查看效果 -> excluded (无需关闭)
      // 3003: drawer SPU mismatch (shows 9999) -> skipped/failed, drawer closed, continues!
      // 3004: clicking 停止 emits "操作失败" toast -> failed skip, continues!
      // 3005: starts on page 2, shifts to page 1 after 3001 removed -> normal stop with fresh 操作成功 toast (even with stale toast!)
      window.__items = [
        {id:'3001', title:'已结束促销款式测试', canStop:true},
        {id:'3002', title:'普通红卡商品', canStop:false},
        {id:'3003', title:'抽屉串号商品', canStop:true},
        {id:'3004', title:'提交报错商品', canStop:true},
        {id:'3005', title:'第二页补位商品', canStop:true},
      ];
      window.__page = 1;
      window.__pageSize = 3;
      window.__stoppedIds = [];
      const toasts = document.getElementById('toasts');
      const showToast = msg => {
        const el = document.createElement('div');
        el.className = 'toast';
        el.textContent = msg;
        toasts.append(el);
        return el;
      };
      // Leave a pre-existing stale 操作成功 toast on screen before the run starts.
      window.__staleToast = showToast('操作成功');
      const render = () => {
        const start = (window.__page - 1) * window.__pageSize;
        const slice = window.__items.slice(start, start + window.__pageSize);
        const fixture = document.getElementById('fixture');
        fixture.innerHTML = '<table><tbody>' + slice.map(item =>
          `<tr data-spu="${item.id}"><td>${item.title}<div>SPU ID: ${item.id}</div></td><td>${
            item.canStop ? '流量增长中 <a href="#" data-view="' + item.id + '">查看效<br>果</a>' : '近7日曝光订单转化率排名较低'
          }</td></tr>`).join('') + '</tbody></table>';
        for (const link of fixture.querySelectorAll('[data-view]')) {
          link.onclick = event => {
            event.preventDefault();
            const id = link.dataset.view;
            const drawer = document.createElement('div');
            drawer.setAttribute('role', 'dialog');
            const displayId = id === '3003' ? '9999' : id;
            drawer.innerHTML = `<button aria-label="关闭">×</button><h2>商品数据分析</h2><p>${id === '3001' ? '已结束促销款式测试' : '商品'}</p><p>SPU ID: ${displayId}</p><div class="body"></div>`;
            document.body.append(drawer);
            drawer.querySelector('[aria-label="关闭"]').onclick = () => drawer.remove();
            const fillBody = () => {
              const body = drawer.querySelector('.body');
              if (!body || !drawer.isConnected) return;
              body.innerHTML = '<p>SPU销量增长效果</p><p>流量加速状态：进行中</p><button data-stop>停止流量加速</button>';
              body.querySelector('[data-stop]').onclick = () => {
                const confirm = document.createElement('div');
                confirm.setAttribute('role', 'dialog');
                confirm.innerHTML = '<h2>确定停止流量加速吗?</h2><button data-confirm>停止</button><button>我再想想</button>';
                document.body.append(confirm);
                confirm.querySelector('[data-confirm]').onclick = () => {
                  confirm.remove();
                  if (id === '3004') {
                    showToast('操作失败');
                  } else {
                    window.__stoppedIds.push(id);
                    const t = showToast('操作成功');
                    setTimeout(() => t.remove(), 400);
                    window.__items = window.__items.filter(x => x.id !== id);
                    render();
                  }
                };
              };
            };
            if (id === '3001') setTimeout(fillBody, 200);
            else fillBody();
          };
        }
      };
      render();
      document.getElementById('next').onclick = () => { window.__page++; render(); };
      const D = TrafficDOM;
      D.pauseUpdater = async () => false; D.restoreUpdater = async () => {};
      D.refreshIdentities = async () => {}; D.loading = () => false; D.serverProblem = () => '';
      D.revealRows = async () => {}; D.scrollArea = () => null;
      D.pageInfo = () => {
        const total = window.__items.length;
        const maxPage = Math.max(1, Math.ceil(total / window.__pageSize));
        if (window.__page > maxPage) { window.__page = maxPage; render(); }
        const expected = Math.max(0, Math.min(window.__pageSize, total - (window.__page - 1) * window.__pageSize));
        return {current:window.__page, total, pageSize:window.__pageSize, last:window.__page >= maxPage, expected, next:window.__page < maxPage ? document.getElementById('next') : null};
      };
      D.firstPage = () => { window.__page = 1; render(); };
    });
    await page.addScriptTag({content:readFileSync(path.join(__dirname,'browser_extension/workbench-panel-theme.js'),'utf8')});
    await page.addScriptTag({content:readFileSync(path.join(__dirname,'browser_extension/workbench-panel-drag.js'),'utf8')});
    await page.addScriptTag({content:runnerSource});
    await page.waitForFunction(() => document.querySelector('[data-traffic-assistant]')?.shadowRoot?.getElementById('batchStop'));
    await page.evaluate(() => {
      const root = document.querySelector('[data-traffic-assistant]').shadowRoot;
      root.getElementById('markupYuan').value = '';
      root.getElementById('concurrency').value = '1';
      root.getElementById('delayMs').value = '80';
      root.getElementById('batchStop').click();
    });
    await page.waitForFunction(() => /处理完成/.test(document.querySelector('[data-traffic-assistant]')?.shadowRoot?.getElementById('status')?.textContent || ''), null, {timeout:20000});
    const out = await page.evaluate(() => ({
      stoppedIds: window.__stoppedIds,
      records: globalThis.__temuTrafficAssistant.state.records.map(r => ({id:r.id, result:r.result})),
      leftOpen: Boolean(TrafficDOM.stopDrawer() || TrafficDOM.stopConfirmation())
    }));
    assert.deepEqual(out.stoppedIds, ['3001', '3005']);
    assert.equal(out.leftOpen, false);
    const byId = Object.fromEntries(out.records.map(r => [r.id, r.result]));
    assert.equal(byId['3001'], 'success');
    assert.equal(byId['3002'], 'excluded');
    assert.equal(byId['3003'], 'failed');
    assert.equal(byId['3004'], 'failed');
    assert.equal(byId['3005'], 'success');
    const dlPromise = page.waitForEvent('download');
    await page.evaluate(() => document.querySelector('[data-traffic-assistant]').shadowRoot.getElementById('exportResults').click());
    const dl = await dlPromise;
    const csv = readFileSync(await dl.path(), 'utf8');
    assert.match(dl.suggestedFilename(), /^temu-批量关闭加速结果-/);
    assert.match(csv, /关闭成功/);
    assert.match(csv, /异常跳过/);
    assert.match(csv, /无需关闭/);
  } finally { await browser.close(); }
});

test('real Chromium halts batch stop immediately when the shop cookie changes mid-run', async () => {
  const browser = await chromium.launch({headless:true, executablePath:process.env.WORKBENCH_TEST_CHROME || path.resolve('runtime/gpt-chrome/chrome-win64/chrome.exe')});
  try {
    const context = await browser.newContext({viewport:{width:1280,height:800}});
    await context.route('https://agentseller-us.temu.com/**', route => route.fulfill({status:200,contentType:'text/html',body:'<!doctype html><html><body></body></html>'}));
    const page = await context.newPage();
    await page.goto(target, {waitUntil:'domcontentloaded'});
    await page.setContent(`<table><tbody>
      <tr><td>商品一<div>SPU ID: 4001</div></td><td>流量增长中 <a href="#" data-view="4001">查看效果</a></td></tr>
      <tr><td>商品二<div>SPU ID: 4002</div></td><td>流量增长中 <a href="#" data-view="4002">查看效果</a></td></tr>
    </tbody></table>`);
    await page.evaluate(() => { document.cookie = 'mallid=1; path=/'; window.__clicked = []; });
    await page.addScriptTag({content:`window.chrome={runtime:{id:'shop-change',sendMessage:async message=>{
      if(message.type==='WB_SLEEP')return {ok:true};
      if(message.type==='TRAFFIC_FETCH_WORKBENCH_PLAN')return {ok:false,error:'offline'};
      if(message.trafficLock==='acquire')return {ok:true,mallId:'1'};
      if(message.trafficLock==='release'||message.trafficLock==='heartbeat')return {ok:true};
      if(message.type==='WORKBENCH_AUTO_STATUS')return {ok:true,enabled:false};
      if(message.type==='WORKBENCH_AUTO_ENABLE')return {ok:true,enabled:false};
      return {ok:true};},onMessage:{addListener(){}}},storage:{local:{get:async()=>({
        trafficConfig:{markupCents:100,maxPages:2,delayMs:80,scanPageDelayMs:0,concurrency:1,windowMode:'tabs',timeoutMs:1000,resultTimeoutMs:500}
      }),set:async()=>{}},session:{get:async()=>({}),set:async()=>{},remove:async()=>{}}}};`});
    await page.addScriptTag({content:rulesSource});
    await page.addScriptTag({content:adapterSource});
    await page.addScriptTag({content:scanSource});
    await page.evaluate(() => {
      for (const link of document.querySelectorAll('[data-view]')) {
        link.onclick = event => {
          event.preventDefault();
          window.__clicked.push(link.dataset.view);
          // Simulate shop switch while opening the first item's drawer
          document.cookie = 'mallid=999; path=/';
        };
      }
      const D = TrafficDOM;
      D.pauseUpdater = async () => false; D.restoreUpdater = async () => {};
      D.refreshIdentities = async () => {}; D.loading = () => false; D.serverProblem = () => '';
      D.revealRows = async () => {}; D.scrollArea = () => null;
      D.pageInfo = () => ({current:1, total:2, pageSize:10, last:true, expected:2, next:null});
      D.firstPage = () => {};
    });
    await page.addScriptTag({content:runnerSource});
    await page.waitForFunction(() => document.querySelector('[data-traffic-assistant]')?.shadowRoot?.getElementById('batchStop'));
    await page.evaluate(() => {
      const root = document.querySelector('[data-traffic-assistant]').shadowRoot;
      root.getElementById('concurrency').value = '1';
      root.getElementById('batchStop').click();
    });
    await page.waitForFunction(() => /任务已停止/.test(document.querySelector('[data-traffic-assistant]')?.shadowRoot?.getElementById('status')?.textContent || ''), null, {timeout:10000});
    const result = await page.evaluate(() => ({
      clicked: window.__clicked,
      status: document.querySelector('[data-traffic-assistant]').shadowRoot.getElementById('status').textContent
    }));
    assert.deepEqual(result.clicked, ['4001']);
    assert.match(result.status, /当前店铺已变化/);
  } finally { await browser.close(); }
});

test('stop scan caps at 100 items on a 156-item page-100 list without flipping to page 2', async () => {
  const page1 = Array.from({length: 100}, (_, index) => ({
    id: String(100001 + index), goodsId: String(200001 + index), key: String(200001 + index),
    title: '商品' + index, category: '类目', tags: [], canStop: index !== 99
  }));
  let nextClicks = 0, firstPageCalls = 0;
  const context = vm.createContext({document:{visibilityState:'visible'}, Date, setTimeout, clearTimeout});
  vm.runInContext(rulesSource, context);
  const nextBtn = {kind:'next'};
  context.TrafficDOM = {
    sleep: async () => {}, allowedPage: () => true, serverProblem: () => '', pauseUpdater: async () => true,
    restoreUpdater: async () => {}, loading: () => false, revealRows: async () => {}, refreshIdentities: async () => {},
    firstPage: () => { firstPageCalls++; }, click: el => { if (el === nextBtn) nextClicks++; },
    pageInfo: () => ({current:1, total:156, pageSize:100, last:false, expected:100, next:nextBtn}),
    products: () => page1
  };
  vm.runInContext(scanSource, context);
  const pagesSeen = [];
  const summary = await context.TrafficScanOnly.run({mode:'stop', maxPages:10, timeoutMs:500, scanPageDelayMs:0}, {
    mode:'stop', maxItems:100, allowCompletedRemoval:true, gate: async () => {},
    onPage: async ({items}) => pagesSeen.push(items.length)
  });
  assert.equal(summary.complete, true);
  assert.equal(summary.scanned, 100);
  assert.equal(summary.matched, 99);
  assert.deepEqual(pagesSeen, [100]);
  assert.equal(nextClicks, 0);
  assert.equal(firstPageCalls, 0);
});

test('stop scan caps multi-page lists at 100 items, starts from current page, and tolerates live-sort duplicates', async () => {
  // Part A: 150 items across pageSize=40 -> stops after 40 + 40 + 20 = 100 without touching page 4
  const makeBatch = (start, count) => Array.from({length: count}, (_, i) => ({
    id: String(start + i), goodsId: String(500000 + start + i), key: String(500000 + start + i),
    title: 'item', category: 'cat', tags: [], canStop: true
  }));
  const pagesA = {1: makeBatch(1, 40), 2: makeBatch(41, 40), 3: makeBatch(81, 40), 4: makeBatch(121, 30)};
  let currentA = 1;
  const ctxA = vm.createContext({document:{visibilityState:'visible'}, Date, setTimeout, clearTimeout});
  vm.runInContext(rulesSource, ctxA);
  const nextA = {kind:'next'};
  ctxA.TrafficDOM = {
    sleep: async () => {}, allowedPage: () => true, serverProblem: () => '', pauseUpdater: async () => true,
    restoreUpdater: async () => {}, loading: () => false, revealRows: async () => {}, refreshIdentities: async () => {},
    firstPage: () => { currentA = 1; }, click: el => { if (el === nextA) currentA++; },
    pageInfo: () => ({current:currentA, total:150, pageSize:40, last:currentA === 4, expected:pagesA[currentA].length, next:currentA < 4 ? nextA : null}),
    products: () => pagesA[currentA]
  };
  vm.runInContext(scanSource, ctxA);
  const summaryA = await ctxA.TrafficScanOnly.run({mode:'stop', maxPages:10, timeoutMs:500, scanPageDelayMs:0}, {
    mode:'stop', maxItems:100, allowCompletedRemoval:true, gate: async () => {}
  });
  assert.equal(summaryA.complete, true);
  assert.equal(summaryA.scanned, 100);
  assert.equal(summaryA.items.length, 100);
  assert.equal(currentA, 3);

  // Part B: start from page 2 on a 156-item list with 42 live-sort duplicates -> no jump to page 1, no coverage error!
  let currentB = 2, jumpedToFirst = false;
  const page2WithDupes = makeBatch(101, 56);
  const ctxB = vm.createContext({document:{visibilityState:'visible'}, Date, setTimeout, clearTimeout});
  vm.runInContext(rulesSource, ctxB);
  ctxB.TrafficDOM = {
    sleep: async () => {}, allowedPage: () => true, serverProblem: () => '', pauseUpdater: async () => true,
    restoreUpdater: async () => {}, loading: () => false, revealRows: async () => {}, refreshIdentities: async () => {},
    firstPage: () => { jumpedToFirst = true; currentB = 1; }, click: () => {},
    pageInfo: () => ({current:currentB, total:156, pageSize:100, last:true, expected:56, next:null}),
    products: () => page2WithDupes
  };
  vm.runInContext(scanSource, ctxB);
  const summaryB = await ctxB.TrafficScanOnly.run({mode:'stop', maxPages:10, timeoutMs:500, scanPageDelayMs:0}, {
    mode:'stop', maxItems:100, allowCompletedRemoval:true, gate: async () => {}
  });
  assert.equal(summaryB.complete, true);
  assert.equal(jumpedToFirst, false);
  assert.equal(summaryB.scanned, 56);
});

test('real Chromium apply reports 14-day protected skips clearly and keeps clearProtection clickable afterward', async () => {
  const browser = await chromium.launch({headless:true, executablePath:process.env.WORKBENCH_TEST_CHROME || path.resolve('runtime/gpt-chrome/chrome-win64/chrome.exe')});
  try {
    const context = await browser.newContext({viewport:{width:1280,height:800}});
    await context.route('https://agentseller-us.temu.com/**', route => route.fulfill({status:200,contentType:'text/html',body:'<!doctype html><html><body></body></html>'}));
    const page = await context.newPage();
    await page.goto(target, {waitUntil:'domcontentloaded'});
    await page.setContent(`<table><tbody>
      <tr><td>商品一<div>类目：小盖毯</div><div>SPU ID: 8101</div></td><td>该商品已获得开启流量加速器机会 <button>立即开启</button></td></tr>
      <tr><td>商品二<div>类目：小盖毯</div><div>SPU ID: 8102</div></td><td>该商品已获得开启流量加速器机会 <button>立即开启</button></td></tr>
    </tbody></table>`);
    await page.evaluate(() => { document.cookie = 'mallid=1; path=/'; });
    await page.addScriptTag({content:`window.__store = {
      trafficConfig:{markupCents:100,maxPages:2,delayMs:80,scanPageDelayMs:0,concurrency:2,windowMode:'tabs',timeoutMs:1000,resultTimeoutMs:500},
      trafficConfirmedSuccess:[
        {id:'8101',goodsId:'9101',key:'spu:8101',expiresAt:new Date(Date.now()+86400000).toISOString()},
        {id:'8102',goodsId:'9102',key:'spu:8102',expiresAt:new Date(Date.now()+86400000).toISOString()}
      ]
    };
    window.chrome={runtime:{id:'apply-protected',sendMessage:async message=>{
      if(message.type==='WB_SLEEP')return {ok:true};
      if(message.type==='TRAFFIC_FETCH_WORKBENCH_PLAN')return {ok:true,mallId:'1',plan:{mallId:'1',summary:{enrolledSpus:2,readySpus:2,partialSpus:0},sources:{activities:{captured:new Date().toISOString()}},products:{
        8101:{activityStatus:'enrolled',allActiveSkusEnrolled:true,activityNames:['测试活动'],skus:[{skuId:'1',specification:'默认',enrolledActivityPriceCents:2000}]},
        8102:{activityStatus:'enrolled',allActiveSkusEnrolled:true,activityNames:['测试活动'],skus:[{skuId:'2',specification:'默认',enrolledActivityPriceCents:2000}]}
      }}};
      if(message.trafficLock==='acquire')return {ok:true,mallId:'1'};
      if(message.trafficLock==='release'||message.trafficLock==='heartbeat')return {ok:true};
      if(message.type==='WORKBENCH_AUTO_STATUS')return {ok:true,enabled:false};
      if(message.type==='WORKBENCH_AUTO_ENABLE')return {ok:true,enabled:false};
      return {ok:true};},onMessage:{addListener(){}}},storage:{local:{
        get:async keys=>{const out={};for(const k of Array.isArray(keys)?keys:[keys])out[k]=structuredClone(window.__store[k]);return out;},
        set:async patch=>{Object.assign(window.__store,structuredClone(patch));}
      },session:{get:async()=>({}),set:async()=>{},remove:async()=>{}}}};`});
    await page.addScriptTag({content:rulesSource});
    await page.addScriptTag({content:adapterSource});
    await page.addScriptTag({content:scanSource});
    await page.evaluate(() => {
      const D = TrafficDOM;
      D.pauseUpdater = async () => false; D.restoreUpdater = async () => {};
      D.refreshIdentities = async () => {}; D.loading = () => false; D.serverProblem = () => '';
      D.revealRows = async () => {}; D.scrollArea = () => null;
      D.pageInfo = () => ({current:1, total:2, pageSize:10, last:true, expected:2, next:null});
      D.firstPage = () => {};
    });
    await page.addScriptTag({content:runnerSource});
    await page.waitForFunction(() => document.querySelector('[data-traffic-assistant]')?.shadowRoot?.getElementById('clearProtection'));
    await page.evaluate(() => document.querySelector('[data-traffic-assistant]').shadowRoot.getElementById('start').click());
    await page.waitForFunction(() => /均在本机14天开启保护内已跳过/.test(document.querySelector('[data-traffic-assistant]')?.shadowRoot?.getElementById('status')?.textContent || ''), null, {timeout:10000});
    await page.waitForFunction(() => !globalThis.__temuTrafficAssistant.state.starting, null, {timeout:5000});
    const afterApply = await page.evaluate(() => {
      const root = document.querySelector('[data-traffic-assistant]').shadowRoot;
      return {
        status: root.getElementById('status').textContent,
        logs: globalThis.__temuTrafficAssistant.state.logs.map(x => x.message).join('\n'),
        count: root.getElementById('protectionCount').textContent,
        clearDisabled: root.getElementById('clearProtection').disabled
      };
    });
    assert.match(afterApply.status, /符合2件均在本机14天开启保护内已跳过/);
    assert.match(afterApply.logs, /清除14天保护/);
    assert.equal(afterApply.count, '2');
    assert.equal(afterApply.clearDisabled, false);
    await page.evaluate(() => document.querySelector('[data-traffic-assistant]').shadowRoot.getElementById('clearProtection').click());
    await page.waitForFunction(() => document.querySelector('[data-traffic-assistant]')?.shadowRoot?.getElementById('protectionCount')?.textContent === '0');
    assert.deepEqual(await page.evaluate(() => window.__store.trafficConfirmedSuccess), []);
  } finally { await browser.close(); }
});


