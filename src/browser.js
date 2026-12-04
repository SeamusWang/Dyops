'use strict';
/**
 * 浏览器层：持久化 profile + 人类节奏。
 *
 * 原则（和 AGENTS.md 一致）：
 *  - 默认有头。无头必吃滑块，这是硬事实。
 *  - 不做反检测伪装（不改 webdriver 标记），只做"别太像机器人"：
 *    稳定指纹、中文环境、操作间隔随机。
 *  - 每个账号一个独立 profile，登录态互不干扰。
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');
const { p, ensureDir } = require('./util');

function findExecutable() {
  const cands = [];
  const bases = [process.env['PROGRAMFILES'], process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA];
  for (const base of bases) {
    if (!base) continue;
    cands.push(path.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'));
    cands.push(path.join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
  }
  if (process.platform === 'darwin') {
    cands.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
    cands.push('/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge');
  } else if (process.platform === 'linux') {
    cands.push('/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser');
  }
  return cands.find((c) => c && fs.existsSync(c)) || null;
}

function profilePath(accountId) {
  const dir = p('accounts', accountId, 'profile');
  ensureDir(dir);
  return dir;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => a + Math.floor(Math.random() * (b - a));

/** 人类节奏：操作之间停一下，不要 0ms 连点 */
async function beat(min = 260, max = 900) {
  await sleep(rand(min, max));
}

async function openContext({ accountId = 'default', headless = false, viewport = { width: 1440, height: 900 } } = {}) {
  const exe = findExecutable();
  if (!exe) throw new Error('没有找到 Chrome / Edge，无法操作浏览器');
  const ctx = await chromium.launchPersistentContext(profilePath(accountId), {
    executablePath: exe,
    headless,
    viewport,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    args: ['--no-first-run', '--no-default-browser-check', '--disable-dev-shm-usage'],
  });
  ctx.setDefaultTimeout(20000);
  const pages = ctx.pages();
  const page = pages.length ? pages[0] : await ctx.newPage();
  return { ctx, page, executable: exe };
}

/** 在多个候选选择器里找第一个可见的 */
async function firstVisible(page, selectors, timeout = 6000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    for (const sel of selectors) {
      try {
        const loc = page.locator(sel).first();
        if (await loc.isVisible({ timeout: 500 }).catch(() => false)) return loc;
      } catch {
        /* 继续试下一个 */
      }
    }
    await sleep(250);
  }
  return null;
}

/** 按文案找按钮 */
async function buttonByText(page, texts, timeout = 8000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    for (const t of texts) {
      try {
        const loc = page.getByText(t, { exact: false }).first();
        if (await loc.isVisible({ timeout: 500 }).catch(() => false)) return loc;
      } catch {
        /* ignore */
      }
    }
    await sleep(250);
  }
  return null;
}

async function shot(page, file) {
  ensureDir(path.dirname(file));
  await page.screenshot({ path: file, fullPage: false });
  return file;
}

/**
 * 关掉新手引导 / 遮挡层。
 *
 * 快手用的是 react-joyride，会在页面上盖一层 spotlight 吃掉点击。
 * 教训：**不要 remove 节点**——那是 React 管理的子树，删了会让整个应用崩成白屏。
 * 正确做法是注入 CSS 把引导层藏掉并让指针事件穿透，DOM 树保持不变。
 */
async function dismissOverlays(page) {
  await page
    .evaluate(() => {
      const id = 'dyops-overlay-killer';
      if (document.getElementById(id)) return;
      const style = document.createElement('style');
      style.id = id;
      style.textContent = `
        #react-joyride-portal,
        .react-joyride__overlay,
        .react-joyride__spotlight,
        .react-joyride__tooltip { display:none !important; pointer-events:none !important; }
      `;
      document.head.appendChild(style);
    })
    .catch(() => {});
  // 顺手点掉常见的"跳过/我知道了"（存在才点，点不到不算错）
  for (const t of ['跳过', '我知道了', '知道了', '稍后再说']) {
    try {
      const loc = page.getByText(t, { exact: false }).first();
      if (await loc.isVisible({ timeout: 300 }).catch(() => false)) {
        await loc.click({ timeout: 1200 }).catch(() => {});
        await sleep(300);
      }
    } catch {
      /* ignore */
    }
  }
  await sleep(150);
}

/** 页面是否还活着（防止白屏了还继续填） */
async function pageAlive(page) {
  const text = await page.locator('body').innerText().catch(() => '');
  return text.replace(/\s/g, '').length > 80;
}

/**
 * 找提交按钮。
 * 必须严格：页面上常有"发布视频"标题、"发布作品"侧边栏入口，
 * 用模糊匹配很容易点错，一点错整个表单就没了。
 */
async function findSubmit(page, texts) {
  // 1) 语义按钮 + 文本完全相等
  for (const t of texts) {
    for (const role of ['button', 'link']) {
      const loc = page.getByRole(role, { name: t, exact: true });
      const n = await loc.count().catch(() => 0);
      for (let i = 0; i < n; i++) {
        const el = loc.nth(i);
        if (await el.isVisible().catch(() => false)) {
          const box = await el.boundingBox().catch(() => null);
          // 侧边栏按钮通常贴左边，排除
          if (box && box.x < 300) continue;
          return el;
        }
      }
    }
  }
  // 2) 元素文本严格等于目标词（快手这类站点的按钮是 div[class*="button"]，不是 <button>）
  for (const t of texts) {
    const loc = page
      .locator('button, [role="button"], a, div[class*="button"], span[class*="button"], div[class*="btn"], span[class*="btn"]')
      .filter({ hasText: new RegExp(`^\\s*${t}\\s*$`) });
    const n = await loc.count().catch(() => 0);
    for (let i = 0; i < n; i++) {
      const el = loc.nth(i);
      if (await el.isVisible().catch(() => false)) {
        const box = await el.boundingBox().catch(() => null);
        // 侧边栏按钮贴左边，排除；太小的（纯文字节点）也排除
        if (!box || box.x < 300 || box.width < 40 || box.height < 20) continue;
        return el;
      }
    }
  }
  return null;
}

/** 往输入框写文字：先 fill（不触发点击遮挡问题），失败再退回点击+键盘 */
async function typeInto(page, locator, text) {
  try {
    await locator.fill(text, { timeout: 5000 });
    await sleep(200);
    return 'fill';
  } catch {
    await locator.click({ timeout: 5000, force: true }).catch(() => {});
    await sleep(150);
    await page.keyboard.type(text, { delay: 25 });
    return 'type';
  }
}

module.exports = {
  findExecutable,
  profilePath,
  openContext,
  firstVisible,
  buttonByText,
  shot,
  dismissOverlays,
  pageAlive,
  findSubmit,
  typeInto,
  sleep,
  rand,
  beat,
};
