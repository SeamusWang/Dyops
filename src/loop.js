'use strict';
/**
 * loop —— 把"守着"这件事收进一次工具调用里。
 *
 * 现实：模型完成一件事就会想收尾，没有任何 tool 能阻止它结束回合。
 * 所以不要指望它每 45 秒回来调一次 gate；改成**一次调用里待很久**：
 *
 *   dyops_loop({ max_minutes: 30 })
 *
 * 进去之后这个调用会一直阻塞（期间不断写心跳），并且： 
 *   - 有机械活（渲染、发布）就自己干，不需要模型介入
 *   - 被暂停就一直等，不退出
 *   - 直到「真的需要模型判断」或时间到，才返回
 *
 * 这样模型的唤醒次数从"每 45 秒一次"降到"只有需要它写东西时一次"。
 */
const fs = require('fs');
const { p, nowIso } = require('./util');
const state = require('./state');

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/** daemon 留下的"该做内容了"标记 */
function pendingProduction() {
  const f = p('production_tasks.jsonl');
  if (!fs.existsSync(f)) return null;
  const lines = fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const t = JSON.parse(lines[i]);
      if (t.status === 'pending') return t;
    } catch {
      /* 跳过坏行 */
    }
  }
  return null;
}

function actionable(store) {
  const orders = store.listOrders() || [];
  return {
    toRender: orders.filter((o) => o.stage === 'scripted' && Array.isArray(o.scenes) && o.scenes.length),
    toPublish: orders.filter((o) => o.stage === 'rendered' && o.approval === 'approved'),
  };
}

/**
 * @param {{max_minutes?:number, poll_ms?:number, renderFn?:Function, publishFn?:Function}} opts
 */
async function runLoop(opts = {}) {
  const maxMin = Math.min(60, Math.max(1, Number(opts.max_minutes) || 25));
  const pollMs = Math.max(1000, Number(opts.poll_ms) || 5000);
  const deadline = Date.now() + maxMin * 60000;
  const heartbeat = require('./heartbeat');
  const store = require('./store');
  const cfgmod = require('./config');
  const startedAt = nowIso();
  const did = [];
  let waited = 0;
  let seenPaused = false;

  while (Date.now() < deadline) {
    const st = state.read();
    // 心跳由程序写：模型在不在都一样
    heartbeat.beat({ gate: st.state, mode: 'loop' });

    if (st.state === 'stopped') {
      return { gate: 'STOP', state: 'stopped', reason: st.reason, did, started_at: startedAt };
    }

    const createOn = (() => {
      try {
        return !!(cfgmod.exists() && cfgmod.load().config.create.enabled);
      } catch {
        return false;
      }
    })();

    if (st.state === 'running' && createOn) {
      const { toRender, toPublish } = actionable(store);

      if (toRender.length && opts.renderFn) {
        const o = toRender[0];
        try {
          const r = await opts.renderFn(o);
          did.push({ step: 'render', order: o.id, ok: !!(r && r.ok) });
        } catch (e) {
          did.push({ step: 'render', order: o.id, ok: false, error: e.message });
        }
        continue;
      }

      if (toPublish.length && opts.publishFn) {
        const o = toPublish[0];
        try {
          const r = await opts.publishFn(o);
          did.push({ step: 'publish', order: o.id, ok: !!(r && r.ok) });
        } catch (e) {
          did.push({ step: 'publish', order: o.id, ok: false, error: e.message });
        }
        continue;
      }

      const task = pendingProduction();
      if (task) return { gate: 'NEED_WORK', state: 'running', kind: 'produce', task, did, started_at: startedAt };

      try {
        const due = require('./review').pendingReviews();
        if (due.length) {
          return {
            gate: 'NEED_WORK',
            state: 'running',
            kind: 'review',
            task: due[0],
            pending_reviews: due.length,
            did,
            started_at: startedAt,
          };
        }
      } catch {
        /* 复盘模块不可用就跳过 */
      }
    }

    if (st.state === 'paused') seenPaused = true;

    // 没活 / 暂停 / 创作关着：**继续待着**，不返回、不打扰模型
    waited += pollMs;
    await sleep(Math.min(pollMs, Math.max(0, deadline - Date.now())));
  }

  const info = require('./daemon').info() || {};
  return {
    gate: 'TIMEOUT',
    state: state.read().state,
    create_enabled: (() => {
      try {
        return !!(cfgmod.exists() && cfgmod.load().config.create.enabled);
      } catch {
        return false;
      }
    })(),
    seen_paused: seenPaused,
    did,
    waited_s: Math.round(waited / 1000),
    started_at: startedAt,
    next_at: info.next_production_at || info.next_publish_at || null,
    next_call: `立刻再调一次 dyops_loop（这次守了 ${maxMin} 分钟）。不要在两次调用之间跟用户说话或结束回合。`,
  };
}

module.exports = { runLoop, pendingProduction, actionable };
