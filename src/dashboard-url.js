'use strict';
/**
 * 看板地址的单一来源。
 *
 * 规则：只要被问到地址，就保证服务真的在跑（没跑就拉起来），
 * 然后把 http://127.0.0.1:<真实端口> 返回给调用方。
 */
const { readJson } = require('./util');

function webFile() {
  return require('./util').p('web.json');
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

/**
 * 保证在跑：没跑就后台拉起来，等它写 web.json。
 * @returns {Promise<{url:string, started:boolean}>}
 */
async function ensure({ open = false } = {}) {
  const server = require('./server');
  const running = server.runningInfo();
  if (running) {
    if (open) server.openBrowser(running.url);
    return { url: running.url, started: false };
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
      if (open) server.openBrowser(info.url);
      return { url: info.url, started: true };
    }
  }
  const last = readJson(webFile(), null);
  return { url: last ? last.url : null, started: true };
}

module.exports = { url, ensure };
