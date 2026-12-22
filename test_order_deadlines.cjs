const {test} = require('node:test');
const assert = require('node:assert/strict');
const {pageBridge} = require('./test_fixtures/orders-page-bridge.cjs');

const scan = {mallId:'123',marker:'worker',deadlinesOnly:true,startDate:'2026-09-20',endDate:'2026-12-18'};
const item = (id, values={}, children=[2]) => ({
  parentOrderMap:{parentOrderSn:'PO-'+id, ...values},
  orderList:children.map((orderStatus,index)=>({orderSn:id+'-'+index,orderStatus})),
});
const mock = pools => pageBridge(({body}) => {
  const pageItems = pools[body.fulfillmentMode+':'+body.queryType] || [];
  return {json:{success:true,result:{pageItems,totalItemNum:pageItems.length}}};
});

test('active pools use Beijing dates, ignore labels, keep partial shipments and group children', async()=>{
  const page = mock({
    '0:2':[item(1,{parentConfirmTimeStr:'2026-12-16 14:53:00',parentOrderTimeStr:'2026-12-16 14:52:57',
      waitShipTimeStr:'2026-12-16 16:23:12', expectShipLatestTimeStr:'2026-12-18 16:30:11',
      expectDeliveryLatestTimeStr:'2026-12-29 14:59:59',trackingNumber:'private'},[2,2]),
      item(2,{actualShipTime:1797532800},[2,4]), item(3,{latestShipTimeStr:'2026-02-30 12:00:00'})],
    '0:4':[item(4,{shipTime:1797532800000,expectedDeliveryTime:'2026-12-19T08:00:00Z'},[4]),
      item(5,{signTimeStr:'2026-12-18 11:18:11'},[4]),item(6,{},[6])],
  });
  const result = await page.run('ORDERS', scan);
  assert.equal(page.requests.length,4);
  assert.deepEqual(result.poolTotals,{'0:2':3,'0:4':3,'1:2':0,'1:4':0});
  const [first,partial,unknown,shipped,signed,cancelled] = result.rows;
  assert.equal(first.shipBy,'2026-12-18T08:30:11.000Z');
  assert.equal(first.deliverBy,'2026-12-29T06:59:59.000Z');
  assert.equal(first.readyAt,'2026-12-16T08:23:12.000Z');
  assert.equal(first.createdAt,'2026-12-16T06:52:57.000Z');
  assert.equal(first.stage,'ship');
  assert.ok(!JSON.stringify(result.rows).includes('private'));
  assert.equal(partial.stage,'ship');
  assert.equal(partial.shippedAt,shipped.shippedAt);
  assert.equal(unknown.shipBy,undefined);
  assert.equal(shipped.stage,'deliver');
  assert.equal(signed.stage,'closed');
  assert.equal(cancelled.stage,'closed');
});

test('UTC+8 page labels fill missing nodes for the exact PO and conflicts require review',async()=>{
  const page = pageBridge(({body},world)=>{
    const pageItems = body.queryType===2 && body.fulfillmentMode===0 ?
      [item('211-111'), item('211-222',{latestShipTimeStr:'2026-12-18 17:00:00'}), item('211-333')] : [];
    world.document.querySelectorAll = selector => selector.startsWith('th') ?
      [{textContent:'操作节点（时区：UTC+8）'}] : ['111','222'].map(id=>({
        innerText:'PO-211-'+id+' 要求最晚发货时间： 2026-12-18 16:30:11'
      }));
    return {json:{success:true,result:{pageItems,totalItemNum:pageItems.length}}};
  });
  await page.run('ORDERS', scan);
  page.messages.length=0;
  const {rows} = await page.run('ORDERS',scan);
  assert.equal(rows[0].shipBy,'2026-12-18T08:30:11.000Z');
  assert.equal(rows[1].stage,'review');
  assert.equal(rows[2].shipBy,undefined);
});

test('native operation times cover all 608 parents, including the second delivery page without DOM rows', async () => {
  const times = {
    parentOrderTimeStr: '2026-12-16 14:52:57',
    parentOrderPendingEndTimeStr: '2026-12-16 16:23:12',
    expectShipLatestTimeStr: '2026-12-18 16:30:11',
    parentShippingTimeStr: '--',
    expectDeliveryTimeStr: '2026-12-23 00:00:00',
    expectDeliveryEndTimeStr: '2026-12-29 14:59:59',
    parentReceiptTimeStr: '--',
  };
  const pools = {
    '0:2': Array.from({length:87}, (_, index) => item(index, times)),
    '0:4': Array.from({length:521}, (_, index) =>
      item(87 + index, {...times, parentShippingTimeStr:'2026-12-17 11:18:11'}, [4])),
  };
  const page = pageBridge(({body}) => {
    const pool = pools[body.fulfillmentMode + ':' + body.queryType] || [];
    const offset = (body.pageNumber - 1) * body.pageSize;
    const pageItems = pool.slice(offset, offset + body.pageSize);
    return {json:{success:true, result:{pageItems, totalItemNum:pool.length}}};
  });
  const {rows} = await page.run('ORDERS', scan);
  assert.equal(page.requests.length, 5);
  assert.equal(rows.length, 608);
  assert.equal(rows.filter(row => row.stage === 'ship' && !row.shippedAt).length, 87);
  assert.equal(rows.filter(row => row.stage === 'deliver' && row.shippedAt === '2026-12-17T03:18:11.000Z').length, 521);
  assert.ok(rows.every(row => row.readyAt === '2026-12-16T08:23:12.000Z'));
  assert.ok(rows.every(row => row.deliverBy === '2026-12-29T06:59:59.000Z'));
});

test('an absent delivery estimate stays missing and a native receipt closes the order', async () => {
  const page = mock({'0:4':[
    item(1, {expectDeliveryEndTimeStr:'--', expectShipLatestTimeStr:'2026-12-18 16:30:11'}, [4]),
    item(2, {parentReceiptTimeStr:'2026-12-18 09:00:00'}, [4]),
  ]});
  const {rows} = await page.run('ORDERS', scan);
  assert.equal(rows[0].stage, 'deliver');
  assert.equal(rows[0].deliverBy, undefined);
  assert.equal(rows[1].stage, 'closed');
  assert.equal(rows[1].signedAt, '2026-12-18T01:00:00.000Z');
});

test('no promotion after shop drift or duplicate across pools', async()=>{
  const page = mock({'0:2':[item(1)], '0:4':[item(1)]});
  assert.equal((await page.run('ORDERS',scan)).success,false);
  assert.equal((await mock({}).run('ORDERS',{...scan,mallId:'321'})).success,false);
});
