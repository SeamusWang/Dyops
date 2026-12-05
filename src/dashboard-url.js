'use strict';
/**
 * 看板地址的单一来源。
 *
 * 规则：
 *   - 被问到地址 → 保证服务真的在跑（没跑就拉起来）
 *   - open=true 时**只开一次浏览器**：在 web.json 里记 opened_at，
 *     之后同一个服务实例不再重复弹新标签页
 *   - 永远不碰运行状态（pause/start 由用户决定）
 */
const fs = require('fs');
const { readJson, p } = require('./util');

function webFile() {
  return p('web.json');
}

/** 已在跑的地址；没有就 null */
function url() {
  try {
    const server = require('./server');
    const info = server.runningInfo();
    return info ? info.url : null;
  } catch {
    return null;
  }
}

function markOpened() {
  try {
    const f = webFile();
    const info = readJson(f, null) || {};
    info.opened_at = new Date().toISOString();
    fs.writeFileSync(f, JSON.stringify(info, null, 2), 'utf8');
  } catch {
    /* 记录失败不影响打开 */
  }
}

function openedAlready() {
  const info = readJson(webFile(), null) || {};
  return !!info.opened_at;
}

/**
 * 保证在跑；open=true 时按需打开一次浏览器。
 * @returns {Promise<{url:string, started:boolean, opened:boolean}>}
 */
async function ensure({ open = false } = {}) {
  const server = require('./server');

  const maybeOpen = (u) => {
    if (!open) return false;
    if (openedAlready()) return false; // 已经开过，别重复弹
    server.openBrowser(u);
    markOpened();
    return true;
  };

  const running = server.runningInfo();
  if (running) {
    const opened = maybeOpen(running.url);
    return { url: running.url, started: false, opened };
  }

  const { spawn } = require('child_process');
  const path = require('path');
  const entry = path.join(require('./util').PROJECT_ROOT, 'bin', 'dyops.js');
  const child = spawn(process.execPath, [entry, 'serve', '--no-open'], {
    detached: true,
    stdio: 'ignore',
    env: process.env,
  });
  child.unref();

  const deadline = Date.now() + 6000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 150));
    const info = server.runningInfo();
    if (info) {
      const opened = maybeOpen(info.url);
      return { url: info.url, started: true, opened };
    }
  }
  const last = readJson(webFile(), null);
  return { url: last ? last.url : null, started: true, opened: false };
}

module.exports = { url, ensure, openedAlready };
