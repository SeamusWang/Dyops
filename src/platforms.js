'use strict';
/**
 * 平台适配层。
 *
 * 每个平台一套：入口地址、登录判定、上传/填写/提交的选择器候选、结果判定。
 *
 * 重要：网页结构会变，选择器是"多候选 + 按文案兜底"，失败时一定截图。
 * 首次接入某个平台，务必先跑 dryRun 看截图，再真发。
 */

const PLATFORMS = [
  {
    id: 'kuaishou',
    name: '快手',
    home: 'https://cp.kuaishou.com',
    publishUrl: 'https://cp.kuaishou.com/article/publish/video',
    loginUrl: 'https://passport.kuaishou.com/pc/account/login',
    // 快手发布页：作品描述是富文本，没有独立标题框
    hasTitleField: false,
    fileInputs: ['input[type="file"]', 'input[accept*="video"]'],
    descSelectors: [
      'div[contenteditable="true"]',
      'div.ql-editor',
      'textarea[placeholder*="描述"]',
      'textarea',
    ],
    titleSelectors: [],
    submitTexts: ['发布', '立即发布', '发布作品'],
    successUrlHints: ['/article/manage', '/article/list', 'publish/success'],
    successTexts: ['发布成功', '作品已发布', '审核中'],
  },
  {
    id: 'douyin',
    name: '抖音',
    home: 'https://creator.douyin.com',
    publishUrl: 'https://creator.douyin.com/creator-micro/content/upload',
    loginUrl: 'https://creator.douyin.com/',
    hasTitleField: true,
    fileInputs: ['input[type="file"]', 'input[accept*="video"]'],
    titleSelectors: ['input[placeholder*="标题"]', 'input[placeholder*="作品"]', '.semi-input'],
    descSelectors: ['div.zone-container', 'div[contenteditable="true"]', '.zone-container'],
    submitTexts: ['发布', '立即发布'],
    successUrlHints: ['/content/manage', '/content/post/success'],
    successTexts: ['发布成功', '作品发布成功', '审核中'],
  },
  {
    id: 'bilibili',
    name: '哔哩哔哩',
    home: 'https://member.bilibili.com',
    publishUrl: 'https://member.bilibili.com/platform/upload/video/frame',
    loginUrl: 'https://passport.bilibili.com/login',
    hasTitleField: true,
    fileInputs: ['input[type="file"]'],
    titleSelectors: ['input[placeholder*="标题"]', '.video-title input', 'input[maxlength="80"]'],
    descSelectors: ['textarea[placeholder*="简介"]', '.desc-textarea', 'textarea'],
    submitTexts: ['立即投稿', '发布', '投稿'],
    successUrlHints: ['/platform/upload/text/edit', 'success'],
    successTexts: ['投稿成功', '发布成功', '审核中'],
  },
  {
    id: 'weibo',
    name: '微博',
    home: 'https://weibo.com',
    publishUrl: 'https://weibo.com/upload/channel',
    loginUrl: 'https://weibo.com/login.php',
    hasTitleField: false,
    fileInputs: ['input[type="file"]'],
    descSelectors: ['textarea[placeholder*="分享"]', 'textarea', 'div[contenteditable="true"]'],
    titleSelectors: [],
    submitTexts: ['发布', '发送'],
    successUrlHints: ['/upload/success', 'weibo.com/u/'],
    successTexts: ['发布成功', '上传成功'],
  },
  {
    id: 'xiaohongshu',
    name: '小红书',
    home: 'https://creator.xiaohongshu.com',
    publishUrl: 'https://creator.xiaohongshu.com/publish/publish',
    loginUrl: 'https://creator.xiaohongshu.com/login',
    hasTitleField: true,
    fileInputs: ['input[type="file"]', 'input[accept*="video"]'],
    titleSelectors: ['input[placeholder*="标题"]', '.title-input input', 'input[placeholder*="填写标题"]'],
    descSelectors: ['div[contenteditable="true"]', '#post-textarea', 'textarea'],
    submitTexts: ['发布', '发布笔记'],
    successUrlHints: ['/publish/success', '/new/note'],
    successTexts: ['发布成功', '笔记发布成功'],
  },
];

function byId(id) {
  return PLATFORMS.find((p) => p.id === id) || null;
}

/** 登录墙判定：URL 跳登录 + 页面出现扫码/请登录文案 + 找不到上传框 */
async function detectLogin(page) {
  const url = page.url();
  if (/(login|passport|sso|signin|account\/login)/i.test(url)) {
    return { ok: false, reason: 'redirected_to_login', url };
  }
  const body = await page.locator('body').innerText().catch(() => '');
  if (/扫码登录|二维码登录|请先登录|登录后(才能|即可|可)/.test(body)) {
    return { ok: false, reason: 'login_wall', url };
  }
  const hasFile = await page.locator('input[type="file"]').count().catch(() => 0);
  if (!hasFile) {
    return { ok: false, reason: 'no_upload_input', url };
  }
  return { ok: true, url };
}

module.exports = { PLATFORMS, byId, detectLogin };
