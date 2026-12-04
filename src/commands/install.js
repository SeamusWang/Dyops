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

/* ────────────────── 通用安装：不依赖宿主列表 ────────────────── */

/**
 * 给「不在列表里」的 agent 用。
 *
 * 列表只是省事，不是门槛。任何 agent 只要能：
 *   ① 写一份 MCP 配置（或让用户手动加）
 *   ② 把 SKILL.md 放到它能读到的地方
 * 就能装。这里提供三种方式：
 *   --target <file> --format json|dsh   直接写指定文件
 *   --probe                             扫描本机有哪些文件像是 MCP 配置
 *   --guide                             打印可照抄的安装说明书（给 agent 自己执行）
 */

function writeTarget({ file, format = 'json' }) {
  const abs = path.resolve(file);
  if (format === 'dsh') return mergeDsh({ id: 'custom', file: () => abs });

  let raw = {};
  if (fs.existsSync(abs)) {
    const text = fs.readFileSync(abs, 'utf8').replace(/^\uFEFF/, '');
    if (text.trim()) {
      try {
        raw = JSON.parse(text);
      } catch (e) {
        throw new Error(`目标文件不是合法 JSON（${e.message}），没有改动：${abs}`);
      }
    }
  }
  if (raw.servers && typeof raw.servers === 'object' && !raw.mcpServers) {
    raw.servers[ENTRY_NAME] = mcpEntry();
  } else {
    raw.mcpServers = raw.mcpServers || {};
    raw.mcpServers[ENTRY_NAME] = mcpEntry();
  }
  ensureDir(path.dirname(abs));
  fs.writeFileSync(abs, JSON.stringify(raw, null, 2), 'utf8');
  return { changed: true, file: abs };
}

/** 扫描本机哪些文件看着像 MCP 配置，让 agent 自己挑 */
function probe() {
  const roots = [userHome(), appData(), path.join(userHome(), '.config')];
  const hits = [];
  const seen = new Set();
  const MAX_DEPTH = 4;
  const looksLikeMcp = (txt) => /"mcpServers"\s*:|mcp_servers\s*=/i.test(txt);

  const walk = (dir, depth) => {
    if (depth > MAX_DEPTH || hits.length > 40) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (seen.has(full)) continue;
      seen.add(full);
      if (e.isDirectory()) {
        if (/^(node_modules|\.git|cache|Cache|logs|sessions|attachments|site-vault|storages|files-v3)$/i.test(e.name)) continue;
        walk(full, depth + 1);
      } else if (/\.(json|jsonc)$/i.test(e.name)) {
        try {
          if (fs.statSync(full).size > 512 * 1024) continue;
          if (looksLikeMcp(fs.readFileSync(full, 'utf8'))) hits.push(full);
        } catch {
          /* 读不了就算了 */
        }
      }
    }
  };
  for (const r of roots) walk(r, 0);
  return hits;
}

/** 可照抄的安装说明书：任何 agent 都能照着做 */
function guide() {
  const e = mcpEntry();
  const pad = (s) => s.split('\n').map((l) => '   ' + l).join('\n');
  return [
    '',
    'dyops 通用安装说明（不依赖宿主列表）',
    '══════════════════════════════════════',
    '',
    '这不是云服务，是本机的一个 MCP server + 一份 skill 说明。',
    '任何支持 MCP 的 agent 都能用，两步：',
    '',
    '① 注册 MCP server（键名固定叫 dyops）',
    '',
    pad(JSON.stringify({ mcpServers: { dyops: e } }, null, 4)),
    '',
    '   客户端若用 servers 而不是 mcpServers，换键名即可。',
    '   若配置是 YAML（cordis 系），写成：',
    '',
    '   - insert:',
    '       - id: mcp-dyops',
    "         name: '@deepseek-ai/dsh-mcp-client'",
    '         config:',
    '           serverName: dyops',
    '           transport: stdio',
    `           command: '${process.execPath.replace(/\\/g, '\\\\')}'`,
    '           args:',
    `             - '${binPath().replace(/\\/g, '\\\\')}'`,
    '             - mcp',
    '',
    '② 放 skill 说明（可选但建议）',
    '',
    '   把 SKILL.md 复制到该 agent 能读到的技能/规则目录；',
    '   没有这种目录就放到工作区根目录——多数 agent 会读 AGENTS.md / SKILL.md。',
    '',
    '③ 验证',
    `   "${process.execPath}" "${binPath()}" status`,
    '',
    '本机探测到的疑似 MCP 配置文件：',
    ...(probe().length ? probe().map((f) => '   · ' + f) : ['   （没找到，可能需要手动指定）']),
    '',
    '直接写某个文件：',
    `   "${process.execPath}" "${binPath()}" install --target <文件路径> --format json`,
    '',
  ].join('\n');
}

function appData() {
  return process.env.APPDATA || path.join(userHome(), 'AppData', 'Roaming');
}

/** DSH 的家目录（DeepSeek Harness 用 cordis 插件体系，MCP 走 cordis.patch.yml） */
function dshHome() {
  return process.env.DSH_HOME || path.join(userHome(), '.dsh');
}
function dshPatchFile() {
  const profile = process.env.DSH_PROFILE || 'desktop';
  return path.join(dshHome(), 'profiles', profile, 'cordis.patch.yml');
}

