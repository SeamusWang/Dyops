'use strict';
/**
 * install —— 把 dyops 注册成各宿主的 MCP server。
 *
 * 原则：只改该改的键，先备份，幂等，失败可回滚。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { p, ensureDir, readJson, writeJson, log, ts, PROJECT_ROOT } = require('../util');

const ENTRY_NAME = 'dyops';

function binPath() {
  return path.join(PROJECT_ROOT, 'bin', 'dyops.js');
}

function mcpEntry() {
  return {
    command: process.execPath,
    args: [binPath(), 'mcp'],
    env: { DYOPS_HOME: p() },
  };
}

function userHome() {
  return os.homedir();
}

function appData() {
  return process.env.APPDATA || path.join(userHome(), 'AppData', 'Roaming');
}

/** 每个宿主的配置文件位置与结构 */
const HOSTS = [
  {
    id: 'claude-code',
    name: 'Claude Code',
    file: () => path.join(userHome(), '.claude.json'),
    ensureParent: true,
    parentHint: () => path.join(userHome(), '.claude'),
    skillDir: () => path.join(userHome(), '.claude', 'skills', 'dyops'),
  },
  {
    id: 'cursor',
    name: 'Cursor',
    file: () => path.join(userHome(), '.cursor', 'mcp.json'),
    ensureParent: true,
    parentHint: () => path.join(userHome(), '.cursor'),
    skillDir: () => path.join(userHome(), '.cursor', 'rules'),
  },
  {
    id: 'windsurf',
    name: 'Windsurf',
    file: () => path.join(userHome(), '.codeium', 'windsurf', 'mcp_config.json'),
    ensureParent: false,
    skillDir: () => path.join(userHome(), '.codeium', 'windsurf', 'memories'),
  },
  {
    id: 'cline',
    name: 'Cline (VS Code)',
    file: () =>
      path.join(appData(), 'Code', 'User', 'globalStorage', 'saoudrizwan.claude-dev', 'settings', 'cline_mcp_settings.json'),
    ensureParent: false,
  },
  {
    id: 'vscode-user',
    name: 'VS Code (用户级 MCP)',
    file: () => path.join(appData(), 'Code', 'User', 'mcp.json'),
    ensureParent: false,
  },
];

/** 把 SKILL.md 放到宿主能读到的地方（有的宿主没有 skill 机制，跳过） */
function installSkill(host) {
  if (!host.skillDir) return { installed: false, reason: '该宿主没有 skill 目录约定' };
  const src = path.join(PROJECT_ROOT, 'SKILL.md');
  if (!fs.existsSync(src)) return { installed: false, reason: '包内缺 SKILL.md' };
  const dir = host.skillDir();
  try {
    ensureDir(dir);
    const dest = path.join(dir, 'SKILL.md');
    fs.copyFileSync(src, dest);
    return { installed: true, path: dest };
  } catch (e) {
    return { installed: false, reason: e.message };
  }
}

function detect(host) {
  const f = host.file();
  if (fs.existsSync(f)) return { host, found: true, reason: '已存在配置文件' };
  if (host.ensureParent) {
    const parent = host.parentHint ? host.parentHint() : path.dirname(f);
    if (fs.existsSync(parent)) return { host, found: true, reason: '父目录存在，将新建配置' };
  }
  return { host, found: false, reason: '未安装或路径不同' };
}

function backup(hostId, file) {
  if (!fs.existsSync(file)) return null;
  const dir = p('backups');
  ensureDir(dir);
  const dest = path.join(dir, `${hostId}-${ts()}.json`);
  fs.copyFileSync(file, dest);
  return dest;
}

function mergeInto(host) {
  const file = host.file();
  let raw = {};
  if (fs.existsSync(file)) {
    const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    if (text.trim() === '') {
      raw = {};
    } else {
      try {
        raw = JSON.parse(text);
      } catch (e) {
        // 宁可失败也不覆盖：用户的 mcpServers 里可能有别的 server
        throw new Error(`现有配置不是合法 JSON（${e.message}），已跳过以免破坏。请手动检查：${file}`);
      }
    }
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('配置文件不是 JSON 对象，跳过以免破坏');
  }
  const before = JSON.stringify(raw.mcpServers && raw.mcpServers[ENTRY_NAME]);
  raw.mcpServers = raw.mcpServers || {};
  raw.mcpServers[ENTRY_NAME] = mcpEntry();
  const after = JSON.stringify(raw.mcpServers[ENTRY_NAME]);
  const changed = before !== after;
  const backupFile = backup(host.id, file);
  ensureDir(path.dirname(file));
  writeJson(file, raw);
  return { changed, file, backupFile };
}

function removeFrom(host) {
  const file = host.file();
  if (!fs.existsSync(file)) return { changed: false, file };
  const raw = readJson(file, null);
  if (!raw || !raw.mcpServers || !raw.mcpServers[ENTRY_NAME]) return { changed: false, file };
  backup(host.id, file);
  delete raw.mcpServers[ENTRY_NAME];
  writeJson(file, raw);
  return { changed: true, file };
}

