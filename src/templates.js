'use strict';
/**
 * 预制模板（预制件）。
 *
 * 为什么不做"操作剪辑软件"：那要截图+点击，每个动作都烧 token，
 * 而且模型对版式没有稳定审美，做出来不如预设。
 * 正确做法是——**把审美固化成模板**，agent 只负责选模板和填内容。
 *
 * 每个模板 = templates/<id>/{template.html, schema.json}
 * template.html 必须暴露：
 *   window.__seek(t)  按时间参数渲染某一帧
 *   window.__ready    构建完成
 * 并接受注入变量：{{SCENES_JSON}} / {{DURATIONS}} / {{FPS}} / {{DURATION}}
 */
const fs = require('fs');
const path = require('path');
const { PROJECT_ROOT } = require('./util');

const DIR = path.join(PROJECT_ROOT, 'templates');

function list({ mode = 'anim' } = {}) {
  if (!fs.existsSync(DIR)) return [];
  return fs
    .readdirSync(DIR)
    .filter((d) => fs.existsSync(path.join(DIR, d, 'schema.json')))
    .map((d) => {
      const schema = JSON.parse(fs.readFileSync(path.join(DIR, d, 'schema.json'), 'utf8'));
      return {
        id: schema.id || d,
        name: schema.name,
        description: schema.description,
        mode: schema.mode || 'anim',
        size: schema.size || [1080, 1920],
        fps: schema.fps || 15,
        tags: schema.tags || [],
      };
    })
    .filter((t) => !mode || t.mode === mode);
}

function get(id) {
  const all = list({ mode: null });
  if (!id) {
    // 默认模板：schema 里标了 default 的那个，否则 paper（亮底），最后才退回第一个
    const anims = all.filter((t) => t.mode === 'anim');
    if (!anims.length) throw new Error('没有可用模板');
    const marked = anims.find((t) => {
      try {
        return JSON.parse(fs.readFileSync(path.join(DIR, t.id, 'schema.json'), 'utf8')).default === true;
      } catch {
        return false;
      }
    });
    return marked || anims.find((t) => t.id === 'paper') || anims[0];
  }
  const found = all.find((t) => t.id === id);
  if (!found) throw new Error(`没有这个模板：${id}（可用：${all.map((t) => t.id).join(' / ')}）`);
  return found;
}

function dirOf(id) {
  return path.join(DIR, id);
}

function loadHtml(id) {
  return fs.readFileSync(path.join(dirOf(id), 'template.html'), 'utf8');
}

module.exports = { list, get, loadHtml, dirOf, DIR };
