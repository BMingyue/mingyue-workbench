const assert = require('node:assert/strict');
const {join} = require('node:path');

module.exports = async function verifyOrderShare({page, tracking, dialog, evidence, errors, external, refreshPayments}) {
  const panel = tracking.getByRole('region', {name: '今日单量占比'});
  const tile = key => panel.locator('[data-share-key="' + key + '"]');
  const button = name => panel.getByRole('button', {name, exact: typeof name === 'string'});
  const search = panel.getByLabel('查找单品占比');
  const snap = async name => {
    if (evidence) await panel.screenshot({path: join(evidence, name + '.png')});
  };
  const checkArea = async (total) => {
    const cells = await panel.locator('.share-tile').evaluateAll(nodes => nodes.map(node => {
      const rect = node.getBoundingClientRect();
      const frame = node.parentNode.getBoundingClientRect();
      return {count: Number(node.dataset.orders), ratio: rect.width * rect.height / (frame.width * frame.height)};
    }));
    assert.equal(cells.reduce((sum, cell) => sum + cell.count, 0), total);
    for (const cell of cells) assert(Math.abs(cell.ratio - cell.count / total) < .0005);
  };
  await panel.waitFor();
  await tile('spu:5101').waitFor();
  await checkArea(100);
  const payments = panel.getByRole('group', {name: '今日平台支付'});
  await payments.getByText('112 单').waitFor();
  assert.match(await payments.innerText(), /113 件/);
  assert.match(await payments.innerText(), /比履约明细多 12 单/);
  assert.equal(await panel.locator('.share-total').innerText(), '100 单');
  await snap('products');
  await button(/^新品占比/).click();
  assert.equal(await tile('group:新品').getAttribute('data-orders'), '46');
  assert.equal(await tile('group:上架日期未知').getAttribute('data-orders'), '1');
  assert.equal(await tile('unassigned').getAttribute('data-orders'), '2');
  await checkArea(100);
  await snap('new');
  await panel.locator('.share-legend').getByRole('button', {name:/^新品/}).click();
  await checkArea(46);
  assert.match(await tile('spu:5101').getAttribute('aria-label'), /组内 69.6%.*全店 32%/);
  await snap('drill');
  await button('返回全店').click();
  await button('按类目').click();
  assert.equal(await tile('group:毛毯').getAttribute('data-orders'), '14');
  await button(/^爆品占比/).click();
  assert.equal(await tile('group:爆品').getAttribute('data-orders'), '17');
  await search.fill('6203');
  await checkArea(100);
  assert.equal(await tile('rest').getAttribute('data-orders'), '83');
  await snap('search');
  await tile('spu:5103').click();
  await dialog.waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  await search.fill('5119');
  await panel.getByText(/占全店 0%/).waitFor();
  await search.fill('9999999999999999');
  await panel.getByText('未找到匹配商品').waitFor();
  await search.fill('地垫');
  await tile('spu:5101').waitFor();
  await search.fill('51');
  await panel.getByLabel('匹配的单品').selectOption('5101');
  assert.equal(await tile('rest').getAttribute('data-orders'), '68');
  await button('清除查找').click();
  await button('单品').click();
  await button('收起占比图').click();
  assert.equal(await panel.locator('.share-map').isVisible(), false);
  await button('展开占比图').click();
  for (const width of [1440, 375]) {
    await page.setViewportSize({width, height: 900});
    for (const theme of ['celadon-soft', 'ink-night', 'parchment-warm', 'moon-ivory']) {
      await page.evaluate(theme => document.documentElement.dataset.mingyuePreset = theme, theme);
      await page.waitForTimeout(240);
      await checkArea(100);
      assert(await panel.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
      await snap(theme + '-' + width);
    }
  }
  await refreshPayments({orderPayOrderNum: 0, orderPayGoodsNum: 0});
  await payments.getByText('0 单', {exact: true}).waitFor();
  await payments.getByText('比履约明细少 100 单').waitFor();
  await refreshPayments({orderPayOrderNum: 77, at: new Date(Date.now() - 86400000).toISOString()});
  await payments.getByText(/暂无今日支付报表/).waitFor();
  await refreshPayments({orderPayOrderNum: 100});
  await payments.getByText('100 单', {exact: true}).waitFor();
  assert.equal(await payments.locator('.payment-gap, .payment-units').count(), 0);
  await checkArea(100);
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  console.log('通过今日占比、组内下钻、全店分母、商品定位、零单与未知项、详情、四主题和双宽度面积核验');
};
