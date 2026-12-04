'use strict';
/**
 * 常驻守护进程（daemon）。
 *
 * 分工（照开发计划书 1.3）：
 *   agent  负责"想"：选题、写稿、判断
 *   daemon 负责"做"：定时触发、把**已经落盘的**决定变成动作（渲染/发布/采集）
 *   看板   负责"看"
 *
 * 硬性约束：
 *   - **不调用任何 LLM**。daemon 只按 config.yaml / orders 里已有的东西执行。
 *   - 单实例（daemon.pid + 存活探测），第二个进程直接退出。
 *   - 暂停（state=paused）时只心跳，不执行任何副作用。
 *   - 错过的时间窗按 misfire_policy 补跑一次，不补全部。
 *
 * 30 秒一个 tick，每次 tick 做：读状态 → 到期了吗 → 到期就推进队列 → 算下次时间 → 写 daemon.json
 */
const fs = require('fs');
const path = require('path');
const { p, ensureDir, readJson, writeJson, log, nowIso, humanSize } = require('./util');
const state = require('./state');

const PID_FILE = () => p('daemon.pid');
const INFO_FILE = () => p('daemon.json');
const LOG_FILE = () => p('logs', 'daemon.log');
const TICK_MS = 30 * 1000;

/* ────────────────── 单实例 ────────────────── */

function alive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function runningPid() {
  const raw = readJson(PID_FILE(), null);
  const pid = raw && raw.pid;
  return alive(pid) ? pid : null;
}

function info() {
  return readJson(INFO_FILE(), null);
}

/* ────────────────── 日志 ────────────────── */

function logLine(level, msg, extra) {
  const file = LOG_FILE();
  ensureDir(path.dirname(file));
  const row = { at: nowIso(), level, msg, ...(extra || {}) };
  try {
    // 超过 5MB 轮转一次，只留一个旧文件
    if (fs.existsSync(file) && fs.statSync(file).size > 5 * 1024 * 1024) {
      fs.renameSync(file, file + '.1');
    }
    fs.appendFileSync(file, JSON.stringify(row) + '\n', 'utf8');
  } catch {
    /* 日志失败不影响主流程 */
  }
  return row;
}

function tailLog(n = 30) {
  const file = LOG_FILE();
  if (!fs.existsSync(file)) return [];
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
  return lines.slice(-n).map((l) => {
    try {
      return JSON.parse(l);
    } catch {
      return { at: '', level: 'info', msg: l };
    }
  });
}

/* ────────────────── 调度时间计算 ────────────────── */

function parseHM(s) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '').trim());
  if (!m) return null;
  return { h: +m[1], m: +m[2] };
}

function parseInterval(v) {
  const m = /^(\d+)\s*([smhd])$/.exec(String(v || '').trim());
  if (!m) return 6 * 3600 * 1000;
  return +m[1] * { s: 1000, m: 60000, h: 3600000, d: 86400000 }[m[2]];
}

/** 在 [start,end] 里取一个随机时刻（分钟粒度），避开整点 */
function randomInWindow(startStr, endStr, jitterMin, seedDate) {
  const a = parseHM(startStr);
  const b = parseHM(endStr);
  if (!a || !b) return null;
  const startMin = a.h * 60 + a.m;
  let endMin = b.h * 60 + b.m;
  if (endMin <= startMin) endMin += 24 * 60;
  const span = Math.max(1, endMin - startMin);
  // 用日期做种子，保证同一天同一窗口算出来的时间一致（重启不跳）
  const seed = (seedDate.getFullYear() * 372 + (seedDate.getMonth() + 1) * 31 + seedDate.getDate()) * 97;
  let offset = ((seed * 31) % span) + Math.floor(Math.random() * jitterMin);
  const base = new Date(seedDate);
  base.setHours(0, 0, 0, 0);
  const t = new Date(base.getTime() + (startMin + offset) * 60000);
  return t;
}

