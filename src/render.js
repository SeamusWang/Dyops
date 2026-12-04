'use strict';
/**
 * 渲染层：场景 JSON → HTML → 逐场景截图 → ffmpeg 合成 mp4。
 *
 * 依赖只有本机 Chrome 和 ffmpeg，不引任何 npm 包。
 * 缺其中任何一个都降级：仍产出 storyboard.html 和已截到的帧。
 */
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { ensureDir, run, which, humanSize } = require('./util');
const { findChrome } = require('./collect');

const TEMPLATE_DIR = path.join(__dirname, '..', 'templates', 'base-quote');

function loadTemplate(dir = TEMPLATE_DIR) {
  return {
    dir,
    html: fs.readFileSync(path.join(dir, 'template.html'), 'utf8'),
    schema: JSON.parse(fs.readFileSync(path.join(dir, 'schema.json'), 'utf8')),
  };
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function fill(html, vars) {
  let out = html;
  for (const [k, v] of Object.entries(vars)) {
    const val = Array.isArray(v) ? v.map((t) => `<span class="tag">${escapeHtml(t)}</span>`).join('') : String(v);
    out = out.split(`{{${k}}}`).join(val);
  }
  return out;
}

function screenshot(chrome, htmlFile, outPng, size) {
  const args = [
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--force-device-scale-factor=1',
    `--window-size=${size[0]},${size[1]}`,
    `--screenshot=${outPng}`,
    pathToFileURL(htmlFile).href,
  ];
  const r = run(chrome, args, { timeout: 60000 });
  if (!fs.existsSync(outPng)) {
    throw new Error(`截图失败：${(r.stderr || '').split('\n').slice(-2).join(' ').trim() || '未知原因'}`);
  }
}

function encodeVideo(frames, seconds, outMp4, fps) {
  const listFile = path.join(path.dirname(frames[0]), 'concat.txt');
  const lines = [];
  frames.forEach((f, i) => {
    lines.push(`file '${f.replace(/\\/g, '/')}'`);
    lines.push(`duration ${seconds[i]}`);
  });
  lines.push(`file '${frames[frames.length - 1].replace(/\\/g, '/')}'`);
  fs.writeFileSync(listFile, lines.join('\n') + '\n', 'utf8');

  const r = run(
    'ffmpeg',
    ['-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-r', String(fps), '-pix_fmt', 'yuv420p',
     '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-movflags', '+faststart', outMp4],
    { timeout: 300000 }
  );
  if (!fs.existsSync(outMp4)) throw new Error((r.stderr || 'ffmpeg 失败').split('\n').slice(-3).join(' '));
}

function writeStoryboard(scenes, dir, size) {
  const cards = scenes
    .map(
      (s, i) => `<div class="card"><div class="idx">${i + 1}</div>
      <div class="kicker">${escapeHtml(s.kicker || '')}</div>
      <div class="title">${String(s.title || '').replace(/<\/?em>/g, '')}</div>
      <div class="sub">${escapeHtml(s.sub || '')}</div>
      <div class="tags">${(s.tags || []).join(' ')}</div>
      <div class="meta">${s.seconds || 3}s</div></div>`
    )
    .join('');
  const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>dyops 分镜预览</title>
<style>
 body{margin:0;background:#0f1115;color:#e6e9ef;font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;padding:32px}
 h1{font-size:18px;font-weight:500;margin:0 0 4px}
 .hint{color:#8b93a3;font-size:13px;margin-bottom:24px}
 .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:16px}
 .card{background:#171a21;border:1px solid #252a34;border-radius:10px;padding:18px;position:relative;min-height:150px}
 .idx{position:absolute;top:12px;right:14px;color:#39404f;font-family:monospace;font-size:12px}
 .kicker{color:#4f8cff;font-size:12px;letter-spacing:1px;margin-bottom:10px}
 .title{font-size:20px;font-weight:700;line-height:1.3;margin-bottom:10px}
 .sub{color:#8b93a3;font-size:13px;line-height:1.6}
 .tags{margin-top:12px;color:#5b6272;font-size:11px}
 .meta{position:absolute;bottom:12px;right:14px;color:#39404f;font-size:11px;font-family:monospace}
</style></head><body>
<h1>dyops 分镜预览</h1>
<div class="hint">${scenes.length} 个场景 · ${size[0]}×${size[1]} · 这是降级预览，生成 mp4 需要 Chrome + ffmpeg</div>
<div class="grid">${cards}</div></body></html>`;
  const f = path.join(dir, 'storyboard.html');
  fs.writeFileSync(f, html, 'utf8');
  return f;
}

/**
 * 主入口。
 * @returns {frames, mp4, storyboard, skipped:[{reason}]}
 */
function renderScenes({ scenes, outDir, size, fps, onProgress = () => {} }) {
  const tpl = loadTemplate();
  const dims = size || tpl.schema.size || [1080, 1920];
  const rate = fps || tpl.schema.fps || 30;
  const dir = outDir;
  ensureDir(dir);
  const framesDir = path.join(dir, 'frames');
  ensureDir(framesDir);

  // 1. 场景 HTML
  const htmlFiles = scenes.map((s, i) => {
    const html = fill(tpl.html, {
      EYEBROW: s.eyebrow || 'dyops',
      KICKER: s.kicker || '',
      TITLE: s.title || '',
      SUB: s.sub || '',
      TAGS: s.tags || [],
      PROGRESS: s.progress != null ? s.progress : Math.round(((i + 1) / scenes.length) * 100),
      FOOTER_LEFT: s.footerLeft || `0${i + 1} / 0${scenes.length}`,
    });
    const f = path.join(dir, `scene-${String(i + 1).padStart(2, '0')}.html`);
    fs.writeFileSync(f, html, 'utf8');
    return f;
  });

  const storyboard = writeStoryboard(scenes, dir, dims);
  const out = { dir, frames: [], mp4: null, storyboard, skipped: [] };

  // 2. 截图
  const chrome = findChrome();
  if (!chrome) {
    out.skipped.push({ reason: 'no_chrome', msg: '没找到 Chrome，只生成了分镜预览' });
    return out;
  }
  for (let i = 0; i < htmlFiles.length; i++) {
    const png = path.join(framesDir, `frame-${String(i + 1).padStart(3, '0')}.png`);
    onProgress({ phase: 'screenshot', i: i + 1, total: htmlFiles.length });
    screenshot(chrome, htmlFiles[i], png, dims);
    out.frames.push(png);
  }

  // 3. 合成
  if (!which('ffmpeg')) {
    out.skipped.push({ reason: 'no_ffmpeg', msg: '没找到 ffmpeg，只生成了帧和分镜' });
    return out;
  }
  const mp4 = path.join(dir, 'video.mp4');
  onProgress({ phase: 'encode' });
  encodeVideo(out.frames, scenes.map((s) => s.seconds || 3), mp4, rate);
  out.mp4 = mp4;
  out.sizeBytes = fs.statSync(mp4).size;
  out.sizeHuman = humanSize(out.sizeBytes);
  return out;
}

module.exports = { renderScenes, loadTemplate, fill, escapeHtml, writeStoryboard, TEMPLATE_DIR };
