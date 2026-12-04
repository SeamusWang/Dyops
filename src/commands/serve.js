'use strict';
/**
 * serve —— 启动本地看板（127.0.0.1，随机或指定端口，自动打开浏览器）。
 *
 *   dyops serve                 启动并打开浏览器
 *   dyops serve --port 7788     固定端口
 *   dyops serve --no-open       不自动开浏览器
 */
const { log } = require('../util');

function arg(args, name, dflt = null) {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return dflt;
  const v = args[i + 1];
  return v && !v.startsWith('--') ? v : true;
}

async function main(args) {
  if (args.includes('--stop')) {
    const info = require('../server').runningInfo();
    if (!info) {
      log.warn('看板没在运行');
      return 0;
    }
    try {
      process.kill(info.pid);
      log.ok(`已停止看板（pid ${info.pid}）`);
    } catch (e) {
      log.err(e.message);
      return 1;
    }
    return 0;
  }

  const existing = require('../server').runningInfo();
  if (existing) {
    log.warn(`看板已经在运行：${existing.url}`);
    log.dim('  要重启先：start.cmd serve --stop');
    return 0;
  }

  const port = arg(args, 'port', null);
  const open = !args.includes('--no-open');

  await require('../server').start({ port, open });
  log.dim('  按 Ctrl+C 停止');
  return null; // 常驻
}

module.exports = { main };
