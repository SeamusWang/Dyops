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
/* ────────────────── 成本记录 ────────────────── */

/** 从 usage.jsonl 聚合：按天 / 按模型 / 合计 */
function costPayload(days = 30) {
  const file = p('usage.jsonl');
  const byDay = {};
  const byModel = {};
  let totalCost = 0;
  let totalTokens = 0;
  let totalChars = 0;
  let calls = 0;

  const since = Date.now() - days * 86400000;
  if (fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      let e;
      try {
        e = JSON.parse(line);
      } catch {
        continue;
      }
      const t = Date.parse(e.at || '');
      if (!Number.isFinite(t) || t < since) continue;
      const d = String(e.at).slice(0, 10);
      const cost = Number(e.cost_cny) || 0;
      const tokens = Number(e.tokens) || 0;
      const chars = Number(e.chars) || 0;
      const model = e.model || e.provider || e.kind || 'local';

      byDay[d] = byDay[d] || { date: d, cost: 0, tokens: 0, chars: 0, calls: 0 };
      byDay[d].cost += cost;
      byDay[d].tokens += tokens;
      byDay[d].chars += chars;
      byDay[d].calls += 1;

      byModel[model] = byModel[model] || { model, cost: 0, tokens: 0, chars: 0, calls: 0 };
      byModel[model].cost += cost;
      byModel[model].tokens += tokens;
      byModel[model].chars += chars;
      byModel[model].calls += 1;

      totalCost += cost;
      totalTokens += tokens;
      totalChars += chars;
      calls += 1;
    }
  }

  const series = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
    series.push(byDay[d] || { date: d, cost: 0, tokens: 0, chars: 0, calls: 0 });
  }

  return {
    days,
    series,
    models: Object.values(byModel).sort((a, b) => b.cost - a.cost),
    totals: { cost: Number(totalCost.toFixed(4)), tokens: totalTokens, chars: totalChars, calls },
  };
}

/* ────────────────── 已发布记录 ────────────────── */

function publishedPayload() {
  const media = require('./media');
  const store = require('./store');
  const orders = store.listOrders() || [];
  const orderById = {};
  for (const o of orders) orderById[o.id] = o;

  return media
    .list({ status: 'published' })
    .map((m) => {
      const o = orderById[m.id] || orderById[(m.published && m.published.order) || ''] || null;
      return {
        id: m.id,
        platform: (m.published && m.published.platform) || (o && o.platform) || '—',
        at: (m.published && m.published.at) || m.createdAt,
        duration: m.duration,
        size: m.sizeHuman,
        niche: (o && (o.niche || (o.brief && o.brief.niche))) || '—',
        title: (o && (o.title || o.topic)) || '—',
        url: (m.published && m.published.url) || null,
      };
    })
    .sort((a, b) => String(b.at).localeCompare(String(a.at)));
}

/* ────────────────── 平台数据（账号级） ────────────────── */

/**
 * 读 works.jsonl（数据回收写入）。没有文件就返回空 + 说明。
 * 结构：{platform, account, works:[{id,title,published_at,views,likes,comments,shares,
 *         followers_delta, avg_watch_s, bounce_2s, complete_5s, ctr}]}
 */