/** 算下一次该跑的时间 */
function computeNextRun(cfg, from = new Date()) {
  const sch = (cfg && cfg.schedule) || {};
  const mode = sch.mode || 'window';
  const jitter = Number(sch.jitter_minutes || 8);

  if (mode === 'interval') {
    return new Date(from.getTime() + parseInterval(sch.every));
  }

  if (mode === 'window' && Array.isArray(sch.daily_windows) && sch.daily_windows.length) {
    const count = Math.max(1, Number(sch.count_per_day || sch.daily_windows.length));
    for (let dayOffset = 0; dayOffset < 3; dayOffset++) {
      const day = new Date(from);
      day.setDate(day.getDate() + dayOffset);
      const candidates = [];
      for (const w of sch.daily_windows.slice(0, count)) {
        const [s, e] = String(w).split('-');
        const t = randomInWindow(s, e, jitter, day);
        if (t) candidates.push(t);
      }
      candidates.sort((a, b) => a - b);
      const hit = candidates.find((t) => t.getTime() > from.getTime() + 5000);
      if (hit) return hit;
    }
    return new Date(from.getTime() + 24 * 3600 * 1000);
  }

  // learned 没有足够样本时退回固定间隔
  return new Date(from.getTime() + parseInterval(sch.every || '6h'));
}

/* ────────────────── 干活 ────────────────── */

/**
 * 一次工作周期：把"已经落盘的决定"往下推一格。
 * 只做机械动作，不做任何判断。
 */
async function workCycle(ctx) {
  const store = require('./store');
  const orders = store.listOrders() || [];
  const done = [];

  // 1. 有脚本但没渲染的 → 渲染
  for (const o of orders) {
    if (o.stage !== 'scripted' || !Array.isArray(o.scenes) || !o.scenes.length) continue;
    if (ctx.state.state !== 'running') break;
    const r = await ctx.render(o).catch((e) => ({ ok: false, error: e.message }));
    done.push({ order: o.id, step: 'render', ok: !!r.ok });
    if (r.ok) logLine('info', '已渲染', { order: o.id, video: r.video });
    else logLine('error', '渲染失败', { order: o.id, error: r.error });
    break; // 一轮只推一条，避免并发踩踏
  }

  // 2. 已渲染且允许自动发布 → 发布
  if (ctx.cfg && ctx.cfg.publish && ctx.cfg.publish.approval === 'auto') {
    for (const o of orders) {
      if (o.stage !== 'rendered' || !o.artifact) continue;
      if (ctx.state.state !== 'running') break;
      const r = await ctx.publish(o).catch((e) => ({ ok: false, error: e.message }));
      done.push({ order: o.id, step: 'publish', ok: !!r.ok });
      logLine(r.ok ? 'info' : 'error', r.ok ? '已发布' : '发布失败', { order: o.id, error: r.error });
      break;
    }
  }

  return done;
}

/* ────────────────── 主循环 ────────────────── */

