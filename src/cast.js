'use strict';
/**
 * 虚拟人物（角色）。
 *
 * 一个"人"= 名字 + 音色 + 语气。没有形象。
 * 它解决的是"同一个账号听起来应该是同一个人在说话"——
 * 而不是每条视频随机换一个 TTS 音色。
 *
 * 创作 agent 可以自己创建人物、复用人物，也可以这条不用配音。
 * 人物是**持久资产**，存在 cast.json 里，跨视频、跨会话都在。
 */
const { p, readJson, writeJson, nowIso } = require('./util');

const FILE = () => p('cast.json');

const PRESETS = {
  narrator: {
    label: '旁白·沉稳',
    provider: 'dashscope',
    model: 'qwen3-tts-flash',
    voice: 'Cherry',
    rate_pct: -4,
    style: '沉稳克制，像纪录片旁白，句尾下沉，不要上扬',
    builtin: true,
  },
  lively: {
    label: '口播·轻快',
    provider: 'dashscope',
    model: 'qwen3-tts-flash',
    voice: 'Ethan',
    rate_pct: 4,
    style: '轻快有精神，像跟朋友聊天，重点词稍微加重',
    builtin: true,
  },
  warm: {
    label: '情绪·温暖',
    provider: 'dashscope',
    model: 'qwen3-tts-flash',
    voice: 'Serena',
    rate_pct: -8,
    style: '温暖、放慢，带一点气声，适合讲故事和情绪段落',
    builtin: true,
  },
  news: {
    label: '播报·专业',
    provider: 'dashscope',
    model: 'qwen3-tts-flash',
    voice: 'Cherry',
    rate_pct: 2,
    style: '新闻播报腔，清晰有力，句间停顿干脆',
    builtin: true,
  },
  free_male: {
    label: '免费·云希男声',
    provider: 'edge',
    voice: 'zh-CN-YunxiNeural',
    rate_pct: -4,
    builtin: true,
  },
  free_female: {
    label: '免费·晓晓女声',
    provider: 'edge',
    voice: 'zh-CN-XiaoxiaoNeural',
    rate_pct: -4,
    builtin: true,
  },
};

function load() {
  const raw = readJson(FILE(), null);
  return raw || { default: 'narrator', personas: {}, bindings: {}, accounts: {} };
}

function save(db) {
  writeJson(FILE(), { ...db, updated_at: nowIso() });
}

/** 所有人物：内置 + 自定义 */
function all() {
  const db = load();
  return { ...PRESETS, ...(db.personas || {}) };
}

/** 只列自定义人物（agent 创建的） */
function custom() {
  const db = load();
  return db.personas || {};
}

function resolve(name) {
  const db = load();
  const key = name || db.default || 'narrator';
  const personas = all();
  const persona = personas[key];
  if (persona) return { name: key, ...persona };
  const fallback = personas[db.default] || PRESETS.narrator;
  return { name: db.default || 'narrator', ...fallback, fallback: true };
}

/** 取某个账号固定使用的人物 */
function forAccount(accountId) {
  const db = load();
  const name = (db.bindings && db.bindings[accountId]) || db.default || 'narrator';
  return resolve(name);
}

function bindAccount(accountId, personaName) {
  const db = load();
  if (!all()[personaName]) throw new Error(`没有这个人物：${personaName}`);
  db.bindings = db.bindings || {};
  db.bindings[accountId] = personaName;
  save(db);
  return { accountId, character: personaName };
}

function setDefault(personaName) {
  const db = load();
  if (!all()[personaName]) throw new Error(`没有这个人物：${personaName}`);
  db.default = personaName;
  save(db);
  return { default: personaName };
}

/**
 * 创建/更新一个人物。名字唯一，重复创建等于改属性。
 * @param {object} def {name, label, provider, voice, model, style, rate_pct, notes}
 */
function create(def) {
  const name = String(def.name || '').trim();
  if (!name) throw new Error('人物需要一个名字');
  if (!/^[a-zA-Z0-9_-]{2,24}$/.test(name)) {
    throw new Error('名字只能用字母/数字/下划线，2~24 位（方便在命令里引用）');
  }
  if (!def.voice) throw new Error('人物需要指定音色（voice）');
  if (!['dashscope', 'openai', 'edge'].includes(def.provider || 'dashscope')) {
    throw new Error('provider 只能是 dashscope / openai / edge');
  }

  const db = load();
  db.personas = db.personas || {};
  const prev = db.personas[name] || {};
  db.personas[name] = {
    ...prev,
    label: def.label || prev.label || name,
    provider: def.provider || prev.provider || 'dashscope',
    model: def.model || prev.model || undefined,
    voice: def.voice,
    rate_pct: def.rate_pct != null ? def.rate_pct : prev.rate_pct != null ? prev.rate_pct : -4,
    style: def.style || prev.style || '',
    notes: def.notes || prev.notes || '',
    created_at: prev.created_at || nowIso(),
    updated_at: nowIso(),
    builtin: false,
  };
  save(db);
  return { name, ...db.personas[name] };
}

function remove(name) {
  const db = load();
  if (!db.personas || !db.personas[name]) return false;
  delete db.personas[name];
  save(db);
  return true;
}

module.exports = { PRESETS, all, custom, load, resolve, forAccount, bindAccount, setDefault, create, remove };
