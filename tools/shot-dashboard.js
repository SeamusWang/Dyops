const { openContext } = require('../src/browser');
const fs = require('fs');
const w = JSON.parse(fs.readFileSync('D:/docment/deepseek-harness/default-workspace/dyops-data/web.json', 'utf8'));
const OUT = 'D:/docment/deepseek-harness/default-workspace';

(async () => {
  const { ctx, page } = await openContext({ headless: true, viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
  await page.goto(w.url, { waitUntil: 'networkidle' });
  await new Promise((r) => setTimeout(r, 2500));
  await page.screenshot({ path: `${OUT}/shot-overview.png`, fullPage: true });

  for (const [nav, file] of [['analytics', 'shot-analytics'], ['schedule', 'shot-schedule'], ['review', 'shot-review']]) {
    await page.click(`#nav button[data-page="${nav}"]`);
    await new Promise((r) => setTimeout(r, 1500));
    await page.screenshot({ path: `${OUT}/${file}.png`, fullPage: true });
  }
  console.log('page errors:', errs.length ? errs.slice(0, 5).join(' | ') : 'none');
  await ctx.close();
})();
