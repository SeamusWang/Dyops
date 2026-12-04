'use strict';
/**
 * 通用工具：路径、日志、子进程、原子写、JSONL。
 * 零依赖，只用 Node 内置模块。
 */
const os = require('os');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const PROJECT_ROOT = path.resolve(__dirname, '..');

/**
 * 便携包内置运行时：优先用包里的 node / ffmpeg，不依赖系统 PATH。
 * 这样拷到一台没装 ffmpeg 的机器上也能直接跑。
 */
const RUNTIME = path.join(PROJECT_ROOT, 'runtime');

function bundledDirs() {
  const dirs = [path.join(RUNTIME, 'node'), path.join(RUNTIME, 'ffmpeg', 'bin')];
  return dirs.filter((d) => fs.existsSync(d));
}

function applyBundledPath() {
  const dirs = bundledDirs();
  if (!dirs.length) return dirs;
  const cur = process.env.PATH || '';
  const missing = dirs.filter((d) => !cur.toLowerCase().includes(d.toLowerCase()));
  if (missing.length) process.env.PATH = [...missing, cur].join(path.delimiter);
  return dirs;
}

applyBundledPath();

function home() {
  return process.env.DYOPS_HOME
    ? path.resolve(process.env.DYOPS_HOME)
    : path.join(os.homedir(), '.dyops');
}

function p(...parts) {
  return path.join(home(), ...parts);
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

/** 原子写：先写临时文件再 rename，避免半截文件。 */
function writeAtomic(file, content) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, file);
}

function readJson(file, fallback = null) {
  try {
    // Windows 上很多工具写文件会带 BOM，JSON.parse 会直接失败
    const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

function writeJson(file, obj) {
  writeAtomic(file, JSON.stringify(obj, null, 2) + '\n');
}

function readJsonl(file) {
  try {
    return fs
      .readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

function appendJsonl(file, obj) {
  ensureDir(path.dirname(file));
  fs.appendFileSync(file, JSON.stringify(obj) + '\n', 'utf8');
}

const C = {
  reset: '\x1b[0m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  cyan: '\x1b[36m',
  bold: '\x1b[1m',
};

function colorOn() {
  return process.stdout.isTTY && !process.env.NO_COLOR;
}

function paint(code, s) {
  return colorOn() ? code + s + C.reset : s;
}

const log = {
  info: (s) => console.log(s),
  ok: (s) => console.log(`${paint(C.green, '✓')} ${s}`),
  warn: (s) => console.log(`${paint(C.yellow, '!')} ${s}`),
  err: (s) => console.error(`${paint(C.red, '✗')} ${s}`),
  dim: (s) => console.log(paint(C.dim, s)),
  title: (s) => console.log(`\n${paint(C.bold, s)}`),
};

/** 跑命令，返回 {ok, code, stdout, stderr, missing} */
function run(cmd, args = [], opts = {}) {
  const r = spawnSync(cmd, args, {
    encoding: 'utf8',
    timeout: opts.timeout || 15000,
    windowsHide: true,
    ...opts,
  });
  if (r.error) {
    return { ok: false, missing: r.error.code === 'ENOENT', code: -1, stdout: '', stderr: r.error.message };
  }
  return { ok: r.status === 0, code: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}

/** 找出可执行文件的绝对路径，找不到返回 null */
function which(cmd) {
  const probe = process.platform === 'win32' ? 'where' : 'which';
  const r = run(probe, [cmd], { timeout: 5000 });
  if (!r.ok) return null;
  const first = r.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0];
  return first || null;
}

function fileExists(f) {
  try {
    return fs.statSync(f).isFile();
  } catch {
    return false;
  }
}

function dirExists(f) {
  try {
    return fs.statSync(f).isDirectory();
  } catch {
    return false;
  }
}

function humanSize(n) {
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(n >= 10 || i === 0 ? 0 : 1)}${u[i]}`;
}

function nowIso() {
  return new Date().toISOString();
}

function ts() {
  return new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19);
}

/**
 * 取媒体时长（秒）。
 *
 * 优先用 ffprobe（最准）；没装 ffprobe 就退回解析 `ffmpeg -i` 的 stderr。
 * 这样便携包可以只带 ffmpeg.exe 一个二进制，省掉 88MB 的 ffprobe。
 */
function probeDuration(file) {
  if (which('ffprobe')) {
    const r = run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file], {
      timeout: 30000,
    });
    const n = parseFloat((r.stdout || '').trim());
    if (Number.isFinite(n) && n > 0) return n;
  }
  const r = run('ffmpeg', ['-hide_banner', '-i', file, '-f', 'null', '-'], { timeout: 30000 });
  const text = `${r.stderr || ''}\n${r.stdout || ''}`;
  const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text);
  if (!m) return null;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + parseFloat(m[3]);
}

module.exports = {
  PROJECT_ROOT,
  RUNTIME,
  bundledDirs,
  probeDuration,
  home,
  p,
  ensureDir,
  writeAtomic,
  readJson,
  writeJson,
  readJsonl,
  appendJsonl,
  log,
  paint,
  C,
  run,
  which,
  fileExists,
  dirExists,
  humanSize,
  nowIso,
  ts,
};
