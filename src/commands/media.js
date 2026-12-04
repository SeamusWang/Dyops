'use strict';
/**
 * media —— 成片库管理（重点：没上传的积压）。
 *
 *   dyops media ls                     全部
 *   dyops media ls --unpublished       只看还没发的
 *   dyops media stats                  统计（分开算 未发布/已发布）
 *   dyops media prune --keep-unpublished 10 --keep-published 3
 *   dyops media prne ... --dry-run     先看会删什么
 *   dyops media rm <id>
 *   dyops media frames --keep 2        只删旧帧
 */
const { log } = require('../util');
const media = require('../media');

function arg(args, name, dflt = null) {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return dflt;
  const v = args[i + 1];
  return v && !v.startsWith('--') ? v : true;
}

function cmdLs(args) {
  const only = args.includes('--unpublished') ? 'unpublished' : args.includes('--published') ? 'published' : null;
  const rows = media.list({ status: only });
  if (!rows.length) {
    log.warn(only === 'unpublished' ? '没有未发布的成片' : '还没有成片');
    return 0;
  }

  if (args.includes('--json')) {
    console.log(JSON.stringify(rows.map(({ dir, ...r }) => r), null, 2));
    return 0;
  }

  const un = rows.filter((r) => r.status === 'unpublished').length;
  log.title(
    only === 'unpublished' ? `未发布（${rows.length} 条）` : only === 'published' ? `已发布（${rows.length} 条）` : `成片库（${rows.length} 条，其中 ${un} 条未发布）`
  );

  for (const r of rows) {
    const tag = r.status === 'published' ? '已发' : '未发';
    const dur = r.duration ? `${r.duration}s` : '—';
    const extra = r.published ? `  ${r.published.platform} @ ${String(r.published.at).slice(0, 16).replace('T', ' ')}` : '';
    console.log(`  [${tag}] ${r.id}${extra}`);
    console.log(`         ${dur.padEnd(7)} ${r.sizeHuman.padEnd(8)} 帧 ${String(r.frames).padEnd(4)} ${r.template || ''}`);
  }
  console.log('');
  log.dim('删：media rm <id>   只留最近：media prune --keep-unpublished 10 --keep-published 3');
  return 0;
}

function cmdStats() {
  const s = media.stats();
  log.title('成片库');
  console.log(`  未发布   ${String(s.unpublished.count).padStart(3)} 条   ${s.unpublished.human.padStart(8)}   ← 积压`);
  console.log(`  已发布   ${String(s.published.count).padStart(3)} 条   ${s.published.human.padStart(8)}   ← 平台已有副本，可删`);
  console.log(`  合计     ${String(s.count).padStart(3)} 条   ${s.totalHuman.padStart(8)}`);
  console.log(`  中间帧   ${s.framesHuman}（占 ${s.total ? Math.round((s.framesBytes / s.total) * 100) : 0}%）`);
  console.log('');

  const cache = require('../cache').report();
  console.log(`  本地总占用 ${cache.totalHuman}`);
  for (const a of cache.areas) {
    if (a.key === 'media') continue;
    console.log(`    ${a.label.padEnd(20, '·')} ${String(a.human).padStart(8)}`);
  }
  console.log('');
  log.dim('清缓存：cache clean --browser / --runs    清积压：media prune');
  return 0;
}

function cmdPrune(args) {
  const keepUnpublished = Number(arg(args, 'keep-unpublished', 10));
  const keepPublished = Number(arg(args, 'keep-published', 3));
  const status = arg(args, 'status', 'all');
  const dryRun = args.includes('--dry-run');

  const r = media.prune({ keepUnpublished, keepPublished, dryRun, status });
  if (!r.removed.length) {
    log.ok(`没超过上限（未发 ${r.keptUnpublished} / 已发 ${r.keptPublished}），不用清`);
    return 0;
  }
  log.title(dryRun ? '将要删除（预览）' : '已删除');
  for (const v of r.removed) {
    console.log(`  [${v.status === 'published' ? '已发' : '未发'}] ${v.id}  ${(v.freed / 1048576).toFixed(1)} MB`);
  }
  console.log('');
  log.ok(
    `${dryRun ? '可释放' : '已释放'} ${r.freedHuman}；保留 未发 ${r.keptUnpublished} 条 / 已发 ${r.keptPublished} 条`
  );
  return 0;
}

function cmdRm(args) {
  const id = args[0];
  if (!id) {
    log.err('用法：media rm <id>（id 见 media ls）');
    return 1;
  }
  try {
    const r = media.remove(id);
    if (!r.removed) {
      log.err(`没找到：${id}`);
      return 1;
    }
    log.ok(`已删除 ${r.id}，释放 ${r.freedHuman}`);
    return 0;
  } catch (e) {
    log.err(e.message);
    return 1;
  }
}

function cmdFrames(args) {
  const keep = Number(arg(args, 'keep', 3));
  const status = arg(args, 'status', null);
  const dryRun = args.includes('--dry-run');
  const r = media.dropFrames({ keepLast: keep, dryRun, status });
  if (!r.done.length) {
    log.ok('没有可清理的中间帧');
    return 0;
  }
  log.ok(`${dryRun ? '可释放' : '已释放'} ${r.freedHuman}（保留最近 ${keep} 条的帧）`);
  return 0;
}

function cmdMark(args) {
  const id = args[0];
  if (!id) {
    log.err('用法：media mark <id> [--platform kuaishou] [--url ...]   （手动补记"已发布"）');
    return 1;
  }
  const platform = arg(args, 'platform', 'unknown');
  const url = arg(args, 'url', null);
  const rows = media.list();
  const hit = rows.find((r) => r.id === id);
  if (!hit) {
    log.err(`没找到成片：${id}`);
    return 1;
  }
  media.markPublished({ videoPath: hit.video || hit.dir, platform, url });
  log.ok(`已标记 ${id} 为已发布（${platform}）`);
  return 0;
}

async function main(args) {
  const sub = args[0] || 'ls';
  switch (sub) {
    case 'ls':
      return cmdLs(args);
    case 'stats':
      return cmdStats();
    case 'prune':
      return cmdPrune(args);
    case 'rm':
      return cmdRm(args.slice(1));
    case 'frames':
      return cmdFrames(args);
    case 'mark':
      return cmdMark(args.slice(1));
    default:
      log.info('用法：media <ls|stats|prune|rm|frames|mark>');
      return 1;
  }
}

module.exports = { main };
