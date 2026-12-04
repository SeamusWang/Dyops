'use strict';
/**
 * daemon —— 常驻执行器（不调 LLM，只推进已落盘的决定）。
 *
 *   dyops daemon start        前台守着（Ctrl+C 停）；--bg 则后台跑
 *   dyops daemon stop         发信号，优雅退出
 *   dyops daemon status       是否在跑 / 下次运行时间 / 最近结果
 *   dyops daemon logs [-n 30] 看日志尾巴
 *   dyops daemon install      加入开机自启（Windows 启动文件夹）
 *   dyops daemon uninstall    移除开机自启
 */
const { log, paint, C, nowIso } = require('../util');
const daemon = require('../daemon');

function arg(args, name, dflt = null) {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return dflt;
  const v = args[i + 1];
  return v && !v.startsWith('--') ? v : true;
}

function fmtNext(iso) {
  if (!iso) return '—';
  const t = new Date(iso);
  const mins = Math.round((t.getTime() - Date.now()) / 60000);
  const when = t.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  if (mins <= 0) return `${when}（已到点，下个 tick 触发）`;
  return `${when}（约 ${mins} 分钟后）`;
}

function cmdStatus() {
  const pid = daemon.runningPid();
  const info = daemon.info() || {};
  log.title('daemon');
  if (pid) {
    console.log(`  状态     ${paint(C.green, '● 运行中')}  pid ${pid}`);
  } else {
    console.log(`  状态     ${paint(C.dim, '○ 未运行')}`);
  }
  console.log(`  下次运行  ${fmtNext(info.next_run_at)}`);
  console.log(`  上次 tick ${info.last_tick ? new Date(info.last_tick).toLocaleString('zh-CN') : '—'}`);
  console.log(`  上次执行  ${info.last_run_at ? new Date(info.last_run_at).toLocaleString('zh-CN') : '—'}`);
  if (Array.isArray(info.last_result) && info.last_result.length) {
    console.log(`  上次结果  ${info.last_result.map((r) => `${r.step}${r.ok === false ? '✗' : ''}`).join(', ')}`);
  }
  console.log(`  累计周期  ${info.cycles || 0}`);
  console.log(`  日志      ${daemon.LOG_FILE()}`);
  if (!pid) {
    console.log('');
    log.dim('启动：start.cmd daemon start   开机自启：start.cmd daemon install');
  }
  return 0;
}

function cmdLogs(args) {
  const n = Number(arg(args, 'n', 30));
  const rows = daemon.tailLog(n);
  if (!rows.length) {
    log.warn('还没有日志');
    return 0;
  }
  for (const r of rows) {
    const t = r.at ? new Date(r.at).toLocaleTimeString('zh-CN') : '';
    const col = r.level === 'error' ? C.red : r.level === 'warn' ? C.yellow : C.dim;
    console.log(`  ${t} ${paint(col, (r.level || 'info').padEnd(5))} ${r.msg}${r.order ? `  [${r.order}]` : ''}${r.error ? `  ${r.error}` : ''}`);
  }
  return 0;
}

function cmdStart(args) {
  if (args.includes('--bg')) {
    const { spawn } = require('child_process');
    const path = require('path');
    const child = spawn(process.execPath, [path.join(require('../util').PROJECT_ROOT, 'bin', 'dyops.js'), 'daemon', 'start'], {
      detached: true,
      stdio: 'ignore',
      env: process.env,
    });
    child.unref();
    setTimeout(() => {
      const pid = daemon.runningPid();
      if (pid) log.ok(`daemon 已在后台运行  pid ${pid}`);
      else log.err('后台启动失败，试前台：start.cmd daemon start');
    }, 1200);
    return 0;
  }
  return daemon.startDaemon();
}

async function main(args) {
  const sub = args[0] || 'status';
  switch (sub) {
    case 'start':
      return cmdStart(args.slice(1));
    case 'stop':
      return daemon.stopDaemon();
    case 'restart':
      daemon.stopDaemon();
      return cmdStart(args.slice(1));
    case 'status':
      return cmdStatus();
    case 'logs':
      return cmdLogs(args.slice(1));
    case 'install':
      return daemon.installAutostart();
    case 'uninstall':
      return daemon.uninstallAutostart();
    default:
      log.info('用法：daemon <start|stop|restart|status|logs|install|uninstall>');
      return 1;
  }
}

module.exports = { main };
