'use strict';
/**
 * templates —— 预制模板列表。agent 选模板，不自己画版式。
 */
const { log } = require('../util');
const templates = require('../templates');

function main(args) {
  const mode = args.includes('--all') ? null : 'anim';
  const rows = templates.list({ mode });
  log.title(`预制模板（${rows.length}）`);
  for (const t of rows) {
    console.log(`  ${t.id.padEnd(12)} ${t.name.padEnd(8)} ${t.size[0]}×${t.size[1]}  ${(t.tags || []).join(',')}`);
    console.log(`  ${' '.repeat(12)} ${t.description}`);
  }
  console.log('');
  log.dim('渲染时指定：dyops render --demo --template editorial');
  return 0;
}

module.exports = { main };
