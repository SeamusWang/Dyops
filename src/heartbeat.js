'use strict';
/**
 * 心跳：证明"agent 还活着 / 正在等"，由**工具**写，不是模型写。
 *
 * 为什么必须这样：如果让模型每 30 秒醒来写一次心跳，
 * 一个小时的等待就是 120 次模型调用，纯烧钱。工具在内部轮询时顺手写一行就够了。
 *
 * 看板读这个文件显示「agent 在线 / 离线」。
 */
const fs = require('fs');
const { p, ensureDir, readJson, nowIso } = require('./util');

const FILE = () => p('agent_heartbeat.json');
const STALE_MS = 90 * 1000; // 90 秒没有心跳就算离线

function beat(extra = {}) {
  try {
    ensureDir(p());
    const cur = readJson(FILE(), {}) || {};
    const next = {
      ...cur,
      at: nowIso(),
      ts: Date.now(),
      pid: process.pid,
      beats: (cur.beats || 0) + 1,
      ...extra,
    };
    fs.writeFileSync(FILE(), JSON.stringify(next), 'utf8');
    return next;
  } catch {
    return null;
  }
}

function read() {
  const h = readJson(FILE(), null);
  if (!h || !h.ts) return { alive: false, at: null, stale_s: null };
  const age = Math.round((Date.now() - h.ts) / 1000);
  return {
    alive: age <= STALE_MS / 1000,
    at: h.at,
    stale_s: age,
    gate: h.gate || null,
    mode: h.mode || null,
    beats: h.beats || 0,
    offline: !!h.offline,
  };
}

/** 任务型工具进来时也打一拍，证明是"在干活"而不是"在等" */
function busy(what) {
  return beat({ gate: 'running', mode: what });
}

module.exports = { beat, read, busy, FILE, STALE_MS };
