const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require(process.env.WORKBENCH_TEST_PLAYWRIGHT || './local_tools/dxm-uploader/_internal/playwright/driver/package');
const {ORIGIN, workbenchAssets} = require('./traffic-workbench-test-fixture.cjs');

const base = new URL(process.env.WORKBENCH_TEST_BASE_URL || ORIGIN + '/?client_id=fortune-ui&mall_id=111&browser=Chrome');
const result = {at: new Date().toISOString(), checks: [], errors: [], external: [], writes: []};
const pass = label => result.checks.push(label);
const mock = {products: [], scopes: [], entries: [], rules: {}, coverage: {}, catalog: [], collections: [], traffic: []};
const version = JSON.parse(fs.readFileSync(path.join(__dirname, 'workbench-release.json'), 'utf8')).version;

(async () => {
  const noWebGL = process.env.FORTUNE_DISABLE_WEBGL === '1';
  const browser = await chromium.launch({
    args: noWebGL ? ['--disable-webgl'] : [],
    executablePath: process.env.WORKBENCH_TEST_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true,
  });
  const page = await browser.newPage({viewport: {width: 1440, height: 1050}, locale: 'zh-CN'});
  page.setDefaultTimeout(15000);
  page.on('pageerror', error => result.errors.push(error.message));
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('fortune-ui-clean')) {
      localStorage.removeItem('mingyue.daily.fortune.v1');
      sessionStorage.setItem('fortune-ui-clean', '1');
    }
  });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== base.origin) {
      result.external.push(url.href);
      return route.abort('blockedbyclient');
    }
    if (url.pathname.startsWith('/api/')) {
      if (route.request().method() !== 'GET') {
        result.writes.push(`${route.request().method()} ${url.pathname}`);
        return route.abort('blockedbyclient');
      }
      let data = {};
      if (url.pathname === '/api/health') data = {ok: true, version};
      else if (url.pathname === '/api/state') data = mock;
      else if (url.pathname === '/api/collector/control') data = {clients: {}, commands: [], task_summary: {}, active_tasks: [], task_runs: []};
      else if (url.pathname === '/api/collector/state') data = {shops: [], records: {}, receipts: [], counts: {}};
      else if (url.pathname === '/api/patrol/state') data = {mallId: '111', health: {items: [], unclearedCount: 0}, trafficAttention: {items: [], available: true}, window: {active: false, slot: '', date: ''}, forceModal: false};
      else if (url.pathname === '/api/image-studio/status') data = {online: false, base_url: '', port: 18030, can_start: false};
      return route.fulfill({json: data});
    }
    return workbenchAssets(route);
  });

  await page.goto(base.href, {waitUntil: 'domcontentloaded'});
  const entry = page.locator('[data-fortune-entry]');
  await entry.waitFor();
  assert.match(await entry.innerText(), /明月灵签/);
  await entry.click();

  const dialog = page.locator('.fortune-dialog');
  await dialog.waitFor({state: 'visible'});
  const scene = dialog.getByRole('img', {name: '朱漆实木签筒与三十二支描金竹签'});
  await scene.waitFor();
  if (noWebGL) {
    await scene.locator('img').evaluate(image => image.decode());
    assert.equal(await scene.getAttribute('data-renderer'), 'still');
    pass('关闭 WebGL 时可加载三维模型静帧');
  } else {
    await page.waitForFunction(() => document.querySelector('.fortune-scene')?.style.getPropertyValue('--zoom') === '0');
    assert.equal(await scene.getAttribute('data-renderer'), 'webgl2');
    assert(await scene.locator('canvas').evaluate(canvas => canvas.width > 500 && !!canvas.getContext('webgl2')));
    pass('已初始化朱漆木筒和签束的 WebGL2 场景');
  }
  const calendarText = await dialog.innerText();
  assert(!calendarText.includes('??'));
  for (const token of ['星期', '农历', '干支', '财神', '喜神']) {
    assert(calendarText.includes(token), `calendar missing ${token}`);
  }
  pass('题额入口打开宋风灵签弹窗并显示北京时间、农历、干支、财神喜神信息');

  for (const secret of ['司命密匣', '必出上上签', '重置今日签']) {
    assert(!calendarText.includes(secret), `secret text leaked: ${secret}`);
  }
  pass('正常界面没有任何可见作弊暗门文案');

  await dialog.getByRole('button', {name: '摇筒求签'}).click();
  await dialog.locator('.fortune-phase-shaking').waitFor();
  assert(await dialog.locator('.fortune-draw-button').isDisabled());
  const caption = dialog.locator('.fortune-inscription');
  await caption.waitFor();
  const shownNumber = await caption.locator('span').innerText();
  const shownTitle = await caption.locator('strong').innerText();
  if (!noWebGL) {
    await page.waitForFunction(() => document.querySelector('.fortune-scene')?.style.getPropertyValue('--zoom') === '1');
  }
  await dialog.locator('[data-fortune-slip]').waitFor({state: 'visible', timeout: 8000});
  assert.equal(await dialog.locator('.fortune-slip-ribbon').innerText(), '明月灵签 · ' + shownNumber);
  assert.equal(await dialog.locator('.fortune-slip-heading h2').innerText(), shownTitle);
  pass('摇筒时禁止连抽，特写签号与签题均与签笺一致');
  const slipText = await dialog.locator('[data-fortune-slip]').innerText();
  for (const token of ['签解', '经商心法', '今日宜', '今日忌', '事业开单', '财运利润', '贵人协作', '心境健康', '开运色', '财神吉位']) {
    assert(slipText.includes(token), `slip missing ${token}`);
  }
  const slip = dialog.locator('[data-fortune-slip]');
  assert.equal(await slip.getAttribute('data-fresh'), 'true');
  const bounds = await dialog.boundingBox();
  assert.equal(bounds.width, page.viewportSize().width);
  assert.equal(bounds.height, page.viewportSize().height);
  assert.equal(await dialog.evaluate(el => getComputedStyle(el).borderWidth), '0px');
  pass('灵签全屏无外框，寺庙到木案连续铺满视口');
  const poem = slip.locator('.fortune-poem p');
  assert.equal(await poem.count(), 4);
  const columns = await poem.evaluateAll(lines => lines.map(line => ({
    writing: getComputedStyle(line).writingMode,
    left: line.getBoundingClientRect().left,
  })));
  assert(columns.every(({writing, left}, index) =>
    writing === 'vertical-rl' && (!index || left < columns[index - 1].left)));
  await slip.evaluate(async desk => {
    const dialog = desk.closest('dialog');
    const surfaces = [getComputedStyle(dialog, '::after'), getComputedStyle(desk.querySelector('.fortune-paper'))];
    await Promise.all(surfaces.map(surface => {
      const source = surface.backgroundImage.match(/url\("([^"]+)"\)/);
      const image = new Image();
      image.src = source[1];
      return image.decode();
    }));
  });
  pass('木案和纸纹加载成功，四列签诗由右向左竖排');
  const normalLot = await dialog.locator('[data-fortune-slip] .fortune-slip-ribbon').innerText();
  pass(`正常动画揭晓签笺（${normalLot}）并渲染完整解签信息`);

  await page.reload({waitUntil: 'domcontentloaded'});
  await page.locator('[data-fortune-entry]').click();
  await page.locator('.fortune-dialog [data-fortune-slip]').waitFor({state: 'visible'});
  assert.equal(await page.locator('.fortune-slip-ribbon').innerText(), normalLot);
  assert.equal(await page.locator('.fortune-draw-button').count(), 0);
  assert.equal(await slip.getAttribute('data-fresh'), null);
  assert.equal(await slip.evaluate(el => el.getAnimations({subtree:true}).length), 0);
  pass('重看今日签直接显示签解，不重复落印');
  pass('刷新后保持同一支当日灵签且不显示重抽按钮');

  // Secret Door 1: 5 rapid clicks on seal
  const seal = page.locator('[data-fortune-seal]');
  for (let i = 0; i < 5; i++) await seal.click();
  const secretBox = page.locator('[aria-label="司命密匣"]');
  await secretBox.waitFor({state: 'visible'});
  await secretBox.locator('select').first().selectOption('lotId');
  await secretBox.locator('select').nth(1).selectOption('1');
  await secretBox.getByRole('button', {name: /重置今日签/}).click();
  await secretBox.getByRole('button', {name: '隐匿密匣'}).click();
  assert.equal(await page.locator('[aria-label="司命密匣"]').count(), 0);
  await dialog.getByRole('button', {name: '摇筒求签'}).click();
  await dialog.locator('[data-fortune-slip]').waitFor({state: 'visible', timeout: 8000});
  assert.equal(await dialog.locator('.fortune-slip-ribbon').innerText(), '明月灵签 · 第〇一签');
  assert.equal(await page.locator('[aria-label="司命密匣"]').count(), 0);
  pass('暗门一可连点开启、钦点第〇一签、隐匿后精准出签且自动复位');

  // Secret Door 2A: Alt+Shift+L
  await page.keyboard.press('Alt+Shift+L');
  await dialog.getByRole('button', {name: '摇筒求签'}).waitFor({state: 'visible'});
  assert.equal(await page.locator('[aria-label="司命密匣"]').count(), 0);
  await dialog.getByRole('button', {name: '摇筒求签'}).click();
  await dialog.locator('[data-fortune-slip]').waitFor({state: 'visible', timeout: 8000});
  assert.equal(await dialog.locator('.fortune-grade').innerText(), '上上签');
  pass('暗门二 Alt+Shift+L 无痕锁定上上签且不展开密匣');

  // Secret Door 2B: Long-press bamboo stage 1.5s
  await page.locator('.fortune-close').click();
  await page.evaluate(() => localStorage.removeItem('mingyue.daily.fortune.v1'));
  await page.locator('[data-fortune-entry]').click();
  const stage = page.locator('.fortune-stage');
  await stage.waitFor({state: 'visible'});
  const box = await stage.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await new Promise(resolve => setTimeout(resolve, 1650));
  await page.mouse.up();
  assert.equal(await page.locator('[aria-label="司命密匣"]').count(), 0);
  await dialog.getByRole('button', {name: '摇筒求签'}).click();
  await dialog.locator('[data-fortune-slip]').waitFor({state: 'visible', timeout: 8000});
  assert.equal(await dialog.locator('.fortune-grade').innerText(), '上上签');
  pass('暗门二长按签筒 1.5s 无痕锁定上上签');

  // 4 themes + 375px + 0 backdrop-filter
  for (const preset of ['celadon-soft', 'parchment-warm', 'moon-ivory', 'ink-night']) {
    await page.evaluate(value => { document.documentElement.dataset.mingyuePreset = value; }, preset);
    for (const width of [1440, 375]) {
      await page.setViewportSize({width, height: 860});
      const check = await page.evaluate(() => {
        const dlg = document.querySelector('.fortune-dialog');
        const shell = document.querySelector('.fortune-dialog-shell');
        const bf = [...document.querySelectorAll('.fortune-dialog, .fortune-dialog *')]
          .filter(el => getComputedStyle(el).backdropFilter !== 'none').length;
        return {
          titleInk: getComputedStyle(dlg.querySelector('.fortune-slip-heading h2')).color,
          readingInk: getComputedStyle(dlg.querySelector('.fortune-reading h3')).color,
          dlgRight: Math.round(dlg.getBoundingClientRect().right),
          winW: window.innerWidth,
          shellOverflow: shell.scrollWidth > shell.clientWidth + 1,
          bf,
        };
      });
      assert.equal(check.dlgRight <= check.winW + 1, true, `dialog right overflow in ${preset}@${width}: ${JSON.stringify(check)}`);
      assert.equal(check.shellOverflow, false, `dialog inner overflow in ${preset}@${width}: ${JSON.stringify(check)}`);
      assert.equal(check.titleInk, 'rgb(53, 26, 15)');
      assert.equal(check.readingInk, 'rgb(152, 45, 30)');
      assert.equal(check.bf, 0, `backdrop-filter found in ${preset}`);
    }
  }
  pass('四套明月主题在桌面与 375px 窄屏无溢出、0 毛玻璃');

  await page.keyboard.press('Alt+Shift+L');
  await stage.waitFor();
  await dialog.locator('.fortune-draw-button').click();
  await dialog.locator('.fortune-phase-rising').waitFor();
  const interrupted = await caption.locator('span').innerText();
  await page.keyboard.press('Escape');
  await dialog.waitFor({state: 'hidden'});
  await entry.click();
  await dialog.locator('.fortune-slip-ribbon').waitFor();
  assert.equal(await dialog.locator('.fortune-slip-ribbon').innerText(), '明月灵签 · ' + interrupted);
  pass('375px 出签中关闭重开保留原签');
  await page.emulateMedia({reducedMotion: 'reduce'});
  await page.keyboard.press('Alt+Shift+L');
  await stage.waitFor();
  await dialog.locator('.fortune-draw-button').click();
  await dialog.locator('[data-fortune-slip]').waitFor({timeout: 1300});
  assert.equal(await slip.evaluate(el => el.getAnimations({subtree:true}).length), 0);
  pass('减少动态效果模式直接揭签');
  assert.equal(result.errors.length, 0, result.errors.join('\n'));
  assert.equal(result.external.length, 0, result.external.join('\n'));
  assert.equal(result.writes.length, 0, result.writes.join('\n'));
  await browser.close();
  console.log(JSON.stringify({...result, passed: true}, null, 2));
})().catch(async error => {
  console.error(JSON.stringify({...result, passed: false, error: error.message}, null, 2));
  process.exit(1);
});