function recordHosts(results) {
  const file = p('hosts.json');
  const cur = readJson(file, {}) || {};
  for (const r of results) {
    if (!r.found) continue;
    cur[r.host.id] = {
      name: r.host.name,
      file: r.host.file(),
      installed_at: new Date().toISOString(),
      // M0 阶段还没探测，明确写 unknown 而不是假装支持
      spawn: 'unknown',
      subagent: 'unknown',
      vision: 'unknown',
    };
  }
  writeJson(file, cur);
}

async function main(args) {
  const doUninstall = args.includes('--uninstall');
  const skipPreflight = args.includes('--skip-preflight');
  const only = (() => {
    const i = args.indexOf('--host');
    return i >= 0 ? args[i + 1] : null;
  })();

  // 装之前先扫一遍：有阻塞项就别装到一半才发现
  if (!doUninstall && !skipPreflight) {
    // 有旧数据就先自动备份一次，避免升级把东西弄丢
    try {
      const fsx = require('fs');
      const bak = require('../backup');
      const home = p();
      const hasOld =
        fsx.existsSync(path.join(home, 'config.yaml')) ||
        fsx.existsSync(path.join(home, 'orders')) ||
        fsx.existsSync(path.join(home, 'accounts'));
      const last = bak.list()[0];
      const today = new Date().toISOString().slice(0, 10);
      if (hasOld && (!last || String(last.at).slice(0, 10) !== today)) {
        const r = bak.run({ label: 'pre-install' });
        log.dim(`安装前已自动备份旧数据（${r.human}）→ ${r.dest}`);
      }
    } catch {
      /* 备份失败不阻塞安装，但 preflight 会提示旧数据 */
    }
    try {
      const r = await require('../preflight').scan({ skipNet: true });
      const blocked = r.checks.filter((c) => c.status === 'blocked');
      const warns = r.checks.filter((c) => c.status === 'warn');
      if (blocked.length) {
        log.title('安装前扫描：发现阻塞项');
        for (const b of blocked) {
          log.err(`${b.name}：${b.detail}`);
          if (b.fix) log.dim(`   → ${b.fix}`);
        }
        log.info('');
        log.err('先解决上面的问题，再重跑 install（或加 --skip-preflight 强制装）');
        return 1;
      }
      if (warns.length) {
        log.dim(`安装前扫描通过（${warns.length} 项提醒，详见 start.cmd preflight）`);
        for (const w of warns.slice(0, 3)) log.dim(`  ! ${w.name}：${w.detail}`);
      } else {
        log.dim('安装前扫描：环境干净');
      }
    } catch {
      /* 扫描本身出错不阻塞安装 */
    }
  }

  const detected = HOSTS.map(detect).filter((r) => !only || r.host.id === only);
  const found = detected.filter((r) => r.found);

  if (doUninstall) {
    log.title('卸载 MCP 注册');
    let n = 0;
    for (const r of found) {
      const res = removeFrom(r.host);
      if (res.changed) {
        log.ok(`${r.host.name} 已移除`);
        n++;
      } else log.dim(`  ${r.host.name} 本来就没有`);
    }
    log.info(`\n共移除 ${n} 处。备份在 ${p('backups')}`);
    return 0;
  }

  log.title('注册 MCP server');

  if (!found.length) {
    log.warn('没有发现任何已知宿主。');
    log.info('可以手动把下面的配置加到你的 MCP 设置里：\n');
    console.log(JSON.stringify({ mcpServers: { [ENTRY_NAME]: mcpEntry() } }, null, 2));
    return 0;
  }

  const results = [];
  for (const r of found) {
    try {
      const res = mergeInto(r.host);
      const skill = installSkill(r.host);
      results.push({ ...r, ...res, skill });
      log.ok(`${r.host.name.padEnd(22)} ${res.changed ? '已写入' : '已是最新'}`);
      if (res.backupFile) log.dim(`    备份 ${res.backupFile}`);
      if (skill.installed) log.dim(`    skill → ${skill.path}`);
      else if (skill.reason && skill.reason !== '该宿主没有 skill 目录约定') log.dim(`    skill 跳过：${skill.reason}`);
    } catch (e) {
      results.push({ ...r, error: e.message });
      log.err(`${r.host.name.padEnd(22)} ${e.message}`);
    }
  }

  recordHosts(results);

  for (const r of detected) {
    if (!r.found) log.dim(`  ${r.host.name.padEnd(22)} 跳过（${r.reason}）`);
  }

  log.info('');
  log.warn('MCP 工具需要重启宿主才会出现。重启前请用 start.cmd <命令>');
  log.dim(`能力记录：${p('hosts.json')}`);
  log.info('');
  log.dim('没检测到的宿主：直接把 SKILL.md 拷到它的技能/规则目录，或手动加这段到 MCP 配置：');
  console.log(JSON.stringify({ mcpServers: { [ENTRY_NAME]: mcpEntry() } }, null, 2));
  return 0;
}

module.exports = { main, mcpEntry, HOSTS, ENTRY_NAME };
