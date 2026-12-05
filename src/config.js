'use strict';
/**
 * 配置加载、默认值合并、校验、原子写。
 *
 * 单一真相：<DYOPS_HOME>/config.yaml
 * 写入规则：读版本 → 改 → 写临时文件 → rename → 版本 +1
 */
const fs = require('fs');
const path = require('path');
const yaml = require('./yaml');
const { p, readJson, writeAtomic, ensureDir, log } = require('./util');

const PLATFORMS = ['douyin', 'shipinhao', 'xiaohongshu', 'bilibili'];

const DEFAULTS = {
  accounts: [],
  create: {
    enabled: false,
    auto_start_session: false,
  },
  strategy: {
    niche: {
      mode: 'fixed',
      fixed: [],
      mixed: [],
      weights: {},
      // 自动管理：按热度维持最多 max_active 个正式赛道；
      // 候选超过阈值就自动转正，掉出前 N 的退回候选。
      // 探索（explore_ratio）单独算，不占名额。
      auto_manage: false,
      max_active: 5,
      auto_promote: false,
      // agent 自己发现的赛道：{name, reason, source, at, confidence}
      discovered: [],
    },
    explore_ratio: 0.35,
    max_same_template_streak: 2,
    max_same_hook_streak: 3,
    min_relevance: 0.55,
  },
  models: {
    llm: { allow: [], default: null, fallback: [], api_key_env: null },
    tts: { engine: 'auto', voice: 'zh-CN-YunxiNeural', rate_pct: -4, fallback_without_voice: true },
    image: { allow: [], default: null },
    video_gen: { allow: [], default: null },
    asr: { allow: ['local-whisper'], default: 'local-whisper', model: 'small' },
  },
  production: {
    mode: 'auto',
    resolution: [1080, 1920],
    fps: 30,
    max_versions: 3,
    ai_label: true,
  },
  quota: {
    create_per_day: 2,
    publish_per_day: 2,
    publish_per_hour: 1,
    render_per_day: 6,
    concurrent_orders: 1,
    concurrent_subagents: 3,
    session_max_minutes: 240,
    task_max_minutes: 30,
  },
  budget: {
    daily_cny: 20,
    monthly_cny: 400,
    per_clip_cny: 3,
    categories: { llm: 8, video_gen: 10, tts: 1, image: 1 },
    on_exceed: 'downgrade',
  },
  creation: {
    // html    = 用 HTML/CSS 排版渲染（本地、可复现、零边际成本）
    // video   = 调视频模型出片段（贵、慢，画面更强）
    // auto    = 有可用视频模型就用，没有自动退回 html
    mode: 'auto',
    // 允许二创：拿已有素材重新剪
    allow_remix: true,
    // 内容红线：命中直接拒绝创作，不给「优化一下」的空间
    forbidden_topics: ['政治', '国家领导人', '党政机关', '国旗国徽', '民族宗教', '涉政事件', '军事冲突', '领土争议'],
    max_seconds: 60,
  },
  schedule: {
    mode: 'window',
    count_per_day: 2,
    // 投放时间窗（真正对外发布的时间）
    daily_windows: ['18:30-19:20'],
    // 制作时间窗：投放前 prep_hours 小时开始做，允许轻微超时
    prep_hours: 3,
    prep_grace_minutes: 30,
    // 制作窗口留空时按 prep_hours 自动倒推
    create_windows: [],
    // 多账号/多平台的投放模式
    //   sync  = 全部平台同时发
    //   random= 从平台里随机挑一个
    //   group = 组内同步、组间随机
    publish_mode: 'random',
    groups: [['kuaishou']],
    silent_hours: ['00:00-08:00'],
    jitter_minutes: 8,
    misfire_policy: 'run_once',
  },
  publish: {
    approval: 'manual',
    dry_run_first: true,
    retry: { max_attempts: 3, backoff: [30, 120, 480], max_elapsed_min: 15 },
    breakers: {
      account_consecutive_failures: 2,
      account_cooldown_hours: 12,
      global_consecutive_failures: 5,
    },
  },
  netgate: {
    global_qps: 0.2,
    budget_per_day: 300,
    jitter: 0.25,
    quiet_hours: ['00:00-08:00'],
    min_interval: {
      hot_board: '6h',
      search: '30m',
      own_works: '1h',
      video_stats: '2h',
      competitor: '12h',
      publish: '2h',
    },
  },
  platforms: {
    douyin: { ratio: '9:16', max_s: 180, title_max: 30, topics_max: 5, ai_label: 'required' },
    shipinhao: { ratio: '9:16', max_s: 60, title_max: 16, ai_label: 'required' },
    xiaohongshu: { ratio: '3:4', max_s: 300, title_max: 20, cover_text: true },
    bilibili: { ratio: '16:9', max_s: 600, title_max: 80 },
  },
  web: { bind: '127.0.0.1', port: 0, token: 'auto' },
  storage: {
    auto_prune: true,
    keep_unpublished: 10, // 没发的保留得多一些，可能还要发
    keep_published: 3, // 发过的平台已有副本，本地可以少留
    frames_keep_last: 5,
  },
  runtime: { headless: false, chrome_channel: 'chrome', log_level: 'info' },
};

