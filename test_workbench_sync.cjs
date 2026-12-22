const assert = require('node:assert/strict');
const {webcrypto,createHash} = require('node:crypto');
const {readFileSync} = require('node:fs');
const {test} = require('node:test');
const vm = require('node:vm');
const {gunzipSync} = require('node:zlib');

const sync = readFileSync('browser_extension/workbench-sync.js','utf8');
const products = '/api/client/products/upload';
const flow = '/api/client/flow-overviews';
const deadlines = '/api/client/order-deadlines';
const outbox = 'workbench.outbox.v1.';
const index = 'workbench.outboxIndex.v1';
const response = (status,value)=>({status,ok:status===200,json:async()=>value});

function harness(options={}) {
  const storage = options.storage||{'workbench.browser.identity.v1':{client_id:'test-instance'}};
  const reads = [],posts = [],backoff = [],probes = [];
  const local = {
    get:async key=>{
      reads.push(key);
      return key==null ? structuredClone(storage) : {[key]:structuredClone(storage[key])};
    },
    set:async patch=>Object.assign(storage,structuredClone(patch)),
    remove:async key=>delete storage[key],
  };
  if (!options.legacy) local.getKeys=async()=>Object.keys(storage);
  const context=vm.createContext({
    crypto:webcrypto,TextEncoder,Blob,Response,CompressionStream:options.compress,
    AbortSignal:{timeout:ms=>ms},
    setTimeout:(callback,ms)=>{backoff.push(ms);queueMicrotask(callback);},
    navigator:{userAgent:'Chrome/123'},WORKBENCH_CONFIG:{api:'local'},
    chrome:{storage:{local},runtime:{onMessage:{addListener(){}},getManifest:()=>({version:'0.33.11'})}},
    wbBridgeFetch:async (url,request)=>{
      if (url==='local/api/health') {
        probes.push(url);
        return response(200,{request_gzip:options.gzip});
      }
      assert.equal(url,'local/api/bridge/collector');
      const compressed = request.headers['Content-Encoding']==='gzip';
      const json = compressed ? gunzipSync(Buffer.from(request.body)).toString() : request.body;
      const payload = JSON.parse(json);
      const post = {compressed,payload,timeout:request.signal};
      posts.push(post);
      return options.send?.(post,posts)||response(200,{id:payload.id});
    },
  });
  vm.runInContext(sync,context);
  const enqueue=(path,mall_id='100',extra={})=>context.wbEnqueue({method:'POST',path,body:{mall_id,...extra}});
  return {context,storage,reads,posts,backoff,probes,enqueue};
}

test('legacy batches migrate once, hot reads use metadata and only the selected payload',async()=>{
  for (const legacy of [true,false]) {
    const storage = {'other-feature':{note:'unrelated'}};
    for (const [id,path] of [['flow',flow],['goods',products]]) {
      storage[outbox+id] = {id,path,body:{mall_id:'200'},observed_at:'2026-12-18'};
    }
    const h=harness({storage,legacy});
    assert.equal((await h.context.wbStatus()).pending,2);
    assert.equal(h.reads.filter(key=>key==null).length,Number(legacy));
    h.reads.length=0;
    await h.enqueue(deadlines);
    await h.enqueue(deadlines);
    assert.equal((await h.context.wbStatus()).pending,3);
    assert.equal(storage[index].length,3);
    assert.ok(storage[index].every(item=>item.bytes>0&&!item.body));
    const result = await h.context.wbFlush({focusPath:deadlines,focusMall:'100'});
    assert.equal(result.focusPending,0);
    assert.equal(result.totalPending,2);
    assert.ok(!h.reads.some(key=>key==null));
    assert.equal(h.reads.filter(key=>key.startsWith(outbox)).length,1);
    assert.ok(storage[outbox+'goods']);
    assert.ok(storage[outbox+'flow']);
    const restarted=harness({storage,legacy});
    assert.equal((await restarted.context.wbFlush()).pending,0);
    assert.ok(!restarted.reads.some(key=>key==null));
  }
});

