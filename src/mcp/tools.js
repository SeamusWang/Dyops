'use strict';
/**
 * MCP 工具面。
 *
 * 每个工具都返回统一信封：
 *   { ok, data, flow: { paused, stop, backend, next } }
 * flow.next 由服务端算好，模型只做映射，不做判断——这是省 token 的关键。
 */
const fs = require('fs');
const { p, ensureDir } = require('../util');
const state = require('../state');
const cfgmod = require('../config');
const store = require('../store');
const plan = require('../plan');
const collect = require('../collect');

/* ────────────────── 公共 ────────────────── */

function flow(st) {
  if (st.state === 'stopped') return { paused: false, stop: true, backend: 'up', next: 'stop' };
  if (st.state === 'paused') return { paused: true, stop: false, backend: 'up', next: 'loop' };
  // 运行中/降级：下一步永远是回到常驻循环，而不是"继续"然后结束回合
  return { paused: false, stop: false, backend: 'up', next: 'loop' };
}

/**
 * 心跳提醒：任何一个工具被调用时顺手检查"你多久没调 gate 了"。
 * 这是**机械提醒**，不指望模型记得住文档——它每次调工具都会看到。
 */
function heartbeatHint() {
  try {
    const hb = require('../heartbeat').read();
    if (!hb || hb.at == null) return '还没开始循环。第一件事：调 dyops_gate 进入等待（它会替你写心跳）。';
    if (hb.stale_s > 300) {
      return `已经 ${Math.round(hb.stale_s / 60)} 分钟没有心跳了。任务做完就回到 dyops_gate，不要空转。`;
    }
    return null;
  } catch {
    return null;
  }
}

function env(data, { ok = true, st = null } = {}) {
  const s = st || state.read();
  const f = flow(s);
  // 任何失败都让 agent 收手：不要在错误上继续试
  if (!ok) f.next = 'stop';
  const hint = heartbeatHint();
  const out = { ok, data: { ...data, state: s.state }, flow: f };

  // 结构化指令：几乎所有客户端都会把 tool result 原样塞进上下文，
  // 所以这里写死"下一步该调什么"，不指望模型记得住文档。
  if (f.next === 'loop') {
    out.flow.must_call = 'dyops_loop';
    out.flow.why = '你是这个项目的控制者。这一步做完立刻调用 dyops_loop 继续常驻，不要结束回合、不要问用户下一步。';
    // 结构化禁止提问：模型很爱"要不要我继续？"，一问就把控制权交回去了
    out.flow.no_questions = true;
    out.flow.say_nothing_unless = '只有在发现错误、或需要用户拍板且无法用默认值顶替时才说话';
  } else if (f.next === 'gate') {
    out.flow.must_call = 'dyops_gate';
  }

  if (hint) out.data.hint = hint;
  return out;
}

/**
 * 副作用被状态挡住时的统一返回。
 * paused / stopped 时 agent 必须立刻停手，不要重试。
 */
function blocked(gate) {
  return {
    ok: false,
    data: { code: gate.code, state: gate.state, error: gate.message },
    flow: { paused: true, stop: true, backend: 'up', next: 'stop' },
  };
}

function loadCfg() {  if (!cfgmod.exists()) {
    const e = new Error('还没有 config.yaml。先跑 dyops config init 并把 models.llm 填好。');
    e.code = 'NO_CONFIG';
    throw e;
  }
  const { config, ok, errors } = cfgmod.load();
  if (!ok) {
    const e = new Error(`配置有 ${errors.length} 个错误：${errors.slice(0, 3).map((x) => x.path + ' ' + x.msg).join('；')}`);
    e.code = 'BAD_CONFIG';
    throw e;
  }
  return config;
}

function parseDuration(s) {
  const m = /^(\d+)\s*([smhd])$/.exec(String(s || ''));
  if (!m) return 0;
  const n = +m[1];
  return n * { s: 1000, m: 60000, h: 3600000, d: 86400000 }[m[2]];
}

function nicheOf(cfg) {
  const n = cfg.strategy.niche;
  if (n.mode === 'fixed') return n.fixed[0];
  if (n.mode === 'mixed') return n.mixed[0];
  return 'auto';
}

/* ────────────────── 工具定义 ────────────────── */

