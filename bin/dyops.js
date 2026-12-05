#!/usr/bin/env node
'use strict';
/**
 * dyops 唯一入口。
 *
 * 设计原则：每个 MCP 工具都有等价的 CLI 命令 + `--json` 输出。
 * 所以在宿主重启（MCP 还没加载）之前，agent 也能用 CLI 干完整件事。
 */
const { log, paint, C } = require('../src/util');
const state = require('../src/state');

const USAGE = `
dyops —— 短视频自动创作 / 发布 / 复盘

用法:
  dyops preflight              安装前扫描：系统/运行时/环境变量/旧数据/冲突/磁盘/网络
  dyops doctor                 环境自检
  dyops config init            从示例创建 config.yaml
  dyops config check           校验配置
  dyops config show            打印合并默认值后的完整配置
  dyops config get <路径>      读一个配置项
  dyops config set <路径> <值> 改一个配置项（校验失败会回滚）
  dyops bootstrap              自动装进当前 agent（能认出来才装，认不出会让你用 register）
  dyops skill where            列出本机技能目录（含 */SKILL.md 的目录）
  dyops skill install --dir <目录>   把 skill 装到指定技能目录（不需要 MCP）
  dyops skill install --auto   自动装进本机找到的技能目录
  dyops register --config <路径> [--skill-dir <目录>]   写进你指定的配置文件并验证
  dyops verify                 起一次 MCP 握手，确认真的能跑
  dyops install                注册到当前 agent（自动识别宿主）
  dyops install --all          注册到本机所有已知宿主
  dyops install --guide        打印通用安装说明书（宿主不在列表里时用）
  dyops install --probe        扫描本机疑似 MCP 配置文件
  dyops install --target <file> [--format json|dsh] [--skill-dir <dir>]
                               直接写指定配置文件（任意 agent）
  dyops install --uninstall    移除注册
  dyops login [--account id]   扫码登录（M2）
  dyops status                 当前局面
  dyops brief                  恢复入口：一次调动重建全部认知（压缩后先跑这个）
  dyops capabilities           查宿主能力 + 子代理降级阶梯
  dyops start                  置为运行中
  dyops pause                  暂停（当前任务会跑完）
  dyops stop                   停止
  dyops gate [--timeout=600]   阻塞等待，直到状态变化
  dyops trends <ls|fetch|import|context>   热点池
  dyops music <chart|ls|import|suggest>    曲库与热歌榜（选曲参考）
  dyops craft <list|search|review>         技法库检索 / 分镜评审
  dyops templates             预制模板列表（选模板，不自己画版式）
  dyops media <ls|stats|prune|rm|frames>  成片库管理（占用/清理）
  dyops cache <report|clean>   本地缓存清理（日志/浏览器缓存/草稿副本）
  dyops jianying <doctor|from> 导出剪映草稿（在剪映里接着改 + 套模板）
  dyops platforms              列出支持的发布平台
  dyops secrets <set|ls|rm>    云端 API 密钥（加密保存，永不回显）
  dyops cast <ls|use|bind>     配音角色（系列内固定音色）
  dyops tts <test|providers>   试听 / 看可用引擎
  dyops login --platform <id>  扫码登录（有头浏览器）
  dyops publish --platform <id> --file <mp4> [--dry-run]
                               发布（默认 dryRun，只预览不提交）
  dyops render --demo          演示渲染：动态文字 + 音乐，出 12 秒样例
  dyops backup [--full]        备份数据（配置/密钥/登录态/制片单），升级或换机前先跑
  dyops daemon <start|stop|status|logs>  常驻执行器（定时推进队列，不调 LLM）
  dyops daemon install         加入开机自启
  dyops serve                  启动本地看板（打印地址+端口，自动开浏览器）
  dyops serve --stop           停止看板
  dyops dashboard              同 serve
  dyops mcp                    MCP server（stdio）

所有命令都支持 --json 输出结构化结果。
`;

const COMMANDS = {
  doctor: () => require('../src/commands/doctor'),
  preflight: () => require('../src/commands/preflight'),
  bootstrap: () => require('../src/commands/bootstrap'),
  register: () => require('../src/commands/register'),
  skill: () => require('../src/commands/skill'),
  install: () => require('../src/commands/install'),
  config: () => require('../src/commands/config-cmd'),
  status: () => require('../src/commands/status'),
  gate: () => require('../src/commands/gate'),
  render: () => require('../src/commands/render'),
  trends: () => require('../src/commands/trends'),
  music: () => require('../src/commands/music'),
  craft: () => require('../src/commands/craft'),
  templates: () => require('../src/commands/templates'),
  media: () => require('../src/commands/media'),
  cache: () => require('../src/commands/cache'),
  jianying: () => require('../src/commands/jianying'),
};

function simpleState(next, label, { withServer = false } = {}) {
  const st = state.write({ state: next, reason: label }, 'cli', label);
  log.ok(`状态：${state.LABEL[next]} (v${st.version})`);
  if (next === 'paused') {
    log.warn('暂停 = 全部停止：创作、渲染、发布都不会执行');
  }
  if (next === 'stopped') {
    log.warn('已停止：与暂停等效，另外下次启动不会自动恢复');
  }
  if (next === 'running') {
    log.warn('发布仍需人工批准（publish.approval=manual）');
    if (withServer) startServer({ open: true });
  }
  return 0;
}