test('blocked product upload never delays deadlines, other shops, or independent paths',async()=>{
  const held=Promise.withResolvers();
  const started=Promise.withResolvers();
  let retry=false;
  const h=harness({send:async ({payload})=>{
    if (!retry&&payload.path===products&&payload.body.mall_id==='100') {
      started.resolve();
      await held.promise;
      throw Error('signal timed out');
    }
    return response(200,{id:payload.id});
  }});
  await h.enqueue(products,'100',{sequence:1,items:'a'.repeat(520000)});
  await h.enqueue(products,'100',{sequence:2});
  await h.enqueue(products,'200');
  await h.enqueue(flow);
  const background=h.context.wbFlush();
  await started.promise;
  await h.enqueue(deadlines);
  const focused=await h.context.wbFlush({focusPath:deadlines,focusMall:'100'});
  assert.equal(focused.focusPending,0);
  assert.equal(focused.focusError,'');
  assert.ok(focused.totalPending>=2);
  held.resolve();
  const status=await background;
  assert.equal(status.pending,2);
  assert.match(status.last_error,/timed out/);
  const failed=await h.context.wbPendingSummary({path:products,mallId:'100'});
  assert.equal(failed.focusPending,2);
  assert.match(failed.focusError,/timed out/);
  assert.deepEqual(h.backoff,[250,750]);
  const large=h.posts.filter(p=>p.payload.body.sequence);
  assert.deepEqual(large.map(p=>p.payload.body.sequence),[1,1,1]);
  assert.ok(large.every(p=>p.timeout===60000));
  assert.equal(h.posts.find(p=>p.payload.path===deadlines).timeout,20000);
  assert.equal(h.posts.filter(p=>p.payload.body.mall_id==='200').length,1);
  assert.equal(h.posts.filter(p=>p.payload.path===flow).length,1);
  retry=true;
  const [one,two]=await Promise.all([h.context.wbFlush(),h.context.wbFlush()]);
  assert.equal(one.pending,0);
  assert.equal(two.last_error,'');
  assert.deepEqual(h.posts.slice(-2).map(p=>p.payload.body.sequence),[1,2]);
});

test('retry HTTP 503 and network failures, reject mismatched receipts without deleting the batch',async()=>{
  const h=harness({send:({payload},posts)=>{
    if (posts.length===1)return response(503,{error:'retry later'});
    if (posts.length===2)throw TypeError('Failed to fetch');
    if (posts.length===3)return response(200,{id:'wrong'});
    return response(200,{id:payload.id});
  }});
  await h.enqueue(products,'100',{cookie:'do-not-upload',rows:[{phone:'private',id:1}]});
  const status=await h.context.wbFlush();
  assert.equal(status.pending,1);
  assert.match(status.last_error,/回执不匹配/);
  assert.deepEqual(h.backoff,[250,750]);
  const {id,path,body}=h.posts[0].payload;
  assert.deepEqual(body,{mall_id:'100',rows:[{id:1}],collector_browser:'Chrome',collector_client_id:'test-instance'});
  assert.equal(id,createHash('sha256').update(JSON.stringify({path,body})).digest('hex'));
  assert.ok(h.storage[outbox+id]);
  assert.equal((await h.context.wbFlush()).pending,0);
  assert.ok(h.posts.every(p=>p.payload.id===id));
});

test('gzip requires confirmed support, failed compression or missing capability sends plain JSON',async()=>{
  for (const [compress,gzip,compressed] of [
    [undefined,true,false],
    [CompressionStream,undefined,false],
    [class {constructor(){throw Error('unavailable');}},true,false],
    [CompressionStream,true,true],
  ]) {
    const h=harness({compress,gzip});
    await h.enqueue(products,'100',{items:'大批次'.repeat(2000)});
    await h.enqueue(products,'200',{items:'a'.repeat(5000)});
    assert.equal((await h.context.wbFlush()).pending,0);
    assert.deepEqual(h.posts.map(post=>post.compressed),[compressed,compressed]);
    assert.equal(h.probes.length,compress?1:0);
  }
});

test('gzip 400 and 415 fall back to identical plain JSON exactly once',async()=>{
  for (const status of [400,415]) {
    const h=harness({compress:CompressionStream,gzip:true,send:({compressed})=>{
      if(compressed)return response(status,{error:'legacy'});
    }});
    await h.enqueue(products,'100',{items:'a'.repeat(5000)});
    assert.equal((await h.context.wbFlush()).pending,0);
    assert.deepEqual(h.posts.map(post=>post.compressed),[true,false]);
    assert.deepEqual(h.posts[0].payload,h.posts[1].payload);
    await h.enqueue(products,'200',{items:'b'.repeat(5000)});
    assert.equal((await h.context.wbFlush()).pending,0);
    assert.equal(h.posts[2].compressed,false);
  }
});
