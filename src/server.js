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
/* ────────────────── 配置读写（看板可改的设置） ────────────────── */

/** 看板能改的白名单字段；改别的走 CLI */
const EDITABLE = [
  'schedule.mode',
  'schedule.count_per_day',
  'schedule.daily_windows',
  'schedule.prep_hours',
  'schedule.prep_grace_minutes',
  'schedule.jitter_minutes',
  'publish.approval',
  'publish.dry_run_first',
  'strategy.niche.mode',
  'strategy.niche.fixed',
  'strategy.niche.mixed',
  'strategy.explore_ratio',
  'quota.create_per_day',
  'quota.publish_per_day',
  'quota.render_per_day',
];

function getByPath(obj, key) {
  return key.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

function setByPath(obj, key, val) {
  const parts = key.split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (typeof cur[parts[i]] !== 'object' || cur[parts[i]] === null) cur[parts[i]] = {};
    cur = cur[parts[i]];
  }
  cur[parts[parts.length - 1]] = val;
  return obj;
}

function configPayload() {
  const cfgmod = require('./config');
  if (!cfgmod.exists()) return { ok: false, error: '还没有 config.yaml' };
  const { config } = cfgmod.load();
  const out = {};
  for (const k of EDITABLE) out[k] = getByPath(config, k);
  return { ok: true, values: out, editable: EDITABLE };
}

function saveConfigPatch(patch) {
  const cfgmod = require('./config');
  const fs = require('fs');
  const yaml = require('./yaml');
  const file = cfgmod.configPath();
  const raw = yaml.parse(fs.readFileSync(file, 'utf8')) || {};
  for (const [k, v] of Object.entries(patch || {})) {
    if (!EDITABLE.includes(k)) return { ok: false, error: `不允许从看板改：${k}` };
    setByPath(raw, k, v);
  }
  // 走统一的原子写，并做一次校验，坏配置不落盘
  const { writeAtomic } = require('./util');
  const text = yaml.stringify ? yaml.stringify(raw) : null;
  if (!text) return { ok: false, error: 'YAML 序列化不可用' };
  const tmp = file + '.tmp-dash';
  fs.writeFileSync(tmp, text, 'utf8');
  const { ok, errors } = cfgmod.load({ file: tmp });
  if (!ok) {
    fs.unlinkSync(tmp);
    return { ok: false, error: '配置校验失败：' + errors.slice(0, 3).map((e) => e.path + ' ' + e.msg).join('；') };
  }
  fs.renameSync(tmp, file);
  return { ok: true, saved: Object.keys(patch) };
}

/* ────────────────── 统计聚合 ────────────────── */

function rangeDays(range) {
  if (range === '1d') return 1;
  if (range === '7d') return 7;
  if (range === '30d') return 30;
  if (range === '90d') return 90;
  return 14;
}

/** 某天的成片数量 / 时长 / 体积（用于柱状图与趋势） */
function mediaSeries(days) {
  const media = require('./media');
  const rows = media.list();
  const buckets = {};
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
    buckets[d] = { date: d, count: 0, bytes: 0, seconds: 0 };
  }
  for (const r of rows) {
    const d = String(r.createdAt || '').slice(0, 10);
    if (!buckets[d]) continue;
    buckets[d].count++;
    buckets[d].bytes += r.size || 0;
    buckets[d].seconds += r.duration || 0;
  }
  return Object.values(buckets);
}

/** 内容分类分布（来自制片单的 niche 字段；没有就按未分类） */
function categoryBreakdown() {
  const store = require('./store');
  const orders = store.listOrders() || [];
  const map = {};
  for (const o of orders) {
    const k = (o.niche || (o.brief && o.brief.niche) || '未分类').trim();
    map[k] = (map[k] || 0) + 1;
  }
  return Object.entries(map).map(([name, value]) => ({ name, value }));
}
function usageSeries(days = 14) {
  const file = p('usage.jsonl');
  const buckets = {};
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
    buckets[d] = { date: d, create: 0, render: 0, publish: 0, cost: 0 };
  }
  if (fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      let e;
      try {
        e = JSON.parse(line);
      } catch {
        continue;
      }
      const d = String(e.at || '').slice(0, 10);
      if (!buckets[d]) continue;
      if (e.kind === 'create') buckets[d].create++;
      if (e.kind === 'render') buckets[d].render++;
      if (e.kind === 'publish') buckets[d].publish++;
      if (typeof e.cost_cny === 'number') buckets[d].cost += e.cost_cny;
    }
  }
  return Object.values(buckets);
}

/** 制片单（队列 + 日历 + 待审都用它） */
function ordersPayload() {
  const store = require('./store');
  const rows = (store.listOrders() || []).map((o) => ({
    id: o.id,
    stage: o.stage,
    next_action: o.next_action,
    platform: o.platform,
    topic: o.topic || (o.brief && o.brief.topic) || null,
    artifact: o.artifact || null,
    duration: o.duration || (o.scene_seconds ? o.scene_seconds.reduce((a, b) => a + b, 0) : null),
    scheduled_at: o.scheduled_at || o.publish_at || null,
    updated_at: o.updated_at || o.created_at || null,
    approval: o.approval || 'pending',
  }));
  rows.sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
  return rows;
}

