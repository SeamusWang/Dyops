'use strict';
/**
 * 本地缓存总览与清理。
 *
 * dyops 写到本地的四类东西，体量差别很大：
 *   1. media/            成片 + 中间帧  ← 通常占 90% 以上
 *   2. accounts/<id>/profile  浏览器配置（含登录态和 Chrome 缓存）
 *   3. runs/              每次发布/渲染的截图和日志
 *   4. drafts/            剪映草稿副本
 *
 * 清理浏览器那部分要特别小心：**只删缓存目录，绝不碰 Cookies/Login Data**，
 * 否则一清就把登录态清没了。
 */
const fs = require('fs');
const path = require('path');
const { p, humanSize, nowIso } = require('./util');

const BROWSER_CACHE_DIRS = [
  'Cache',
  'Code Cache',
  'GPUCache',
  'ShaderCache',
  'GrShaderCache',
  'DawnCache',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
  'Service Worker/CacheStorage',
  'Service Worker/ScriptCache',
  'CacheStorage',
];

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
        /* 文件被占用就跳过 */
      }
    }
  };
  walk(dir);
  return total;
}

function safeSize(dir) {
  try {
    return fs.existsSync(dir) ? dirSize(dir) : 0;
  } catch {
    return 0;
  }
}

/** 各区域占用 */
function report() {
  const mediaDir = p('media');
  const runsDir = p('runs');
  const draftsDir = p('drafts');
  const accountsDir = p('accounts');

  let mediaBytes = 0;
  let mediaCount = 0;
  if (fs.existsSync(mediaDir)) {
    for (const d of fs.readdirSync(mediaDir, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      mediaCount++;
      mediaBytes += safeSize(path.join(mediaDir, d.name));
    }
  }

  let runsBytes = 0;
  let runsCount = 0;
  if (fs.existsSync(runsDir)) {
    for (const d of fs.readdirSync(runsDir, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      runsCount++;
      runsBytes += safeSize(path.join(runsDir, d.name));
    }
  }

  let browserBytes = 0;
  let browserCacheBytes = 0;
  const profiles = [];
  if (fs.existsSync(accountsDir)) {
    for (const acc of fs.readdirSync(accountsDir, { withFileTypes: true })) {
      if (!acc.isDirectory()) continue;
      const prof = path.join(accountsDir, acc.name, 'profile');
      if (!fs.existsSync(prof)) continue;
      const total = safeSize(prof);
      let cache = 0;
      for (const c of BROWSER_CACHE_DIRS) cache += safeSize(path.join(prof, c));
      browserBytes += total;
      browserCacheBytes += cache;
      profiles.push({ account: acc.name, total, cache });
    }
  }

  const draftsBytes = safeSize(draftsDir);
  const total = mediaBytes + runsBytes + browserBytes + draftsBytes;

  return {
    at: nowIso(),
    root: p(),
    total,
    totalHuman: humanSize(total),
    areas: [
      { key: 'media', label: '成片与中间帧', bytes: mediaBytes, human: humanSize(mediaBytes), count: mediaCount },
      { key: 'browser', label: '浏览器配置（含登录态）', bytes: browserBytes, human: humanSize(browserBytes), count: profiles.length, cacheBytes: browserCacheBytes, cacheHuman: humanSize(browserCacheBytes) },
      { key: 'runs', label: '运行日志与截图', bytes: runsBytes, human: humanSize(runsBytes), count: runsCount },
      { key: 'drafts', label: '剪映草稿副本', bytes: draftsBytes, human: humanSize(draftsBytes) },
    ],
    profiles,
  };
}

/** 删 runs 里超过 N 天的 */
function cleanRuns({ days = 7, dryRun = false } = {}) {
  const dir = p('runs');
  if (!fs.existsSync(dir)) return { removed: 0, freed: 0, freedHuman: '0B', ids: [] };
  const cutoff = Date.now() - days * 86400000;
  let freed = 0;
  const ids = [];
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const full = path.join(dir, d.name);
    const mtime = fs.statSync(full).mtimeMs;
    if (mtime >= cutoff) continue;
    freed += safeSize(full);
    ids.push(d.name);
    if (!dryRun) fs.rmSync(full, { recursive: true, force: true });
  }
  return { removed: ids.length, freed, freedHuman: humanSize(freed), ids };
}

/**
 * 只清浏览器缓存目录，保留 Cookies / Login Data / Local Storage。
 * 这是唯一安全的清法——删整个 profile 等于退出登录。
 */
function cleanBrowserCache({ dryRun = false } = {}) {
  const accountsDir = p('accounts');
  if (!fs.existsSync(accountsDir)) return { freed: 0, freedHuman: '0B', targets: 0 };
  let freed = 0;
  let targets = 0;
  for (const acc of fs.readdirSync(accountsDir, { withFileTypes: true })) {
    if (!acc.isDirectory()) continue;
    const prof = path.join(accountsDir, acc.name, 'profile');
    if (!fs.existsSync(prof)) continue;
    for (const c of BROWSER_CACHE_DIRS) {
      const target = path.join(prof, c);
      if (!fs.existsSync(target)) continue;
      freed += safeSize(target);
      targets++;
      if (!dryRun) {
        try {
          fs.rmSync(target, { recursive: true, force: true });
        } catch {
          /* Chrome 正在用就跳过 */
        }
      }
    }
  }
  return { freed, freedHuman: humanSize(freed), targets };
}

/** 删剪映草稿副本 */
function cleanDrafts({ dryRun = false } = {}) {
  const dir = p('drafts');
  const freed = safeSize(dir);
  if (!dryRun && fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
  return { freed, freedHuman: humanSize(freed) };
}

module.exports = { report, cleanRuns, cleanBrowserCache, cleanDrafts, BROWSER_CACHE_DIRS };
