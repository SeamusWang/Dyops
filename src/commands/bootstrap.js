'use strict';
/**
 * bootstrap —— 交给任何 agent 后，一条命令把自己装进**当前这个 agent**。
 *
 *   dyops bootstrap            探测宿主 → 写 MCP → 写 skill → 握手验证
 *   dyops bootstrap --dry-run  只看会写到哪，不动文件
 *   dyops bootstrap --json     机器可读
 */
const { log, paint, C } = require('../util');
const self = require('../selfinstall');

async function main(args) {
  const json = args.includes('--json');
  const dryRun = args.includes('--dry-run');

  const r = await self.bootstrap({ dryRun });

  if (json) {
    console.log(JSON.stringify(r, null, 2));
    return r.verify && r.verify.ok ? 0 : 1;
  }

  log.title('自动安装');
  console.log(`  宿主     ${r.host.name}${r.host.guessed ? '（未识别，按可执行文件名推测）' : ''}`);
  if (r.host.evidence && r.host.evidence.length) {
    console.log(`  依据     ${r.host.evidence[0]}`);
  }

  if (dryRun) {
    console.log(`  将写入   ${r.config ? r.config.file : '—'}`);
    console.log(`  技能目录 ${(r.skill && r.skill.written && r.skill.written.length) ? r.skill.written.join(', ') : '（dry-run 不写）'}`);
  } else {
    const c = r.config || {};
    if (c.error) {
      console.log(`  配置     ${paint(C.red, '失败')} ${c.error}`);
    } else {
      console.log(`  配置     ${c.changed ? paint(C.green, '已写入') : paint(C.dim, '已是最新')}  ${c.file}`);
    }
    const w = (r.skill && r.skill.written) || [];
    console.log(`  技能     ${w.length ? paint(C.green, `已放 ${w.length} 处`) : paint(C.red, '没写成')}`);
    for (const f of w) console.log(`           ${f}`);
  }

  console.log('');
  if (r.verify && r.verify.ok) {
    console.log(`  验证     ${paint(C.green, '通过')} · MCP 握手成功，${r.verify.tools} 个工具`);
  } else {
    console.log(`  验证     ${paint(C.red, '失败')} · ${r.verify ? r.verify.error : '未知'}`);
  }

  console.log('');
  if (r.host.id === 'dsh') {
    log.dim('DSH 会在下次启动时加载 MCP 与技能；当前会话若已能调用 dyops_* 工具则无需重启。');
  } else if (r.host.guessed) {
    log.warn('没认出宿主，配置写到了推测位置。若没生效：');
    log.dim(`  1) 确认这个软件的 MCP 配置路径；2) dyops install --target <路径> --format json`);
  } else {
    log.dim(`重启 ${r.host.name} 后 MCP 工具与技能才会出现`);
  }

  return r.verify && r.verify.ok ? 0 : 1;
}

module.exports = { main };