/** 账号登录态：读 accounts/<id>/login.json（登录时写入），不实时开浏览器探测 */
function accountsPayload() {
  const out = [];
  let list = [];
  try {
    list = require('./platforms').PLATFORMS || [];
  } catch {
    return out;
  }
  const accountsDir = p('accounts');
  let marks = {};
  if (fs.existsSync(accountsDir)) {
    for (const acc of fs.readdirSync(accountsDir, { withFileTypes: true })) {
      if (!acc.isDirectory()) continue;
      const f = path.join(accountsDir, acc.name, 'login.json');
      if (fs.existsSync(f)) {
        try {
          const j = JSON.parse(fs.readFileSync(f, 'utf8'));
          marks[j.platform] = { at: j.at, ok: !!j.ok, account: acc.name };
        } catch {
          /* 坏文件忽略 */
        }
      }
    }
  }
  for (const pf of list) {
    const m = marks[pf.id];
    out.push({
      id: pf.id,
      name: pf.name,
      logged: m ? m.ok : null,
      at: m ? m.at : null,
      note: m ? '上次登录记录' : '未登录或没记录',
    });
  }
  return out;
}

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
      total_mb: Math.round(s.total / 1048576),
      framesBytes: Math.round(s.framesBytes / 1048576),
      frames_human: s.framesHuman,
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

      if (req.method === 'GET' && route === '/api/config') {
        return json(res, 200, configPayload());
      }

      if (req.method === 'POST' && route === '/api/config') {
        const body = await readBody(req);
        const r = saveConfigPatch(body);
        return json(res, r.ok ? 200 : 400, r);
      }

      if (req.method === 'GET' && route === '/api/stats') {
        const days = rangeDays(url.searchParams.get('range'));
        const usage = usageSeries(days);
        const media = mediaSeries(days);
        return json(res, 200, {
          range: url.searchParams.get('range') || '14d',
          days,
          usage,
          media,
          categories: categoryBreakdown(),
          has_metrics: fs.existsSync(p('metrics.jsonl')),
        });
      }

      // 待审预览：只允许读 media 目录里的文件
      if (req.method === 'GET' && route === '/api/video') {
        const target = url.searchParams.get('path');
        if (!target) return json(res, 400, { ok: false, error: '缺少 path' });
        const mediaRoot = path.resolve(p('media'));
        const abs = path.resolve(target);
        if (!abs.startsWith(mediaRoot + path.sep)) return json(res, 403, { ok: false, error: '越界' });
        if (!fs.existsSync(abs)) return json(res, 404, { ok: false, error: '文件不存在' });
        const st = fs.statSync(abs);
        const range = req.headers.range;
        const type = abs.endsWith('.mp4') ? 'video/mp4' : 'application/octet-stream';
        if (range) {
          const m = /bytes=(\d*)-(\d*)/.exec(range);
          const start = m && m[1] ? Number(m[1]) : 0;
          const end = m && m[2] ? Number(m[2]) : st.size - 1;
          res.writeHead(206, {
            'Content-Type': type,
            'Content-Range': `bytes ${start}-${end}/${st.size}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': end - start + 1,
          });
          return fs.createReadStream(abs, { start, end }).pipe(res);
        }
        res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size, 'Accept-Ranges': 'bytes' });
        return fs.createReadStream(abs).pipe(res);
      }

      if (req.method === 'GET' && route === '/favicon.ico') {
        res.writeHead(204);
        return res.end();
      }

      if (req.method === 'GET' && route === '/echarts.min.js') {
        const f = path.join(PROJECT_ROOT, 'dashboard', 'echarts.min.js');
        if (!fs.existsSync(f)) return text(res, 404, 'echarts 缺失');
        return text(res, 200, fs.readFileSync(f), 'application/javascript; charset=utf-8');
      }

      if (req.method === 'GET' && route === '/api/status') {
        const base = statusPayload();
        return json(res, 200, { ...base, usage: usageSeries(14) });
      }

      if (req.method === 'GET' && route === '/api/usage') {
        const days = Number(url.searchParams.get('days') || 14);
        return json(res, 200, { days, series: usageSeries(days) });
      }

      if (req.method === 'GET' && route === '/api/orders') {
        return json(res, 200, { items: ordersPayload() });
      }

      if (req.method === 'GET' && route === '/api/accounts') {
        return json(res, 200, { items: accountsPayload() });
      }

      // 审批：把 rendered 的制片单放行或驳回
      if (req.method === 'POST' && route === '/api/approve') {
        const body = await readBody(req);
        const store = require('./store');
        const o = store.loadOrder(body.id);
        if (!o) return json(res, 404, { ok: false, error: '没有这个制片单' });
        if (body.action === 'approve') {
          o.approval = 'approved';
          o.stage = 'queued';
          o.next_action = 'publish';
        } else if (body.action === 'reject') {
          o.approval = 'rejected';
          o.stage = 'rejected';
          o.next_action = 'none';
        } else {
          return json(res, 400, { ok: false, error: 'action 必须是 approve/reject' });
        }
        o.updated_at = nowIso();
        store.saveOrder(o);
        return json(res, 200, { ok: true, order: o.id, stage: o.stage });
      }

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
