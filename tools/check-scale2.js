const { openContext } = require('../src/browser');
const fs = require('fs');
const path = require('path');
const home = process.env.DYOPS_HOME || path.join(require('os').homedir(), '.dyops');
const w = JSON.parse(fs.readFileSync(path.join(home, 'web.json'), 'utf8'));
const OUT = 'D:/docment/deepseek-harness/default-workspace';

(async () => {
  const scale = process.argv[2] || '1.32';
  const pageName = process.argv[3] || 'analytics';
  const { ctx, page } = await openContext({ headless: true, viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 2 });
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  await page.addInitScript((s) => localStorage.setItem('dyops-scale', s), scale);
  await page.goto(w.url, { waitUntil: 'networkidle' });
  await page.click(`#nav button[data-page="${pageName}"]`);
  await new Promise((r) => setTimeout(r, 1600));

  const info = await page.evaluate(() => {
    const rows = [];
    document.querySelectorAll('.chart').forEach((el) => {
      const cv = el.querySelector('canvas');
      const b = el.getBoundingClientRect();
      rows.push({
        id: el.id,
        box: Math.round(b.width) + 'x' + Math.round(b.height),
        canvas: cv ? cv.width + 'x' + cv.height : 'none',
      });
    });
    return rows;
  });
  await page.screenshot({ path: `${OUT}/shot-scale-${scale}-${pageName}.png`, fullPage: true });
  console.log('scale', scale, JSON.stringify(info));
  console.log('errors:', errs.length ? errs.join(' | ') : 'none');
  await ctx.close();
})();
