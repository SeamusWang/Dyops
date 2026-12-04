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

/**
 * 副作用操作的准入检查。
 *
 * 语义（有意区分）：
 *   paused  —— 用户主动暂停 = **一切副作用都停**（创作、渲染、发布、采集）
 *   stopped —— 从未启动 / 已停止：agent 不该动手，但人可以在命令行手动干活（装环境、试渲染）
 *
 * @param {{allowStopped?: boolean}} opts allowStopped=true 供 CLI 的人工操作使用
 */
function guard({ allowStopped = false } = {}) {
  const s = read();
  if (s.state === 'paused') {
    return {
      blocked: true,
      code: 'PAUSED',
      state: s.state,
      message: '已暂停：创作、渲染、发布全部停止，不会执行。恢复用 start.cmd start（或看板点「开始运行」）。',
    };
  }
  if (s.state === 'stopped' && !allowStopped) {
    return {
      blocked: true,
      code: 'NOT_RUNNING',
      state: s.state,
      message: '当前是停止状态（从未启动或已停止）。先 start.cmd start 再让 agent 动手。',
    };
  }
  return { blocked: false, state: s.state };
}

module.exports = { FILE, DEFAULT, read, write, ensure, LABEL, guard };
