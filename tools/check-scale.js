// 验证：切换缩放后，图表容器与 canvas 尺寸是否一致
const { openContext } = require('../src/browser');
const fs = require('fs');
const path = require('path');
const home = process.env.DYOPS_HOME || path.join(require('os').homedir(), '.dyops');
const w = JSON.parse(fs.readFileSync(path.join(home, 'web.json'), 'utf8'));

(async () => {
  const { ctx, page } = await openContext({ headless: true, viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  await page.goto(w.url, { waitUntil: 'networkidle' });
  await page.click('#nav button[data-page="analytics"]');
  await new Promise((r) => setTimeout(r, 1200));

  const measure = () =>
    page.evaluate(() => {
      const out = {};
      document.querySelectorAll('.chart canvas').forEach((c) => {
        const box = c.parentElement.getBoundingClientRect();
        out[c.parentElement.id] = {
          box: Math.round(box.width) + 'x' + Math.round(box.height),
          canvas: c.width + 'x' + c.height,
          match: Math.abs(c.getBoundingClientRect().width - box.width) < 2,
        };
      });
      return out;
    });

  const before = await measure();
  // 切到「特大」
  await page.evaluate(() => {
    localStorage.setItem('dyops-scale', '1.32');
    document.documentElement.style.setProperty('--scale', '1.32');
    window.dispatchEvent(new Event('resize'));
  });
  await new Promise((r) => setTimeout(r, 900));
  const after = await measure();

  console.log('缩放前:', JSON.stringify(before));
  console.log('缩放后:', JSON.stringify(after));
  console.log('errors:', errs.length ? errs.join(' | ') : 'none');
  await ctx.close();
})();
