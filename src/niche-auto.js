'use strict';
/**
 * 赛道自动管理。
 *
 * 规则（按用户设定）：
 *   - 只维护**正式赛道**（fixed / mixed），最多 max_active 个
 *   - 按热度排序：候选赛道 + 当前赛道 + 热点里新出现的，一起排
 *   - 候选超过阈值 → 自动转正（auto_promote=true 时）
 *   - 掉出前 N 的 → 退回候选，不丢
 *   - **探索不占名额**：explore_ratio 那条路照旧，永远留口子试新东西
 *
 * 热度来源复用 server 的 hotNiches（热点池 + 实际产出）。
 */
const fs = require('fs');
const { p } = require('./util');

const STATE_FILE = () => p('niche_auto.json');

function readState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE(), 'utf8'));
  } catch {
    return { last_run: null, history: [] };
  }
}

function writeState(s) {
  try {
    fs.writeFileSync(STATE_FILE(), JSON.stringify(s, null, 2), 'utf8');
  } catch {
    /* 写不了不影响主流程 */
  }
}

/** 从 server 的热度计算里拿排行（不启动 http 服务，直接调函数） */
function heatRanking() {
  try {
    // server 暴露 hotNiches 需要 http 上下文，这里直接用同样的算法：
    const store = require('./store');
    const cfgmod = require('./config');
    const cfg = cfgmod.exists() ? cfgmod.load().config : null;

    const known = new Set();
    if (cfg) for (const n of [...(cfg.strategy.niche.fixed || []), ...(cfg.strategy.niche.mixed || []), ...(cfg.strategy.niche.discovered || []).map((d) => d.name)]) known.add(n);

    const heat = {};
    const now = Date.now();
    for (const t of store.listTrends() || []) {
      const ts = Date.parse(t.last_seen || t.first_seen || '');
      if (Number.isFinite(ts) && now - ts > 7 * 86400000) continue;
      const title = String(t.title || '');
      const hit = [...known].find((n) => n && title.includes(n));
      if (hit) heat[hit] = (heat[hit] || 0) + Math.max(1, Number(t.heat) || 1);
    }
    for (const o of store.listOrders() || []) {
      const n = o.niche || (o.brief && o.brief.niche);
      if (n) heat[n] = (heat[n] || 0) + 6;
    }
    return Object.entries(heat)
      .map(([name, v]) => ({ name, heat: Math.round(v) }))
      .sort((a, b) => b.heat - a.heat);
  } catch {
    return [];
  }
}

/**
 * 执行一次维护。返回变更摘要（没变化就是空数组）。
 * 纯计算 + 写配置；不做任何网络或模型调用。
 */
function maintain({ force = false } = {}) {
  const cfgmod = require('./config');
  if (!cfgmod.exists()) return { changed: [], skipped: 'no-config' };
  const cfg = cfgmod.load().config;
  const n = cfg.strategy.niche;
  if (!n.auto_manage && !force) return { changed: [], skipped: 'auto_manage off' };

  const max = Math.max(1, Math.min(20, Number(n.max_active) || 5));
  const pool = n.mode === 'mixed' ? 'mixed' : 'fixed';
  const current = [...(n[pool] || [])];
  const candidates = (n.discovered || []).map((d) => d.name);
  const ranking = heatRanking();
  const heatOf = (name) => {
    const hit = ranking.find((r) => r.name === name);
    return hit ? hit.heat : 0;
  };

  // 候选池 = 当前正式 + 候选 + 热度榜里出现但还没进池子的
  const universe = [...new Set([...current, ...candidates, ...ranking.map((r) => r.name)])];
  const scored = universe
    .map((name) => ({
      name,
      heat: heatOf(name),
      isCurrent: current.includes(name),
      isCandidate: candidates.includes(name),
    }))
    .filter((x) => x.heat > 0 || x.isCurrent)
    .sort((a, b) => b.heat - a.heat || (b.isCurrent ? 1 : 0) - (a.isCurrent ? 1 : 0));

  const nextActive = scored.slice(0, max).map((x) => x.name);
  const dropped = current.filter((x) => !nextActive.includes(x));
  const promoted = nextActive.filter((x) => !current.includes(x) && candidates.includes(x));

  const changed = [];
  if (JSON.stringify(current) !== JSON.stringify(nextActive)) {
    // 降级的不丢，退回候选
    const discovered = [...(n.discovered || [])];
    for (const name of dropped) {
      if (!discovered.some((d) => d.name === name)) {
        discovered.push({ name, reason: '热度掉出前 N，自动退回候选', source: 'auto', confidence: 0.3, at: new Date().toISOString() });
        changed.push({ type: 'demote', name });
      }
    }
    // 转正的从候选里移除
    const keptCandidates = discovered.filter((d) => !nextActive.includes(d.name));
    for (const name of promoted) changed.push({ type: 'promote', name });

    const fsx = require('fs');
    const yaml = require('./yaml');
    const file = cfgmod.configPath();
    const raw = yaml.parse(fsx.readFileSync(file, 'utf8')) || {};
    raw.strategy = raw.strategy || {};
    raw.strategy.niche = raw.strategy.niche || {};
    raw.strategy.niche[pool] = nextActive;
    raw.strategy.niche.discovered = keptCandidates;
    fsx.writeFileSync(file, yaml.stringify(raw), 'utf8');
  }

  if (changed.length) {
    const st = readState();
    st.last_run = new Date().toISOString();
    st.history = [...(st.history || []), { at: st.last_run, changed }].slice(-50);
    writeState(st);
  }

  return {
    pool,
    max,
    active: nextActive,
    dropped,
    promoted,
    changed,
    ranking: scored.slice(0, max + 3),
  };
}

module.exports = { maintain, heatRanking, readState };
