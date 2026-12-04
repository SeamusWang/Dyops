'use strict';
/**
 * 采集器：用本机 Chrome 的 --dump-dom 抓渲染后的 DOM，再从中抽数据。
 *
 * 为什么不用 Playwright：为了零依赖。为什么不用裸 fetch：
 * 抖音 Web 接口要 a_bogus 签名，页面里自己签，所以必须让浏览器去访问，
 * 拿渲染后的 DOM 是最省事、也最不容易失效的做法。
 *
 * 局限（必须知道）：
 *  - 依赖抖音页面结构，改版就要修解析器
 *  - 搜索结果需要登录态，热榜部分公开
 *  - 只能拿到"榜单/列表"，拿不到逐帧分析
 */
const fs = require('fs');
const path = require('path');
const { p, ensureDir, run, log } = require('./util');

function findChrome() {
  const c = [];
  if (process.platform === 'win32') {
    for (const base of [process.env['PROGRAMFILES'], process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA]) {
      if (!base) continue;
      c.push(path.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'));
      c.push(path.join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
    }
  } else if (process.platform === 'darwin') {
    c.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
    c.push('/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge');
  } else {
    c.push('/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser');
  }
  for (const f of c) if (f && fs.existsSync(f)) return f;
  return null;
}

function profileDir(accountId = 'default') {
  const dir = p('accounts', accountId, 'chrome-profile');
  ensureDir(dir);
  return dir;
}

/**
 * 用 Chrome 打开 URL，等 JS 跑完，返回渲染后的 DOM。
 * 复用账号 profile，这样登录态是共享的。
 */
function dumpDom(url, { accountId = 'default', budgetMs = 8000, timeoutMs = 45000 } = {}) {
  const chrome = findChrome();
  if (!chrome) throw new Error('没有找到 Chrome，无法采集。跑 dyops doctor 看缺什么。');

  const profile = profileDir(accountId);
  const args = [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-dev-shm-usage',
    `--user-data-dir=${profile}`,
    `--virtual-time-budget=${budgetMs}`,
    '--dump-dom',
    url,
  ];
  const r = run(chrome, args, { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 });
  const html = r.stdout || '';
  if (!html) {
    const hint = (r.stderr || '').split('\n').filter((l) => l.trim()).slice(-2).join(' ');
    throw new Error(`页面没有返回内容${hint ? `（${hint}）` : ''}。可能是 profile 被正在运行的 Chrome 占用。`);
  }
  return html;
}

/* ────────────────── 解析 ────────────────── */

/** 从文本里截一个平衡的 JSON 对象（"key":{...}） */
function extractBalanced(text, startIdx) {
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = startIdx; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return text.slice(startIdx, i + 1);
    }
  }
  return null;
}

function tryRouterData(html) {
  const m = /_ROUTER_DATA\s*=\s*\{/.exec(html);
  if (!m) return null;
  const start = m.index + m[0].length - 1;
  const raw = extractBalanced(html, start);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** 兜底：从 DOM 里抠出 ("word"/"sentence"/"desc" 之类的热点词) */
function regexTitles(html) {
  const out = [];
  const re = /"(?:word|sentence|title|desc|hot_word)"\s*:\s*"((?:[^"\\]|\\.){2,60})"/g;
  let m;
  while ((m = re.exec(html))) {
    const s = m[1].replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\"/g, '"');
    if (s && !/^https?:/.test(s)) out.push(s);
  }
  return [...new Set(out)];
}

/**
 * 解析热榜。返回 [{title, heat}]。
 * 抖音热榜数据在页面 JSON 里，字段名会变，所以多路尝试。
 */
function parseHotBoard(html) {
  const rows = [];
  const data = tryRouterData(html);
  const pushItem = (t, heat) => {
    if (!t || typeof t !== 'string') return;
    const title = t.trim();
    if (title.length < 2 || title.length > 80) return;
    rows.push({ title, heat: Number(heat) || 0 });
  };

  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach(walk);
    const looksLikeWord = node.word || node.sentence || node.hot_word;
    if (looksLikeWord) pushItem(looksLikeWord, node.hot_value || node.hot_score || node.view_count);
    for (const v of Object.values(node)) if (v && typeof v === 'object') walk(v);
  };
  if (data) walk(data);

  if (!rows.length) {
    for (const t of regexTitles(html)) pushItem(t, 0);
  }

  const seen = new Set();
  return rows.filter((r) => {
    if (seen.has(r.title)) return false;
    seen.add(r.title);
    return true;
  });
}

