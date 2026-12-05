'use strict';
/**
 * skill 安装。
 *
 * 事实：绝大多数 agent 平台的扩展方式是「往 skills 目录里放一个含 SKILL.md 的文件夹」，
 * 名字各异（skills / rules / memories / prompts），但形态是一致的。
 *
 * 所以主路径是装 skill —— 装了就能用（技能里教的是调 CLI），完全不依赖 MCP。
 * MCP 只是可选的增强。
 *
 *   dyops skill install --dir <目录>     把 skill 装到指定目录
 *   dyops skill install --auto           扫描本机已有 skills 目录并装进去
 *   dyops skill where                    列出本机找到的 skills 目录
 *   dyops skill pack --out <zip目标>      导出可移植的 skill 包
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { PROJECT_ROOT, ensureDir, log } = require('./util');

const SRC = path.join(PROJECT_ROOT, 'skill');
const NAME = 'dyops';

/** skill 包里要带的东西 */
function files() {
  // START-HERE 一起装过去：agent 打开技能目录第一个看到它
  return ['SKILL.md', 'START-HERE.md', 'dyops.cmd'];
}

function installTo(dir) {
  const dest = path.resolve(dir);
  ensureDir(dest);
  const written = [];
  for (const f of files()) {
    const src = path.join(SRC, f);
    if (!fs.existsSync(src)) continue;
    const dst = path.join(dest, f);
    fs.copyFileSync(src, dst);
    written.push(dst);
  }
  return { dest, written };
}

/**
 * 找本机的 skills 目录：判定标准只有一个 —— 某个目录下面存在 `<子目录>/SKILL.md`。
 * 不去猜平台名字，只认这个形态。
 */
function findSkillDirs({ maxDepth = 4 } = {}) {
  const home = os.homedir();
  const roots = [home, path.join(home, 'AppData', 'Roaming')];
  const found = new Set();
  const skip = /^(node_modules|\.git|Cache|cache|logs|sessions|attachments|site-vault|storages|files-v3|\.vscode|\.idea)$/i;
  // 只认用户自己的技能目录，不碰平台内置/只读目录
  const GOOD_NAME = /^(skills|rules|memories|prompts)$/i;
  const BAD_PATH = /(builtin|resources|security|sites|cache|node_modules|app\.asar)/i;

  const walk = (dir, depth) => {
    if (depth > maxDepth || found.size > 20) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (!e.isDirectory() || skip.test(e.name)) continue;
      const full = path.join(dir, e.name);
      // 平台内置/只读目录不碰（builtin / resources / security / sites …）
      if (BAD_PATH.test(full)) continue;
      // 命中形态：dir/<name>/SKILL.md，且这个 dir 名字得像个技能目录
      try {
        const kids = fs.readdirSync(full, { withFileTypes: true });
        for (const k of kids) {
          if (k.isDirectory() && fs.existsSync(path.join(full, k.name, 'SKILL.md'))) {
            if (GOOD_NAME.test(e.name)) found.add(full);
            break;
          }
        }
      } catch {
        /* 读不了就算了 */
      }
      walk(full, depth + 1);
    }
  };
  for (const r of roots) walk(r, 0);
  return [...found];
}

function where() {
  const dirs = findSkillDirs();
  return dirs;
}

module.exports = { installTo, findSkillDirs, where, SRC, NAME, files };