function isPlainObject(v) {
  return v && typeof v === 'object' && !Array.isArray(v);
}

function deepMerge(base, over) {
  if (!isPlainObject(base) || !isPlainObject(over)) return over === undefined ? base : over;
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) {
    if (v === undefined) continue;
    if (isPlainObject(v) && isPlainObject(base[k])) out[k] = deepMerge(base[k], v);
    else out[k] = v;
  }
  return out;
}

function configPath() {
  return p('config.yaml');
}

function exists() {
  return fs.existsSync(configPath());
}

function loadRaw() {
  const f = configPath();
  if (!fs.existsSync(f)) return null;
  return yaml.parse(fs.readFileSync(f, 'utf8'));
}

/** 返回 {config, raw, ok, errors, warnings} */
function load() {
  const raw = loadRaw();
  const cfg = deepMerge(DEFAULTS, raw || {});
  const { errors, warnings } = validate(cfg);
  return { config: cfg, raw, ok: errors.length === 0, errors, warnings };
}

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/;
const RATIO_RE = /^\d{1,2}:\d{1,2}$/;

function validate(cfg) {
  const errors = [];
  const warnings = [];
  const E = (pathStr, msg) => errors.push({ path: pathStr, msg });
  const W = (pathStr, msg) => warnings.push({ path: pathStr, msg });

  // accounts
  if (!Array.isArray(cfg.accounts) || cfg.accounts.length === 0) {
    W('accounts', '还没有账号。跑 `dyops login` 添加第一个账号。');
  } else {
    cfg.accounts.forEach((a, i) => {
      if (!a || !a.id) E(`accounts[${i}].id`, '缺少 id');
      if (a && !PLATFORMS.includes(a.platform)) {
        E(`accounts[${i}].platform`, `必须是 ${PLATFORMS.join(' / ')} 之一`);
      }
    });
    const ids = cfg.accounts.map((a) => a && a.id).filter(Boolean);
    if (new Set(ids).size !== ids.length) E('accounts', '账号 id 有重复');
  }

  // strategy
  const niche = cfg.strategy.niche;
  if (!['fixed', 'mixed', 'auto'].includes(niche.mode)) {
    E('strategy.niche.mode', '必须是 fixed / mixed / auto');
  }
  if (niche.mode === 'fixed' && (!niche.fixed || niche.fixed.length === 0)) {
    E('strategy.niche.fixed', 'mode=fixed 时必须至少填一个赛道');
  }
  if (niche.mode === 'mixed' && (!niche.mixed || niche.mixed.length < 2)) {
    E('strategy.niche.mixed', 'mode=mixed 时需要至少两个赛道');
  }
  const er = cfg.strategy.explore_ratio;
  if (typeof er !== 'number' || er < 0 || er > 1) E('strategy.explore_ratio', '必须在 0~1 之间');
  const mr = cfg.strategy.min_relevance;
  if (typeof mr !== 'number' || mr < 0 || mr > 1) E('strategy.min_relevance', '必须在 0~1 之间');

  // models
  const llm = cfg.models.llm;
  if (!Array.isArray(llm.allow) || llm.allow.length === 0) {
    E('models.llm.allow', 'LLM 是必选项，至少要有一个模型');
  } else if (llm.default && !llm.allow.includes(llm.default)) {
    E('models.llm.default', `默认模型 "${llm.default}" 不在 allow 列表里`);
  }
  // 不再要求用户配环境变量：模型 key 由 agent 宿主自己管理，
  // dyops 侧需要 key 的地方（TTS）走 secrets 命令，不进环境变量。
  const vg = cfg.models.video_gen;
  if (vg.default && (!Array.isArray(vg.allow) || !vg.allow.includes(vg.default))) {
    E('models.video_gen.default', '默认视频模型不在 allow 列表里');
  }
  const tts = cfg.models.tts;
  if (tts.provider && !['auto', 'dashscope', 'openai', 'edge', 'none'].includes(tts.provider)) {
    E('models.tts.provider', '必须是 dashscope / openai / edge / auto / none');
  }

  // production
  const res = cfg.production.resolution;
  if (!Array.isArray(res) || res.length !== 2 || res.some((n) => typeof n !== 'number' || n <= 0)) {
    E('production.resolution', '必须是 [宽, 高]，两个正整数');
  }
  if (cfg.production.fps < 1 || cfg.production.fps > 120) E('production.fps', '必须在 1~120');
  if (cfg.production.max_versions < 1 || cfg.production.max_versions > 5) {
    E('production.max_versions', '必须在 1~5（超过 3 不建议）');
  }

  // quota
  const q = cfg.quota;
  const positive = ['create_per_day', 'publish_per_day', 'publish_per_hour', 'render_per_day'];
  positive.forEach((k) => {
    if (!Number.isInteger(q[k]) || q[k] < 1) E(`quota.${k}`, '必须是 >= 1 的整数');
  });
  if (q.publish_per_day > q.create_per_day) {
    W('quota.publish_per_day', '发布上限大于创作上限，可能发不出去');
  }
  if (q.publish_per_hour > q.publish_per_day) {
    E('quota.publish_per_hour', '每小时上限不能大于每日上限');
  }
  if (q.publish_per_day > 3) {
    W('quota.publish_per_day', '日更超过 3 条，账号风险明显上升');
  }
  if (q.concurrent_subagents < 1 || q.concurrent_subagents > 8) {
    E('quota.concurrent_subagents', '必须在 1~8');
  }

  // budget
  if (!(cfg.budget.daily_cny > 0)) E('budget.daily_cny', '必须大于 0');
  if (!(cfg.budget.per_clip_cny > 0)) E('budget.per_clip_cny', '必须大于 0');
  if (cfg.budget.per_clip_cny > cfg.budget.daily_cny) {
    E('budget.per_clip_cny', '单条上限不能大于日上限');
  }
  if (!['block', 'downgrade', 'warn'].includes(cfg.budget.on_exceed)) {
    E('budget.on_exceed', '必须是 block / downgrade / warn');
  }
  const catSum = Object.values(cfg.budget.categories || {}).reduce((a, b) => a + (Number(b) || 0), 0);
  if (catSum > cfg.budget.daily_cny * 1.0001) {
    W('budget.categories', `分类额度合计 ${catSum} 大于日上限 ${cfg.budget.daily_cny}`);
  }

  // schedule
  if (!['interval', 'window', 'learned'].includes(cfg.schedule.mode)) {
    E('schedule.mode', '必须是 interval / window / learned');
  }
  const checkWindows = (arr, key) => {
    if (!Array.isArray(arr)) return;
    arr.forEach((w, i) => {
      if (typeof w !== 'string' || !TIME_RE.test(w)) {
        E(`schedule.${key}[${i}]`, `时间窗格式应为 HH:MM-HH:MM，收到 "${w}"`);
        return;
      }
      const m = TIME_RE.exec(w);
      const a = +m[1] * 60 + +m[2];
      const b = +m[3] * 60 + +m[4];
      if (b <= a) E(`schedule.${key}[${i}]`, '结束时间必须晚于开始时间');
    });
  };
  checkWindows(cfg.schedule.daily_windows, 'daily_windows');
  checkWindows(cfg.schedule.create_windows, 'create_windows');
  checkWindows(cfg.schedule.silent_hours, 'silent_hours');
  if (cfg.create.enabled && (!cfg.schedule.daily_windows || cfg.schedule.daily_windows.length === 0)) {
    E('schedule.daily_windows', '开启创作时至少需要一个发布窗口');
  }
  if (!['run_once', 'skip'].includes(cfg.schedule.misfire_policy)) {
    E('schedule.misfire_policy', '必须是 run_once / skip');
  }

  // publish
  if (!['manual', 'auto'].includes(cfg.publish.approval)) {
    E('publish.approval', '必须是 manual / auto');
  }
  if (cfg.publish.approval === 'auto') {
    W('publish.approval', '自动发布已开启。出问题时代价很高，建议先用 manual 跑几天。');
  }
  const rt = cfg.publish.retry;
  if (!Number.isInteger(rt.max_attempts) || rt.max_attempts < 1 || rt.max_attempts > 5) {
    E('publish.retry.max_attempts', '必须在 1~5');
  }

  // platforms
  for (const [name, prof] of Object.entries(cfg.platforms || {})) {
    if (!RATIO_RE.test(String(prof.ratio))) E(`platforms.${name}.ratio`, '比例格式应为 9:16 这种');
  }

  // runtime
  if (cfg.runtime.headless) {
    W('runtime.headless', '无头模式几乎必然触发滑块验证，建议保持 false');
  }

  // netgate
  if (!(cfg.netgate.global_qps > 0)) E('netgate.global_qps', '必须大于 0');
  if (cfg.netgate.global_qps > 1) {
    W('netgate.global_qps', '每秒超过 1 个请求，容易被判为机器人');
  }

  return { errors, warnings };
}