function platformStats({ platform = 'all', range = '7d' } = {}) {
  const file = p('works.jsonl');
  const mock = require('./mock');

  // 开发模式：DYOPS_MOCK=1 时给假数据；发行版不加这个环境变量就是真实空态
  if (!fs.existsSync(file) && mock.on()) {
    const works = mock.mockWorks(platform, rangeDays(range));
    const sum = (k) => works.reduce((a, b) => a + (Number(b[k]) || 0), 0);
    const avg = (k) => {
      const v = works.map((w) => Number(w[k])).filter(Number.isFinite);
      return v.length ? Number((v.reduce((a, b) => a + b, 0) / v.length).toFixed(2)) : null;
    };
    return {
      available: true,
      mock: true,
      platform,
      range,
      account: mock.mockAccount(platform === 'all' ? 'kuaishou' : platform),
      works,
      totals: {
        works: works.length,
        views: sum('views'),
        likes: sum('likes'),
        comments: sum('comments'),
        shares: sum('shares'),
        followers_delta: sum('followers_delta'),
        avg_watch_s: avg('avg_watch_s'),
        bounce_2s: avg('bounce_2s'),
        complete_5s: avg('complete_5s'),
        ctr: avg('ctr'),
      },
    };
  }

  if (!fs.existsSync(file)) {
    return { available: false, platform, reason: '还没有数据回收记录（works.jsonl 不存在）', accounts: [], works: [] };
  }
  const days = rangeDays(range);
  const since = Date.now() - days * 86400000;
  const works = [];
  let account = null;

  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let r;
    try {
      r = JSON.parse(line);
    } catch {
      continue;
    }
    if (r.kind === 'account') {
      if (platform === 'all' || r.platform === platform) account = r;
      continue;
    }
    if (!r.published_at) continue;
    const t = Date.parse(r.published_at);
    if (!Number.isFinite(t) || t < since) continue;
    if (platform !== 'all' && r.platform !== platform) continue;
    works.push(r);
  }

  const sum = (k) => works.reduce((a, b) => a + (Number(b[k]) || 0), 0);
  const avg = (k) => {
    const v = works.map((w) => Number(w[k])).filter((n) => Number.isFinite(n));
    return v.length ? Number((v.reduce((a, b) => a + b, 0) / v.length).toFixed(2)) : null;
  };

  return {
    available: works.length > 0,
    platform,
    range,
    account,
    works: works.slice(0, 100),
    totals: {
      works: works.length,
      views: sum('views'),
      likes: sum('likes'),
      comments: sum('comments'),
      shares: sum('shares'),
      followers_delta: sum('followers_delta'),
      avg_watch_s: avg('avg_watch_s'),
      bounce_2s: avg('bounce_2s'),
      complete_5s: avg('complete_5s'),
      ctr: avg('ctr'),
    },
  };
}

/* ────────────────── 登录维护 ────────────────── */

let loginJob = null;

function loginStart(platform) {
  if (loginJob && loginJob.platform === platform && loginJob.status === 'running') {
    return { ok: true, status: 'running', platform };
  }
  const { spawn } = require('child_process');
  const entry = path.join(PROJECT_ROOT, 'bin', 'dyops.js');
  const child = spawn(process.execPath, [entry, 'login', '--platform', platform], {
    detached: true,
    stdio: 'ignore',
    env: process.env,
  });
  child.unref();
  loginJob = { platform, status: 'running', pid: child.pid, started_at: nowIso() };
  // 60 秒后回到 idle（真正的结果由 login.json 体现）
  setTimeout(() => {
    if (loginJob && loginJob.pid === child.pid) loginJob.status = 'finished';
  }, 60000);
  return { ok: true, status: 'running', platform, pid: child.pid };
}

function loginInfo() {
  return loginJob || { status: 'idle' };
}

/* ────────────────── 赛道热度（矩形树图用） ────────────────── */

/** 常见赛道词，用来把热点标题归到某个品类 */
const Niche_HINTS = [
  'AI工具', '效率办公', '副业赚钱', '数码测评', '职场成长', '学习方法',
  '科技资讯', '生活记录', '知识科普', '影视解说', '跨境电商', '健身减脂',
  '教资考公', '穿搭美妆', '美食探店', '游戏电竞', '母婴育儿', '宠物',
];

/**
 * 把热点池 + 已生产内容聚合成"赛道热度"。
 *
 * 规则（按用户要求）：
 *   - 取前 N 个赛道，其余合成「其他」
 *   - 「其他」占比 **最多 10%**；不到 10% 就按实际值
 *   - 前 N 个按热度比例分掉剩下的 90%，不会出现一个赛道吃掉全部
 */
