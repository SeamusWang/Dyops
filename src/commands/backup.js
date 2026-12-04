'use strict';
/**
 * backup —— 备份 / 查看已有备份。
 *
 *   dyops backup                备份不可再生数据（配置/密钥/登录态/制片单/结论）
 *   dyops backup --with-media   再加成片索引
 *   dyops backup --full         连成片和帧一起（很大）
 *   dyops backup ls             看已有备份
 */
const { log, humanSize } = require('../util');
const backup = require('../backup');

function cmdLs() {
  const rows = backup.list();
  if (!rows.length) {
    log.warn('还没有备份');
    return 0;
  }
  log.title(`备份（${rows.length} 个）`);
  for (const r of rows) {
    console.log(`  ${r.name}`);
    console.log(`     ${new Date(r.at).toLocaleString('zh-CN')} · ${r.human} · ${r.items.length} 项`);
  }
  log.dim('恢复：把某个备份目录里的内容拷回 DYOPS_HOME');
  return 0;
}

async function main(args) {
  if (args[0] === 'ls') return cmdLs();

  const full = args.includes('--full');
  const withMedia = full || args.includes('--with-media');
  const r = backup.run({ withMedia, withFrames: full, label: full ? 'full' : 'manual' });

  log.ok(`备份完成：${r.dest}`);
  console.log(`  ${r.items.length} 项 · ${r.human}`);
  if (!full) log.dim('  成片视频没备份（太大）。要全量：start.cmd backup --full');
  log.dim('  accounts/ 里有登录态，备份文件自己收好');
  return 0;
}

module.exports = { main };
