'use strict';
/**
 * 自安装：交给任何 agent，跑一条命令就能把自己装到**当前这个 agent**里。
 *
 * 为什么需要它：之前靠"agent 读文档再照着做"，失败率极高——
 * 有的 agent 把配置写进别的软件、有的根本不知道该往哪写、有的连 skill 名字都叫法不同。
 *
 * 这里的做法是**不猜**：
 *   1. 顺着进程树往上找，看我们到底跑在哪个软件里（这是唯一可靠的证据）
 *   2. 由那个可执行文件推出它的配置目录和格式
 *   3. 写完立刻**自己起一次 MCP 握手验证**，通了才算装好
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { p, ensureDir, PROJECT_ROOT } = require('./util');

const ENTRY = 'dyops';

function binPath() {
  return path.join(PROJECT_ROOT, 'bin', 'dyops.js');
}
function mcpEntry() {
  return { command: process.execPath, args: [binPath(), 'mcp'], env: { DYOPS_HOME: p() } };
}

/* ────────────────── 1. 进程树定位 ────────────────── */

/** Windows：用 CIM 拿全部进程，然后从当前进程往上走 */
function processTreeWindows() {
  const ps = [
    'Get-CimInstance Win32_Process |',
    'Select-Object ProcessId,ParentProcessId,Name,ExecutablePath |',
    'ConvertTo-Json -Compress',
  ].join(' ');
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
    encoding: 'utf8',
    timeout: 20000,
  });
  if (r.status !== 0 || !r.stdout) return [];
  try {
    const arr = JSON.parse(r.stdout);
    return Array.isArray(arr) ? arr : [arr];
  } catch {
    return [];
  }
}

/** 从当前进程往上追，返回祖先的可执行文件路径（近的在前） */
function ancestorExes() {
  if (process.platform !== 'win32') {
    return [];
  }
  const procs = processTreeWindows();
  if (!procs.length) return [];
  const byId = new Map(procs.map((x) => [x.ProcessId, x]));
  const SHELL = /(powershell|pwsh|cmd|conhost|node|bash|sh|windowsterminal|wt|electron)(\.exe)?$/i;
  const out = [];
  let cur = byId.get(process.ppid) || byId.get(process.pid);
  const guard = new Set();
  while (cur && !guard.has(cur.ProcessId) && out.length < 20) {
    guard.add(cur.ProcessId);
    const exe = cur.ExecutablePath;
    // 跳过外壳进程：真正要认的是**宿主 GUI**
    if (exe && !SHELL.test(exe)) out.push(exe);
    cur = byId.get(cur.ParentProcessId);
  }
  return out;
}

/* ────────────────── 2. 由可执行文件推断宿主 ────────────────── */

function appData() {
  return process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
}
function localAppData() {
  return process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
}
function home() {
  return os.homedir();
}

/**
 * 认宿主：优先用可执行文件路径里的关键字，其次用环境变量。
 * 认不出来也**不是失败**——会给一个通用落点（见 guessFallback）。
 */