/** 每个宿主的配置文件位置与结构 */
const HOSTS = [
  {
    id: 'dsh',
    name: 'DeepSeek Harness',
    kind: 'dsh-yaml',
    file: dshPatchFile,
    ensureParent: false,
    skillDir: () => path.join(dshHome(), 'skills', 'dyops'),
  },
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

/**
 * 判断"我现在跑在哪个宿主里"。
 * 装错地方的根源就是：以前默认给**所有**检测到的宿主都写一遍，
 * 结果你用的是 DSH，却写进了 Cursor/Claude 的配置。
 */
function currentHostId() {
  const env = process.env;
  if (env.DSH_HOME || env.DSH_SESSION_ID || env.DSH_PROFILE) return 'dsh';
  if (env.CLAUDECODE || env.CLAUDE_CODE_ENTRYPOINT) return 'claude-code';
  if (env.CURSOR_TRACE_ID) return 'cursor';
  if (env.WINDSURF_SESSION) return 'windsurf';
  return null;
}

function backup(hostId, file) {
  if (!fs.existsSync(file)) return null;
  const dir = p('backups');
  ensureDir(dir);
  const dest = path.join(dir, `${hostId}-${ts()}.json`);
  fs.copyFileSync(file, dest);
  return dest;
}

/**
 * DSH：cordis.patch.yml 里的 MCP 是 `- insert: [{id, name: '@deepseek-ai/dsh-mcp-client', config}]`。
 * 这个文件里有大量别的插件配置和注释，**不能整体重写**，只替换我们自己那一段，
 * 用 BEGIN/END 注释包起来，别的部分原样保留。
 */
function mergeDsh(host) {
  const file = host.file();
  const BEGIN = '# === dyops MCP BEGIN ===';
  const END = '# === dyops MCP END ===';
  const q = (s) => `'${String(s).replace(/\\/g, '\\\\')}'`;
  const block = [
    BEGIN,
    '# 由 dyops install 维护；这段区块会被整体替换，请勿手工编辑内部条目。',
    '- insert:',
    `    - id: mcp-${ENTRY_NAME}`,
    `      name: '@deepseek-ai/dsh-mcp-client'`,
    '      config:',
    `        serverName: ${ENTRY_NAME}`,
    '        transport: stdio',
    `        command: ${q(process.execPath)}`,
    '        args:',
    `          - ${q(binPath())}`,
    '          - mcp',
    '        env:',
    `          DYOPS_HOME: ${q(p())}`,
    END,
  ].join('\n');

  let text = '';
  if (fs.existsSync(file)) text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  const before = text;
  const re = new RegExp(`${BEGIN}[\\s\\S]*?${END}`);
  if (re.test(text)) text = text.replace(re, block);
  else text = `${text.replace(/\s*$/, '')}\n\n${block}\n`;

  const changed = before !== text;
  const backupFile = backup(host.id, file);
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, text, 'utf8');
  return { changed, file, backupFile };
}

function mergeInto(host) {
  if (host.kind === 'dsh-yaml') return mergeDsh(host);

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
  // （--guide / --probe 只是出说明书，没必要扫环境）
  const infoOnly = args.includes('--guide') || args.includes('--probe');
  if (!doUninstall && !skipPreflight && !infoOnly) {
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

  const all = args.includes('--all');
  const cur = currentHostId();
  const targetFile = (() => {
    const i = args.indexOf('--target');
    return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : null;
  })();
  const format = (() => {
    const i = args.indexOf('--format');
    return i >= 0 && args[i + 1] ? args[i + 1] : 'json';
  })();
  const skillDirArg = (() => {
    const i = args.indexOf('--skill-dir');
    return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : null;
  })();

  // 不在列表里的 agent：给它说明书 / 探测 / 直接写指定文件
  if (args.includes('--guide')) {
    console.log(guide());
    return 0;
  }
  if (args.includes('--probe')) {
    const hits = probe();
    log.title('疑似 MCP 配置文件');
    if (!hits.length) log.warn('没找到。可以用 --target 手动指定。');
    else for (const h of hits) console.log('  · ' + h);
    console.log('');
    log.dim('写入其中一个：install --target <路径> [--format json|dsh]');
    return 0;
  }
  if (targetFile) {
    try {
      const r = writeTarget({ file: targetFile, format });
      log.ok(`已写入 ${r.file}`);
      if (skillDirArg) {
        const skill = installSkill({ skillDir: () => path.resolve(skillDirArg) });
        if (skill.installed) log.ok(`SKILL.md → ${skill.path}`);
        else log.warn(`skill 没装上：${skill.reason}`);
      } else {
        log.dim('  SKILL.md 需要手动放：install --target … --skill-dir <目录>');
      }
      log.dim('  重启 agent 后 MCP 工具才出现');
      return 0;
    } catch (e) {
      log.err(e.message);
      return 1;
    }
  }

  // 默认只装"当前正在跑的这个宿主"：以前给所有检测到的都写一遍，
  // 结果用 DSH 的人被写进了 Cursor/Claude 的配置，装了个寂寞。
  let targetIds = null;
  if (only) targetIds = [only];
  else if (!all && cur) targetIds = [cur];

  const detected = HOSTS.map(detect).filter((r) => !targetIds || targetIds.includes(r.host.id));
  const found = detected.filter((r) => r.found);

  if (!all && !only && cur) {
    log.dim(`检测到当前宿主：${HOSTS.find((h) => h.id === cur).name}，只装这一个（要全都装加 --all）`);
  } else if (!all && !only && !cur) {
    log.dim('没有检测到当前宿主的环境变量，装到所有已安装的宿主（可用 --host 指定）');
  }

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
