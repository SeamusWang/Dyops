const { openContext } = require('../src/browser');
const fs = require('fs');
const path = require('path');
const home = process.env.DYOPS_HOME || path.join(require('os').homedir(), '.dyops');
const w = JSON.parse(fs.readFileSync(path.join(home, 'web.json'), 'utf8'));
const OUT = 'D:/docment/deepseek-harness/default-workspace';

(async () => {
  const { ctx, page } = await openContext({ headless: true, viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 2 });
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  await page.goto(w.url, { waitUntil: 'networkidle' });
  const pages = (process.argv[2] || 'settings').split(',');
  for (const p of pages) {
    await page.click(`#nav button[data-page="${p}"]`);
    await new Promise((r) => setTimeout(r, 1400));
    await page.screenshot({ path: `${OUT}/shot-${p}.png`, fullPage: true });
  }
  console.log('errors:', errs.length ? errs.join(' | ') : 'none');
  await ctx.close();
})();
