'use strict';
/**
 * skill —— 以 skill 为主体的安装（大多数平台的通用扩展方式）。
 *
 *   dyops skill install --dir <目录>   装到指定技能目录
 *   dyops skill install --auto         自动找到本机 skills 目录并装进去
 *   dyops skill where                  列出本机找到的技能目录
 */
const { log, paint, C } = require('../util');
const skill = require('../skill');

function arg(args, name, dflt = null) {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return dflt;
  const v = args[i + 1];
  return v && !v.startsWith('--') ? v : true;
}

async function main(args) {
  const sub = args[0] || 'where';

  if (sub === 'where') {
    const dirs = skill.where();
    log.title('本机的技能目录（含 */SKILL.md 的目录）');
    if (!dirs.length) {
      log.warn('一个都没找到。用 --dir 指定你自己的技能目录即可：');
      log.dim('  start.cmd skill install --dir <你的技能目录>/dyops');
      return 0;
    }
    for (const d of dirs) console.log('  · ' + d);
    console.log('');
    log.dim('装进其中一个：start.cmd skill install --dir "<上面某个>/dyops"');
    return 0;
  }

  if (sub === 'install') {
    const dir = arg(args, 'dir', null);
    if (dir) {
      const r = skill.installTo(String(dir));
      log.ok(`已装到 ${r.dest}`);
      for (const f of r.written) console.log('  · ' + f);
      log.dim('技能里教的是调 CLI，不需要 MCP 就能用。');
      return 0;
    }

    if (args.includes('--auto')) {
      const dirs = skill.where();
      if (!dirs.length) {
        log.warn('没找到本机技能目录，请用 --dir 指定');
        return 1;
      }
      let n = 0;
      for (const d of dirs) {
        // 项目自己的、以及平台内置/只读目录跳过
        if (d.startsWith(require('../util').PROJECT_ROOT)) continue;
        if (/[\\/](builtin|resources|node_modules|cache)[\\/]/i.test(d)) continue;
        const r = skill.installTo(require('path').join(d, skill.NAME));
        log.ok(`${r.dest}`);
        n++;
      }
      if (!n) {
        log.warn('找到的目录都在项目内，跳过。请用 --dir 指定目标。');
        return 1;
      }
      return 0;
    }

    log.err('用法：skill install --dir <目录>   或   --auto');
    return 1;
  }

  log.info('用法：start.cmd skill <where|install>');
  return 1;
}

module.exports = { main };
