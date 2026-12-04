'use strict';
/**
 * 成片库管理。
 *
 * 核心问题：本地会攒一堆"生成了但还没发"的视频，越积越多。
 * 所以每条成片必须有**发布状态**：
 *   - unpublished  已生成、还没发 → 这才是真正的"积压"
 *   - published    已经发过（平台上有副本了，本地可以放心删）
 *
 * 索引在 media/index.jsonl，只追加；读的时候按 dir 取最后一条为准。
 */
const fs = require('fs');
const path = require('path');
const { p, ensureDir, readJsonl, humanSize, nowIso, writeAtomic } = require('./util');

const ROOT = () => p('media');
const INDEX = () => p('media', 'index.jsonl');

function dirSize(dir) {
  let total = 0;
  const walk = (d) => {
    let items;
    try {
      items = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const it of items) {
      const f = path.join(d, it.name);
      try {
        if (it.isDirectory()) walk(f);
        else total += fs.statSync(f).size;
      } catch {
        /* 被占用就跳过 */
      }
    }
  };
  walk(dir);
  return total;
}

/** 读索引，按 dir 取最后一条（后写的覆盖前面的） */
function indexMap() {
  const map = new Map();
  for (const row of readJsonl(INDEX())) {
    if (!row.dir) continue;
    const prev = map.get(row.dir) || {};
    map.set(row.dir, { ...prev, ...row, published: row.published || prev.published || null });
  }
  return map;
}

function appendIndex(row) {
  ensureDir(ROOT());
  fs.appendFileSync(INDEX(), JSON.stringify({ at: nowIso(), ...row }) + '\n', 'utf8');
}

/** 扫描 media 目录 */
function list({ status = null } = {}) {
  const root = ROOT();
  if (!fs.existsSync(root)) return [];
  const idx = indexMap();

  const rows = fs
    .readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => {
      const dir = path.join(root, d.name);
      const video = ['video.mp4', 'video-silent.mp4'].map((n) => path.join(dir, n)).find((f) => fs.existsSync(f));
      const meta = idx.get(d.name) || {};
      const size = dirSize(dir);
      let frames = 0;
      try {
        frames = fs.readdirSync(path.join(dir, 'frames')).length;
      } catch {
        /* 没帧目录 */
      }
      return {
        id: d.name,
        dir,
        video: video || null,
        hasVideo: !!video,
        frames,
        size,
        sizeHuman: humanSize(size),
        createdAt: meta.at || fs.statSync(dir).birthtime.toISOString(),
        duration: meta.duration || null,
        template: meta.template || null,
        voice: meta.voice || null,
        status: meta.published ? 'published' : 'unpublished',
        published: meta.published || null,
      };
    })
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));

  return status ? rows.filter((r) => r.status === status) : rows;
}

/** 渲染完成后登记 */
function record({ dir, duration, template, voice, cast, music }) {
  appendIndex({
    dir: path.basename(dir),
    duration,
    template,
    voice: voice ? cast || 'yes' : null,
    music: music || null,
  });
}

/**
 * 发布成功后标记为已发布。
 * 传入视频路径，反查属于哪个成片目录。
 */
function markPublished({ videoPath, platform, url }) {
  const root = path.resolve(ROOT());
  const abs = path.resolve(videoPath || '');
  if (!abs.startsWith(root + path.sep)) return null;
  const rel = path.relative(root, abs);
  const dirId = rel.split(path.sep)[0];
  if (!dirId) return null;
  appendIndex({
    dir: dirId,
    published: { platform, url: url || null, at: nowIso() },
  });
  return { id: dirId, platform, url };
}

/** 只允许删 media 根目录内的路径 */
function assertInside(target) {
  const root = path.resolve(ROOT());
  const t = path.resolve(target);
  if (!t.startsWith(root + path.sep) && t !== root) {
    throw new Error(`拒绝删除 media 目录之外的路径：${t}`);
  }
}

function remove(id) {
  const root = ROOT();
  const target = path.join(root, id);
  if (!fs.existsSync(target)) return { removed: false, reason: '不存在' };
  assertInside(target);
  const size = dirSize(target);
  fs.rmSync(target, { recursive: true, force: true });
  return { removed: true, id, freed: size, freedHuman: humanSize(size) };
}

/**
 * 按状态分别保留最近 N 条。
 * keepUnpublished：没发的别删太狠（可能还要发）
 * keepPublished：发过的可以删得激进些（平台已有）
 */
function prune({ keepUnpublished = 10, keepPublished = 5, dryRun = false, status = 'all' } = {}) {
  const all = list();
  const victims = [];
  for (const st of ['unpublished', 'published']) {
    if (status !== 'all' && status !== st) continue;
    const keep = st === 'unpublished' ? keepUnpublished : keepPublished;
    const group = all.filter((r) => r.status === st);
    victims.push(...group.slice(Math.max(0, keep)));
  }

  const removed = [];
  let freed = 0;
  for (const v of victims) {
    if (dryRun) {
      removed.push({ id: v.id, status: v.status, freed: v.size });
      freed += v.size;
      continue;
    }
    const r = remove(v.id);
    if (r.removed) {
      removed.push({ id: v.id, status: v.status, freed: r.freed });
      freed += r.freed;
    }
  }
  return {
    removed,
    freed,
    freedHuman: humanSize(freed),
    total: all.length,
    keptUnpublished: Math.min(keepUnpublished, all.filter((r) => r.status === 'unpublished').length),
    keptPublished: Math.min(keepPublished, all.filter((r) => r.status === 'published').length),
  };
}

/** 只删中间帧（保留 mp4），总是从最旧的开始 */
function dropFrames({ keepLast = 3, dryRun = false, status = null } = {}) {
  const pool = status ? list({ status }) : list();
  const targets = pool.slice(keepLast);
  let freed = 0;
  const done = [];
  for (const t of targets) {
    const fdir = path.join(t.dir, 'frames');
    if (!fs.existsSync(fdir)) continue;
    const size = dirSize(fdir);
    if (!dryRun) {
      assertInside(fdir);
      fs.rmSync(fdir, { recursive: true, force: true });
    }
    freed += size;
    done.push({ id: t.id, freed: size });
  }
  return { done, freed, freedHuman: humanSize(freed) };
}

function stats() {
  const all = list();
  const total = all.reduce((a, b) => a + b.size, 0);
  const un = all.filter((r) => r.status === 'unpublished');
  const pub = all.filter((r) => r.status === 'published');
  const frames = all.reduce((a, b) => a + dirSize(path.join(b.dir, 'frames')), 0);
  return {
    count: all.length,
    total,
    totalHuman: humanSize(total),
    framesBytes: frames,
    framesHuman: humanSize(frames),
    unpublished: { count: un.length, bytes: un.reduce((a, b) => a + b.size, 0), human: humanSize(un.reduce((a, b) => a + b.size, 0)) },
    published: { count: pub.length, bytes: pub.reduce((a, b) => a + b.size, 0), human: humanSize(pub.reduce((a, b) => a + b.size, 0)) },
    root: ROOT(),
  };
}

module.exports = { list, record, markPublished, remove, prune, dropFrames, stats, ROOT };