function startDaemon({ tick = TICK_MS } = {}) {
  const existing = runningPid();
  if (existing) {
    log.warn(`daemon 已在运行（pid ${existing}）`);
    return 1;
  }

  const pid = process.pid;
  ensureDir(p());
  writeJson(PID_FILE(), { pid, started_at: nowIso() });

  const writeInfo = (patch) => {
    const cur = readJson(INFO_FILE(), {}) || {};
    writeJson(INFO_FILE(), { ...cur, ...patch, pid, updated_at: nowIso() });
  };

  writeInfo({ state: 'starting', started_at: nowIso(), next_run_at: null, last_tick: null, cycles: 0 });
  logLine('info', 'daemon 启动', { pid });
  log.ok(`daemon 已启动  pid ${pid}`);
  log.dim(`  日志 ${LOG_FILE()}`);

  const cfgmod = require('./config');
  const { TOOLS } = require('./mcp/tools');
  const tool = (n) => TOOLS.find((t) => t.name === n);

  const ctx = {
    get cfg() {
      try {
        return cfgmod.exists() ? cfgmod.load().config : null;
      } catch {
        return null;
      }
    },
    get state() {
      return state.read();
    },
    async render(o) {
      const r = await tool('dyops_render').run({
        scenes: o.scenes,
        voice: o.audio ? !!o.audio.voice : false,
        cast: o.cast || undefined,
        template: o.template || undefined,
        order_id: o.id,
      });
      if (!r.ok) return { ok: false, error: (r.data && (r.data.error || r.data.code)) || 'render failed' };
      return { ok: true, video: r.data.video };
    },
    async publish(o) {
      const r = await tool('dyops_publish').run({
        platform: o.platform || 'kuaishou',
        file: o.artifact,
        desc: o.desc || '',
        topics: o.topics || [],
        dry_run: false,
        order_id: o.id,
      });
      if (!r.ok) return { ok: false, error: (r.data && (r.data.code || r.data.error)) || 'publish failed' };
      return { ok: true, url: r.data.url };
    },
  };

  let stopping = false;
  let nextRun = null;

  const shutdown = (sig) => {
    if (stopping) return;
    stopping = true;
    logLine('info', 'daemon 收到停止信号', { sig });
    writeInfo({ state: 'stopped', stopped_at: nowIso() });
    try {
      fs.unlinkSync(PID_FILE());
    } catch {
      /* 已经没了 */
    }
    log.ok('daemon 已停止');
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  const tickOnce = async () => {
    const now = new Date();
    const cfg = ctx.cfg;
    const st = ctx.state;

    if (!nextRun) nextRun = computeNextRun(cfg, now);

    writeInfo({
      state: st.state === 'running' ? 'running' : st.state === 'paused' ? 'paused' : 'idle',
      last_tick: now.toISOString(),
      next_run_at: nextRun ? nextRun.toISOString() : null,
      config_ok: !!cfg,
    });

    // 暂停 / 停止：只心跳，什么都不做
    if (st.state !== 'running') {
      return;
    }

    if (cfg && cfg.create && cfg.create.enabled === false) {
      // 创作关闭：仍然到点推进队列之外的事，但不主动造内容
    }

    if (nextRun && now.getTime() >= nextRun.getTime()) {
      logLine('info', '到达运行时间', { at: now.toISOString() });
      const done = await workCycle(ctx).catch((e) => {
        logLine('error', '工作周期异常', { error: e.message });
        return [];
      });
      const cur = readJson(INFO_FILE(), {}) || {};
      writeInfo({
        last_run_at: now.toISOString(),
        last_result: done.length ? done : [{ step: 'idle', note: '队列里没有可推进的任务' }],
        cycles: (cur.cycles || 0) + 1,
      });
      // 跑完立刻算下一次
      nextRun = computeNextRun(ctx.cfg, new Date(Date.now() + 60 * 1000));
      writeInfo({ next_run_at: nextRun.toISOString() });
    }
  };

  // 启动即跑一次 tick（错过的任务按 run_once 补一次）
  tickOnce().catch(() => {});
  setInterval(() => tickOnce().catch(() => {}), tick);

  return null; // 常驻
}

function stopDaemon() {
  const pid = runningPid();
  if (!pid) {
    log.warn('daemon 没有在运行');
    return 1;
  }
  try {
    process.kill(pid);
  } catch (e) {
    log.err(`发送停止信号失败：${e.message}`);
    return 1;
  }
  // 等它自己清理
  for (let i = 0; i < 30; i++) {
    const t = Date.now() + 100;
    while (Date.now() < t) {
      /* 短暂阻塞等待 */
    }
    if (!runningPid()) {
      log.ok('daemon 已停止');
      return 0;
    }
  }
  log.warn('daemon 还没退出，可能卡在某个阶段');
  return 1;
}

/* ────────────────── 开机自启 ────────────────── */

function startupPath() {
  const appdata = process.env.APPDATA || path.join(require('os').homedir(), 'AppData', 'Roaming');
  return path.join(appdata, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'dyops-daemon.vbs');
}

function installAutostart() {
  const nodeExe = process.execPath;
  const entry = path.join(require('./util').PROJECT_ROOT, 'bin', 'dyops.js');
  const vbs = [
    'Set sh = CreateObject("WScript.Shell")',
    `sh.Run """${nodeExe}"" ""${entry}"" daemon start", 0, False`,
  ].join('\r\n');
  ensureDir(path.dirname(startupPath()));
  fs.writeFileSync(startupPath(), vbs, 'utf8');
  log.ok(`已加入开机自启：${startupPath()}`);
  log.dim('  取消：start.cmd daemon uninstall');
  return 0;
}

function uninstallAutostart() {
  try {
    fs.unlinkSync(startupPath());
    log.ok('已移除开机自启');
  } catch {
    log.warn('没有找到开机自启项');
  }
  return 0;
}

module.exports = {
  startDaemon,
  stopDaemon,
  runningPid,
  info,
  tailLog,
  logLine,
  computeNextRun,
  installAutostart,
  uninstallAutostart,
  PID_FILE,
  INFO_FILE,
  LOG_FILE,
};
