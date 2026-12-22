const assert = require('node:assert/strict');
const path = require('node:path');

// Uses the same isolated routing and mock shops as test_workbench_modes_ui.cjs.
module.exports = async function verifyDirectory(page, evidence, result) {
  const directory = page.getByRole('dialog', {name: '全部功能', exact: true});
  const opener = page.getByRole('button', {name: '全部功能', exact: true});
  const open = async () => {
    await opener.click();
    await directory.waitFor();
  };
  const select = async id => {
    const button = directory.locator('[data-tool="' + id + '"]');
    const title = await button.evaluate(node => node.firstChild.textContent);
    await button.click();
    await directory.waitFor({state: 'hidden'});
    await page.getByRole('heading', {level: 1, name: title, exact: true}).waitFor();
  };
  const snap = async name => {
    await page.waitForTimeout(400);
    await page.screenshot({path: path.join(evidence, name + '.png')});
  };
  await page.setViewportSize({width: 1440, height: 940});
  const fullSync = page.locator('.workspace-store-actions .full-collection-button');
  await fullSync.hover();
  assert.notEqual(await fullSync.evaluate(node => getComputedStyle(node).backgroundImage), 'none');
  await open();
  const ids = await directory.locator('[data-tool]').evaluateAll(nodes => nodes.map(node => node.dataset.tool));
  assert.equal(ids.length, 20);
  assert.equal(new Set(ids).size, 20);
  await snap('directory');
  const stats = directory.locator('summary').filter({hasText: '本机使用统计'});
  const optIn = directory.getByLabel('记录使用次数');
  await stats.click();
  assert.equal(await optIn.isChecked(), false);
  await optIn.check();
  await select('image-stamp');
  const draft = page.locator('#stamp-text');
  await draft.fill('Only in draft');
  await open();
  await stats.click();
  await directory.getByText('1 次', {exact:true}).waitFor();
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('mingyue.usage.daily')));
  assert.deepEqual(Object.values(saved), [{'image-stamp':1}]);
  await optIn.uncheck();
  await directory.getByText('清空统计', {exact:true}).click();
  await page.keyboard.press('Escape');
  assert.equal(await draft.inputValue(), 'Only in draft');
  await open();
  await directory.getByText('采集与通知设置',{exact:true}).click();
  await page.getByRole('dialog', {name:'采集与通知设置'}).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await draft.inputValue(), 'Only in draft');
  result.checks.push('目录关闭和跨页设置保留草稿，本机统计默认关闭、按日计数、关闭与清空');

  const overflows = [];
  for (const width of [1440, 375]) {
    await page.setViewportSize({width, height: width === 375 ? 812 : 940});
    await open();
    if (width === 375) await snap('directory-small');
    for (const id of ids) {
      if (!await directory.isVisible()) await open();
      await select(id);
      if (id === 'qualification') {
        await page.getByRole('button', {name:'警示声明确认', exact:true}).click();
        assert(await page.getByText('开始确认警示声明', {exact:true}).isVisible());
        assert(!await page.getByText('开始上传实拍图和 GCC', {exact:true}).isVisible());
      } else if (id === 'features') {
        await page.getByRole('button', {name:'活动价格与资格', exact:true}).click();
        assert(await page.getByText('读取本地活动数据', {exact:true}).isVisible());
      } else if (id === 'images') {
        const more = page.getByRole('button', {name:/^画布工具/});
        await more.click();
        assert(await page.getByText('刷新画布', {exact:true}).isVisible());
        await more.click();
      } else if (id === 'price-review') {
        const fold = page.locator('summary').filter({hasText:'编辑价格预设'});
        await fold.click();
        await page.getByLabel('活动折扣', {exact:true}).fill('0.751');
        await fold.click();
        await fold.click();
        assert.equal(await page.getByLabel('活动折扣', {exact:true}).inputValue(), '0.751');
        await fold.click();
      }
      await page.mouse.move(1, 1);
      await snap(id + '-' + width);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      if (overflow > 1) overflows.push({id, width, overflow});
      console.log(width, id, overflow);
    }
    await page.keyboard.press('Control+k');
    await page.getByRole('option', {name:/^辅助与设置/}).click();
    await page.locator('main .tool-index').waitFor();
    assert.equal(await page.locator('main .tool-index [data-tool]').count(), 20);
    await snap('more-' + width);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
  }
  assert.deepEqual(overflows, []);
  assert.equal(await page.evaluate(() => localStorage.getItem('mingyue.usage.daily')), null);
  result.checks.push('桌面与窄屏 21 页入口、资质及运营切换、核价草稿、画布工具，无整页横向溢出');
};
