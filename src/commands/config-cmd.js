'use strict';
/**
 * config —— 查看 / 校验 / 读取 / 修改配置。
 *
 * 写入走"读最新 → 改 → 校验 → 原子写"，校验不过就回滚，
 * 不做"先写坏再说"。
 */
const fs = require('fs');
const path = require('path');
const cfgmod = require('../config');
const yaml = require('../yaml');
const { p, log, writeAtomic, PROJECT_ROOT, paint, C } = require('../util');

function cmdInit() {
  const target = cfgmod.configPath();
  if (fs.existsSync(target)) {
    log.warn(`已存在 ${target}，不覆盖。想重来先删掉它。`);
    return 0;
  }
  const example = path.join(PROJECT_ROOT, 'config.example.yaml');
  if (!fs.existsSync(example)) {
    log.err('找不到 config.example.yaml');
    return 1;
  }
  // 数据目录可能还不存在（第一次跑）
  require('fs').mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(example, target);
  log.ok(`已创建 ${target}`);
  log.info('下一步：start.cmd config check（有需要改的它会指出来）');
  return 0;
}

function cmdCheck(args) {
  const json = args.includes('--json');
  if (!cfgmod.exists()) {
    if (json) console.log(JSON.stringify({ ok: false, errors: [{ path: '-', msg: '没有 config.yaml' }] }));
    else log.err('没有 config.yaml。先跑 node bin/dyops.js config init');
    return 1;
  }
  const { ok, errors, warnings } = cfgmod.load();
  if (json) {
    console.log(JSON.stringify({ ok, errors, warnings }, null, 2));
    return ok ? 0 : 1;
  }
  if (errors.length) {
    log.title(`配置有 ${errors.length} 个错误`);
    for (const e of errors) console.log(`  ${paint(C.red, '✗')} ${paint(C.bold, e.path.padEnd(34))} ${e.msg}`);
  }
  if (warnings.length) {
    log.title(`${warnings.length} 个提醒（不阻塞）`);
    for (const w of warnings) console.log(`  ${paint(C.yellow, '!')} ${w.path.padEnd(34)} ${w.msg}`);
  }
  if (ok && !warnings.length) log.ok('配置没问题');
  else if (ok) log.warn('配置可用，但有提醒项');
  return ok ? 0 : 1;
}

function cmdShow() {
  if (!cfgmod.exists()) {
    log.err('没有 config.yaml');
    return 1;
  }
  const { config, errors } = cfgmod.load();
  console.log(cfgmod.dump(config, 0));
  if (errors.length) log.warn(`${errors.length} 个错误，跑 config check 看详情`);
  return 0;
}

function cmdGet(args) {
  const key = args[0];
  if (!key) {
    log.err('用法：dyops config get <点路径>，例如 quota.publish_per_day');
    return 1;
  }
  const { config } = cfgmod.load();
  const v = cfgmod.getPath(config, key);
  if (v === undefined) {
    log.err(`没有这个配置项：${key}`);
    return 1;
  }
  console.log(typeof v === 'object' ? JSON.stringify(v, null, 2) : String(v));
  return 0;
}

function cmdSet(args) {
  const [key, ...rest] = args;
  if (!key || rest.length === 0) {
    log.err('用法：dyops config set <点路径> <值>');
    return 1;
  }
  const rawVal = rest.join(' ');
  const value = yaml.parseScalar(rawVal);

  const raw = cfgmod.load().raw || {};
  // 校验是在"合并默认值后"做的，所以这里也照做
  const before = JSON.parse(JSON.stringify(raw));
  cfgmod.setPath(raw, key, value);

  const merged = cfgmod.deepMerge(cfgmod.DEFAULTS, raw);
  const { errors } = cfgmod.validate(merged);
  if (errors.length) {
    log.err(`改完不合法，已回滚：`);
    for (const e of errors) console.log(`  ${e.path}: ${e.msg}`);
    return 1;
  }

  // 重写整个文件会丢注释，先留一份原样备份
  try {
    fs.copyFileSync(cfgmod.configPath(), cfgmod.configPath() + '.bak');
  } catch {
    /* 首次写入没有原文件，忽略 */
  }
  writeAtomic(cfgmod.configPath(), cfgmod.dump(raw, 0));
  log.ok(`${key} = ${JSON.stringify(value)}`);
  log.dim('  注意：config set 会重写整个 config.yaml，注释会丢失（原文件已存为 config.yaml.bak）');
  if (key === 'create.enabled' && value === true) {
    log.warn('创作已开启。每天上限 ' + merged.quota.create_per_day + ' 条，发布需你批准。');
  }
  return 0;
}

function main(args) {
  const sub = args[0];
  const rest = args.slice(1);
  switch (sub) {
    case 'init':
      return cmdInit();
    case 'check':
      return cmdCheck(rest);
    case 'show':
      return cmdShow();
    case 'get':
      return cmdGet(rest);
    case 'set':
      return cmdSet(rest);
    default:
      log.info('用法：dyops config <init|check|show|get|set>');
      return 1;
  }
}

module.exports = { main };
