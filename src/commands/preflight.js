'use strict';
/**
 * preflight —— 安装前环境扫描。
 *
 *   dyops preflight            全量扫描
 *   dyops preflight --no-net   跳过网络探测（更快的离线检查）
 *   dyops preflight --json     结构化输出
 */
const { log, paint, C } = require('../util');
const preflight = require('../preflight');

const ICON = { ok: '✓', warn: '!', blocked: '✗' };
const COLOR = { ok: C.green, warn: C.yellow, blocked: C.red };

async function main(args) {
  const json = args.includes('--json');
  const skipNet = args.includes('--no-net');

  const r = await preflight.scan({ skipNet });

  if (json) {
    console.log(JSON.stringify(r, null, 2));
    return r.verdict === 'blocked' ? 1 : 0;
  }

  log.title('安装前扫描');
  log.dim(`数据目录 ${r.dataHome}`);

  let lastGroup = null;
  for (const c of r.checks) {
    if (c.group !== lastGroup) {
      console.log(`\n  ${paint(C.bold, c.group)}`);
      lastGroup = c.group;
    }
    const icon = ICON[c.status];
    const col = COLOR[c.status];
    console.log(`    ${paint(col, icon)} ${c.name.padEnd(22)} ${c.detail}`);
    if (c.fix && c.status !== 'ok') console.log(`      ${paint(C.dim, '→ ' + c.fix)}`);
  }

  console.log('');
  const { ok, warn, blocked } = r.counts;
  console.log(`  ${paint(C.green, `✓ ${ok}`)}  ${paint(C.yellow, `! ${warn}`)}  ${paint(C.red, `✗ ${blocked}`)}`);
  console.log('');

  if (r.verdict === 'blocked') {
    log.err(r.summary);
    log.info('先把 ✗ 项处理掉，再跑 start.cmd install');
    return 1;
  }
  if (r.verdict === 'warn') {
    log.warn(r.summary);
    log.dim('这些不影响安装，装完再处理也行');
    return 0;
  }
  log.ok(r.summary);
  return 0;
}

module.exports = { main };
