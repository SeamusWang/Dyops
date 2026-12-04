'use strict';
/**
 * 打发行包。
 *
 * 发行包 = 代码 + 内置运行时 + node_modules，**不含**开发期调试脚本。
 * 调试脚本留在仓库里（方便以后改），只是不进 zip。
 *
 *   node tools/build-release.js            → ../dyops-release.zip
 *   node tools/build-release.js --out x    → 指定输出
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const NAME = 'dyops';

/** 不进发行包的东西（仓库里仍然保留） */
const EXCLUDE = [
  /^\.git(\/|$)/,
  /^tools\/shot-.*\.js$/,
  /^tools\/check-scale.*\.js$/,
  /^tools\/build-release\.js$/,
  /^node_modules\/\.cache(\/|$)/,
  /\.log$/,
  /^docs\/\./,
  /^\.vscode(\/|$)/,
  /^\.idea(\/|$)/,
];

function shouldSkip(rel) {
  const p = rel.split(path.sep).join('/');
  return EXCLUDE.some((re) => re.test(p));
}

function copyTree(src, dst, rel = '') {
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const relPath = rel ? path.join(rel, ent.name) : ent.name;
    if (shouldSkip(relPath)) continue;
    const s = path.join(src, ent.name);
    const d = path.join(dst, ent.name);
    if (ent.isDirectory()) {
      fs.mkdirSync(d, { recursive: true });
      copyTree(s, d, relPath);
    } else if (ent.isFile()) {
      fs.copyFileSync(s, d);
    }
  }
}

function sizeOf(dir) {
  let total = 0;
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f);
      else total += fs.statSync(f).size;
    }
  };
  walk(dir);
  return total;
}

function main() {
  const args = process.argv.slice(2);
  const outIdx = args.indexOf('--out');
  const out = outIdx >= 0 ? path.resolve(args[outIdx + 1]) : path.join(path.dirname(ROOT), `${NAME}-release.zip`);

  const stagingRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dyops-rel-'));
  const staging = path.join(stagingRoot, NAME);
  fs.mkdirSync(staging, { recursive: true });

  console.log('打包中…');
  copyTree(ROOT, staging);

  if (fs.existsSync(out)) fs.unlinkSync(out);
  execFileSync('tar', ['-a', '-c', '-f', out, '-C', stagingRoot, NAME], { stdio: 'inherit' });

  const bytes = fs.statSync(out).size;
  const raw = sizeOf(staging);
  fs.rmSync(stagingRoot, { recursive: true, force: true });

  console.log(`✓ ${out}`);
  console.log(`  原始 ${(raw / 1048576).toFixed(1)} MB → 压缩后 ${(bytes / 1048576).toFixed(1)} MB`);
  console.log('  已排除：.git、开发调试脚本（tools/shot-*、tools/check-scale*）、日志、IDE 配置');
}

main();
