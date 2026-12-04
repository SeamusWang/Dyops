'use strict';
/**
 * register —— 平台无关的注册。
 *
 * 核心思路：**dyops 不可能知道所有 agent 的配置格式**，也不该去穷举。
 * 但被接管的 agent 自己知道（或者能问用户、能读自己的设置）。
 * 所以这里把"猜"彻底去掉，只接受事实：
 *
 *   dyops register --config <任意配置文件路径>
 *
 * 格式自动识别（JSON / cordis YAML / TOML），能合就合，合完立刻握手验证。
 * 路径从哪来不重要：agent 自己知道的、探测出来的、用户给的都行。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { p, ensureDir } = require('./util');

const ENTRY = 'dyops';

function binPath() {
  return path.join(require('./util').PROJECT_ROOT, 'bin', 'dyops.js');
}
function mcpEntry() {
  return { command: process.execPath, args: [binPath(), 'mcp'], env: { DYOPS_HOME: p() } };
}

/** 按扩展名 + 内容判断配置格式 */
function detectFormat(file, text) {
  const ext = path.extname(file).toLowerCase();
  const t = (text || '').trim();
  if (ext === '.toml' || /^\s*\[mcp_servers\./m.test(t)) return 'toml';
  if (ext === '.yaml' || ext === '.yml') return 'cordis-yaml';
  if (ext === '.json' || t.startsWith('{')) {
    // cordis 的 patch 也有 .yml，这里只处理 json
    return 'json';
  }
  if (/^-\s+insert:/m.test(t) || /id:\s*$|config:/m.test(t)) return 'cordis-yaml';
  return 'json';
}

/* ────────────────── 三种格式的写入 ────────────────── */

function writeJson(file, text) {
  let raw = {};
  const cur = text && text.trim() ? text.replace(/^\uFEFF/, '') : '';
  if (cur) {
    try {
      raw = JSON.parse(cur);
    } catch (e) {
      throw new Error(`不是合法 JSON（${e.message}），未改动`);
    }
  }
  if (raw.servers && !raw.mcpServers) raw.servers[ENTRY] = mcpEntry();
  else {
    raw.mcpServers = raw.mcpServers || {};
    raw.mcpServers[ENTRY] = mcpEntry();
  }
  return JSON.stringify(raw, null, 2);
}

function writeCordisYaml(file, text) {
  const BEGIN = '# === dyops MCP BEGIN ===';
  const END = '# === dyops MCP END ===';
  const q = (s) => `'${String(s).replace(/\\/g, '\\\\')}'`;
  const block = [
    BEGIN,
    '# 由 dyops register 维护；这段会被整体替换，请勿手工编辑内部条目。',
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
  const before = text || '';
  const re = new RegExp(`${BEGIN}[\\s\\S]*?${END}`);
  return re.test(before) ? before.replace(re, block) : `${before.replace(/\s*$/, '')}\n\n${block}\n`;
}

function writeToml(file, text) {
  const before = (text || '').replace(/\r\n/g, '\n');
  // 去掉已有的 [mcp_servers.dyops] 段（到下一个表头为止）
  const stripped = before.replace(/\[mcp_servers\.dyops\][\s\S]*?(?=\n\[|\s*$)/, '').replace(/\s*$/, '');
  const q = (s) => JSON.stringify(String(s));
  const arr = [q(binPath()), q('mcp')].join(', ');
  const block = [
    '',
    '[mcp_servers.dyops]',
    `command = ${q(process.execPath)}`,
    `args = [${arr}]`,
    '',
    '[mcp_servers.dyops.env]',
    `DYOPS_HOME = ${q(p())}`,
    '',
  ].join('\n');
  return stripped + block;
}

function formatOf(file) {
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const fmt = detectFormat(file, text);
  return { fmt, text };
}

/** 写配置（先备份），返回结果 */
function registerInto(file, { format = 'auto' } = {}) {
  const abs = path.resolve(file);
  const { fmt, text } = formatOf(abs);
  const useFmt = format && format !== 'auto' ? format : fmt;

  let next;
  if (useFmt === 'json') next = writeJson(abs, text);
  else if (useFmt === 'cordis-yaml') next = writeCordisYaml(abs, text);
  else if (useFmt === 'toml') next = writeToml(abs, text);
  else throw new Error(`不认识的格式：${useFmt}`);

  if (next === text) return { changed: false, file: abs, format: useFmt };

  ensureDir(path.dirname(abs));
  if (text) fs.copyFileSync(abs, `${abs}.dyops-bak`);
  fs.writeFileSync(abs, next, 'utf8');
  return { changed: true, file: abs, format: useFmt };
}

/* ────────────────── skill 落点 ────────────────── */

/** 技能没有任何统一规范，所以：给一个目录就写，没给就写项目里 */
function writeSkill(dir) {
  const src = path.join(require('./util').PROJECT_ROOT, 'SKILL.md');
  if (!fs.existsSync(src)) return { written: [], error: '包内缺 SKILL.md' };
  const target = path.resolve(dir || path.join(require('./util').PROJECT_ROOT, '.agent-skills', ENTRY));
  ensureDir(target);
  const dest = path.join(target, 'SKILL.md');
  fs.copyFileSync(src, dest);
  return { written: [dest] };
}

/* ────────────────── agent 用的模板 ────────────────── */

function template() {
  const e = mcpEntry();
  return {
    mcpServer: { mcpServers: { [ENTRY]: e } },
    formats: {
      json: JSON.stringify({ mcpServers: { [ENTRY]: e } }, null, 2),
      toml:
        `[mcp_servers.${ENTRY}]\ncommand = ${JSON.stringify(e.command)}\n` +
        `args = [${e.args.map((a) => JSON.stringify(a)).join(', ')}]\n\n` +
        `[mcp_servers.${ENTRY}.env]\nDYOPS_HOME = ${JSON.stringify(e.env.DYOPS_HOME)}\n`,
      'cordis-yaml':
        `- insert:\n    - id: mcp-${ENTRY}\n      name: '@deepseek-ai/dsh-mcp-client'\n      config:\n` +
        `        serverName: ${ENTRY}\n        transport: stdio\n` +
        `        command: '${e.command.replace(/\\/g, '\\\\')}'\n        args:\n` +
        `          - '${e.args[0].replace(/\\/g, '\\\\')}'\n          - mcp\n` +
        `        env:\n          DYOPS_HOME: '${e.env.DYOPS_HOME.replace(/\\/g, '\\\\')}'\n`,
    },
    next: [
      '1. 找到你自己的 MCP 配置文件路径（你知道，或问用户，或看你的设置页）',
      '2. dyops register --config <那个路径>',
      '3. 要放技能说明：dyops register --config <路径> --skill-dir <你的技能目录>',
      '4. dyops verify  → 必须看到 ok:true 才算装好',
    ],
  };
}

module.exports = {
  registerInto,
  detectFormat,
  writeSkill,
  template,
  mcpEntry,
  binPath,
  formatOf,
};

const os_ = os;
void os_;
