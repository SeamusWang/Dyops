// 分行质量检查：每行字数、是否出现单字行、是否越界
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { openContext } = require('../src/browser');
const { buildHtml } = require('../src/render-anim');

const TITLES = [
  '剪辑难的<em>不是</em>节奏',
  '爆款不靠<em>选题</em>',
  '日更<em>不等于</em>增长',
  '先做<em>一条</em>能看的',
  '这是一个特别特别长的标题用来测试自动缩小字号之后还能不能完整显示不被裁切掉',
  '短',
  'Claude Code 4.5 发布了',
  '为什么你剪了三个月还是没人看',
];

(async () => {
  const tmp = 'D:/docment/deepseek-harness/default-workspace/_lines';
  fs.mkdirSync(tmp, { recursive: true });
  const scenes = TITLES.map((t, i) => ({ kicker: `case ${i + 1}`, title: t, sub: '副标题测试。' }));
  const html = buildHtml(scenes, scenes.map(() => 4), 8);
  const f = path.join(tmp, 'a.html');
  fs.writeFileSync(f, html, 'utf8');

  const { ctx, page } = await openContext({ headless: true, viewport: { width: 1080, height: 1920 } });
  let bad = 0;
  try {
    await page.goto(pathToFileURL(f).href, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__ready === true);
    for (let i = 0; i < scenes.length; i++) {
      await page.evaluate((t) => window.__seek(t), i * 4 + 2.4);
      const info = await page.evaluate(() => {
        const el = document.querySelectorAll('.scene')[0];
        const sc = [...document.querySelectorAll('.scene')].find((s) => getComputedStyle(s).display !== 'none');
        if (!sc) return null;
        const t = sc.querySelector('.title');
        const lines = [...t.querySelectorAll('.line')].map((l) => {
          const cs = [...l.querySelectorAll('.ch')];
          return { n: cs.length, text: cs.map((c) => c.textContent).join(''), w: Math.round(l.getBoundingClientRect().width) };
        });
        const r = t.getBoundingClientRect();
        const sr = sc.querySelector('.sub').getBoundingClientRect();
        return {
          size: getComputedStyle(t).fontSize,
          lines,
          titleRect: { x: Math.round(r.x), y: Math.round(r.y), right: Math.round(r.right), bottom: Math.round(r.bottom) },
          subBottom: Math.round(sr.bottom),
        };
      });
      if (!info) {
        console.log(`✗ case ${i + 1}: 没找到可见场景`);
        bad++;
        continue;
      }
      const issues = [];
      if (info.titleRect.right > 1080 - 140 + 1) issues.push('右边越界');
      if (info.titleRect.x < 96 - 1) issues.push('左边越界');
      if (info.titleRect.bottom > 1920 - 380 + 1) issues.push('底部越界');
      if (info.subBottom > 1920 - 380 + 1) issues.push('副标题越界');
      if (info.lines.length > 1 && info.lines[info.lines.length - 1].n < 2) issues.push('末行单字');
      if (info.lines.length > 4) issues.push('超过4行');
      const tag = issues.length ? '✗' : '✓';
      if (issues.length) bad++;
      console.log(
        `${tag} ${String(i + 1).padStart(2)}. ${TITLES[i].slice(0, 18).padEnd(20)} size=${info.size.padStart(6)} 行=[${info.lines
          .map((l) => l.n)
          .join('+')}] ${issues.join(' / ')}`
      );
      if (issues.length) console.log(`      分行: ${info.lines.map((l) => `"${l.text}"`).join(' | ')}`);
    }
  } finally {
    await ctx.close().catch(() => {});
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log(bad ? `\n${bad} 处问题` : '\n分行全部正常');
  process.exit(bad ? 1 : 0);
})().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
