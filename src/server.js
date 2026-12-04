'use strict';
/**
 * 本地看板服务。
 *
 * 只绑 127.0.0.1，不对外。端口默认随机（config web.port=0），
 * 启动后把真实地址写进 <DYOPS_HOME>/web.json，并自动打开浏览器。
 *
 * 路由：
 *   GET  /             看板页面
 *   GET  /api/status   状态 + 额度 + 积压 + 最近成片
 *   GET  /api/media    成片列表
 *   GET  /api/runs     最近运行
 *   POST /api/state    {action: start|pause|stop}
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { p, writeJson, readJson, log, nowIso, PROJECT_ROOT } = require('./util');
const state = require('./state');

const WEB_FILE = () => p('web.json');

function json(res, code, data) {
  const body = JSON.stringify(data);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function text(res, code, body, type = 'text/plain; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

/** 汇总看板要的数据 */
function statusPayload() {
  const st = state.read();
  const cfgmod = require('../src/config');
  const store = require('../src/store');
  const hasCfg = cfgmod.exists();
  const cfg = hasCfg ? cfgmod.load().config : null;

  let quota = null;
  let direction = null;
  if (cfg) {
    const used = store.usageToday ? store.usageToday() : { create: 0, publish: 0, render: 0, cost: 0 };
    quota = {
      create: { used: used.create, max: cfg.quota.create_per_day },
      publish: { used: used.publish, max: cfg.quota.publish_per_day },
      render: { used: used.render, max: cfg.quota.render_per_day },
      budget: { used: used.cost, max: cfg.budget.daily_cny },
    };
    direction = {
      niche: cfg.strategy.niche.mode === 'fixed' ? cfg.strategy.niche.fixed.join(' / ') : cfg.strategy.niche.mode,
      create_enabled: cfg.create.enabled,
      approval: cfg.publish.approval,
    };
  }

  let media = null;
  try {
    const m = require('./media');
    const s = m.stats();
    media = {
      total: s.count,
      unpublished: s.unpublished,
      published: s.published,
      total_human: s.totalHuman,
      recent: m.list().slice(0, 8).map((r) => ({
        id: r.id,
        status: r.status,
        duration: r.duration,
        size: r.sizeHuman,
        at: r.createdAt,
      })),
    };
  } catch {
    media = null;
  }

  let daemonInfo = null;
  try {
    const d = require('./daemon');
    const pid = d.runningPid();
    const info = d.info() || {};
    daemonInfo = {
      running: !!pid,
      pid: pid || null,
      next_run_at: info.next_run_at || null,
      last_run_at: info.last_run_at || null,
      last_result: info.last_result || null,
      cycles: info.cycles || 0,
    };
  } catch {
    daemonInfo = null;
  }

  return { at: nowIso(), state: st, config_ok: hasCfg, quota, direction, media, daemon: daemonInfo };
}

function readBody(req) {
  return new Promise((resolve) => {
    let d = '';
    req.on('data', (c) => {
      d += c;
      if (d.length > 1e6) req.destroy();
    });
    req.on('end', () => {
      try {
        resolve(d ? JSON.parse(d) : {});
      } catch {
        resolve({});
      }
    });
  });
}

function start({ port = null, open = true, quiet = false } = {}) {
  const cfgmod = require('../src/config');
  const cfg = cfgmod.exists() ? cfgmod.load().config : null;
  const wantPort = port != null ? Number(port) : (cfg && cfg.web && cfg.web.port) || 0;

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const route = url.pathname;

    try {
      if (req.method === 'GET' && (route === '/' || route === '/index.html')) {
        const file = path.join(PROJECT_ROOT, 'dashboard', 'index.html');
        if (!fs.existsSync(file)) return text(res, 500, 'dashboard/index.html 缺失');
        return text(res, 200, fs.readFileSync(file, 'utf8'), 'text/html; charset=utf-8');
      }

      if (req.method === 'GET' && route === '/api/status') return json(res, 200, statusPayload());

      if (req.method === 'GET' && route === '/api/media') {
        const media = require('./media');
        return json(res, 200, { items: media.list().map(({ dir, ...r }) => r) });
      }

      if (req.method === 'GET' && route === '/api/runs') {
        const dir = p('runs');
        const items = [];
        if (fs.existsSync(dir)) {
          for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
            if (!d.isDirectory()) continue;
            const st = fs.statSync(path.join(dir, d.name));
            items.push({ id: d.name, at: st.mtime.toISOString() });
          }
        }
        items.sort((a, b) => b.at.localeCompare(a.at));
        return json(res, 200, { items: items.slice(0, 20) });
      }

      if (req.method === 'POST' && route === '/api/state') {
        const body = await readBody(req);
        const map = { start: 'running', pause: 'paused', stop: 'stopped', resume: 'running' };
        const target = map[body.action];
        if (!target) return json(res, 400, { ok: false, error: 'action 必须是 start/pause/stop/resume' });
        const next = state.write({ state: target }, 'dashboard', body.reason || '');
        return json(res, 200, { ok: true, state: next });
      }

      return json(res, 404, { ok: false, error: 'not found' });
    } catch (e) {
      return json(res, 500, { ok: false, error: e.message });
    }
  });

  return new Promise((resolve) => {
    server.listen(wantPort, '127.0.0.1', () => {
      const real = server.address().port;
      const url = `http://127.0.0.1:${real}`;
      writeJson(WEB_FILE(), { url, port: real, started_at: nowIso(), pid: process.pid });
      if (!quiet) {
        log.ok(`看板已启动  ${url}`);
        log.dim(`  端口 ${real} · 只绑本机 127.0.0.1 · 关闭窗口即停止`);
      }
      if (open) openBrowser(url);
      resolve({ server, url, port: real });
    });
  });
}

function openBrowser(url) {
  try {
    const { spawn } = require('child_process');
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
    log.dim('  已在默认浏览器打开（没弹出来就手动点上面的地址）');
  } catch {
    /* 打不开浏览器不影响服务 */
  }
}

/** 后台常驻：写 pid 文件，重入时先检查是否已在跑 */
function runningInfo() {
  const w = readJson(WEB_FILE(), null);
  if (!w || !w.pid) return null;
  try {
    process.kill(w.pid, 0); // 探活
    return w;
  } catch {
    return null;
  }
}

module.exports = { start, statusPayload, WEB_FILE, runningInfo, openBrowser };
