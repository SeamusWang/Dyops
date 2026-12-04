'use strict';
/**
 * cache —— 本地缓存清理。
 *
 *   dyops cache report                    看各区域占用
 *   dyops cache clean --runs --days 7     清 7 天前的运行日志和截图
 *   dyops cache clean --browser           只清 Chrome 缓存（保留登录态）
 *   dyops cache clean --drafts            清剪映草稿副本
 *   dyops cache clean --all               上面全清（不含成片）
 *   加 --dry-run 只预览
 */
const { log } = require('../util');
const cache = require('../cache');

function arg(args, name, dflt = null) {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return dflt;
  const v = args[i + 1];
  return v && !v.startsWith('--') ? v : true;
}

function cmdReport() {
  const r = cache.report();
  log.title('本地缓存');
  for (const a of r.areas) {
    let note = '';
    if (a.key === 'media') note = `${a.count} 条成片`;
    if (a.key === 'browser') note = `${a.count} 个账号，其中 Chrome 缓存 ${a.cacheHuman}`;
    if (a.key === 'runs') note = `${a.count} 次运行`;
    console.log(`  ${a.label.padEnd(20, '·')} ${String(a.human).padStart(9)}   ${note}`);
  }
  console.log(`  ${'合计'.padEnd(20, '·')} ${String(r.totalHuman).padStart(9)}`);
  console.log('');
  log.dim('成片走 media 命令（prune/frames/rm）；缓存走 cache clean');
  return 0;
}

function cmdClean(args) {
  const dryRun = args.includes('--dry-run');
  const all = args.includes('--all');
  const doRuns = all || args.includes('--runs');
  const doBrowser = all || args.includes('--browser');
  const doDrafts = all || args.includes('--drafts');
  const days = Number(arg(args, 'days', 7));

  if (!doRuns && !doBrowser && !doDrafts) {
    log.err('要清什么？--runs / --browser / --drafts / --all（成片请用 media prune）');
    return 1;
  }

  let freed = 0;

  if (doRuns) {
    const r = cache.cleanRuns({ days, dryRun });
    freed += r.freed;
    log.ok(`${dryRun ? '可删' : '已删'} ${r.removed} 个超过 ${days} 天的运行记录，${r.freedHuman}`);
  }

  if (doBrowser) {
    const r = cache.cleanBrowserCache({ dryRun });
    freed += r.freed;
    log.ok(`${dryRun ? '可清' : '已清'} Chrome 缓存 ${r.targets} 个目录，${r.freedHuman}`);
    log.dim('  只删 Cache / GPUCache 这类目录，Cookies 和登录态都保留');
  }

  if (doDrafts) {
    const r = cache.cleanDrafts({ dryRun });
    freed += r.freed;
    log.ok(`${dryRun ? '可删' : '已删'} 剪映草稿副本，${r.freedHuman}`);
    log.dim('  只是 dyops 本地副本，剪映草稿箱里的是另一份');
  }

  log.info('');
  log.ok(`${dryRun ? '共可释放' : '共释放'} ${require('../util').humanSize(freed)}`);
  return 0;
}

async function main(args) {
  const sub = args[0] || 'report';
  if (sub === 'report') return cmdReport();
  if (sub === 'clean') return cmdClean(args.slice(1));
  log.info('用法：start.cmd cache <report|clean>');
  return 1;
}

module.exports = { main };
