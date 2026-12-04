'use strict';
/**
 * 全局状态：<DYOPS_HOME>/state.json
 *
 * state: stopped | paused | running | degraded
 * 默认 stopped（不是 paused）——表示"从未启动过"。
 */
const fs = require('fs');
const { p, readJson, writeJson, nowIso } = require('./util');

const FILE = () => p('state.json');

const DEFAULT = () => ({
  state: 'stopped',
  version: 1,
  changed_at: nowIso(),
  changed_by: 'init',
  reason: '初始状态，等待用户开启',
});

function read() {
  const s = readJson(FILE(), null);
  if (!s || typeof s.state !== 'string') return DEFAULT();
  return s;
}

function write(patch, by, reason) {
  const cur = read();
  const next = {
    ...cur,
    ...patch,
    version: (cur.version || 0) + 1,
    changed_at: nowIso(),
    changed_by: by || 'cli',
    reason: reason || '',
  };
  writeJson(FILE(), next);
  return next;
}

function ensure() {
  if (!fs.existsSync(FILE())) writeJson(FILE(), DEFAULT());
  return read();
}

const LABEL = {
  running: '运行中',
  paused: '已暂停',
  stopped: '已停止',
  degraded: '降级运行',
};

module.exports = { FILE, DEFAULT, read, write, ensure, LABEL };