function hotNiches({ top = 8, range = '7d' } = {}) {
  const store = require('./store');
  const cfgmod = require('./config');
  const cfg = cfgmod.exists() ? cfgmod.load().config : null;

  const known = new Set();
  if (cfg) {
    for (const n of [...(cfg.strategy.niche.fixed || []), ...(cfg.strategy.niche.mixed || [])]) known.add(n);
  }
  // 常见品类兜底：热点标题里出现这些词就算这个赛道，避免全掉进「未归类」
  for (const n of Niche_HINTS) known.add(n);

  const days = rangeDays(range);
  const since = Date.now() - days * 86400000;
  const trends = (store.listTrends() || []).filter((t) => {
    const ts = Date.parse(t.last_seen || t.first_seen || '');
    return !Number.isFinite(ts) || ts >= since;
  });

  const orders = (store.listOrders() || []).filter((o) => {
    const ts = Date.parse(o.updated_at || o.created_at || '');
    return !Number.isFinite(ts) || ts >= since;
  });

  // 热度 = 热点热度（匹配到赛道关键词）+ 已生产条数 × 权重
  const heat = {};
  const counts = {};
  const bump = (name, amount) => {
    heat[name] = (heat[name] || 0) + amount;
  };

  for (const t of trends) {
    const title = String(t.title || '');
    const hit = [...known].find((n) => n && title.includes(n));
    const key = hit || '未归类';
    bump(key, Math.max(1, Number(t.heat) || 1));
  }

  for (const o of orders) {
    const n = o.niche || (o.brief && o.brief.niche) || '未归类';
    counts[n] = (counts[n] || 0) + 1;
    bump(n, 6); // 实际产出也算热度，权重固定，避免样本少时飘
  }

  // 手动权重：用户在看板上调过的赛道，按倍数放大/压小（0 = 不看）
  const weights = (cfg && cfg.strategy.niche.weights) || {};
  for (const [name, w] of Object.entries(weights)) {
    const num = Number(w);
    if (!Number.isFinite(num)) continue;
    if (num <= 0) delete heat[name];
    else if (heat[name]) heat[name] = heat[name] * num;
  }

  const all = Object.entries(heat)
    .filter(([name]) => name !== '未归类') // 未归类不参与排名，直接并进「其他」
    .map(([name, v]) => ({ name, heat: Math.round(v), works: counts[name] || 0 }))
    .sort((a, b) => b.heat - a.heat);
  const unclassified = heat['未归类'] || 0;

  if (!all.length) {
    return { ok: true, empty: true, items: [], others: null, updated_at: nowIso(), note: '还没有热点或作品数据' };
  }

  const TOP = Math.max(3, Math.min(20, Number(top) || 8));
  const head = all.slice(0, TOP);
  const tail = all.slice(TOP);
  const totalHeat = all.reduce((a, b) => a + b.heat, 0) + unclassified || 1;
  const othersRaw = tail.reduce((a, b) => a + b.heat, 0) + unclassified;

  // 「其他」封顶 10%，剩下的按比例分给前 N
  const othersShare = Math.min(0.1, othersRaw / totalHeat);
  const headShare = 1 - othersShare;
  const headHeat = head.reduce((a, b) => a + b.heat, 0) || 1;

  const items = head.map((h) => ({
    name: h.name,
    heat: h.heat,
    works: h.works,
    share: Number(((h.heat / headHeat) * headShare * 100).toFixed(2)),
  }));

  return {
    ok: true,
    empty: false,
    top: TOP,
    range,
    items,
    others: {
      name: `其他（${tail.length} 个赛道）`,
      count: tail.length,
      heat: Math.round(othersRaw),
      share: Number((othersShare * 100).toFixed(2)),
      capped: othersRaw / totalHeat > 0.1,
    },
    total_heat: totalHeat,
    updated_at: nowIso(),
  };
}

/* ────────────────── 模型清单 ────────────────── */

function modelsPayload() {
  const cfgmod = require('./config');
  const secrets = require('./secrets');
  const cfg = cfgmod.exists() ? cfgmod.load().config : null;
  if (!cfg) return { ok: false, error: '还没有 config.yaml' };

  const hasKey = (n) => {
    try {
      return secrets.has(n);
    } catch {
      return false;
    }
  };

  return {
    ok: true,
    llm: {
      allow: cfg.models.llm.allow || [],
      default: cfg.models.llm.default || null,
      fallback: cfg.models.llm.fallback || [],
      note: 'dyops 自己不调 LLM，这份清单只声明"我允许用哪些"。',
    },
    tts: {
      provider: (cfg.models.tts && cfg.models.tts.provider) || 'auto',
      voice: (cfg.models.tts && cfg.models.tts.voice) || null,
      available: [
        { id: 'dashscope', name: 'qwen3-tts-flash', ready: hasKey('dashscope'), need: 'secrets set dashscope' },
        { id: 'openai', name: 'gpt-4o-mini-tts', ready: hasKey('openai'), need: 'secrets set openai' },
        { id: 'edge', name: 'edge-tts（本地，需 Python）', ready: true, need: 'pip install edge-tts' },
      ],
    },
    image: {
      allow: (cfg.models.image && cfg.models.image.allow) || [],
      default: (cfg.models.image && cfg.models.image.default) || null,
      ready: !!(cfg.models.image && cfg.models.image.default) && (hasKey('openai') || hasKey('dashscope')),
    },
    video_gen: {
      allow: (cfg.models.video_gen && cfg.models.video_gen.allow) || [],
      default: (cfg.models.video_gen && cfg.models.video_gen.default) || null,
      ready: !!(cfg.models.video_gen && cfg.models.video_gen.default) && (hasKey('dashscope') || hasKey('openai')),
      note: '没有配置视频模型时，创作会自动回退到 HTML/CSS 渲染。',
    },
    creation: cfg.creation || {},
  };
}