function save(cfg) {
  // 只写回非默认值，保持文件可读
  const body = dump(cfg, 0);
  writeAtomic(configPath(), body + '\n');
}

function dump(value, indent, key) {
  const pad = '  '.repeat(indent);
  const Y = (v) => {
    if (v === null || v === undefined) return 'null';
    if (typeof v === 'boolean') return String(v);
    if (typeof v === 'number') return String(v);
    if (Array.isArray(v)) return '[' + v.map(Y).join(', ') + ']';
    if (typeof v === 'object') {
      const inner = Object.entries(v)
        .map(([k, val]) => `${k}: ${Y(val)}`)
        .join(', ');
      return `{ ${inner} }`;
    }
    const s = String(v);
    if (s === '' || /[:#\[\]{}]/.test(s) || /^\s|\s$/.test(s)) return JSON.stringify(s);
    return s;
  };
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    let out = '';
    for (const [k, v] of Object.entries(value)) {
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        out += `${pad}${k}:\n${dump(v, indent + 1)}`;
      } else {
        out += `${pad}${k}: ${Y(v)}\n`;
      }
    }
    return out;
  }
  return `${pad}${Y(value)}\n`;
}

/** 取一个点路径的值，如 quota.publish_per_day */
function getPath(obj, dotted) {
  return dotted.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

function setPath(obj, dotted, value) {
  const parts = dotted.split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!isPlainObject(cur[parts[i]])) cur[parts[i]] = {};
    cur = cur[parts[i]];
  }
  cur[parts[parts.length - 1]] = value;
}

module.exports = {
  DEFAULTS,
  PLATFORMS,
  configPath,
  exists,
  load,
  validate,
  save,
  dump,
  deepMerge,
  getPath,
  setPath,
};
