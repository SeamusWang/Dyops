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

/* ────────── 今日日程：几个投放点、每个点提前多久开工 ────────── */

const DAY_FILE = () => p('daily_state.json');
const STATUS_FILE = () => p('loop_status.json');

/** 把自己"正在干什么"写到文件里，看板读它。不然用户只看得到一片安静。 */
function writeLoopStatus(patch) {
  try {
    const cur = (() => {
      try {
        return JSON.parse(fs.readFileSync(STATUS_FILE(), 'utf8'));
      } catch {
        return {};
      }
    })();
    fs.writeFileSync(
      STATUS_FILE(),
      JSON.stringify({ ...cur, ...patch, updated_at: nowIso(), pid: process.pid }, null, 2),
      'utf8'
    );
  } catch {
    /* 写不了不影响循环 */
  }
}

function readLoopStatus() {
  try {
    const s = JSON.parse(fs.readFileSync(STATUS_FILE(), 'utf8'));
    const age = s.updated_at ? Math.round((Date.now() - Date.parse(s.updated_at)) / 1000) : null;
    return { ...s, stale_s: age, alive: age != null && age < 120 };
  } catch {
    return null;
  }
}

function dayKey(d = new Date()) {
  return d.toISOString().slice(0, 10);
}

function readDay() {
  try {
    return JSON.parse(fs.readFileSync(DAY_FILE(), 'utf8'));
  } catch {
    return {};
  }
}

function writeDay(obj) {
  try {
    fs.writeFileSync(DAY_FILE(), JSON.stringify(obj, null, 2), 'utf8');
  } catch {
    /* 写不了不影响主流程 */
  }
}

/** 今天还差哪些活：每个投放点一条 */
function todayPlan(cfg) {
  const daemon = require('./daemon');
  const dayStart = new Date();
  dayStart.setHours(0, 0, 1, 0);
  const slots = daemon.todaySlots(cfg, dayStart).map((t) => t.getTime());
  const prepH = Number((cfg && cfg.schedule && cfg.schedule.prep_hours) || 3);
  const grace = Number((cfg && cfg.schedule && cfg.schedule.prep_grace_minutes) || 30);
  const now = Date.now();

  const day = readDay();
  const doneSlots = new Set(day[dayKey()] && day[dayKey()].published ? day[dayKey()].published : []);

  return slots.map((t, i) => ({
    index: i,
    publishAt: t,
    produceAt: t - prepH * 3600000,
    graceUntil: t + grace * 60000,
    done: doneSlots.has(t),
    past: now > t + grace * 60000,
  }));
}

/** 今天的所有投放点都发完了吗 */
function allPublishedToday(cfg) {
  const plan = todayPlan(cfg);
  if (!plan.length) return true;
  return plan.every((x) => x.done || x.past);
}

function markSlotPublished(publishAt) {
  const day = readDay();
  const k = dayKey();
  day[k] = day[k] || { published: [], analysis_done: false };
  if (!day[k].published.includes(publishAt)) day[k].published.push(publishAt);
  writeDay(day);
}

function dailyAnalysisDone() {
  const day = readDay();
  const k = dayKey();
  return !!(day[k] && day[k].analysis_done);
}

function markDailyAnalysis() {
  const day = readDay();
  const k = dayKey();
  day[k] = day[k] || { published: [], analysis_done: false };
  day[k].analysis_done = true;
  day[k].analysis_at = nowIso();
  writeDay(day);
}

function actionable(store) {
  const orders = store.listOrders() || [];
  return {
    toRender: orders.filter((o) => o.stage === 'scripted' && Array.isArray(o.scenes) && o.scenes.length),
    toPublish: orders.filter((o) => o.stage === 'rendered' && o.approval === 'approved'),
    // 渲完了但等人批准：这也算"做好了"，不该再叫 agent 重做
    awaiting: orders.filter((o) => o.stage === 'rendered' && o.approval !== 'approved'),
  };
}

/**
 * @param {{max_minutes?:number, poll_ms?:number, renderFn?:Function, publishFn?:Function}} opts
 */
