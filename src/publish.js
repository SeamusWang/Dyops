'use strict';
/**
 * 发布层。
 *
 * 流程固定：打开 -> 判登录 -> 上传 -> 填写 -> (dryRun 截图+定位按钮) -> 提交 -> 判结果。
 * 每一步都截图，失败时截图就是唯一的诊断依据。
 *
 * 安全约束：
 *  - 默认 dryRun=true，只填不发
 *  - 提交前写 intent 记录，用于失败对账（防止重复发布）
 *  - 全程有头、随机间隔
 */
const fs = require('fs');
const path = require('path');
const { p, ensureDir, log } = require('./util');
const {
  openContext,
  firstVisible,
  findSubmit,
  shot,
  beat,
  sleep,
  dismissOverlays,
  pageAlive,
  typeInto,
} = require('./browser');
const { byId, detectLogin } = require('./platforms');

function runDir(tag) {
  const dir = p('runs', `${tag}-${Date.now()}`);
  ensureDir(dir);
  return dir;
}

function normalizeDesc(title, desc, topics = []) {
  const lines = [];
  if (title) lines.push(title);
  if (desc) lines.push(desc);
  if (topics && topics.length) {
    lines.push(topics.map((t) => (t.startsWith('#') ? t : `#${t}`)).join(' '));
  }
  return lines.join('\n\n').trim();
}

/** 快手/抖音登录页默认是密码登录，点一下"扫码登录"才能看到二维码 */
async function openQrTab(page) {
  for (const t of ['扫码登录', '二维码登录', '扫码']) {
    try {
      const loc = page.getByText(t, { exact: false }).first();
      if (await loc.isVisible({ timeout: 800 }).catch(() => false)) {
        await loc.click({ timeout: 3000 }).catch(() => {});
        await sleep(1200);
        return true;
      }
    } catch {
      /* 继续试下一个 */
    }
  }
  return false;
}