function identify(exes = []) {
  const joined = exes.join('|').toLowerCase();
  const env = process.env;

  // DSH
  if (/deepseekharness|deepseek-harness/.test(joined) || env.DSH_HOME) {
    const profile = env.DSH_PROFILE || 'desktop';
    return {
      id: 'dsh',
      name: 'DeepSeek Harness',
      format: 'cordis-yaml',
      config: path.join(env.DSH_HOME || path.join(home(), '.dsh'), 'profiles', profile, 'cordis.patch.yml'),
      skillDirs: [path.join(env.DSH_HOME || path.join(home(), '.dsh'), 'skills', ENTRY)],
    };
  }
  // Claude Code (CLI 或桌面)
  if (/claude/.test(joined) || env.CLAUDECODE || env.CLAUDE_CODE_ENTRYPOINT) {
    return {
      id: 'claude-code',
      name: 'Claude Code',
      format: 'mcpServers',
      config: path.join(home(), '.claude.json'),
      skillDirs: [path.join(home(), '.claude', 'skills', ENTRY)],
    };
  }
  // Cursor
  if (/cursor/.test(joined) || env.CURSOR_TRACE_ID) {
    return {
      id: 'cursor',
      name: 'Cursor',
      format: 'mcpServers',
      config: path.join(home(), '.cursor', 'mcp.json'),
      skillDirs: [path.join(home(), '.cursor', 'rules')],
    };
  }
  // Trae（国内版）
  if (/trae/.test(joined)) {
    const base = path.join(appData(), 'Trae CN', 'User');
    return {
      id: 'trae',
      name: 'Trae',
      format: 'mcpServers',
      config: path.join(base, 'mcp.json'),
      skillDirs: [path.join(base, 'skills', ENTRY), path.join(base, 'prompts')],
    };
  }
  // Windsurf
  if (/windsurf/.test(joined) || env.WINDSURF_SESSION) {
    return {
      id: 'windsurf',
      name: 'Windsurf',
      format: 'mcpServers',
      config: path.join(home(), '.codeium', 'windsurf', 'mcp_config.json'),
      skillDirs: [path.join(home(), '.codeium', 'windsurf', 'memories')],
    };
  }
  // VS Code / Codium 系
  if (/\\code\.exe|\/code$|vscode|codium/.test(joined)) {
    const base = path.join(appData(), 'Code', 'User');
    return {
      id: 'vscode',
      name: 'VS Code',
      format: 'mcpServers',
      config: path.join(base, 'mcp.json'),
      skillDirs: [path.join(base, 'skills', ENTRY)],
    };
  }
  return null;
}

/** 认不出来时的通用落点：按宿主可执行文件名建目录，并同时写工作区 */
function guessFallback(exes = []) {
  const first = exes[0] || '';
  const base = first ? path.basename(first, path.extname(first)) : 'unknown-agent';
  const dir = path.join(appData(), base, 'User');
  return {
    id: 'generic',
    name: base,
    format: 'mcpServers',
    config: path.join(dir, 'mcp.json'),
    skillDirs: [path.join(dir, 'skills', ENTRY), path.join(PROJECT_ROOT, '.agent-skills', ENTRY)],
    guessed: true,
  };
}

/* ────────────────── 3. 写配置 ────────────────── */