async function runLoop(opts = {}) {
  // max_minutes=0 表示不设上限：一直守着，直到 STOP 或 NEED_WORK。
  // 能不能真的"一直"取决于宿主给单次工具调用多少时间——超时是宿主掐断，不是我们返回。
  const forever = Number(opts.max_minutes) === 0;
  const maxMin = forever ? Infinity : Math.min(60, Math.max(1, Number(opts.max_minutes) || 25));
  const pollMs = Math.max(1000, Number(opts.poll_ms) || 5000);
  const deadline = forever ? Infinity : Date.now() + maxMin * 60000;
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

    // 只有**显式要求退出循环**时才返回 STOP。
    // 「停止系统」不算——那只是不干活，agent 必须继续守着，
    // 否则你一按停止，模型就收尾走人，再点运行也没人接。
    if (st.loop_exit) {
      state.write({ loop_exit: false }, 'loop', 'exit flag consumed');
      return { gate: 'STOP', state: st.state, reason: 'user requested loop exit', did, started_at: startedAt };
    }

    const createOn = (() => {
      try {
        return !!(cfgmod.exists() && cfgmod.load().config.create.enabled);
      } catch {
        return false;
      }
    })();

    if (st.state === 'running' && createOn) {
      const { toRender, toPublish, awaiting } = actionable(store);
      const cfg = (() => {
        try {
          return cfgmod.load().config;
        } catch {
          return null;
        }
      })();
      const plan = todayPlan(cfg);
      const nowT = Date.now();

      // 当前处在哪个阶段（给日志和返回用，也决定要不要把控制权交回模型）
      const anyDone = plan.some((s) => s.done);
      const phase = (() => {
        if (!plan.length) return 'idle';
        if (toRender.length) return 'rendering';
        // 渲完了等批准：不叫 agent 重做，也不发，就等
        if (awaiting.length && !toPublish.length) return 'awaiting_approval';
        const dueSlot = plan.find((s) => !s.done && nowT >= s.publishAt);
        if (toPublish.length && dueSlot) return 'publishing';
        const win = plan.find((s) => !s.done && !s.past && nowT >= s.produceAt);
        if (win) return toPublish.length ? 'ready_waiting_publish' : 'producing';
        // 今天的点全过了，但一条都没发出去 → 错过了，不是"该分析了"
        if (allPublishedToday(cfg) && !anyDone) return 'missed';
        if (allPublishedToday(cfg) && anyDone && !dailyAnalysisDone()) return 'analysing';
        return 'waiting';
      })();

      // 让看板能看到"现在在干什么"
      const nextSlot = plan.find((s) => !s.done && !s.past);
      writeLoopStatus({
        phase,
        waiting_for: phase === 'waiting' && nextSlot ? new Date(nextSlot.produceAt).toISOString() : null,
        next_publish_at: nextSlot ? new Date(nextSlot.publishAt).toISOString() : null,
        ready: toPublish.length,
        scripted: toRender.length,
        plan: plan.map((s) => ({
          publish_at: new Date(s.publishAt).toISOString(),
          produce_at: new Date(s.produceAt).toISOString(),
          done: s.done,
          past: s.past,
        })),
      });

      // ① 有脚本：渲染（渲染本身不挑时间，反正要提前做出来）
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

      // ② 已批准 + 到了投放时间：发布
      const dueSlot = plan.find((s) => !s.done && nowT >= s.publishAt);
      if (toPublish.length && opts.publishFn && dueSlot) {
        const o = toPublish[0];
        try {
          const r = await opts.publishFn(o);
          if (r && r.ok) markSlotPublished(dueSlot.publishAt);
          did.push({ step: 'publish', order: o.id, ok: !!(r && r.ok) });
        } catch (e) {
          did.push({ step: 'publish', order: o.id, ok: false, error: e.message });
        }
        continue;
      }

      // ③ 进了某个投放点的制作窗口，但手上还没有成品、也没有待批的 → 该你写内容了
      //    有成品（含等批准的）就**继续 loop**，不要打扰模型
      const needProduce = plan.find(
        (s) => !s.done && !s.past && nowT >= s.produceAt && toPublish.length === 0 && awaiting.length === 0
      );
      if (needProduce) {
        return {
          gate: 'NEED_WORK',
          state: 'running',
          phase: 'producing',
          kind: 'produce',
          task: {
            publish_at: new Date(needProduce.publishAt).toISOString(),
            produce_by: new Date(needProduce.produceAt).toISOString(),
            grace_until: new Date(needProduce.graceUntil).toISOString(),
            window_minutes: Math.round((needProduce.publishAt - needProduce.produceAt) / 60000),
          },
          plan,
          did,
          started_at: startedAt,
        };
      }

      // ④ 今天的投放点都完事了，**而且确实发出去过** → 进入数据分析（一天一次）
      if (allPublishedToday(cfg) && anyDone && !dailyAnalysisDone()) {
        markDailyAnalysis();
        let material = null;
        try {
          material = require('./review').dailyMaterial ? require('./review').dailyMaterial() : null;
        } catch {
          material = null;
        }
        return {
          gate: 'NEED_WORK',
          state: 'running',
          phase: 'analysing',
          kind: 'analysis',
          task: { date: dayKey(), published_slots: plan.filter((s) => s.done).length },
          material,
          did,
          started_at: startedAt,
        };
      }

      // ⑤ 单条作品的 2h/24h 复盘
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
  // 结束时把当前阶段也报出来：模型据此知道"刚才是在等"还是"刚干完活"
  const cfgEnd = (() => {
    try {
      return cfgmod.exists() ? cfgmod.load().config : null;
    } catch {
      return null;
    }
  })();
  const planEnd = todayPlan(cfgEnd);
  const { toPublish: pubEnd, awaiting: awaitEnd } = actionable(store);
  const nowEnd = Date.now();
  const phaseEnd = (() => {
    if (!planEnd.length) return 'idle';
    const anyDone = planEnd.some((s) => s.done);
    if (awaitEnd.length && !pubEnd.length) return 'awaiting_approval';
    const win = planEnd.find((s) => !s.done && !s.past && nowEnd >= s.produceAt);
    if (win) return pubEnd.length ? 'ready_waiting_publish' : 'producing';
    if (allPublishedToday(cfgEnd) && !anyDone) return 'missed';
    if (allPublishedToday(cfgEnd) && anyDone && !dailyAnalysisDone()) return 'analysing';
    return 'waiting';
  })();

  return {
    gate: 'TIMEOUT',
    phase: phaseEnd,
    plan: planEnd.map((s) => ({
      publish_at: new Date(s.publishAt).toISOString(),
      produce_at: new Date(s.produceAt).toISOString(),
      done: s.done,
      past: s.past,
    })),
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
    next_call: forever
      ? '不设上限的守卫被中断了（可能是宿主超时）。立刻再调一次 dyops_loop({max_minutes:0})。'
      : `立刻再调一次 dyops_loop（这次守了 ${maxMin} 分钟）。不要在两次调用之间跟用户说话或结束回合。`,
  };
}

module.exports = {
  runLoop,
  pendingProduction,
  actionable,
  todayPlan,
  allPublishedToday,
  markSlotPublished,
  dailyAnalysisDone,
  markDailyAnalysis,
  dayKey,
  readLoopStatus,
  writeLoopStatus,
};
