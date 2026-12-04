'use strict';
/**
 * 数据层：热点池、分析缓存、用量、制片单、结论。
 *
 * 全部是 append-only JSONL + 内存索引，没有数据库。
 * 规模上限约 5 万行，对个人账号来说十年也用不完。
 */
const fs = require('fs');
const crypto = require('crypto');
const { p, ensureDir, readJsonl, appendJsonl, readJson, writeJson, nowIso, writeAtomic } = require('./util');

const FILES = {
  trends: () => p('trends', 'trends.jsonl'),
  analysis: () => p('trends', 'analysis.jsonl'),
  usage: () => p('usage.jsonl'),
  learnings: () => p('learnings.jsonl'),
  ordersDir: () => p('orders'),
};

function hashTitle(title, source) {
  const norm = `${source || ''}|${String(title || '').trim().replace(/\s+/g, ' ')}`;
  return crypto.createHash('sha1').update(norm).digest('hex').slice(0, 16);
}

/* ────────────────────── 热点池 ────────────────────── */

function listTrends() {
  return readJsonl(FILES.trends());
}

/**
 * 写入或更新一条热点。
 * 同一条热点（source+title 相同）只保留一行，重复出现只更新热度曲线，
 * 避免"同一个热点在池子里出现十遍"。
 */
function upsertTrend({ source, title, heat = 0, url = '', extra = {} }) {
  const hash = hashTitle(title, source);
  const all = listTrends();
  const idx = all.findIndex((t) => t.hash === hash);
  const now = nowIso();
  if (idx >= 0) {
    const t = all[idx];
    t.heat = Math.max(t.heat || 0, heat);
    t.last_seen = now;
    t.hits = (t.hits || 1) + 1;
    t.url = url || t.url;
    all[idx] = t;
    rewriteAll(FILES.trends(), all);
    return { isNew: false, trend: t };
  }
  const trend = {
    hash,
    source,
    title: String(title).trim(),
    heat,
    url,
    first_seen: now,
    last_seen: now,
    hits: 1,
    ...extra,
  };
  appendJsonl(FILES.trends(), trend);
  return { isNew: true, trend };
}

function rewriteAll(file, rows) {
  ensureDir(require('path').dirname(file));
  writeAtomic(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
}

/** 热点半衰期：12h 后降权 50%，48h 淘汰 */
function freshness(trend, now = Date.now()) {
  const ageH = (now - Date.parse(trend.last_seen || trend.first_seen)) / 3600000;
  if (ageH > 48) return 0;
  if (ageH > 12) return 0.5;
  return 1;
}

/** 只返回还没过期的，按 热度 × 新鲜度 排序 */
function activeTrends({ maxAgeH = 48, limit = 50 } = {}) {
  const now = Date.now();
  return listTrends()
    .map((t) => ({ ...t, freshness: freshness(t, now) }))
    .filter((t) => t.freshness > 0 && (now - Date.parse(t.last_seen)) / 3600000 <= maxAgeH)
    .sort((a, b) => (b.heat || 0) * b.freshness - (a.heat || 0) * a.freshness)
    .slice(0, limit);
}

/* ─────────────────── 分析缓存（省 token 的关键） ─────────────────── */

/**
 * agent 每次只分析"还没分析过"的热点，分析过的直接复用。
 * 缓存键 = 热点 hash + 赛道。热度大变动（翻倍）时视为失效。
 */
function getAnalysis(hash, niche) {
  const all = readJsonl(FILES.analysis());
  for (let i = all.length - 1; i >= 0; i--) {
    const a = all[i];
    if (a.hash === hash && a.niche === niche) {
      const ageH = (Date.now() - Date.parse(a.at)) / 3600000;
      if (ageH > 6) return null; // 6 小时过期
      return a;
    }
  }
  return null;
}

function putAnalysis(rec) {
  const row = { ...rec, at: nowIso() };
  appendJsonl(FILES.analysis(), row);
  return row;
}

function listAnalyses({ limit = 20, niche } = {}) {
  return readJsonl(FILES.analysis())
    .filter((a) => !niche || a.niche === niche)
    .slice(-limit)
    .reverse();
}

/**
 * 组装"待分析队列"：只挑没缓存的热点，最多 N 条。
 * 这是控制 token 的核心——没新热点就不该唤醒模型。
 */
function pendingAnalysis({ niche, limit = 12, maxAgeH = 48 }) {
  const trends = activeTrends({ limit: 200, maxAgeH });
  const out = [];
  for (const t of trends) {
    if (getAnalysis(t.hash, niche)) continue;
    out.push(t);
    if (out.length >= limit) break;
  }
  return out;
}

/* ────────────────────── 用量与预算 ────────────────────── */

function logUsage({ kind, cost_cny = 0, model, tokens = 0, chars = 0, meta = {} }) {
  appendJsonl(FILES.usage(), { at: nowIso(), kind, cost_cny, model, tokens, chars, ...meta });
}

function usageToday() {
  const today = nowIso().slice(0, 10);
  const used = { create: 0, publish: 0, render: 0, cost: 0, calls: 0 };
  for (const e of readJsonl(FILES.usage())) {
    if (!String(e.at || '').startsWith(today)) continue;
    if (e.kind === 'create') used.create++;
    if (e.kind === 'publish') used.publish++;
    if (e.kind === 'render') used.render++;
    if (typeof e.cost_cny === 'number') used.cost += e.cost_cny;
    used.calls++;
  }
  used.cost = Number(used.cost.toFixed(3));
  return used;
}

/* ────────────────────── 制片单 ────────────────────── */

function orderPath(id) {
  return p('orders', `${id}.json`);
}

function saveOrder(order) {
  ensureDir(FILES.ordersDir());
  writeJson(orderPath(order.id), { ...order, updated_at: nowIso(), version: (order.version || 0) + 1 });
  return order;
}

function loadOrder(id) {
  return readJson(orderPath(id), null);
}

function listOrders() {
  const dir = FILES.ordersDir();
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((n) => n.endsWith('.json'))
    .map((n) => readJson(require('path').join(dir, n), null))
    .filter(Boolean)
    .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
}

/* ────────────────────── 结论 ────────────────────── */

/** 同一 scope+key 覆盖，不追加——记忆必须有界 */
function commitLearning({ scope, key, claim, evidence_count = 1, confidence = 0.3, evidence = [] }) {
  const all = readJsonl(FILES.learnings());
  const kept = all.filter((l) => !(l.scope === scope && l.key === key));
  const row = {
    scope,
    key,
    claim,
    evidence_count,
    confidence,
    evidence,
    status: evidence_count >= 3 ? 'strategy' : 'hypothesis',
    at: nowIso(),
  };
  kept.push(row);
  rewriteAll(FILES.learnings(), kept);
  return row;
}

function listLearnings({ limit = 40, scope } = {}) {
  return readJsonl(FILES.learnings())
    .filter((l) => !scope || l.scope === scope)
    .map((l) => ({ ...l, age_days: Math.round((Date.now() - Date.parse(l.at)) / 86400000) }))
    .sort((a, b) => (b.confidence * b.evidence_count) - (a.confidence * a.evidence_count))
    .slice(0, limit);
}

module.exports = {
  hashTitle,
  upsertTrend,
  listTrends,
  activeTrends,
  freshness,
  getAnalysis,
  putAnalysis,
  listAnalyses,
  pendingAnalysis,
  logUsage,
  usageToday,
  orderPath,
  saveOrder,
  loadOrder,
  listOrders,
  commitLearning,
  listLearnings,
};
