'use strict';
/**
 * register —— 交给 agent 自己用：把 dyops 注册进**它自己**的 MCP 配置。
 *
 *   dyops register --config <路径> [--skill-dir <目录>] [--format auto|json|toml|cordis-yaml]
 *   dyops register --template     打印三种格式的片段，agent 自己贴
 *   dyops verify                  起一次 MCP 握手，确认能跑
 */
const { log, paint, C } = require('../util');
const reg = require('../register');
const self = require('../selfinstall');

function arg(args, name, dflt = null) {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return dflt;
  const v = args[i + 1];
  return v && !v.startsWith('--') ? v : true;
}

async function main(args) {
  if (args.includes('--template') || args.length === 0) {
    const t = reg.template();
    log.title('把下面这段加进你自己的 MCP 配置');
    console.log();
    console.log(paint(C.bold, 'JSON'));
    console.log(t.formats.json);
    console.log(paint(C.bold, '\nTOML'));
    console.log(t.formats.toml);
    console.log(paint(C.bold, 'cordis YAML'));
    console.log(t.formats['cordis-yaml']);
    log.info('然后验证：');
    for (const s of t.next) console.log('  ' + s);
    return 0;
  }

  if (args.includes('--verify')) {
    const r = await self.verifyMcp();
    if (r.ok) log.ok(`MCP 握手成功，${r.tools} 个工具`);
    else log.err(`握手失败：${r.error}`);
    return r.ok ? 0 : 1;
  }

  const config = arg(args, 'config');
  if (!config) {
    log.err('用法：dyops register --config <配置文件路径> [--skill-dir <目录>]');
    log.dim('  不知道路径？先看模板：dyops register --template');
    return 1;
  }

  try {
    const r = reg.registerInto(String(config), { format: String(arg(args, 'format', 'auto')) });
    log.ok(`${r.changed ? '已写入' : '已是最新'} ${r.file}（格式 ${r.format}）`);

    const skillDir = arg(args, 'skill-dir', null);
    if (skillDir) {
      const s = reg.writeSkill(String(skillDir));
      if (s.written.length) log.ok(`SKILL.md → ${s.written[0]}`);
      else log.warn(`skill 没写成：${s.error}`);
    } else {
      log.dim('  没给 --skill-dir，SKILL.md 写到了项目内 .agent-skills/dyops/');
      const s = reg.writeSkill(null);
      if (s.written.length) log.dim(`  ${s.written[0]}`);
    }

    const v = await self.verifyMcp();
    if (v.ok) log.ok(`验证通过 · ${v.tools} 个工具`);
    else log.err(`验证失败：${v.error}（配置文件写对了，但服务起不来，别报成功）`);
    return v.ok ? 0 : 1;
  } catch (e) {
    log.err(e.message);
    return 1;
  }
}

module.exports = { main };
