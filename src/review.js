'use strict';
/**
 * 复盘调度。
 *
 * 一条视频发出去之后，播放数据要过一段时间才有意义。所以发布完成不等于这一轮结束：
 * 还得在 2 小时 / 24 小时候回来看看，否则系统永远学不会"哪种内容好"。
 *
 * 这里只负责**算什么时候该复盘、把材料整理好**；分析本身交给模型（程序不做判断）。
 */
const fs = require('fs');
const { p, readJsonl, nowIso, appendJsonl } = require('./util');

const DUE_AFTER_H = [2, 24];

/** 已发布、还没复盘、且到点该看的作品 */
function pendingReviews({ now = Date.now() } = {}) {
  const store = require('./store');
  const reviewed = new Set(
    readJsonl(p('reviews.jsonl'))
      .map((r) => `${r.order}:${r.after_h}`)
      .filter(Boolean)
  );

  const out = [];
  for (const o of store.listOrders() || []) {
    if (o.stage !== 'published' || !o.published_at) continue;
    const ageH = (now - Date.parse(o.published_at)) / 3600000;
    if (!Number.isFinite(ageH)) continue;
    for (const h of DUE_AFTER_H) {
      if (ageH >= h && !reviewed.has(`${o.id}:${h}`)) {
        out.push({
          order: o.id,
          after_h: h,
          age_h: Number(ageH.toFixed(1)),
          platform: o.platform || null,
          niche: o.niche || (o.brief && o.brief.niche) || null,
          template: o.template || null,
          title: o.title || o.topic || null,
        });
        break; // 一条作品一次只报最近的那个窗口
      }
    }
  }
  return out;
}

/** 把本地能拿到的证据整理成给模型看的材料 */
function buildMaterial({ order, after_h }) {
  const store = require('./store');
  const o = store.loadOrder(order) || {};
  const works = readJsonl(p('works.jsonl')).filter((w) => w.order === order || w.id === order);
  const media = (() => {
    try {
      return require('./media').list().find((m) => m.id === order) || null;
    } catch {
      return null;
    }
  })();

  return {
    order,
    after_h,
    published_at: o.published_at || null,
    platform: o.platform || null,
    niche: o.niche || null,
    template: o.template || null,
    hook: o.hook || null,
    title: o.title || o.topic || null,
    duration_s: media ? media.duration : null,
    platform_data: works.length ? works[0] : null,
    has_platform_data: works.length > 0,
    note: works.length
      ? '平台数据来自 works.jsonl（数据回收写入）'
      : '还没有平台数据（数据回收未接入）。只能做定性复盘：选题、钩子、节奏、声音。',
  };
}

/** 记录一次复盘结果，避免重复问 */
function commit({ order, after_h, claim, scope = 'general', confidence = 0.3 }) {
  const store = require('./store');
  appendJsonl(p('reviews.jsonl'), {
    at: nowIso(),
    order,
    after_h,
    claim,
    scope,
    confidence,
  });
  try {
    store.commitLearning({ scope, key: `${order}@${after_h}h`, claim, evidence_count: 1, confidence });
  } catch {
    /* learnings 写失败不影响复盘记录 */
  }
  return { ok: true };
}

/** 当日整体分析用的材料：今天发了什么、产出多少、有没有平台数据 */
function dailyMaterial(date = new Date().toISOString().slice(0, 10)) {
  const store = require('./store');
  const orders = (store.listOrders() || []).filter((o) => String(o.published_at || '').startsWith(date));
  const works = readJsonl(p('works.jsonl')).filter((w) => String(w.published_at || '').startsWith(date));

  const byNiche = {};
  for (const o of orders) {
    const k = o.niche || (o.brief && o.brief.niche) || '未分类';
    byNiche[k] = (byNiche[k] || 0) + 1;
  }

  return {
    date,
    published: orders.length,
    by_niche: byNiche,
    items: orders.map((o) => ({
      id: o.id,
      platform: o.platform,
      niche: o.niche || null,
      title: o.title || o.topic || null,
      published_at: o.published_at,
    })),
    platform_works: works.slice(0, 20),
    has_platform_data: works.length > 0,
    note: works.length
      ? '平台数据来自 works.jsonl'
      : '今天没有平台数据（数据回收未接入），只能做定性复盘：哪个角度更像人话、哪条节奏更好。',
  };
}

module.exports = { pendingReviews, buildMaterial, commit, dailyMaterial, DUE_AFTER_H };
