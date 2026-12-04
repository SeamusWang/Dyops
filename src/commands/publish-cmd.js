'use strict';
/**
 * login / publish / platforms 命令。
 */
const fs = require('fs');
const path = require('path');
const { log, p } = require('../util');
const { PLATFORMS } = require('../platforms');
const { login, publish } = require('../publish');

function arg(args, name, dflt = null) {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return dflt;
  const v = args[i + 1];
  return v && !v.startsWith('--') ? v : true;
}

function listPlatforms() {
  log.title('支持的平台');
  for (const p of PLATFORMS) {
    console.log(`  ${p.id.padEnd(12)} ${p.name.padEnd(8)} ${p.publishUrl}`);
  }
  console.log('');
  log.dim('首次接入：dyops login --platform <id>  然后 dyops publish --platform <id> --file ... （先 dryRun）');
  return 0;
}

async function doLogin(args) {
  const platform = arg(args, 'platform');
  if (!platform) {
    log.err('用法：dyops login --platform <kuaishou|douyin|bilibili|weibo|xiaohongshu>');
    return 1;
  }
  const account = arg(args, 'account', 'default');
  const wait = Number(arg(args, 'wait', 180));
  log.title(`登录 ${platform}`);
  log.dim('浏览器会打开，请用手机扫码。登录态会存进该账号的 profile。');
  const r = await login({ platform, accountId: account, waitSeconds: wait });
  if (r.ok) {
    log.ok(`已登录（${account}）`);
    return 0;
  }
  log.err(`登录未完成：${r.code}`);
  if (r.screenshot) log.info(`截图：${r.screenshot}`);
  return 1;
}

async function doPublish(args) {
  const platform = arg(args, 'platform');
  const file = arg(args, 'file');
  if (!platform || !file) {
    log.err('用法：dyops publish --platform <id> --file <mp4> [--title ...] [--desc ...] [--topics "#a,#b"] [--no-dry-run]');
    return 1;
  }
  const dryRun = !args.includes('--no-dry-run');
  const title = arg(args, 'title', '') || '';
  const desc = arg(args, 'desc', '') || '';
  const topicsRaw = arg(args, 'topics', '') || '';
  const topics = subjects(topicsRaw);
  const account = arg(args, 'account', 'default');

  log.title(`发布到 ${platform}${dryRun ? '（预览模式，不会真发）' : '（真发）'}`);
  log.dim(`文件：${file}`);
  if (!fs.existsSync(file)) {
    log.err(`文件不存在：${file}`);
    return 1;
  }

  const r = await publish({ platform, accountId: account, file, title, desc, topics, dryRun });
  for (const s of r.screenshots || []) log.dim(`  截图 ${s}`);

  if (r.ok && r.dryRun) {
    log.ok('预览已生成，未提交。确认截图无误后加 --no-dry-run 真发。');
    return 0;
  }
  if (r.ok) {
    log.ok(`已提交：${r.url || ''}`);
    return 0;
  }
  log.err(`${r.code}：${r.message}`);
  if (r.code === 'NEED_LOGIN') log.info(`下一步：dyops login --platform ${platform}`);
  if (r.code === 'UNCERTAIN') log.warn('不要直接重试，先去平台后台确认是否已发出');
  return 1;
}

function subjects(raw) {
  if (!raw || typeof raw !== 'string') return [];
  return raw.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean);
}

module.exports = { listPlatforms, doLogin, doPublish };
