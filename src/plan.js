'use strict';
/**
 * 策略层：老虎机（选臂）+ 上下文组装。
 *
 * 这里只做两件事：
 *  1. 数学上的选择（ε-greedy），不涉及语义判断
 *  2. 把 agent 决策需要的上下文压到最小，控制 token
 *
 * 判断类的东西（这条热点能不能结合、角度是什么）一律留给 agent。
 */
const { p, readJson, writeJson, nowIso } = require('./util');
const store = require('./store');

const BANDIT_FILE = () => p('plan', 'bandit.json');

function loadBandit() {
  return readJson(BANDIT_FILE(), { arms: {}, updated_at: null });
}

function saveBandit(b) {
  b.updated_at = nowIso();
  writeJson(BANDIT_FILE(), b);
  return b;
}

function armKey(niche, templateId = 'base-quote', hookType = 'default') {
  return `${niche}|${templateId}|${hookType}`;
}

/** ε-greedy：探索期多试，样本起来后收敛 */
function pick({ niche, exploreRatio = 0.35, templates = ['base-quote'], hooks = ['default'] }) {
  const b = loadBandit();
  const arms = [];
  for (const t of templates) for (const h of hooks) arms.push(armKey(niche, t, h));

  const explore = Math.random() < exploreRatio;
  if (explore) {
    const arm = arms[Math.floor(Math.random() * arms.length)];
    return { arm, mode: 'explore', reason: '按探索比例随机选臂' };
  }
  let best = null;
  for (const a of arms) {
    const s = b.arms[a] || { n: 0, sum: 0 };
    // 未见过的臂给一个乐观初值，避免永远不试
    const mean = s.n ? s.sum / s.n : 0.5;
    if (!best || mean > best.mean) best = { arm: a, mean, n: s.n };
  }
  return { arm: best.arm, mode: 'exploit', reason: `按均值选臂（n=${best.n}）` };
}

function update(arm, reward) {
  const b = loadBandit();
  const s = b.arms[arm] || { n: 0, sum: 0 };
  s.n += 1;
  s.sum += Math.max(0, Math.min(1, reward));
  s.last = nowIso();
  b.arms[arm] = s;
  saveBandit(b);
  return s;
}

/**
 * 奖励函数：播放/粉丝 归一化 + 完播率。
 * 两者都压到 0~1，避免粉丝数大的账号天然分高。
 */
function rewardOf({ play, followers, completion }) {
  const reach = Math.min(1, (play || 0) / Math.max(1, (followers || 1) * 0.3));
  const comp = Math.min(1, (completion || 0) / 60);
  return Number((reach * 0.6 + comp * 0.4).toFixed(3));
}

/* ────────────────── 上下文组装（省 token 的核心） ────────────────── */

/** 粗糙的 token 估算：中文 ~1 字 1 token，英文 ~4 字符 1 token */
function estimateTokens(obj) {
  const s = JSON.stringify(obj);
  const cjk = (s.match(/[\u4e00-\u9fa5]/g) || []).length;
  return Math.round(cjk + (s.length - cjk) / 3.5);
}

/**
 * 一次给全 agent 需要的东西：
 *  - 当前方向（赛道、探索比例、最近表现）
 *  - 还没分析过的热点（只给这些，避免重复烧 token）
 *  - 已经分析过的结论（复用，不再重算）
 *  - 预算与额度
 *
 * 设计目标：≤1500 token，且不随历史增长。
 */
function buildContext({ cfg, limitPending = 12, limitCached = 8 }) {
  const niche =
    cfg.strategy.niche.mode === 'fixed'
      ? cfg.strategy.niche.fixed[0]
      : cfg.strategy.niche.mode === 'mixed'
      ? cfg.strategy.niche.mixed[0]
      : 'auto';

  const pending = store
    .pendingAnalysis({ niche, limit: limitPending })
    .map((t) => ({ h: t.hash.slice(0, 8), t: t.title, heat: t.heat, f: t.freshness }));

  const cached = store
    .listAnalyses({ limit: limitCached, niche })
    .filter((a) => store.getAnalysis(a.hash, niche))
    .map((a) => ({ h: a.hash.slice(0, 8), t: a.title || a.hash, rel: a.relevant, angle: a.angle }));

  const orders = store.listOrders().slice(0, 5).map((o) => ({
    id: o.id,
    title: o.brief && o.brief.angle,
    stage: o.stage,
    next: o.next_action,
  }));

  const learnings = store.listLearnings({ limit: 5 }).map((l) => ({
    k: l.key,
    claim: l.claim,
    n: l.evidence_count,
    c: l.confidence,
  }));

  const used = store.usageToday();
  const budget = cfg.budget.daily_cny;
  const quota = cfg.quota;

  const ctx = {
    direction: {
      niche,
      niche_mode: cfg.strategy.niche.mode,
      explore_ratio: cfg.strategy.explore_ratio,
      create_enabled: cfg.create.enabled,
    },
    quota: {
      create: [used.create, quota.create_per_day],
      publish: [used.publish, quota.publish_per_day],
      render: [used.render, quota.render_per_day],
      budget_cny: [used.cost, budget],
    },
    recent_orders: orders,
    pending_trends: pending,
    cached_analyses: cached,
    learnings,
    ask: pending.length
      ? '对 pending_trends 逐条判断：能否结合当前方向、给角度与钩子、给预估区间与风险。分析完用 topic_commit 写回。'
      : '没有新热点需要分析。可以看 recent_orders 决定下一步，或调整方向。',
  };

  return { context: ctx, tokens: estimateTokens(ctx) };
}

module.exports = { loadBandit, saveBandit, armKey, pick, update, rewardOf, buildContext, estimateTokens };