/** 后台起看板（不阻塞当前命令） */
function startServer({ open = true, port = null } = {}) {
  const server = require('../src/server');
  const running = server.runningInfo();
  if (running) {
    log.ok(`看板已在运行  ${running.url}`);
    if (open) server.openBrowser(running.url);
    return running;
  }
  // 独立进程跑，父进程退出后还能用
  const { spawn } = require('child_process');
  const args = [require('path').join(__dirname, 'dyops.js'), 'serve'];
  if (open) args.push('--no-open');
  if (port) args.push('--port', String(port));
  const child = spawn(process.execPath, args, { detached: true, stdio: 'ignore', env: process.env });
  child.unref();
  // 等它把地址写出来
  const deadline = Date.now() + 5000;
  const t = setInterval(() => {
    const info = server.runningInfo();
    if (info) {
      clearInterval(t);
      log.ok(`看板已启动  ${info.url}`);
      log.dim(`  端口 ${info.port} · 只绑 127.0.0.1`);
      if (open) server.openBrowser(info.url);
    } else if (Date.now() > deadline) {
      clearInterval(t);
      log.warn('看板启动超时，手动跑：start.cmd serve');
    }
  }, 150);
  return null;
}

async function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  const rest = argv.slice(1);

  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
    console.log(USAGE);
    return 0;
  }
  if (cmd === '--version' || cmd === '-v') {
    console.log(require('../package.json').version);
    return 0;
  }

  if (cmd === 'start') return simpleState('running', 'cli start', { withServer: true });
  if (cmd === 'pause') return simpleState('paused', 'cli pause');
  if (cmd === 'stop') return simpleState('stopped', 'cli stop');
  if (cmd === 'serve') return require('../src/commands/serve').main(rest);
  if (cmd === 'daemon') return require('../src/commands/daemon-cmd').main(rest);
  if (cmd === 'backup') return require('../src/commands/backup').main(rest);
  if (cmd === 'uninstall') return require('../src/commands/install').main(['--uninstall']);

  if (cmd === 'mcp') {
    require('../src/mcp/server').start();
    return null; // 保持进程常驻，由 server 控制退出
  }
  // dashboard：默认只打印地址，**不打开新标签页、不改运行状态**。
  // 反复弹新页面会把用户按下的"暂停"顶掉，这个坑踩过一次。
  if (cmd === 'dashboard') {
    const dash = require('../src/dashboard-url');
    if (rest.includes('--open')) {
      return dash.ensure({ open: true }).then((r) => {
        log.ok(`看板 ${r.url}${r.started ? '（已启动）' : ''}`);
        return 0;
      });
    }
    return dash
      .ensure({ open: false })
      .then((r) => {
        log.ok(`看板地址 ${r.url}`);
        log.dim('  不自动开浏览器；要开加 --open');
        return 0;
      })
      .catch(() => {
        log.warn('看板没起来，试：start.cmd serve');
        return 1;
      });
  }
  if (cmd === 'loop') {
    // --stop：显式让 agent 退出循环（只有在确实要结束会话时才用）
    if (rest.includes('--stop')) {
      state.write({ loop_exit: true }, 'cli', 'user asked the loop to exit');
      log.ok('已请求退出循环：agent 下一次返回时会收到 STOP');
      return 0;
    }
    const { TOOLS } = require('../src/mcp/tools');
    const t = TOOLS.find((x) => x.name === 'dyops_loop');
    const dash = require('../src/dashboard-url');
    return t.run({}).then(async (r) => {
      const url = r?.data?.dashboard || (await dash.ensure({ open: false }).then((x) => x.url).catch(() => null));
      if (url) log.info(`看板 ${url}`);
      console.log(JSON.stringify(r.data, null, 2));
      return 0;
    });
  }
  if (cmd === 'brief') {
    const { TOOLS } = require('../src/mcp/tools');
    const t = TOOLS.find((x) => x.name === 'dyops_brief');
    return t.run({}).then((r) => {
      console.log(JSON.stringify(r.data, null, 2));
      return 0;
    });
  }
  if (cmd === 'capabilities') {
    const { detect, LADDER } = require('../src/capabilities');
    const d = detect();
    for (const h of d.hosts) console.log(`  ${h.name.padEnd(18)} 子代理=${h.subagent} 唤起=${h.spawn}`);
    if (!d.hosts.length) console.log('  （还没 install 过，没有宿主记录）');
    console.log('\n降级阶梯：');
    for (const l of LADDER) console.log(`  ${l.level} ${l.name.padEnd(12)} ${l.quality}`);
    console.log('');
    for (const s of d.how_to_test) console.log('  ' + s);
    return 0;
  }
  if (cmd === 'platforms') {
    return require('../src/commands/publish-cmd').listPlatforms();
  }
  if (cmd === 'secrets') {
    return require('../src/commands/audio-cmd').cmdSecrets(rest);
  }
  if (cmd === 'cast') {
    return require('../src/commands/audio-cmd').cmdCast(rest);
  }
  if (cmd === 'tts') {
    return require('../src/commands/audio-cmd').cmdTts(rest);
  }
  if (cmd === 'login') {
    return require('../src/commands/publish-cmd').doLogin(rest);
  }
  if (cmd === 'publish') {
    return require('../src/commands/publish-cmd').doPublish(rest);
  }

  const loader = COMMANDS[cmd];
  if (!loader) {
    log.err(`未知命令：${cmd}`);
    console.log(USAGE);
    return 1;
  }

  try {
    const mod = loader();
    const code = await mod.main(rest);
    return typeof code === 'number' ? code : 0;
  } catch (e) {
    log.err(e && e.stack ? e.stack : String(e));
    return 1;
  }
}

main()
  .then((code) => {
    if (code === null || code === undefined) return; // 常驻进程（mcp），不退出
    process.exit(code);
  })
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