/* ────────────────── 配置读写（看板可改的设置） ────────────────── */

/** 看板能改的白名单字段；改别的走 CLI */
const EDITABLE = [
  'schedule.mode',
  'schedule.count_per_day',
  'schedule.daily_windows',
  'schedule.prep_hours',
  'schedule.prep_grace_minutes',
  'schedule.jitter_minutes',
  'schedule.publish_mode',
  'schedule.platforms',
  'schedule.groups',
  'publish.approval',
  'publish.dry_run_first',
  'strategy.niche.mode',
  'strategy.niche.fixed',
  'strategy.niche.mixed',
  'strategy.niche.discovered',
  'strategy.niche.auto_manage',
  'strategy.niche.max_active',
  'strategy.niche.auto_promote',
  'strategy.niche.primary',
  'strategy.explore_ratio',
  'strategy.niche.weights',
  'quota.publish_per_day',
  'quota.render_per_day',
  'creation.mode',
  'creation.allow_remix',
  'creation.max_seconds',
  'create.enabled',
  'models.tts.provider',
  'models.image.default',
  'models.video_gen.default',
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
      next_publish_at: info.next_publish_at || info.next_run_at || null,
      next_production_at: info.next_production_at || null,
      last_run_at: info.last_run_at || null,
      last_result: info.last_result || null,
      cycles: info.cycles || 0,
    };
  } catch {
    daemonInfo = null;
  }

  return {
    at: nowIso(),
    state: st,
    config_ok: hasCfg,
    create_enabled: hasCfg ? !!(cfg && cfg.create && cfg.create.enabled) : false,
    loop: (() => {
      try {
        return require('./loop').readLoopStatus();
      } catch {
        return null;
      }
    })(),
    quota,
    direction,
    media,
    daemon: daemonInfo,
    agent: (() => {
      try {
        return require('./heartbeat').read();
      } catch {
        return null;
      }
    })(),
  };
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

      if (req.method === 'GET' && route === '/api/hot-niches') {
        return json(
          res,
          200,
          hotNiches({
            top: Number(url.searchParams.get('top') || 8),
            range: url.searchParams.get('range') || '7d',
          })
        );
      }

      if (req.method === 'GET' && route === '/api/models') {
        return json(res, 200, modelsPayload());
      }

      if (req.method === 'POST' && route === '/api/niche-auto') {
        try {
          const r = require('./niche-auto').maintain({ force: true });
          return json(res, 200, { ok: true, data: r });
        } catch (e) {
          return json(res, 500, { ok: false, error: e.message });
        }
      }

      if (req.method === 'GET' && route === '/api/costs') {
        return json(res, 200, costPayload(Number(url.searchParams.get('days') || 30)));
      }

      if (req.method === 'GET' && route === '/api/published') {
        return json(res, 200, { items: publishedPayload() });
      }

      if (req.method === 'GET' && route === '/api/platform-stats') {
        return json(
          res,
          200,
          platformStats({
            platform: url.searchParams.get('platform') || 'all',
            range: url.searchParams.get('range') || '7d',
          })
        );
      }

      if (req.method === 'GET' && route === '/api/login') {
        return json(res, 200, loginInfo());
      }

      if (req.method === 'POST' && route === '/api/login') {
        const body = await readBody(req);
        if (!body.platform) return json(res, 400, { ok: false, error: '缺少 platform' });
        return json(res, 200, loginStart(body.platform));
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

        // 「运行」就等于开创作：以前是两套开关，用户按了运行，
        // agent 还在报"创作开关是关闭的"，纯属设计问题。
        let createEnabled = null;
        try {
          createEnabled = target === 'running';
          saveConfigPatch({ 'create.enabled': createEnabled });
        } catch {
          /* 改不动配置也不影响状态切换 */
        }

        // 运行中必须有人在算排期：daemon 没起就拉起来
        let daemonStarted = false;
        if (target === 'running') {
          try {
            const d = require('./daemon');
            if (!d.runningPid()) {
              const { spawn } = require('child_process');
              const pathx = require('path');
              const child = spawn(process.execPath, [pathx.join(PROJECT_ROOT, 'bin', 'dyops.js'), 'daemon', 'start'], {
                detached: true,
                stdio: 'ignore',
                env: process.env,
              });
              child.unref();
              daemonStarted = true;
            }
          } catch {
            /* 起不来就下次再说 */
          }
        }

        return json(res, 200, { ok: true, state: next, create_enabled: createEnabled, daemon_started: daemonStarted });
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
      writeJson(WEB_FILE(), { url, port: real, started_at: nowIso(), pid: process.pid, opened_at: null });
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
