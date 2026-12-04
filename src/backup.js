'use strict';
/**
 * backup —— 数据备份 / 迁移。
 *
 * 升级或换机器时最怕的事情是"覆盖了旧数据"。这里的原则：
 *   1. 只读不删，永远写新文件
 *   2. 默认只备份「不可再生」的东西（配置 / 密钥 / 登录态 / 制片单 / 结论）
 *   3. 成片和中间帧默认不备份（几百 MB 起），要就加 --with-media
 *
 * 备份落在 <DYOPS_HOME>/backups/<时间戳>/，结构一一对应，恢复就是拷回去。
 */
const fs = require('fs');
const path = require('path');
const { p, ensureDir, humanSize } = require('./util');

/** 不可再生的数据 */
const CORE = ['config.yaml', 'secrets.json', 'state.json', 'learnings.jsonl', 'usage.jsonl', 'works.jsonl', 'metrics.jsonl'];
/** 目录型数据 */
const CORE_DIRS = ['accounts', 'orders', 'trends', 'cast.json'];

function dirSize(dir) {
  let total = 0;
  const walk = (d) => {
    let items;
    try {
      items = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const it of items) {
      const f = path.join(d, it.name);
      try {
        if (it.isDirectory()) walk(f);
        else total += fs.statSync(f).size;
      } catch {
        /* 占用中跳过 */
      }
    }
  };
  walk(dir);
  return total;
}

function copyRecursive(src, dst) {
  const st = fs.statSync(src);
  if (st.isDirectory()) {
    ensureDir(dst);
    for (const it of fs.readdirSync(src, { withFileTypes: true })) {
      copyRecursive(path.join(src, it.name), path.join(dst, it.name));
    }
  } else {
    ensureDir(path.dirname(dst));
    fs.copyFileSync(src, dst);
  }
}

/**
 * @param {{withMedia?:boolean, withFrames?:boolean, out?:string, label?:string}} opts
 */
function run({ withMedia = false, withFrames = false, out = null, label = 'manual' } = {}) {
  const home = p();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const dest = out ? path.resolve(out) : path.join(home, 'backups', `${stamp}-${label}`);
  ensureDir(dest);

  const copied = [];
  let bytes = 0;

  for (const f of CORE) {
    const src = path.join(home, f);
    if (!fs.existsSync(src)) continue;
    const dst = path.join(dest, f);
    ensureDir(path.dirname(dst));
    fs.copyFileSync(src, dst);
    bytes += fs.statSync(src).size;
    copied.push(f);
  }

  for (const d of CORE_DIRS) {
    const src = path.join(home, d);
    if (!fs.existsSync(src)) continue;
    const before = dirSize(src);
    copyRecursive(src, path.join(dest, d));
    bytes += before;
    copied.push(d + '/');
  }

  if (withMedia) {
    const mediaIdx = path.join(home, 'media', 'index.jsonl');
    if (fs.existsSync(mediaIdx)) {
      ensureDir(path.join(dest, 'media'));
      fs.copyFileSync(mediaIdx, path.join(dest, 'media', 'index.jsonl'));
      copied.push('media/index.jsonl');
    }
    if (withFrames) {
      const src = path.join(home, 'media');
      if (fs.existsSync(src)) {
        const before = dirSize(src);
        copyRecursive(src, path.join(dest, 'media'));
        bytes += before;
        copied.push('media/（全量）');
      }
    }
  }

  const manifest = {
    at: new Date().toISOString(),
    label,
    source: home,
    dest,
    bytes,
    human: humanSize(bytes),
    withMedia,
    withFrames,
    items: copied,
    note: '恢复：把这里的内容拷回 DYOPS_HOME 即可；accounts/ 含登录态，注意保密',
  };
  fs.writeFileSync(path.join(dest, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  return manifest;
}

function list() {
  const dir = p('backups');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => {
      const full = path.join(dir, d.name);
      const mf = path.join(full, 'manifest.json');
      let meta = null;
      try {
        meta = JSON.parse(fs.readFileSync(mf, 'utf8'));
      } catch {
        /* 没 manifest 就用目录信息 */
      }
      return {
        name: d.name,
        dir: full,
        at: meta ? meta.at : fs.statSync(full).mtime.toISOString(),
        human: meta ? meta.human : humanSize(dirSize(full)),
        items: meta ? meta.items : [],
      };
    })
    .sort((a, b) => String(b.at).localeCompare(String(a.at)));
}

module.exports = { run, list, CORE, CORE_DIRS };