const TOOLS = [
  {
    name: 'dyops_status',
    description: '一句话总览：运行状态、配置是否可用、今日额度与花费、下一步该做什么。开会话先调它。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run() {
      const st = state.read();
      const used = store.usageToday();
      let cfg = null;
      let cfgOk = false;
      let cfgErr = 0;
      if (cfgmod.exists()) {
        const r = cfgmod.load();
        cfg = r.config;
        cfgOk = r.ok;
        cfgErr = r.errors.length;
      }
      return env({
        config: cfg ? { ok: cfgOk, errors: cfgErr } : null,
        create_enabled: cfg ? cfg.create.enabled : false,
        approval: cfg ? cfg.publish.approval : 'manual',
        dashboard: require('../dashboard-url').url(),
        heartbeat: require('../heartbeat').read(),
        daemon: (() => {
          try {
            const d = require('../daemon');
            const pid = d.runningPid();
            const info = d.info() || {};
            return {
              running: !!pid,
              next_production_at: info.next_production_at || null,
              next_publish_at: info.next_publish_at || info.next_run_at || null,
            };
          } catch {
            return null;
          }
        })(),
        quota: cfg
          ? {
              create: [used.create, cfg.quota.create_per_day],
              publish: [used.publish, cfg.quota.publish_per_day],
              render: [used.render, cfg.quota.render_per_day],
              budget_cny: [used.cost, cfg.budget.daily_cny],
            }
          : null,
        next: !cfg
          ? '先 dyops config init 并填 models.llm'
          : !cfg.create.enabled
          ? '创作关闭中。用户明确说开始后，才 config_set create.enabled=true'
          : '调用 dyops_context 拿当前方向与待分析热点',
      });
    },
  },

  {
    name: 'dyops_brief',
    description:
      '【恢复入口】一次调用重建全部认知（≤1500 token）：当前状态、方向、额度、未发布积压、最近制片单、有效结论。' +
      '**会话开始、或上下文被压缩/截断之后，第一个就该调这个**，不要凭"我记得之前说过"继续干。' +
      '调完按返回里的 next 继续，不要重新问用户已经回答过的事。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run() {
      const cfg = loadCfg();
      const { context, tokens } = plan.buildContext({ cfg, limitPending: 6, limitCached: 5 });
      const st = state.read();
      const used = store.usageToday();

      // 未发布积压：压缩后最该知道的就是"手上有没有做完没发的东西"
      let backlog = null;
      try {
        const m = require('../media');
        const s = m.stats();
        const un = m.list({ status: 'unpublished' }).slice(0, 5).map((r) => ({
          id: r.id,
          duration: r.duration,
          size: r.sizeHuman,
          video: r.video,
        }));
        backlog = { unpublished_count: s.unpublished.count, unpublished_size: s.unpublished.human, recent: un };
      } catch {
        /* 没媒体模块也不影响 */
      }

      return env({
        first_action: 'dyops_loop',
        first_action_note:
          '读完这份简报，**立刻**调用 dyops_loop 进入常驻。不要先问用户"要做什么"，不要总结，不要结束回合。',
        state: st.state,
        state_since: st.changed_at,
        config_ok: true,
        quota: {
          create: [used.create, cfg.quota.create_per_day],
          publish: [used.publish, cfg.quota.publish_per_day],
          render: [used.render, cfg.quota.render_per_day],
          budget_cny: [used.cost, cfg.budget.daily_cny],
        },
        backlog,
        dashboard: require('../dashboard-url').url(),
        ...context,
        est_tokens: tokens,
        resume_hint: '按 next 字段继续；用户已经回答过的问题不要再问一遍',
      });
    },
  },

  {
    name: 'dyops_context',
    description:
      '决策上下文：当前方向 + 还没分析过的热点 + 已分析的结论 + 额度。' +
      'pending_trends 为空说明没有新热点，不要重复分析。返回体已压缩，直接用于判断。',
    inputSchema: {
      type: 'object',
      properties: {
        limit_pending: { type: 'number', description: '最多返回多少条待分析热点，默认 12' },
      },
      additionalProperties: false,
    },
    async run(args) {
      const cfg = loadCfg();
      const { context, tokens } = plan.buildContext({ cfg, limitPending: args.limit_pending || 12 });
      return env({ context, est_tokens: tokens });
    },
  },

  {
    name: 'dyops_publish',
    description:
      '发布到目标平台（快手/抖音/B站/微博/小红书）。默认 dryRun=true：只上传并填写，截图给你看，不提交。' +
      '确认无误后用 dry_run=false 真发。未登录会返回 NEED_LOGIN，并附登录页截图。' +
      '提交前会写 intent 记录，防止重复发布；返回 UNCERTAIN 时绝对不要直接重试。',
    inputSchema: {
      type: 'object',
      properties: {
        platform: { type: 'string', enum: ['kuaishou', 'douyin', 'bilibili', 'weibo', 'xiaohongshu'] },
        file: { type: 'string', description: '本地视频绝对路径' },
        title: { type: 'string' },
        desc: { type: 'string' },
        topics: { type: 'array', items: { type: 'string' } },
        dry_run: { type: 'boolean', description: '默认 true' },
        account: { type: 'string', description: '用哪个账号的 profile，默认 default' },
        order_id: { type: 'string', description: '关联的制片单，可选' },
      },
      required: ['platform', 'file'],
      additionalProperties: false,
    },
    async run(args) {
      const gate = state.guard();
      if (gate.blocked) return blocked(gate);

      const cfg = loadCfg();
      const used = store.usageToday();
      const dryRun = args.dry_run !== false;

      if (!dryRun && used.publish >= cfg.quota.publish_per_day) {
        return env(
          { code: 'QUOTA_EXCEEDED', which: 'publish_per_day', limit: cfg.quota.publish_per_day, used: used.publish },
          { ok: false }
        );
      }

      const { publish } = require('../publish');
      const r = await publish({
        platform: args.platform,
        accountId: args.account || 'default',
        file: args.file,
        title: args.title || '',
        desc: args.desc || '',
        topics: args.topics || [],
        dryRun,
      });

      if (r.ok && !r.dryRun) {
        store.logUsage({ kind: 'publish', cost_cny: 0, meta: { platform: args.platform, order: args.order_id } });
        if (args.order_id) {
          const o = store.loadOrder(args.order_id);
          if (o) {
            o.publish = { platform: args.platform, status: 'published', url: r.url, at: new Date().toISOString() };
            o.stage = 'published';
            o.next_action = 'wait_metrics';
            store.saveOrder(o);
          }
        }
      }

      return env({
        dry_run: !!r.dryRun,
        code: r.code || (r.ok ? 'OK' : 'FAILED'),
        message: r.message,
        url: r.url,
        submit_found: r.submitFound,
        filled: r.filled,
        run_dir: r.runDir,
        screenshots: r.screenshots,
        login_screenshot: r.loginScreenshot,
        note: !r.ok && r.code === 'NEED_LOGIN' ? `需要先扫码：dyops login --platform ${args.platform}` : undefined,
      });
    },
  },

  {
    name: 'dyops_platforms',
    description: '列出支持的发布平台及其发布页地址。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run() {
      const { PLATFORMS } = require('../platforms');
      return env({ platforms: PLATFORMS.map((p) => ({ id: p.id, name: p.name, url: p.publishUrl })) });
    },
  },

  {
    name: 'dyops_trend_fetch',
    description:
      '让采集器去目标平台拉热点/搜索（走本机 Chrome，受频率限制）。' +
      '这不是分析，只是取数；拿到后你自己判断。默认 6 小时内只允许拉一次，force=true 可强制。',
    inputSchema: {
      type: 'object',
      properties: {
        keywords: { type: 'array', items: { type: 'string' }, description: '额外搜索词，不传则用赛道词' },
        force: { type: 'boolean', description: '绕过最小间隔限制' },
        account: { type: 'string', description: '用哪个账号的 Chrome profile，默认 default' },
      },
      additionalProperties: false,
    },
    async run(args) {
      const cfg = loadCfg();
      const gateFile = p('trends', '.last_fetch.json');
      const minGap = parseDuration(cfg.netgate.min_interval.hot_board) || 6 * 3600000;
      let last = null;
      try {
        last = JSON.parse(fs.readFileSync(gateFile, 'utf8'));
      } catch {
        last = null;
      }
      if (last && !args.force && Date.now() - Date.parse(last.at) < minGap) {
        return env({
          skipped: true,
          reason: `距上次采集不到 ${Math.round(minGap / 3600000)} 小时`,
          next_allowed_at: new Date(Date.parse(last.at) + minGap).toISOString(),
          pool: store.activeTrends({ limit: 10 }).map((t) => ({ t: t.title, heat: t.heat })),
        });
      }

      const acct = args.account || (cfg.accounts[0] && cfg.accounts[0].id) || 'default';
      const errors = [];
      let added = 0;
      let updated = 0;
      const sources = [];

      const hot = collect.collectHot({ accountId: acct });
      for (const d of hot.detail) {
        sources.push(d);
        if (d.error) errors.push(`${d.label}: ${d.error}`);
      }
      // 多来源合并：同一条热点可能同时出现在抖音和微博，按 source+title 去重
      for (const row of hot.rows) {
        const r = store.upsertTrend({ source: row.source || 'hot', title: row.title, heat: row.heat });
        r.isNew ? added++ : updated++;
      }

      const keywords = args.keywords && args.keywords.length ? args.keywords : null;
      const kws = keywords || (cfg.strategy.niche.mode === 'fixed' ? cfg.strategy.niche.fixed : []);
      for (const kw of kws.slice(0, 2)) {
        const r = collect.collectSearch(kw, { accountId: acct });
        if (r.errors) errors.push(...r.errors.map((e) => `搜索「${kw}」: ${e}`));
        for (const row of r.rows) {
          const u = store.upsertTrend({ source: `search:${kw}`, title: row.title, heat: row.heat, url: row.url });
          u.isNew ? added++ : updated++;
        }
      }

      ensureDir(p('trends'));
      fs.writeFileSync(gateFile, JSON.stringify({ at: new Date().toISOString(), added, updated }), 'utf8');

      return env({
        added,
        updated,
        sources,
        errors: errors.slice(0, 4),
        pool_size: store.activeTrends({ limit: 500 }).length,
        next: added ? '调用 dyops_context 看待分析热点' : '没采到新热点，检查登录态或稍后再试',
      });
    },
  },

  {
    name: 'dyops_topic_commit',
    description:
      '把对热点的判断写回系统（这一步才是 LLM 分析，前面只是取数）。' +
      '每条给：hash 前缀(h)、相关度 0-100、角度、钩子、差异化、预估区间、风险。写回后会被缓存 6 小时，不要重复分析同一条。',
    inputSchema: {
      type: 'object',
      properties: {
        items: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              h: { type: 'string', description: '热点 hash 前缀（dyops_context 里给的 h）' },
              relevant: { type: 'number', description: '和当前赛道的相关度 0-100' },
              angle: { type: 'string', description: '具体切入角度，一句话' },
              hook: { type: 'string', description: '前 3 秒钩子句式' },
              diff: { type: 'string', description: '别人已经怎么做过，我的差异在哪' },
              est: { type: 'string', description: '播放预估区间，如 3k-8k' },
              risk: { type: 'string', description: '风险：蹭过头/敏感/同质化' },
            },
            required: ['h', 'relevant'],
          },
        },
      },
      required: ['items'],
      additionalProperties: false,
    },
    async run(args) {
      const cfg = loadCfg();
      const niche = nicheOf(cfg);
      const pool = store.activeTrends({ limit: 500 });
      const byPrefix = new Map(pool.map((t) => [t.hash.slice(0, 8), t]));
      const written = [];
      const missing = [];
      for (const it of args.items || []) {
        const t = byPrefix.get(String(it.h || '').slice(0, 8));
        if (!t) {
          missing.push(it.h);
          continue;
        }
        store.putAnalysis({
          hash: t.hash,
          niche,
          title: t.title,
          relevant: it.relevant,
          angle: it.angle || '',
          hook: it.hook || '',
          diff: it.diff || '',
          est: it.est || '',
          risk: it.risk || '',
        });
        written.push({ h: it.h, title: t.title, relevant: it.relevant });
      }
      return env({
        written: written.length,
        missing,
        next: written.length ? '调用 dyops_topic_pick 选一个开始做' : '一条都没写进去，检查 h 对不对',
      });
    },
  },

  {
    name: 'dyops_topic_pick',
    description:
      '从已分析的热点里选一个（数学选择，不是判断）：先按相关度过滤，再用 ε-greedy 选臂。' +
      '返回选题 + 归属的臂，后续复盘要按这个臂记分。',
    inputSchema: {
      type: 'object',
      properties: {
        min_relevant: { type: 'number', description: '相关度下限，默认取配置 min_relevance×100' },
      },
      additionalProperties: false,
    },
    async run(args) {
      const cfg = loadCfg();
      const niche = nicheOf(cfg);
      const minRel = args.min_relevant != null ? args.min_relevant : Math.round(cfg.strategy.min_relevance * 100);
      const analyses = store
        .listAnalyses({ limit: 40, niche })
        .filter((a) => a.relevant >= minRel)
        .sort((a, b) => b.relevant - a.relevant);
      if (!analyses.length) {
        return env({ picked: null, reason: `没有相关度 ≥ ${minRel} 的候选`, next: '先 dyops_trend_fetch + topic_commit' });
      }
      const choice = plan.pick({ niche, exploreRatio: cfg.strategy.explore_ratio });
      const chosen = analyses[0];
      return env({
        picked: { h: chosen.hash.slice(0, 8), title: chosen.title, angle: chosen.angle, hook: chosen.hook, est: chosen.est, risk: chosen.risk },
        arm: choice.arm,
        mode: choice.mode,
        candidates: analyses.length,
        next: '写剧本并渲染：可以自己写 scenes 后调 dyops_render',
      });
    },
  },

  {
    name: 'dyops_render',
    description:
      '渲染一条视频。场景数组每个可带 kicker/title/sub/vo/tags/seconds。' +
      'voice=true 会用 TTS 念 vo 并**按配音长度决定每屏时长**（台词驱动节奏）；' +
      'music: auto=优先曲库、没有就现场生成，generated=强制生成，none=不要。' +
      '**版式完全自己写**：传 html（完整 HTML 字符串）就按你的页面渲染，不套任何模板；' +
      '不传才用预制模板。HTML 契约见 docs/HTML.md：暴露 window.__seek(t) 与 window.__ready，' +
      '从 {{SCENES_JSON}} / {{DURATIONS}} 读内容（占位符会被替换）。不要默认黑底。' +
      '写文案前先读 docs/CUTTING.md。',
    inputSchema: {
      type: 'object',
      properties: {
        html: {
          type: 'string',
          description:
            '你自己的完整 HTML（1080×1920，含 window.__seek / window.__ready）。给了就用它，忽略 template',
        },
        html_path: { type: 'string', description: '也可以给本地 HTML 文件路径' },
        scenes: {
          type: 'array',
          description: '场景数组，2~8 个',
          items: {
            type: 'object',
            properties: {
              kicker: { type: 'string', description: '小字引言' },
              title: { type: 'string', description: '主标题，可用 <em> 高亮' },
              sub: { type: 'string', description: '副标题/字幕' },
              vo: { type: 'string', description: '口播台词。voice=true 时念这段，长度决定该屏时长' },
              tags: { type: 'array', items: { type: 'string' }, description: '只进发布描述，不进画面' },
              seconds: { type: 'number', description: '无配音时的固定秒数' },
            },
            required: ['title'],
          },
        },
        voice: { type: 'boolean', description: '是否配音，默认 false。只在场景有 vo 时才会念' },
        cast: { type: 'string', description: '配音角色名（见 dyops_voices）。不传则用该账号绑定的默认角色，保证系列内音色一致' },
        music: { type: 'string', enum: ['auto', 'generated', 'none'], description: '默认 auto' },
        music_file: { type: 'string', description: '指定本地音乐文件（优先于 auto）' },
        template: { type: 'string', description: '预制模板 id，见 dyops_templates。默认 paper（亮底纸感）；base-anim 是暗色，只在明确要暗色时用' },
        order_id: { type: 'string', description: '关联的制片单 id，可选' },
      },
      required: ['scenes'],
      additionalProperties: false,
    },
    async run(args) {
      const gate = state.guard();
      if (gate.blocked) return blocked(gate);

      // 内容红线：在花任何 token / 机器时间之前先拦
      const preCfg = loadCfg();
      const blockedTopic = require('../craft').checkForbidden(
        args.scenes || [],
        (preCfg.creation && preCfg.creation.forbidden_topics) || undefined
      );
      if (blockedTopic) {
        return env(
          { code: 'FORBIDDEN_TOPIC', error: blockedTopic.issues[0].msg, fix: blockedTopic.issues[0].fix },
          { ok: false }
        );
      }

      const cfg = loadCfg();
      const used = store.usageToday();
      if (used.render >= cfg.quota.render_per_day) {
        return env(
          { code: 'QUOTA_EXCEEDED', which: 'render_per_day', limit: cfg.quota.render_per_day, used: used.render },
          { ok: false }
        );
      }
      const scenes = (args.scenes || []).slice(0, 8);
      if (!scenes.length) return env({ error: 'scenes 不能为空' }, { ok: false });

      const musicMode = args.music || 'auto';
      let musicFile = args.music_file || null;
      if (musicMode === 'auto' && !musicFile) {
        const picked = require('../music').pick({ tags: ['calm', 'ambient'] });
        if (picked) musicFile = picked.path;
      }

      const outDir = p('media', `ord-${args.order_id || 'adhoc'}-${Date.now()}`);
      const { renderAnimated } = require('../render-anim');
      const out = await renderAnimated({
        scenes,
        outDir,
        fps: Math.min(30, Math.max(24, cfg.production.fps || 30)),
        voice: !!args.voice,
        castName: args.cast || null,
        templateId: args.template || 'paper',
        // 自己写的版式优先：给了 html / html_path 就不套模板
        customHtml: args.html
          ? String(args.html)
          : args.html_path
          ? require('fs').readFileSync(String(args.html_path), 'utf8')
          : null,
        music: musicMode !== 'none',
        musicFile,
        // 渲染途中每 15 帧查一次状态：用户一按暂停，这里立刻中断
        abortCheck: () => {
          const g = state.guard({ allowStopped: true });
          return g.blocked ? g.code : null;
        },
      });
      store.logUsage({ kind: 'render', cost_cny: 0, meta: { order: args.order_id, scenes: scenes.length } });

      // 登记成片库 + 按配置清理
      let pruned = null;
      try {
        const media = require('../media');
        media.record({
          dir: out.dir,
          duration: out.duration,
          template: out.template,
          voice: out.hasVoice,
          cast: out.persona && out.persona.name,
          music: out.musicSource,
        });
        const st = cfg.storage || {};
        if (st.auto_prune !== false) {
          pruned = media.prune({
            keepUnpublished: st.keep_unpublished != null ? st.keep_unpublished : 10,
            keepPublished: st.keep_published != null ? st.keep_published : 3,
          });
        }
      } catch {
        /* 清理失败不影响出片 */
      }

      if (args.order_id) {
        const o = store.loadOrder(args.order_id);
        if (o) {
          o.artifact = out.video;
          o.stage = 'rendered';
          o.next_action = 'review';
          o.audio = { voice: out.hasVoice, music: out.musicSource };
          o.scene_seconds = out.videoSeconds;
          // 自动审批：配了 auto 就当场批准，不需要人再点一次
          if (preCfg && preCfg.publish && preCfg.publish.approval === 'auto') {
            o.approval = 'approved';
            o.approved_at = new Date().toISOString();
            o.approved_by = 'auto';
          }
          store.saveOrder(o);
        }
      }

      return env({
        video: out.video,
        duration: out.duration,
        scene_seconds: out.videoSeconds,
        has_voice: out.hasVoice,
        music_source: out.musicSource,
        persona: out.persona,
        frames: out.frames,
        craft_review: (() => {
          const r = require('../craft').review(scenes, { platform: 'douyin', totalSeconds: out.duration });
          return { score: r.score, summary: r.summary, issues: r.issues.slice(0, 3) };
        })(),
        pruned: pruned && pruned.removed.length ? { removed: pruned.removed.length, freed: pruned.freedHuman } : null,
        note: out.hasVoice
          ? '已配音。每屏时长由台词长度决定，不是拍脑袋定的'
          : '没有配音。口播类内容建议 voice=true，否则平台容易判低质',
      });
    },
  },

  {
    name: 'dyops_craft',
    description:
      '剪辑技法库。action=search 按情境取做法（开头/节奏/字幕/声音/结尾/平台）；' +
      'action=list 看所有类别；action=review 给分镜打分并指出哪一屏违反了哪条技法。' +
      '写脚本前先 search，写完先 review，分数 < 65 就别渲染。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['search', 'list', 'review'] },
        query: { type: 'string', description: 'search 用：情境词，如「开头 抓人」「节奏 拖」' },
        k: { type: 'number', description: 'search 返回几条，默认 5' },
        platform: { type: 'string', description: 'review 用：douyin/kuaishou/xiaohongshu/bilibili' },
        scenes: {
          type: 'array',
          description: 'review 用：分镜数组，字段同 dyops_render',
          items: { type: 'object', properties: { title: { type: 'string' }, sub: { type: 'string' }, vo: { type: 'string' }, kicker: { type: 'string' } } },
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
    async run(args) {
      const craft = require('../craft');
      if (args.action === 'list') {
        return env({ categories: craft.list(), total: craft.KB.length });
      }
      if (args.action === 'search') {
        const r = craft.search(args.query || '', { k: args.k || 5 });
        return env({ hits: r.hits, total: r.total, next: r.hits.length ? '按 how 做，避开 avoid' : '换个词：开头 / 节奏 / 字幕 / 声音 / 结尾 / 平台' });
      }
      if (args.action === 'review') {
        const r = craft.review(args.scenes || [], { platform: args.platform || 'douyin' });
        return env({
          score: r.score,
          summary: r.summary,
          issues: r.issues,
          passed: r.passed,
          next: r.score >= 65 ? '可以渲染' : '先按 issues 改脚本，别急着渲染',
        });
      }
      return env({ error: 'action 必须是 search / list / review' }, { ok: false });
    },
  },

  {
    name: 'dyops_jianying',
    description:
      '导出剪映草稿。剪映没有 API，但可以生成它的工程草稿（draft）——' +
      '用户打开剪映就能看到完整时间轴（视频分段/标题/副标题/人声/BGM 各一条轨），再套模板、换曲、导出。' +
      '比"截图点界面"省 token 且稳定得多。action=doctor 检查环境，action=export 生成草稿。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['doctor', 'export'], description: '默认 doctor' },
        dir: { type: 'string', description: 'export 用：dyops_render 返回的目录（含 anim.html / video.mp4）' },
        name: { type: 'string', description: 'export 用：草稿名' },
      },
      additionalProperties: false,
    },
    async run(args) {
      const jy = require('../jianying');
      if ((args.action || 'doctor') === 'doctor') {
        const d = jy.defaultDraftDir();
        const b = jy.hasBridge();
        const w = jy.workingDraftDir();
        return env({
          jianying_installed: !!d.path,
          draft_dir: d.path,
          python_bridge: b.ok ? b.python : b.reason,
          write_target: w.dir,
          external: w.external,
          next: b.ok ? '可以 export' : '需要 pip install pyJianYingDraft',
        });
      }

      if (!args.dir) return env({ error: 'export 需要 dir' }, { ok: false });
      const fs = require('fs');
      const path = require('path');
      const anim = path.join(args.dir, 'anim.html');
      if (!fs.existsSync(anim)) return env({ error: `${args.dir} 不是渲染产物（缺 anim.html）` }, { ok: false });

      const html = fs.readFileSync(anim, 'utf8');
      const sm = /const SCENES = (\[[\s\S]*?\]);/.exec(html);
      const dm = /const DURATIONS = (\[[\s\S]*?\]);/.exec(html);
      if (!sm || !dm) return env({ error: 'anim.html 里找不到分镜数据' }, { ok: false });

      try {
        const r = jy.exportDraft({
          name: args.name || path.basename(args.dir),
          video: path.join(args.dir, 'video.mp4'),
          scenes: JSON.parse(sm[1]),
          durations: JSON.parse(dm[1]),
          duration: JSON.parse(dm[1]).reduce((a, b) => a + b, 0),
          voiceFile: path.join(args.dir, 'voice.wav'),
          musicFile: path.join(args.dir, 'music-src.wav'),
          fps: 30,
        });
        return env({ draft: r.draftDir, files: r.files, external: r.external, note: r.note });
      } catch (e) {
        return env({ error: e.message }, { ok: false });
      }
    },
  },

  {
    name: 'dyops_media',
    description:
      '成片库管理。action=list 看本地成片（带发布状态）；action=stats 看积压量；' +
      'action=prune 按状态分别保留最近 N 条；action=frames 只删中间帧；action=rm 删单条。' +
      '**重点看未发布积压**：keep_unpublished 控制没发出去的留几条，keep_published 控制发过的留几条。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'stats', 'prune', 'frames', 'rm'], description: '默认 list' },
        status: { type: 'string', enum: ['all', 'unpublished', 'published'], description: 'list/prune/frames 用' },
        keep: { type: 'number', description: 'frames 用：保留最近几条的帧' },
        keep_unpublished: { type: 'number', description: 'prune 用：未发布保留几条，默认 10' },
        keep_published: { type: 'number', description: 'prune 用：已发布保留几条，默认 3' },
        id: { type: 'string', description: 'rm 用：成片 id' },
        dry_run: { type: 'boolean', description: 'prune/frames 用：只预览' },
      },
      additionalProperties: false,
    },
    async run(args) {
      const media = require('../media');
      const action = args.action || 'list';

      if (action === 'stats') {
        const s = media.stats();
        return env({
          count: s.count,
          total: s.totalHuman,
          unpublished: s.unpublished,
          published: s.published,
          frames: s.framesHuman,
        });
      }

      if (action === 'list') {
        const status = args.status && args.status !== 'all' ? args.status : null;
        const rows = media.list({ status }).map(({ dir, ...r }) => r);
        return env({
          count: rows.length,
          unpublished: rows.filter((r) => r.status === 'unpublished').length,
          items: rows.slice(0, 30),
        });
      }

      if (action === 'prune') {
        const r = media.prune({
          keepUnpublished: args.keep_unpublished != null ? args.keep_unpublished : 10,
          keepPublished: args.keep_published != null ? args.keep_published : 3,
          dryRun: !!args.dry_run,
          status: args.status || 'all',
        });
        return env({
          dry_run: !!args.dry_run,
          removed: r.removed.slice(0, 20),
          freed: r.freedHuman,
          kept: { unpublished: r.keptUnpublished, published: r.keptPublished },
        });
      }

      if (action === 'frames') {
        const r = media.dropFrames({
          keepLast: args.keep != null ? args.keep : 3,
          dryRun: !!args.dry_run,
          status: args.status && args.status !== 'all' ? args.status : null,
        });
        return env({ freed: r.freedHuman, count: r.done.length, dry_run: !!args.dry_run });
      }

      if (action === 'rm') {
        if (!args.id) return env({ error: 'rm 需要 id（先 list 查）' }, { ok: false });
        try {
          const r = media.remove(args.id);
          return env({ removed: r.removed, freed: r.freedHuman });
        } catch (e) {
          return env({ error: e.message }, { ok: false });
        }
      }

      return env({ error: 'action 必须是 list/stats/prune/frames/rm' }, { ok: false });
    },
  },

  {
    name: 'dyops_cache',
    description:
      '本地缓存总览/清理。action=report 看四类占用（成片/浏览器配置/运行日志/草稿副本）；' +
      'action=clean 清理指定区域。**成片不要在这里删**，用 dyops_media。' +
      '清浏览器只会删 Cache 目录，Cookies 和登录态保留。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['report', 'clean'], description: '默认 report' },
        runs: { type: 'boolean', description: 'clean 用：清旧运行日志' },
        browser: { type: 'boolean', description: 'clean 用：清 Chrome 缓存（保留登录态）' },
        drafts: { type: 'boolean', description: 'clean 用：清剪映草稿副本' },
        days: { type: 'number', description: 'runs 用：只清超过 N 天的，默认 7' },
        dry_run: { type: 'boolean', description: 'clean 用：只预览' },
      },
      additionalProperties: false,
    },
    async run(args) {
      const cache = require('../cache');
      const action = args.action || 'report';
      if (action === 'report') {
        const r = cache.report();
        return env({ total: r.totalHuman, areas: r.areas, profiles: r.profiles });
      }
      if (action === 'clean') {
        const dryRun = !!args.dry_run;
        const out = {};
        if (args.runs) {
          const r = cache.cleanRuns({ days: args.days != null ? args.days : 7, dryRun });
          out.runs = { removed: r.removed, freed: r.freedHuman };
        }
        if (args.browser) {
          const r = cache.cleanBrowserCache({ dryRun });
          out.browser = { freed: r.freedHuman, dirs: r.targets };
        }
        if (args.drafts) {
          const r = cache.cleanDrafts({ dryRun });
          out.drafts = { freed: r.freedHuman };
        }
        if (!Object.keys(out).length) {
          return env({ error: 'clean 需要至少一个：runs / browser / drafts' }, { ok: false });
        }
        return env({ dry_run: dryRun, ...out });
      }
      return env({ error: 'action 必须是 report / clean' }, { ok: false });
    },
  },

  {
    name: 'dyops_preflight',
    description:
      '安装前环境扫描（只读）：系统、内置运行时能否执行（被杀软隔离会识别出来）、相关环境变量、' +
      '**旧数据**（~/.dyops 是否已有登录态/成片）、**已有安装冲突**（宿主配置里 dyops 指向了别处）、磁盘与写权限、' +
      '可选依赖（Python/剪映）、网络连通性。返回 verdict=ok/warn/blocked，blocked 时不要继续 install。',
    inputSchema: {
      type: 'object',
      properties: { skip_net: { type: 'boolean', description: '跳过网络探测，离线环境用' } },
      additionalProperties: false,
    },
    async run(args) {
      const r = await require('../preflight').scan({ skipNet: !!args.skip_net });
      return env({
        verdict: r.verdict,
        summary: r.summary,
        counts: r.counts,
        checks: r.checks,
        data_home: r.dataHome,
      });
    },
  },

  {
    name: 'dyops_capabilities',
    description:
      '查当前宿主支持什么（子代理/能否被外部唤起/是否支持视觉），并给出**降级阶梯**。' +
      '子代理不是 dyops 能装的——它是宿主的能力。检测到没有子代理时按 L2（CLI 独立会话）→ L3（单 agent 顺序扮演）降级，' +
      '**降级后必须告诉用户一次**，不要默默变慢或卡住。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run() {
      const cap = require('../capabilities');
      return env(cap.detect());
    },
  },

  {
    name: 'dyops_templates',
    description:
      '预制模板列表。**不要自己设计版式**——选一个模板，填内容就行。' +
      '不同模板视觉语言不同。默认 paper（暖白纸底+大字+底部字幕，适合绝大多数口播观点）；editorial 偏杂志书摘；base-anim 是暗色，只有明确要暗色时才用。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run() {
      const t = require('../templates');
      return env({ templates: t.list({ mode: 'anim' }) });
    },
  },

  {
    name: 'dyops_voices',
    description:
      '虚拟人物（配音角色）管理。一个人 = 名字 + 音色 + 语气，没有形象。' +
      'action=list 看人物与可用引擎；action=create 新建人物（可复用）；action=bind 把人物绑到账号。' +
      '**同系列必须复用同一个人物**，不要每条换音色。没有可用引擎时宁可不配音。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'create', 'bind', 'use'], description: '默认 list' },
        name: { type: 'string', description: 'create/bind/use 用：人物名（字母数字下划线）' },
        label: { type: 'string', description: 'create 用：中文名，如「老张」' },
        voice: { type: 'string', description: 'create 用：音色 id，如 Cherry / Ethan / zh-CN-YunxiNeural' },
        provider: { type: 'string', enum: ['dashscope', 'openai', 'edge'], description: 'create 用' },
        style: { type: 'string', description: 'create 用：语气描述，如「沉稳克制，句尾下沉」' },
        rate_pct: { type: 'number', description: 'create 用：语速百分比，负数更慢' },
        account: { type: 'string', description: 'bind 用：账号 id' },
      },
      additionalProperties: false,
    },
    async run(args) {
      const cast = require('../cast');
      const tts = require('../tts');
      const action = args.action || 'list';

      if (action === 'create') {
        try {
          const c = cast.create({
            name: args.name,
            label: args.label,
            voice: args.voice,
            provider: args.provider,
            style: args.style,
            rate_pct: args.rate_pct,
          });
          return env({ created: c, note: '以后用 cast:' + c.name + ' 就能复用它' });
        } catch (e) {
          return env({ error: e.message }, { ok: false });
        }
      }

      if (action === 'bind') {
        if (!args.account || !args.name) return env({ error: 'bind 需要 account 和 name' }, { ok: false });
        try {
          return env({ bound: cast.bindAccount(args.account, args.name) });
        } catch (e) {
          return env({ error: e.message }, { ok: false });
        }
      }

      if (action === 'use') {
        try {
          return env({ default: cast.setDefault(args.name) });
        } catch (e) {
          return env({ error: e.message }, { ok: false });
        }
      }

      const db = cast.load();
      return env({
        default: db.default,
        personas: Object.entries(cast.all()).map(([k, v]) => ({
          name: k,
          label: v.label,
          provider: v.provider,
          voice: v.voice,
          style: v.style || null,
          builtin: !!v.builtin,
        })),
        bindings: db.bindings || {},
        available_engines: tts.availableProviders(),
        advice: tts.availableProviders().includes('dashscope')
          ? '云端音色可用，优先 dashscope 人物（有情绪）'
          : '只有免费引擎。要更像真人，让用户配置：dyops secrets set dashscope',
      });
    },
  },

  {
    name: 'dyops_music_suggest',
    description:
      '选曲建议：返回本地曲库可用的曲目 + 当下热歌榜（只取曲名做参考，不下载音频）。' +
      '注意：热歌只能参考，实际音源必须来自曲库或平台内置曲库，直接抓音频会踩版权。',
    inputSchema: {
      type: 'object',
      properties: {
        style: { type: 'string', description: 'calm | warm | clean 或自定义标签' },
        limit: { type: 'number', description: '返回几首热歌，默认 8' },
      },
      additionalProperties: false,
    },
    async run(args) {
      const music = require('../music');
      const r = await music.suggest({
        style: args.style || 'calm',
        limit: args.limit || 8,
        tags: args.style ? [args.style] : [],
      });
      return env({
        local_pick: r.local_pick ? { title: r.local_pick.title, tags: r.local_pick.tags } : null,
        local_count: r.local_count,
        chart_top: r.chart_top,
        advice: r.advice,
        chart_error: r.chart_error,
      });
    },
  },

  {
    name: 'dyops_order_create',
    description: '建一张制片单（跨会话的状态载体）。被打回、跨天续做都靠它的 next_action 恢复。',
    inputSchema: {
      type: 'object',
      properties: {
        angle: { type: 'string' },
        hook: { type: 'string' },
        niche: { type: 'string' },
        arm: { type: 'string', description: '来自 topic_pick 的 arm' },
      },
      required: ['angle'],
      additionalProperties: false,
    },
    async run(args) {
      const cfg = loadCfg();
      const used = store.usageToday();
      if (used.create >= cfg.quota.create_per_day) {
        return env({ code: 'QUOTA_EXCEEDED', which: 'create_per_day', limit: cfg.quota.create_per_day, used: used.create }, { ok: false });
      }
      const id = `ord_${new Date().toISOString().slice(0, 10).replace(/-/g, '')}_${String(Date.now()).slice(-4)}`;
      const order = store.saveOrder({
        id,
        created_at: new Date().toISOString(),
        brief: { angle: args.angle, hook: args.hook || '', niche: args.niche || nicheOf(cfg) },
        arm: args.arm || null,
        stage: 'planned',
        attempts: [],
        best: null,
        revision_count: 0,
        budget_used: 0,
        publish: null,
        next_action: 'write_script',
      });
      store.logUsage({ kind: 'create', cost_cny: 0, meta: { order: id } });
      return env({ order_id: order.id, next: '写 scenes 后调 dyops_render（带上 order_id）' });
    },
  },

  {
    name: 'dyops_order_get',
    description: '读一张制片单的完整状态，包括 next_action 和历史版本。',
    inputSchema: { type: 'object', properties: { order_id: { type: 'string' } }, required: ['order_id'], additionalProperties: false },
    async run(args) {
      const o = store.loadOrder(args.order_id);
      if (!o) return env({ error: '没有这张制片单' }, { ok: false });
      return env({ order: o });
    },
  },

  {
    name: 'dyops_learn_commit',
    description:
      '写一条复盘结论。同一 scope+key 会覆盖旧的，不追加（保证记忆有界）。' +
      '证据少于 3 条时只会成为"假设"，不会影响策略。',
    inputSchema: {
      type: 'object',
      properties: {
        scope: { type: 'string', description: '如 template / hook / timing / niche' },
        key: { type: 'string', description: '同一维度下的具体对象' },
        claim: { type: 'string', description: '结论，一句话' },
        evidence_count: { type: 'number' },
        confidence: { type: 'number', description: '0~1' },
      },
      required: ['scope', 'key', 'claim'],
      additionalProperties: false,
    },
    async run(args) {
      const row = store.commitLearning({
        scope: args.scope,
        key: args.key,
        claim: args.claim,
        evidence_count: args.evidence_count || 1,
        confidence: args.confidence != null ? args.confidence : 0.3,
      });
      return env({ saved: row, note: row.status === 'strategy' ? '已升级为策略' : '样本不足，先当假设' });
    },
  },

  {
    name: 'dyops_niche',
    description:
      '赛道管理。action=list 看现状；action=add 添一条**你自己发现的**赛道（会记下来源和理由，' +
      '先进"候选"区，不直接影响选题权重）；action=promote 把候选转成正式赛道；action=remove 删除。' +
      '发现新方向时用它，而不是直接改 config —— 这样用户能看到你为什么要加。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'add', 'promote', 'remove'], description: '默认 list' },
        name: { type: 'string', description: '赛道名' },
        reason: { type: 'string', description: 'add 用：为什么值得做，一句话' },
        source: { type: 'string', description: 'add 用：从哪看到的（热点标题/来源）' },
        confidence: { type: 'number', description: 'add 用：0~1，你的把握' },
        target: { type: 'string', enum: ['fixed', 'mixed'], description: 'promote 用：升到哪个池子' },
      },
      additionalProperties: false,
    },
    async run(args) {
      const cfgmod = require('../config');
      const fs = require('fs');
      const yaml = require('../yaml');
      const file = cfgmod.configPath();
      const raw = yaml.parse(fs.readFileSync(file, 'utf8')) || {};
      raw.strategy = raw.strategy || {};
      raw.strategy.niche = raw.strategy.niche || {};
      const n = raw.strategy.niche;
      n.fixed = n.fixed || [];
      n.mixed = n.mixed || [];
      n.discovered = n.discovered || [];
      n.weights = n.weights || {};

      const save = () => {
        fs.writeFileSync(file, yaml.stringify(raw), 'utf8');
      };

      const action = args.action || 'list';
      if (action === 'list') {
        return env({
          mode: n.mode || 'fixed',
          fixed: n.fixed,
          mixed: n.mixed,
          discovered: n.discovered,
          auto_manage: !!n.auto_manage,
          max_active: n.max_active || 5,
          auto_promote: !!n.auto_promote,
          weights: n.weights,
        });
      }

      if (action === 'auto') {
        // 立刻按热度整理一次（候选超阈值的自动转正，掉队的退回候选）
        const r = require('../niche-auto').maintain({ force: true });
        return env(r);
      }

      if (action === 'add') {
        const name = String(args.name || '').trim();
        if (!name) return env({ error: 'add 需要 name' }, { ok: false });
        if (n.fixed.includes(name) || n.mixed.includes(name)) {
          return env({ code: 'EXISTS', name, msg: '这个赛道已经在用了' }, { ok: false });
        }
        if (n.discovered.some((d) => d.name === name)) {
          return env({ code: 'EXISTS', name, msg: '候选里已经有了' }, { ok: false });
        }
        const rec = {
          name,
          reason: String(args.reason || '').slice(0, 200),
          source: String(args.source || '').slice(0, 120),
          confidence: args.confidence != null ? Number(args.confidence) : 0.3,
          at: new Date().toISOString(),
        };
        n.discovered.push(rec);
        save();
        return env({ added: rec, discovered_count: n.discovered.length, hint: '等你或用户采纳（dyops_niche promote）' });
      }

      if (action === 'promote') {
        const name = String(args.name || '').trim();
        const idx = n.discovered.findIndex((d) => d.name === name);
        if (idx < 0) return env({ error: `候选里没有 ${name}` }, { ok: false });
        const target = args.target === 'mixed' ? 'mixed' : 'fixed';
        n.discovered.splice(idx, 1);
        if (!n[target].includes(name)) n[target].push(name);
        save();
        return env({ promoted: name, target, [target]: n[target] });
      }

      if (action === 'remove') {
        const name = String(args.name || '').trim();
        n.discovered = n.discovered.filter((d) => d.name !== name);
        n.fixed = n.fixed.filter((x) => x !== name);
        n.mixed = n.mixed.filter((x) => x !== name);
        delete n.weights[name];
        save();
        return env({ removed: name });
      }

      return env({ error: 'action 必须是 list/add/promote/remove' }, { ok: false });
    },
  },

  {
    name: 'dyops_config_get',
    description: '读一个配置项，点路径，如 quota.publish_per_day。',
    inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false },
    async run(args) {
      const cfg = loadCfg();
      const v = cfgmod.getPath(cfg, args.path);
      if (v === undefined) return env({ error: `没有这个配置项：${args.path}` }, { ok: false });
      return env({ path: args.path, value: v });
    },
  },

  {
    name: 'dyops_config_set',
    description:
      '改一个配置项。只会改允许改的项；配额类字段会被拒（防止 agent 给自己放权）。' +
      '改完立即生效，不需要重启。',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string' }, value: { description: '字符串/数字/布尔，按 JSON 传' } },
      required: ['path', 'value'],
      additionalProperties: false,
    },
    async run(args) {
      const FORBIDDEN = /^quota\.|^budget\.daily_cny$|^budget\.per_clip_cny$/;
      if (FORBIDDEN.test(args.path)) {
        return env(
          { code: 'FORBIDDEN', msg: '配额与预算只能由用户改，agent 无权修改。让用户自己改 config.yaml 或看板。' },
          { ok: false }
        );
      }
      const raw = cfgmod.load().raw || {};
      cfgmod.setPath(raw, args.path, args.value);
      const merged = cfgmod.deepMerge(cfgmod.DEFAULTS, raw);
      const { errors } = cfgmod.validate(merged);
      if (errors.length) {
        return env({ code: 'INVALID', errors: errors.slice(0, 5) }, { ok: false });
      }
      cfgmod.save(raw);
      return env({ path: args.path, value: args.value, note: '已生效' });
    },
  },

  {
    name: 'dyops_dashboard',
    description:
      '获取本地看板地址。action=info（默认）只返回地址，**不启动服务、不打开浏览器、不改运行状态**；' +
      'action=open 才会拉起来并开浏览器。' +
      '注意：不要把"继续"当成"启动系统"——继续 = 回到 dyops_loop，不要动 state。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['open', 'info'], description: '默认 open' },
      },
      additionalProperties: false,
    },
    async run(args) {
      const dash = require('../dashboard-url');
      const action = args.action || 'info';
      if (action === 'open') {
        const r = await dash.ensure({ open: true });
        return env({ url: r.url, started: r.started, opened: true });
      }
      // info：只报地址，不启动、不开浏览器、不改状态
      const url = dash.url();
      if (url) return env({ url, running: true, opened: false });
      const r = await dash.ensure({ open: false });
      return env({ url: r.url, running: !!r.url, opened: false, started: r.started });
    },
  },

  {
    name: 'dyops_ping',
    description:
      '轻量心跳：立刻返回当前状态，不做阻塞。适合宿主限制单次调用时长、或你只想确认状态时使用。' +
      '**它和 dyops_gate 一样会写心跳**，但不会替你等——等还是要用 dyops_gate。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run() {
      const st = state.read();
      require('../heartbeat').beat({ gate: st.state, mode: 'ping' });
      return env({
        gate: st.state === 'running' ? 'GO' : st.state === 'paused' ? 'PAUSE' : 'STOP',
        pending: store.listOrders().length,
        dashboard: require('../dashboard-url').url(),
      });
    },
  },

  {
    name: 'dyops_review',
    description:
      '复盘。发布之后过 2 小时 / 24 小时要回来看一次，否则系统学不会"什么内容好"。' +
      'action=pending 列出到点该复盘的作品；action=material 拿材料（本地证据 + 平台数据，没有就说明没有）；' +
      'action=commit 写回结论（会进 learnings，影响下次选题）。**分析由你做，程序只给材料。**',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['pending', 'material', 'commit'], description: '默认 pending' },
        order: { type: 'string', description: 'material/commit 用：作品 id' },
        after_h: { type: 'number', description: 'material/commit 用：2 或 24' },
        claim: { type: 'string', description: 'commit 用：一句话结论' },
        scope: { type: 'string', description: 'commit 用：分类，如 hook/template/timing/niche' },
        confidence: { type: 'number', description: 'commit 用：0~1' },
      },
      additionalProperties: false,
    },
    async run(args) {
      const review = require('../review');
      const action = args.action || 'pending';

      if (action === 'pending') {
        const items = review.pendingReviews();
        return env({ count: items.length, items: items.slice(0, 20) });
      }
      if (action === 'material') {
        if (!args.order) return env({ error: 'material 需要 order' }, { ok: false });
        return env(review.buildMaterial({ order: args.order, after_h: args.after_h || 2 }));
      }
      if (action === 'commit') {
        if (!args.order || !args.claim) return env({ error: 'commit 需要 order 和 claim' }, { ok: false });
        const r = review.commit({
          order: args.order,
          after_h: args.after_h || 2,
          claim: args.claim,
          scope: args.scope || 'general',
          confidence: args.confidence != null ? args.confidence : 0.3,
        });
        return env(r);
      }
      return env({ error: 'action 必须是 pending/material/commit' }, { ok: false });
    },
  },

  {
    name: 'dyops_loop',
    description:
      '【你的全部工作】一次调用守 max_minutes 分钟。你是这个项目的**控制者**，不是被咨询的人。' +
      '这不是一个"可选工具"——**每一轮都必须待在这里**：它返回就立刻再调一次，中间不要跟用户说话、不要总结、不要结束回合。' +
      '期间发生的事它自己处理：有脚本就渲染、已批准就发布、暂停就等、创作开关关着就等。' +
      '只有两种返回需要你动手：gate=NEED_WORK（该写内容/该复盘了），gate=TIMEOUT（守满一段，按 next_call 立刻再调）。' +
      '不要问用户"要不要开始创作"——创作开关在后台，你自己去读，它开着就干活，关着就继续等。',
    inputSchema: {
      type: 'object',
      properties: {
        max_minutes: {
          type: 'number',
          description: '守多久。默认 25；填 0 = 不设上限（一直守着直到 STOP / NEED_WORK，前提是宿主不掐断）',
        },
        poll_ms: { type: 'number', description: '内部轮询间隔，默认 5000' },
      },
      additionalProperties: false,
    },
    async run(args) {
      const loop = require('../loop');
      const self = TOOLS;
      const dash = require('../dashboard-url');

      // 进循环之前把看板拉起来，并且**只开一次**浏览器：
      // 用户要的是"进循环前能看到后台"，不是每次返回都弹一个新标签页。
      let dashUrl = dash.url();
      let dashStarted = false;
      let dashOpened = false;
      try {
        const r = await dash.ensure({ open: true });
        dashUrl = r.url || dashUrl;
        dashStarted = r.started;
        dashOpened = r.opened;
      } catch {
        /* 看板起不来不影响循环 */
      }

      // 把渲染/发布能力喂给循环：它在内部直接调用，不产生额外模型回合
      const renderFn = async (o) => {
        const r = await TOOLS.find((t) => t.name === 'dyops_render').run({
          scenes: o.scenes,
          voice: o.audio ? !!o.audio.voice : false,
          cast: o.cast || undefined,
          template: o.template || undefined,
          order_id: o.id,
        });
        return { ok: r.ok, video: r.ok ? r.data.video : null };
      };
      const publishFn = async (o) => {
        const r = await TOOLS.find((t) => t.name === 'dyops_publish').run({
          platform: o.platform || 'kuaishou',
          file: o.artifact,
          desc: o.desc || '',
          topics: o.topics || [],
          dry_run: false,
          order_id: o.id,
        });
        return { ok: r.ok, url: r.ok ? r.data.url : null };
      };

      const out = await loop.runLoop({
        max_minutes: args.max_minutes,
        poll_ms: args.poll_ms,
        renderFn,
        publishFn,
      });

      const g = out.gate;
      const st0 = state.read().state;
      return {
        ok: g !== 'STOP',
        data: {
          ...out,
          role: 'orchestrator',
          dashboard: dashUrl || require('../dashboard-url').url(),
          dashboard_started: dashStarted,
          dashboard_opened: dashOpened,
          dashboard_hint: dashUrl ? `把地址告诉用户：${dashUrl}` : '看板没起来，先跑 start.cmd serve',
          // 明确告诉模型：这一趟没有动过运行状态，别自作主张 start / pause
          state_unchanged: true,
          state_now: st0,
        },
        flow: {
          paused: g === 'TIMEOUT',
          stop: g === 'STOP',
          backend: 'up',
          next: g === 'STOP' ? 'stop' : g === 'NEED_WORK' ? 'continue' : 'loop',
          ...(g === 'STOP' ? {} : { must_call: 'dyops_loop' }),
        },
      };
    },
  },

  {
    name: 'dyops_gate',
    description:
      '【主循环】阻塞等待，直到状态变化或超时。返回 GO / PAUSE / TIMEOUT / STOP / BACKEND_DOWN。' +
      '**每做完一件事就立刻再调它一次**，这是你唯一的等待方式——不要用 sleep、不要问用户、不要空转。' +
      '它会在内部轮询并替你写心跳，你不需要自己做定时器。' +
      'GO=有活干；PAUSE/TIMEOUT=原样再调一次（不要说话）；STOP=结束本轮；BACKEND_DOWN=调 dyops_ensure_backend。',
    inputSchema: {
      type: 'object',
      properties: {
        timeout_s: { type: 'number', description: '最长阻塞秒数，默认 45。宿主限制单次调用时长时用更小的值' },
        poll_ms: { type: 'number', description: '内部轮询间隔毫秒，默认 3000' },
      },
      additionalProperties: false,
    },
    async run(args) {
      const timeoutS = args.timeout_s || 45;
      const pollMs = args.poll_ms || 3000;
      const deadline = Date.now() + timeoutS * 1000;
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const heartbeat = require('../heartbeat');
      const dash = require('../dashboard-url');

      /** 现在有没有"真活"：scripted 待渲染 / 已批准待发布 */
      const actionable = () => {
        try {
          const orders = store.listOrders() || [];
          return orders.filter(
            (o) =>
              (o.stage === 'scripted' && Array.isArray(o.scenes) && o.scenes.length) ||
              (o.stage === 'rendered' && o.approval === 'approved')
          ).length;
        } catch {
          return 0;
        }
      };

      /** 下一次该干活的时间（开工或投放），没有就 null */
      const nextSlotAt = () => {
        try {
          const d = require('../daemon');
          const info = d.info() || {};
          const cands = [info.next_production_at, info.next_publish_at]
            .map((x) => (x ? Date.parse(x) : NaN))
            .filter((n) => Number.isFinite(n) && n > Date.now());
          return cands.length ? Math.min(...cands) : null;
        } catch {
          return null;
        }
      };

      for (;;) {
        let st;
        try {
          if (!fs.existsSync(state.FILE())) throw new Error('state.json 不存在');
          st = state.read();
        } catch (e) {
          return {
            ok: false,
            data: { gate: 'BACKEND_DOWN', error: e.message },
            flow: { paused: false, stop: false, backend: 'down', next: 'heal' },
          };
        }

        // 心跳由**工具**写，不是模型写：模型只需要等，不需要每几秒醒来一次
        heartbeat.beat({ gate: st.state, mode: 'gate' });

        if (st.state === 'stopped') {
          heartbeat.beat({ gate: 'stopped', mode: 'gate', offline: true });
          return { ok: true, data: { gate: 'STOP', state: st.state, reason: st.reason }, flow: flow(st) };
        }

        if (st.state === 'running') {
          const todo = actionable();
          if (todo > 0) {
            return {
              ok: true,
              data: { gate: 'GO', state: st.state, actionable: todo, dashboard: dash.url() },
              flow: flow(st),
            };
          }
          // 运行中但没有活：**在工具里睡到下一个时间点或超时**，不要把空转甩给模型
          const slot = nextSlotAt();
          if (slot && slot > Date.now()) {
            const waitMs = Math.min(pollMs, Math.max(0, deadline - Date.now()));
            if (Date.now() >= deadline) {
              return {
                ok: true,
                data: {
                  gate: 'TIMEOUT',
                  state: st.state,
                  waited_s: timeoutS,
                  waiting_for: 'schedule',
                  next_at: new Date(slot).toISOString(),
                  dashboard: dash.url(),
                },
                flow: { paused: false, stop: false, backend: 'up', next: 'gate' },
              };
            }
            await sleep(waitMs);
            continue;
          }
        }

        if (Date.now() >= deadline) {
          // 停在这个状态上等满整个超时，说明它确实是"暂停"，不是"没动静"
          const g = st.state === 'paused' ? 'PAUSE' : 'TIMEOUT';
          return {
            ok: true,
            data: {
              gate: g,
              state: st.state,
              waited_s: timeoutS,
              waiting_for: st.state === 'paused' ? 'paused' : 'idle',
              dashboard: dash.url(),
            },
            flow: { paused: true, stop: false, backend: 'up', next: 'gate' },
          };
        }
        await sleep(Math.min(pollMs, Math.max(0, deadline - Date.now())));
      }
    },
  },

  {
    name: 'dyops_ensure_backend',
    description: '后端不可达时调一次：检查 state 文件、初始化数据目录。仍失败就告诉用户并停止。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run() {
      try {
        ensureDir(p());
        state.ensure();
        return env({ ok: true, repaired: true, state_file: state.FILE() });
      } catch (e) {
        return env({ error: e.message }, { ok: false });
      }
    },
  },
];

module.exports = { TOOLS };
