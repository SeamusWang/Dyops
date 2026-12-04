'use strict';
/**
 * status —— 一眼看清现在的局面。
 * 这也是 dyops_brief 的 CLI 版本（同源，避免两套逻辑）。
 */
const fs = require('fs');
const { p, readJson, nowIso, paint, C, log } = require('../util');
const state = require('../state');
const cfgmod = require('../config');

function quotaUsed() {
  // M0：还没有真实计数，先从 events 里数今天的
  const f = p('usage.jsonl');
  if (!fs.existsSync(f)) return { create: 0, publish: 0, render: 0, cost: 0 };
  const today = nowIso().slice(0, 10);
  const used = { create: 0, publish: 0, render: 0, cost: 0 };
  for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (!String(e.at || '').startsWith(today)) continue;
    if (e.kind === 'create') used.create++;
    if (e.kind === 'publish') used.publish++;
    if (e.kind === 'render') used.render++;
    if (typeof e.cost_cny === 'number') used.cost += e.cost_cny;
  }
  return used;
}

function nextAction(cfg) {
  const out = [];
  if (!cfg.create.enabled) out.push('创作已关闭（create.enabled=false），需要你明确开启');
  else out.push('按日程等待下一轮');
  if (cfg.publish.approval === 'manual') out.push('发布需要人工批准');
  return out;
}

function build() {
  const st = state.ensure();
  const hasCfg = cfgmod.exists();
  const cfg = hasCfg ? cfgmod.load() : null;
  const used = quotaUsed();
  return {
    state: st.state,
    stateLabel: state.LABEL[st.state] || st.state,
    changedAt: st.changed_at,
    config: hasCfg ? { ok: cfg.ok, errors: cfg.errors.length, warnings: cfg.warnings.length } : null,
    order: null,
    next: cfg ? nextAction(cfg.config) : ['还没有配置，先跑 dyops config init'],
    quota: cfg
      ? {
          create: [used.create, cfg.config.quota.create_per_day],
          publish: [used.publish, cfg.config.quota.publish_per_day],
          render: [used.render, cfg.config.quota.render_per_day],
          budget: [Number(used.cost.toFixed(2)), cfg.config.budget.daily_cny],
        }
      : null,
    dataHome: p(),
  };
}

function main(args) {
  const json = args.includes('--json');
  const s = build();
  if (json) {
    console.log(JSON.stringify(s, null, 2));
    return 0;
  }
  const color = { running: C.green, paused: C.yellow, stopped: C.dim, degraded: C.red }[s.state] || C.dim;
  log.title('dyops 状态');
  console.log(`  运行状态   ${paint(color, '● ' + s.stateLabel)}`);
  console.log(`  数据目录   ${s.dataHome}`);
  if (s.config) {
    const okTxt = s.config.ok ? paint(C.green, '通过') : paint(C.red, `${s.config.errors} 个错误`);
    const wTxt = s.config.warnings ? paint(C.yellow, ` · ${s.config.warnings} 个提醒`) : '';
    console.log(`  配置       ${okTxt}${wTxt}`);
  } else {
    console.log(`  配置       ${paint(C.yellow, '未创建')}`);
  }
  if (s.quota) {
    const q = s.quota;
    console.log(
      `  今日额度   创作 ${q.create[0]}/${q.create[1]} · 发布 ${q.publish[0]}/${q.publish[1]} · ` +
        `渲染 ${q.render[0]}/${q.render[1]} · 花费 ¥${q.budget[0]}/${q.budget[1]}`
    );
  }
  console.log('');
  for (const n of s.next) console.log(`  ${paint(C.dim, '·')} ${n}`);
  console.log('');
  return 0;
}

module.exports = { main, build };