/** 解析搜索结果，返回 [{title, heat, url}] */
function parseSearchResults(html) {
  const data = tryRouterData(html);
  const out = [];
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach(walk);
    if (node.aweme_id && (node.desc || node.preview_title)) {
      out.push({
        title: String(node.desc || node.preview_title).slice(0, 80),
        heat: Number(node.statistics && node.statistics.digg_count) || 0,
        url: `https://www.douyin.com/video/${node.aweme_id}`,
      });
    }
    for (const v of Object.values(node)) if (v && typeof v === 'object') walk(v);
  };
  if (data) walk(data);
  return out;
}

/**
 * 解析微博热搜（公开、无需登录、结构稳定）。
 * 实测 2026-04：s.weibo.com/top/summary 里 #pl_top_realtimehot 的 td-02 中 <a> 文本即标题。
 */
function parseWeiboHot(html) {
  const out = [];
  const block = html.split('pl_top_realtimehot')[1] || '';
  const re = /<td class="td-02">\s*<a[^>]*>([\s\S]*?)<\/a>([\s\S]{0,200}?)<\/td>/g;
  let m;
  while ((m = re.exec(block))) {
    const title = m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    if (!title || title.length < 2 || title.length > 80) continue;
    const heatM = /<span>\s*([\d.]+)\s*万?\s*<\/span>/.exec(m[2]);
    const heat = heatM ? Math.round(parseFloat(heatM[1]) * (m[2].includes('万') ? 10000 : 1)) : 0;
    out.push({ title, heat });
  }
  return out;
}

/* ────────────────── 对外 ────────────────── */

const HOT_SOURCES = [
  { id: 'douyin', label: '抖音热榜', url: 'https://www.douyin.com/hot', parse: parseHotBoard },
  { id: 'weibo', label: '微博热搜', url: 'https://s.weibo.com/top/summary', parse: parseWeiboHot },
];

/**
 * 依次尝试各来源，任一拿到就继续汇总（不是"第一个成功就停"，
 * 因为多来源交叉能让选题判断更准）。
 * 返回 { rows, detail:[{source,label,count,error}] }
 */
function collectHot({ accountId = 'default', sources = ['douyin', 'weibo'] } = {}) {
  const rows = [];
  const detail = [];
  for (const id of sources) {
    const src = HOT_SOURCES.find((s) => s.id === id);
    if (!src) continue;
    try {
      const html = dumpDom(src.url, { accountId });
      const parsed = src.parse(html);
      if (parsed.length) {
        rows.push(...parsed.map((r) => ({ ...r, source: src.id })));
        detail.push({ source: src.id, label: src.label, count: parsed.length });
      } else {
        detail.push({ source: src.id, label: src.label, count: 0, error: '页面结构变了或需要登录' });
      }
    } catch (e) {
      detail.push({ source: src.id, label: src.label, count: 0, error: e.message });
    }
  }
  return { rows, detail };
}

function collectSearch(keyword, { accountId = 'default' } = {}) {
  const url = `https://www.douyin.com/search/${encodeURIComponent(keyword)}?type=video`;
  try {
    const html = dumpDom(url, { accountId });
    const rows = parseSearchResults(html);
    return { rows, source: `douyin:search:${keyword}`, url, errors: rows.length ? [] : ['解析不到作品（可能需要登录）'] };
  } catch (e) {
    return { rows: [], source: `douyin:search:${keyword}`, errors: [e.message] };
  }
}

module.exports = {
  findChrome,
  profileDir,
  dumpDom,
  parseHotBoard,
  parseWeiboHot,
  parseSearchResults,
  collectHot,
  collectSearch,
  HOT_SOURCES,
};
