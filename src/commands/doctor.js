'use strict';
/**
 * doctor —— 环境自检。输出人读的表 + 可选 JSON。
 * 只读，不改任何东西（除了写一个临时探针文件）。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { p, ensureDir, log, run, which, humanSize, writeAtomic } = require('../util');
const cfgmod = require('../config');

const MIN_NODE = 20;

function checkNode() {
  const major = parseInt(process.versions.node.split('.')[0], 10);
  const bundled = require('../util').bundledDirs().some((d) => d.toLowerCase().includes('node'));
  return {
    id: 'node',
    name: 'Node.js',
    status: major >= MIN_NODE ? 'ok' : 'fail',
    detail: `v${process.versions.node}${bundled ? '（内置）' : ''}`,
    fix: major >= MIN_NODE ? null : `需要 Node ${MIN_NODE}+，或直接用 start.cmd 启动（走内置 node）`,
  };
}

function checkFfmpeg() {
  const bin = which('ffmpeg');
  if (!bin) {
    return {
      id: 'ffmpeg',
      name: 'ffmpeg',
      status: 'fail',
      detail: '未找到',
      fix: process.platform === 'win32' ? 'winget install Gyan.FFmpeg，或确认 runtime/ffmpeg/bin 存在' : 'brew install ffmpeg',
    };
  }
  const r = run('ffmpeg', ['-version'], { timeout: 8000 });
  const v = (r.stdout.split('\n')[0] || '').trim();
  const bundled = /[\\/]runtime[\\/]ffmpeg[\\/]/i.test(bin);
  return {
    id: 'ffmpeg',
    name: 'ffmpeg',
    status: r.ok ? 'ok' : 'warn',
    detail: (bundled ? '（内置）' : '') + (v.slice(0, 50) || bin),
    fix: null,
  };
}

function checkChrome() {
  const candidates = [];
  if (process.platform === 'win32') {
    for (const base of [process.env['PROGRAMFILES'], process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA]) {
      if (!base) continue;
      candidates.push(path.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'));
      candidates.push(path.join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
    }
  } else if (process.platform === 'darwin') {
    candidates.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
    candidates.push('/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge');
  } else {
    candidates.push('/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser');
  }
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return { id: 'chrome', name: 'Chromium 内核浏览器', status: 'ok', detail: c, fix: null };
  }
  return {
    id: 'chrome',
    name: 'Chromium 内核浏览器',
    status: 'fail',
    detail: '未找到',
    fix: '装一个官方 Chrome（发布和渲染都要用，必须是有头可用的）',
  };
}

function checkHome() {
  try {
    ensureDir(p());
    const probe = p('.doctor-probe');
    writeAtomic(probe, 'ok');
    fs.unlinkSync(probe);
    return { id: 'home', name: '数据目录可写', status: 'ok', detail: p(), fix: null };
  } catch (e) {
    return { id: 'home', name: '数据目录可写', status: 'fail', detail: e.message, fix: `检查权限，或用 DYOPS_HOME 换个目录` };
  }
}

function checkConfig() {
  if (!cfgmod.exists()) {
    return {
      id: 'config',
      name: '配置文件',
      status: 'warn',
      detail: '还没有 config.yaml',
      fix: 'cp config.example.yaml config.yaml，然后填 models.llm 的 key',
    };
  }
  const { ok, errors, warnings } = cfgmod.load();
  if (!ok) {
    return {
      id: 'config',
      name: '配置文件',
      status: 'fail',
      detail: `${errors.length} 个错误`,
      fix: 'node bin/dyops.js config check',
    };
  }
  return {
    id: 'config',
    name: '配置文件',
    status: warnings.length ? 'warn' : 'ok',
    detail: cfgmod.configPath() + (warnings.length ? `（${warnings.length} 个提醒）` : ''),
    fix: null,
  };
}

function checkDisk() {
  try {
    const st = fs.statfsSync(p());
    const free = st.bavail * st.bsize;
    return {
      id: 'disk',
      name: '磁盘剩余',
      status: free > 5 * 1024 ** 3 ? 'ok' : 'warn',
      detail: humanSize(free),
      fix: free > 5 * 1024 ** 3 ? null : '建议留 5GB 以上给视频产物',
    };
  } catch {
    return { id: 'disk', name: '磁盘剩余', status: 'ok', detail: '未知（当前平台不支持）', fix: null };
  }
}

function run_checks() {
  return [checkNode(), checkFfmpeg(), checkChrome(), checkHome(), checkConfig(), checkDisk()];
}

function printTable(results) {
  const icon = { ok: '✓', warn: '!', fail: '✗' };
  const paint = { ok: '\x1b[32m', warn: '\x1b[33m', fail: '\x1b[31m' };
  const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
  console.log('\n环境自检\n');
  for (const r of results) {
    const c = useColor ? paint[r.status] : '';
    const reset = useColor ? '\x1b[0m' : '';
    console.log(`  ${c}${icon[r.status]}${reset} ${r.name.padEnd(18)} ${r.detail}`);
  }
  const bad = results.filter((r) => r.status === 'fail');
  const warns = results.filter((r) => r.status === 'warn');
  if (bad.length || warns.length) {
    console.log('\n需要处理：\n');
    for (const r of [...bad, ...warns]) {
      if (r.fix) console.log(`  ${r.name}: ${r.fix}`);
    }
  }
  console.log('');
  if (!bad.length && !warns.length) log.ok('环境就绪');
  else if (!bad.length) log.warn('可以继续，但有提醒项');
  else log.err(`${bad.length} 项阻塞，先修完再继续`);
}

function main(args) {
  const json = args.includes('--json');
  const results = run_checks();
  if (json) {
    console.log(JSON.stringify({ ok: !results.some((r) => r.status === 'fail'), checks: results }, null, 2));
  } else {
    printTable(results);
  }
  return results.some((r) => r.status === 'fail') ? 1 : 0;
}

module.exports = { main, run_checks };