/** 登录：打开页面，等人扫码，轮询登录态 */
async function login({ platform, accountId = 'default', waitSeconds = 180 }) {
  const ad = byId(platform);
  if (!ad) throw new Error(`不支持的平台：${platform}（可选：kuaishou / douyin / bilibili / weibo / xiaohongshu）`);

  const { ctx, page } = await openContext({ accountId, headless: false });
  const dir = runDir(`login-${platform}`);
  try {
    await page.goto(ad.loginUrl || ad.publishUrl, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
    await sleep(1500);
    await openQrTab(page);
    await shot(page, path.join(dir, 'login.png'));
    log.info(`已打开 ${ad.name} 登录页，请用手机扫码。截图：${path.join(dir, 'login.png')}`);

    const deadline = Date.now() + waitSeconds * 1000;
    while (Date.now() < deadline) {
      await sleep(3000);
      const u = page.url();
      const leftLogin = !/(login|passport|sso|signin)/i.test(u);
      const st = await detectLogin(page).catch(() => ({ ok: false }));
      if (st.ok || leftLogin) {
        await sleep(2500);
        await shot(page, path.join(dir, 'logged-in.png'));
        // 记一笔登录态，看板的账号红绿灯读这个，不用每次开浏览器探测
        try {
          const accDir = p('accounts', accountId);
          fs.mkdirSync(accDir, { recursive: true });
          fs.writeFileSync(
            path.join(accDir, 'login.json'),
            JSON.stringify({ platform, ok: true, at: new Date().toISOString(), note: st.ok ? 'detected_upload_input' : 'url_left_login' }, null, 2),
            'utf8'
          );
        } catch {
          /* 记录失败不影响登录结果 */
        }
        return {
          ok: true,
          platform,
          accountId,
          screenshot: path.join(dir, 'logged-in.png'),
          note: st.ok ? 'detected_upload_input' : 'url_left_login',
        };
      }
    }
    return { ok: false, code: 'LOGIN_TIMEOUT', screenshot: path.join(dir, 'login.png') };
  } finally {
    await ctx.close().catch(() => {});
  }
}

/**
 * 发布。
 * @returns {ok, code, dryRun, screenshots, url, message}
 */
async function publish(opts) {
  const {
    platform,
    accountId = 'default',
    file,
    title = '',
    desc = '',
    topics = [],
    dryRun = true,
    headless = false,
    waitSuccessMs = 60000,
  } = opts;

  const ad = byId(platform);
  if (!ad) throw new Error(`不支持的平台：${platform}`);
  if (!fs.existsSync(file)) throw new Error(`文件不存在：${file}`);

  const dir = runDir(`publish-${platform}`);
  const shots = [];
  const mark = async (page, name) => {
    const f = path.join(dir, `${String(shots.length + 1).padStart(2, '0')}-${name}.png`);
    await shot(page, f).catch(() => {});
    shots.push(f);
    return f;
  };

  const { ctx, page } = await openContext({ accountId, headless });
  try {
    // 1. 打开发布页
    await page.goto(ad.publishUrl, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
    await sleep(2500);
    await mark(page, 'landing');

    // 2. 登录态
    const loginState = await detectLogin(page);
    if (!loginState.ok) {
      let qrShot = null;
      if (ad.loginUrl) {
        await page.goto(ad.loginUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
        await sleep(1800);
        await openQrTab(page);
        qrShot = await mark(page, 'login-qr');
      }
      return {
        ok: false,
        code: 'NEED_LOGIN',
        reason: loginState.reason,
        url: loginState.url,
        message: `未登录或登录已失效（${loginState.reason}）。首次接入先跑 dyops login --platform ${platform} 扫码。`,
        screenshots: shots,
        loginScreenshot: qrShot,
        runDir: dir,
      };
    }

    // 3. 上传文件
    const inputCount = await page.locator('input[type="file"]').count();
    if (!inputCount) {
      return { ok: false, code: 'NO_FILE_INPUT', message: '找不到上传控件（页面结构可能变了）', screenshots: shots, runDir: dir };
    }
    await page.locator('input[type="file"]').first().setInputFiles(file);
    await beat(800, 1600);
    await page
      .waitForFunction(
        () => {
          const v = document.querySelector('video');
          return !!v && (v.readyState > 0 || !!v.currentSrc);
        },
        { timeout: 30000 }
      )
      .catch(() => {});
    await mark(page, 'uploaded');

    // 4. 填写
    await dismissOverlays(page);
    const text = normalizeDesc(ad.hasTitleField ? title : '', desc, topics);
    const filled = {};
    if (ad.hasTitleField && title) {
      const titleBox = await firstVisible(page, ad.titleSelectors);
      if (titleBox) {
        filled.titleBy = await typeInto(page, titleBox, title);
        await beat(200, 500);
      }
    }
    const descBox = await firstVisible(page, ad.descSelectors);
    if (descBox) {
      filled.descBy = await typeInto(page, descBox, text);
      await beat(300, 700);

      // 回读校验：填进去的和想填的不一致，就如实报出来，不要假装成功
      try {
        const actual = (await descBox.innerText({ timeout: 3000 })).replace(/\s+/g, '');
        const expect = String(text).replace(/\s+/g, '');
        filled.descVerified = actual === expect;
        filled.descLength = { expect: expect.length, actual: actual.length };
        if (!filled.descVerified) {
          filled.descHead = actual.slice(0, 40);
        }
        // 让截图从第一行开始，方便肉眼确认
        await descBox.evaluate((el) => {
          el.scrollTop = 0;
          if (el.isContentEditable) {
            const r = document.createRange();
            r.selectNodeContents(el);
            r.collapse(true);
            const s = window.getSelection();
            s.removeAllRanges();
            s.addRange(r);
          }
        }).catch(() => {});
        await sleep(150);
      } catch {
        filled.descVerified = null; // 读不出来就不下结论
      }
    }
    await dismissOverlays(page);
    await mark(page, 'filled');

    if (!(await pageAlive(page))) {
      return {
        ok: false,
        code: 'PAGE_BROKEN',
        message: '填写后页面变空了（应用崩溃或跳走）。看截图定位。',
        screenshots: shots,
        runDir: dir,
      };
    }

    // 5. 定位提交按钮（dryRun 只定位不点）
    const submitBtn = await findSubmit(page, ad.submitTexts).catch(() => null);
    const submitBox = submitBtn ? await submitBtn.boundingBox().catch(() => null) : null;

    if (dryRun) {
      return {
        ok: true,
        dryRun: true,
        message: submitBtn
          ? filled.descVerified === false
            ? '预览完成，但描述回读和预期不一致，先看截图再决定要不要发'
            : '预览完成，未提交。发布按钮已定位，确认截图后加 --no-dry-run 真发'
          : '预览完成，未提交。但没定位到发布按钮，真发前需要修选择器',
        submitFound: !!submitBtn,
        submitBox,
        screenshots: shots,
        runDir: dir,
        filled: {
          title: ad.hasTitleField ? title : '(该平台无独立标题)',
          text,
          descVerified: filled.descVerified,
          descLength: filled.descLength,
        },
      };
    }

    if (!submitBtn) {
      return { ok: false, code: 'NO_SUBMIT_BUTTON', message: '找不到发布按钮', screenshots: shots, runDir: dir };
    }

    // 6. 写 intent（提交前落盘，用于失败对账）
    const intent = {
      runId: path.basename(dir),
      platform,
      accountId,
      file,
      size: fs.statSync(file).size,
      title,
      desc: text,
      at: new Date().toISOString(),
      status: 'submitting',
    };
    fs.writeFileSync(path.join(dir, 'intent.json'), JSON.stringify(intent, null, 2), 'utf8');

    // 6.5 点提交之前最后再查一次状态：用户在填表期间按了暂停，就不该发出去
    const gateNow = require('./state').guard({ allowStopped: true });
    if (gateNow.blocked) {
      intent.status = 'aborted_paused';
      fs.writeFileSync(path.join(dir, 'intent.json'), JSON.stringify(intent, null, 2), 'utf8');
      return {
        ok: false,
        code: gateNow.code,
        submitFound: true,
        screenshots: shots,
        runDir: dir,
        message: `${gateNow.message}（已上传并填好，但没有点发布）`,
      };
    }

    // 7. 提交
    await submitBtn.click();
    await beat(1200, 2000);
    await mark(page, 'after-submit');

    // 8. 判结果
    const deadline = Date.now() + waitSuccessMs;
    let success = false;
    let lastUrl = page.url();
    while (Date.now() < deadline) {
      lastUrl = page.url();
      if (ad.successUrlHints.some((h) => lastUrl.includes(h))) {
        success = true;
        break;
      }
      const body = await page.locator('body').innerText().catch(() => '');
      if (ad.successTexts.some((t) => body.includes(t))) {
        success = true;
        break;
      }
      await sleep(2000);
    }
    await mark(page, success ? 'success' : 'unconfirmed');
    // 跳转到作品管理页后列表要几秒才加载出来，
    // 立刻截图会拍到"共0个作品"，容易误判失败
    if (success && /manage|list/.test(lastUrl)) {
      await sleep(4000);
      await mark(page, 'list');
    }

    intent.status = success ? 'published' : 'uncertain';
    intent.result_url = lastUrl;
    fs.writeFileSync(path.join(dir, 'intent.json'), JSON.stringify(intent, null, 2), 'utf8');

    if (success) {
      // 标记成片库里的这条为"已发布"，之后清理时就可以放心删
      try {
        require('./media').markPublished({ videoPath: file, platform, url: lastUrl });
      } catch {
        /* 标记失败不影响发布结果 */
      }
      return {
        ok: true,
        code: 'PUBLISHED',
        url: lastUrl,
        submitFound: true,
        screenshots: shots,
        runDir: dir,
        message: '已提交，平台返回成功信号',
      };
    }
    return {
      ok: false,
      code: 'UNCERTAIN',
      url: lastUrl,
      screenshots: shots,
      runDir: dir,
      message: '点了发布但没拿到明确成功信号。先去平台确认是否已发出，不要直接重试（会重复发）',
    };
  } catch (e) {
    await mark(page, 'error').catch(() => {});
    return { ok: false, code: 'EXCEPTION', message: e.message, screenshots: shots, runDir: dir };
  } finally {
    await ctx.close().catch(() => {});
  }
}

module.exports = { login, publish, runDir, normalizeDesc };
