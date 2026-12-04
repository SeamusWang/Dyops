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
  for (const [nav, file] of [['strategy', 'shot-strategy.png'], ['accounts', 'shot-accounts.png']]) {
    await page.click(`#nav button[data-page="${nav}"]`);
    await new Promise((r) => setTimeout(r, 1200));
    await page.screenshot({ path: `${OUT}/${file}`, fullPage: true });
  }
  console.log('errors:', errs.length ? errs.join(' | ') : 'none');
  await ctx.close();
})();
