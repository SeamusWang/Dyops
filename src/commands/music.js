'use strict';
/**
 * music —— 曲库与热度参考。
 *
 *   dyops music chart          看现在什么歌在火（只取曲名，不下音频）
 *   dyops music ls             看本地曲库
 *   dyops music import <目录>  导入音源（默认标记为待填 license）
 *   dyops music suggest        综合建议：用本地哪首 / 还要补什么
 */
const fs = require('fs');
const path = require('path');
const { log, p } = require('../util');
const music = require('../music');

function arg(args, name, dflt = null) {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return dflt;
  const v = args[i + 1];
  return v && !v.startsWith('--') ? v : true;
}

async function main(args) {
  const sub = args[0] || 'suggest';

  if (sub === 'chart') {
    const n = Number(arg(args, 'limit', 20));
    const force = args.includes('--force');
    try {
      const c = await music.fetchChart({ limit: 100, force });
      log.title(`热歌榜（${c.source}，${c.cached ? '缓存' : '刚拉取'}）`);
      for (const t of c.tracks.slice(0, n)) {
        console.log(`  ${String(t.rank).padStart(3)}. ${t.title}  —  ${t.artists}`);
      }
      console.log('');
      log.dim('只取曲名做选曲参考，不下载音频。实际音源用：dyops music import / 平台曲库');
      return 0;
    } catch (e) {
      log.err(`拉取榜单失败：${e.message}`);
      return 1;
    }
  }

  if (sub === 'ls') {
    const tracks = music.listTracks();
    if (!tracks.length) {
      log.warn('本地曲库是空的');
      log.info(`把免费商用音乐放进 ${music.LIB()}，然后跑 dyops music import 扫一遍`);
      return 0;
    }
    log.title(`本地曲库（${tracks.length} 首）`);
    for (const t of tracks) {
      console.log(`  ${(t.tags || []).join(',').padEnd(18)} ${t.title}  [${t.license || 'unknown'}]`);
    }
    return 0;
  }

  if (sub === 'import') {
    const target = args[1];
    if (!target) {
      log.err('用法：dyops music import <目录或文件> [--tags calm,upbeat] [--license cc0]');
      return 1;
    }
    const tags = String(arg(args, 'tags', '') || '')
      .split(/[,，\s]+/)
      .filter(Boolean);
    const license = String(arg(args, 'license', 'unknown'));
    const st = fs.statSync(target);
    const files = st.isDirectory()
      ? fs.readdirSync(target).map((n) => path.join(target, n)).filter((f) => fs.statSync(f).isFile())
      : [target];
    const added = music.importFiles(files, { tags, license });
    log.ok(`导入 ${added.length} 首到 ${music.LIB()}`);
    if (license === 'unknown') log.warn('license 未填。商用前确认授权，避免版权投诉。');
    return 0;
  }

  if (sub === 'suggest') {
    const style = String(arg(args, 'style', 'calm'));
    const r = await music.suggest({ style, limit: Number(arg(args, 'limit', 8)) });
    log.title('选曲建议');
    console.log(`  本地曲库   ${r.local_count} 首`);
    if (r.local_pick) console.log(`  推荐本地   ${r.local_pick.title}（${(r.local_pick.tags || []).join(',')}）`);
    console.log(`  结论       ${r.advice}`);
    if (r.chart_error) log.warn(`榜单没取到：${r.chart_error}`);
    if (r.chart_top.length) {
      console.log('');
      log.dim('当前热歌（仅供选曲参考）：');
      for (const t of r.chart_top.slice(0, 8)) console.log(`  · ${t.title} — ${t.artists}`);
    }
    return 0;
  }

  log.info('用法：dyops music <chart|ls|import|suggest>');
  return 1;
}

module.exports = { main };
