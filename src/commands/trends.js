'use strict';
/**
 * trends —— 热点池的 CLI 入口。
 *
 * 和 MCP 工具共用同一套实现（tools.js），避免"CLI 和 MCP 行为不一致"。
 */
const fs = require('fs');
const { log, p } = require('../util');
const store = require('../store');
const { TOOLS } = require('../mcp/tools');

function tool(name) {
  const t = TOOLS.find((x) => x.name === name);
  if (!t) throw new Error('工具不存在：' + name);
  return t;
}

async function main(args) {
  const sub = args[0] || 'ls';
  const rest = args.slice(1);

  if (sub === 'ls') {
    const rows = store.activeTrends({ limit: 30 });
    if (!rows.length) {
      log.warn('热点池是空的。先跑 dyops trends fetch');
      return 0;
    }
    log.title(`热点池（${rows.length} 条，按 热度×新鲜度 排序）`);
    for (const t of rows) {
      const fresh = t.freshness === 1 ? '' : ' \x1b[2m(半衰)\x1b[0m';
      console.log(`  ${String(t.heat).padStart(6)}  ${t.title}${fresh}`);
    }
    console.log('');
    return 0;
  }

  if (sub === 'fetch') {
    const force = rest.includes('--force');
    const kwIdx = rest.indexOf('--keywords');
    const keywords = kwIdx >= 0 ? rest.slice(kwIdx + 1).filter((x) => !x.startsWith('--')) : undefined;
    log.title('采集热点');
    const res = await tool('dyops_trend_fetch').run({ force, keywords });
    if (res.data.skipped) {
      log.warn(res.data.reason);
      log.dim(`下次允许：${res.data.next_allowed_at}（用 --force 可强制）`);
      return 0;
    }
    log.ok(`新增 ${res.data.added} 条，更新 ${res.data.updated} 条，池内共 ${res.data.pool_size} 条`);
    for (const e of res.data.errors || []) log.warn(e);
    return 0;
  }

  if (sub === 'import') {
    const file = rest[0];
    if (!file) {
      log.err('用法：dyops trends import <文件>   （每行一个热点标题；- 表示从 stdin 读）');
      return 1;
    }
    const text = file === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(file, 'utf8');
    const lines = text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    let added = 0;
    for (const line of lines) {
      const r = store.upsertTrend({ source: 'manual', title: line, heat: 0 });
      if (r.isNew) added++;
    }
    log.ok(`导入 ${lines.length} 行，新增 ${added} 条`);
    return 0;
  }

  if (sub === 'context') {
    const res = await tool('dyops_context').run({});
    console.log(JSON.stringify(res, null, 2));
    return 0;
  }

  log.info('用法：dyops trends <ls|fetch|import|context>');
  return 1;
}

module.exports = { main };
