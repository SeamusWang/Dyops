'use strict';
/**
 * 音乐：曲库 + 热度参考。
 *
 * 三件事分清楚：
 *  1. 热度参考 —— 抓公开排行榜（曲名/歌手/热度），用来决定"现在什么歌在火"，不下载音频
 *  2. 本地曲库 —— 用户自己的音源（免费商用库 / 已授权），带标签，渲染时直接用
 *  3. 现场生成 —— 都没有时兜底，零版权风险
 *
 * 不做的事：从音乐平台抓音频文件。那是侵权，且平台侧会被版权检测打到。
 */
const fs = require('fs');
const path = require('path');
const https = require('https');
const { p, ensureDir, readJson, writeJson, nowIso, log } = require('./util');

const DIR = () => p('music');
const LIB = () => p('music', 'library');
const CHART = () => p('music', 'chart.json');
const INDEX = () => p('music', 'library.json');

function httpGet(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36',
          ...headers,
        },
        timeout: 20000,
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          return httpGet(res.headers.location, headers).then(resolve, reject);
        }
        let d = '';
        res.on('data', (c) => (d += c));
        res.on('end', () => resolve({ status: res.statusCode, body: d }));
      }
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('请求超时'));
    });
  });
}

/** 热歌榜（网易云公开榜单，只取曲名/歌手/热度，不下音频） */
async function fetchChart({ limit = 100, maxAgeH = 12, force = false } = {}) {
  ensureDir(DIR());
  const cache = readJson(CHART(), null);
  if (cache && !force) {
    const ageH = (Date.now() - Date.parse(cache.at)) / 3600000;
    if (ageH < maxAgeH) return { ...cache, cached: true };
  }
  const url = 'https://music.163.com/api/playlist/detail?id=3778678';
  const r = await httpGet(url, { Referer: 'https://music.163.com/' });
  if (r.status !== 200) throw new Error(`榜单请求失败 HTTP ${r.status}`);
  const j = JSON.parse(r.body);
  const tracks = (j.result && j.result.tracks) || [];
  if (!tracks.length) throw new Error('榜单返回为空');
  const rows = tracks.slice(0, limit).map((t, i) => ({
    rank: i + 1,
    title: t.name,
    artists: (t.artists || []).map((a) => a.name).join(' / '),
    popularity: t.popularity || 0,
  }));
  const out = { at: nowIso(), source: 'netease:hot', count: rows.length, tracks: rows };
  writeJson(CHART(), out);
  return { ...out, cached: false };
}

/* ─────────────── 本地曲库 ─────────────── */

const AUDIO_EXT = ['.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg'];

function readIndex() {
  return readJson(INDEX(), { tracks: [] }) || { tracks: [] };
}

function writeIndex(idx) {
  ensureDir(DIR());
  writeJson(INDEX(), idx);
}

/** 扫描曲库目录，把新文件登记进索引 */
function scan({ tags = [], license = 'unknown' } = {}) {
  ensureDir(LIB());
  const idx = readIndex();
  const known = new Set(idx.tracks.map((t) => t.file));
  let added = 0;
  for (const name of fs.readdirSync(LIB())) {
    const ext = path.extname(name).toLowerCase();
    if (!AUDIO_EXT.includes(ext)) continue;
    if (known.has(name)) continue;
    idx.tracks.push({
      file: name,
      path: path.join(LIB(), name),
      title: path.basename(name, ext),
      tags,
      license,
      added_at: nowIso(),
      heat: 0,
    });
    added++;
  }
  writeIndex(idx);
  return { added, total: idx.tracks.length };
}

/** 把文件拷进曲库并登记 */
function importFiles(files, { tags = [], license = 'unknown', heat = 0, title } = {}) {
  ensureDir(LIB());
  const idx = readIndex();
  const out = [];
  for (const src of files) {
    if (!fs.existsSync(src)) continue;
    const base = path.basename(src);
    const dest = path.join(LIB(), base);
    if (path.resolve(src) !== path.resolve(dest)) fs.copyFileSync(src, dest);
    const rec = {
      file: base,
      path: dest,
      title: title || path.basename(base, path.extname(base)),
      tags,
      license,
      heat,
      added_at: nowIso(),
    };
    const i = idx.tracks.findIndex((t) => t.file === base);
    if (i >= 0) idx.tracks[i] = { ...idx.tracks[i], ...rec };
    else idx.tracks.push(rec);
    out.push(rec);
  }
  writeIndex(idx);
  return out;
}

function listTracks() {
  const idx = readIndex();
  return idx.tracks.filter((t) => fs.existsSync(t.path));
}

/**
 * 选一首：优先标签匹配且热度高的；没有就返回 null（让上层回退生成）。
 */
function pick({ tags = [], minDuration = 0 } = {}) {
  const tracks = listTracks();
  if (!tracks.length) return null;
  const scored = tracks
    .map((t) => {
      const hit = (t.tags || []).filter((x) => tags.includes(x)).length;
      return { t, score: hit * 10 + (t.heat || 0) / 1000 };
    })
    .sort((a, b) => b.score - a.score);
  return scored[0].t;
}

/**
 * 给创作时用：返回"现在流行什么" + "我本地有什么" + "该用哪个"。
 * 注意：热度只用于选曲参考，实际音源来自本地曲库。
 */
async function suggest({ style = 'calm', limit = 10, tags = [] } = {}) {
  const local = listTracks();
  let chart = null;
  let chartErr = null;
  try {
    chart = await fetchChart({ limit: 100 });
  } catch (e) {
    chartErr = e.message;
  }
  const picked = pick({ tags: tags.length ? tags : [style] });
  return {
    local_count: local.length,
    local_pick: picked,
    chart_top: chart ? chart.tracks.slice(0, limit) : [],
    chart_cached: chart ? !!chart.cached : null,
    chart_error: chartErr,
    advice: picked
      ? '本地曲库有可用音源，直接用它'
      : local.length
      ? '本地有曲库但没有匹配标签，可以手动指定 --music-file'
      : '本地曲库为空：可以 dyops music import <目录> 导入免费商用曲目，或先用现场生成',
  };
}

module.exports = { fetchChart, scan, importFiles, listTracks, pick, suggest, LIB, DIR };
