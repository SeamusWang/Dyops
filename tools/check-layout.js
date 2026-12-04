'use strict';
/**
 * 布局自检：把模板渲染出来，量每个元素的真实位置，
 * 确认没有越界、没有被裁切、没有压到平台 UI 安全区。
 *
 * 用法：node tools/check-layout.js
 */
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { openContext } = require('../src/browser');
const { buildHtml } = require('../src/render-anim');

const CASES = [
  {
    name: '正常三行',
    scenes: [
      { kicker: '第一个反常识', title: '剪辑难的<em>不是</em>节奏', sub: '是取舍。你删掉的东西，决定了留下的东西有多重。' },
      { kicker: '第二个反常识', title: '爆款不靠<em>选题</em>', sub: '同一个选题，换一个前 3 秒，播放能差 10 倍。' },
      { kicker: '所以', title: '先做<em>一条</em>能看的', sub: '再想一天十条。顺序反了，账号就废了。' },
    ],
  },
  {
    name: '超长标题',
    scenes: [
      {
        kicker: '压力测试',
        title: '这是一个特别特别长的标题用来测试自动缩小字号之后还能不能完整显示不被裁切掉',
        sub: '副标题也很长：如果标题和副标题同时超长，布局必须自己缩到安全区以内。',
      },
    ],
  },
  { name: '超短标题', scenes: [{ kicker: '短', title: '短', sub: '最短。' }] },
  { name: '无副标题', scenes: [{ kicker: '只有标题', title: '一句话讲完' }] },
  { name: '英文数字', scenes: [{ kicker: 'Mixed', title: 'Claude Code 4.5 发布了', sub: 'Context window 200K, price $3/M tokens.' }] },
];

(async () => {
  const SRC = path.join(__dirname, '..', 'templates', 'base-anim', 'template.html');
  const tmp = path.join(__dirname, '..', '.layout-check');
  fs.mkdirSync(tmp, { recursive: true });

  const { ctx, page } = await openContext({ headless: true, viewport: { width: 1080, height: 1920 } });
  let bad = 0;
  try {
    for (const c of CASES) {
      const durs = c.scenes.map(() => 4);
      const html = buildHtml(c.scenes, durs, 8);
      const f = path.join(tmp, `${c.name}.html`);
      fs.writeFileSync(f, html, 'utf8');
      await page.goto(pathToFileURL(f).href, { waitUntil: 'load' });
      await page.waitForFunction(() => window.__ready === true);

      for (let i = 0; i < c.scenes.length; i++) {
        await page.evaluate((t) => window.__seek(t), i * 4 + 2.4); // 场景第 60% 处，内容已完全入场
        const m = await page.evaluate(() => {
          const sc = document.querySelectorAll('.scene');
          const out = [];
          sc.forEach((el, idx) => {
            if (getComputedStyle(el).display === 'none') return;
            const parts = el.querySelectorAll('.kicker, .title, .sub, .rule');
            parts.forEach((p2) => {
              const r = p2.getBoundingClientRect();
              if (r.width === 0 && r.height === 0) return;
              out.push({
                scene: idx,
                cls: p2.className.split(' ')[0],
                x: Math.round(r.x),
                y: Math.round(r.y),
                right: Math.round(r.right),
                bottom: Math.round(r.bottom),
                text: (p2.innerText || '').slice(0, 18),
              });
            });
          });
          return out;
        });
        for (const r of m) {
          const issues = [];
          // 安全区：左 96 / 右 140 / 上 260 / 下 380（右侧留点赞评论栏）
          if (r.x < 0 || r.y < 0 || r.right > 1080 || r.bottom > 1920) issues.push('越界');
          if (r.x < 96 - 1) issues.push(`左边距不足(${r.x})`);
          if (r.right > 1080 - 140 + 1) issues.push(`右边距不足(${1080 - r.right})`);
          if (r.y < 260 - 1) issues.push(`顶部安全区(${r.y})`);
          if (r.bottom > 1920 - 380 + 1) issues.push(`底部安全区(${r.bottom})`);
          if (issues.length) {
            bad++;
            console.log(`✗ [${c.name}] 场景${i} ${r.cls} "${r.text}" -> ${issues.join(' / ')}  rect=${r.x},${r.y},${r.right},${r.bottom}`);
          }
        }
      }
      console.log(`✓ ${c.name}（${c.scenes.length} 场景）检查完`);
    }
  } finally {
    await ctx.close().catch(() => {});
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log(bad ? `\n${bad} 处布局问题` : '\n全部在安全区内');
  process.exit(bad ? 1 : 0);
})().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