function writeMcpConfig(host) {
  const file = host.config;
  ensureDir(path.dirname(file));

  if (host.format === 'cordis-yaml') {
    const BEGIN = '# === dyops MCP BEGIN ===';
    const END = '# === dyops MCP END ===';
    const q = (s) => `'${String(s).replace(/\\/g, '\\\\')}'`;
    const block = [
      BEGIN,
      '# 由 dyops bootstrap 维护；这段会被整体替换，请勿手工编辑内部条目。',
      '- insert:',
      `    - id: mcp-${ENTRY}`,
      "      name: '@deepseek-ai/dsh-mcp-client'",
      '      config:',
      `        serverName: ${ENTRY}`,
      '        transport: stdio',
      `        command: ${q(process.execPath)}`,
      '        args:',
      `          - ${q(binPath())}`,
      '          - mcp',
      '        env:',
      `          DYOPS_HOME: ${q(p())}`,
      END,
    ].join('\n');
    const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    const re = new RegExp(`${BEGIN}[\\s\\S]*?${END}`);
    const after = re.test(before) ? before.replace(re, block) : `${before.replace(/\s*$/, '')}\n\n${block}\n`;
    if (after !== before) {
      if (before) fs.copyFileSync(file, `${file}.dyops-bak`);
      fs.writeFileSync(file, after, 'utf8');
      return { changed: true, file };
    }
    return { changed: false, file };
  }

  // 标准 JSON
  let raw = {};
  if (fs.existsSync(file)) {
    const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    if (text.trim()) {
      try {
        raw = JSON.parse(text);
      } catch (e) {
        return { changed: false, file, error: `现有配置不是合法 JSON，未改动：${e.message}` };
      }
    }
  }
  const before = JSON.stringify(raw.mcpServers && raw.mcpServers[ENTRY]);
  if (raw.servers && !raw.mcpServers) raw.servers[ENTRY] = mcpEntry();
  else {
    raw.mcpServers = raw.mcpServers || {};
    raw.mcpServers[ENTRY] = mcpEntry();
  }
  const changed = before !== JSON.stringify(mcpEntry());
  if (changed) {
    if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.dyops-bak`);
    fs.writeFileSync(file, JSON.stringify(raw, null, 2), 'utf8');
  }
  return { changed, file };
}

/* ────────────────── 4. 写 skill ────────────────── */

/** 各家对这东西的叫法不一样：skills / rules / memories / prompts。
 *  与其猜对一个，不如在候选位置都放一份——多存一份没有坏处。 */
function writeSkill(host) {
  const src = path.join(PROJECT_ROOT, 'SKILL.md');
  if (!fs.existsSync(src)) return { written: [], error: '包内缺 SKILL.md' };
  const written = [];
  for (const dir of host.skillDirs || []) {
    try {
      ensureDir(dir);
      const dest = path.join(dir, 'SKILL.md');
      fs.copyFileSync(src, dest);
      written.push(dest);
    } catch {
      /* 某个位置不可写就跳过，不影响其他 */
    }
  }
  return { written };
}

/* ────────────────── 5. 握手验证 ────────────────── */

/**
 * 真的把 MCP server 起起来，走一遍 initialize + tools/list。
 * 返回工具数量；为 0 说明装的东西跑不起来，不能报成功。
 */
function verifyMcp({ timeoutMs = 15000 } = {}) {
  return new Promise((resolve) => {
    let child;
    let out = '';
    let done = false;
    const finish = (res) => {
      if (done) return;
      done = true;
      try {
        if (child) child.kill();
      } catch {
        /* ignore */
      }
      resolve(res);
    };

    try {
      child = spawn(process.execPath, [binPath(), 'mcp'], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, DYOPS_HOME: p() },
      });
    } catch (e) {
      return finish({ ok: false, error: e.message });
    }

    const timer = setTimeout(() => finish({ ok: false, error: '握手超时' }), timeoutMs);

    child.stdout.on('data', (b) => {
      out += b.toString('utf8');
      // 收到 tools/list 的响应就收工
      const lines = out.split('\n').filter(Boolean);
      for (const line of lines) {
        try {
          const msg = JSON.parse(line);
          if (msg.id === 2 && msg.result && Array.isArray(msg.result.tools)) {
            clearTimeout(timer);
            return finish({ ok: true, tools: msg.result.tools.length });
          }
        } catch {
          /* 半行，继续等 */
        }
      }
    });
    child.stderr.on('data', () => {});
    child.on('error', (e) => {
      clearTimeout(timer);
      finish({ ok: false, error: e.message });
    });
    child.on('exit', () => {
      clearTimeout(timer);
      finish({ ok: false, error: 'MCP 进程提前退出' });
    });

    child.stdin.write(
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'bootstrap', version: '1' } } }) + '\n'
    );
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n');
  });
}

/* ────────────────── 主流程 ────────────────── */

async function bootstrap({ dryRun = false } = {}) {
  const exes = ancestorExes();
  const known = identify(exes);
  const host = known || guessFallback(exes);

  const report = {
    host: { id: host.id, name: host.name, guessed: !known, evidence: exes.slice(0, 3) },
    config: null,
    skill: null,
    verify: null,
    needsTarget: !known,
  };

  // 认不出来就**不瞎写**：直接告诉 agent 用 register 自己指定路径。
  // 猜一个位置写进去，比不装更糟——用户会以为装好了。
  if (!known) {
    report.verify = await verifyMcp();
    return report;
  }

  if (!dryRun) {
    report.config = writeMcpConfig(host);
    report.skill = writeSkill(host);
  } else {
    report.config = { file: host.config, changed: false, dryRun: true };
    report.skill = { written: host.skillDirs || [], dryRun: true };
  }
  report.verify = await verifyMcp();
  return report;
}

module.exports = {
  bootstrap,
  identify,
  guessFallback,
  ancestorExes,
  writeMcpConfig,
  writeSkill,
  verifyMcp,
  mcpEntry,
};
