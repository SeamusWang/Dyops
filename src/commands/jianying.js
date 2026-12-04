'use strict';
/**
 * jianying —— 导出剪映草稿。
 *
 *   dyops jianying doctor              看剪映/python/pyJianYingDraft 是否就绪
 *   dyops jianying from <media-dir>    把某次渲染结果导成剪映草稿
 */
const fs = require('fs');
const path = require('path');
const { log } = require('../util');
const jy = require('../jianying');

function arg(args, name, dflt = null) {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return dflt;
  const v = args[i + 1];
  return v && !v.startsWith('--') ? v : true;
}

function doctor() {
  log.title('剪映草稿环境');
  const d = jy.defaultDraftDir();
  log.info(`  剪映草稿目录  ${d.path || '未找到（剪映没装？）'}`);
  if (!d.path) for (const c of d.candidates) log.dim(`    候选：${c}`);

  const b = jy.hasBridge();
  log.info(`  Python 桥接  ${b.ok ? '✓ ' + b.python : '✗ ' + b.reason}`);

  const w = jy.workingDraftDir();
  log.info(`  实际写入位置  ${w.dir}${w.external ? '（就是剪映目录）' : '（剪映未安装，先放这里）'}`);
  if (!b.ok) {
    log.info('\n  装一下：pip install pyJianYingDraft');
    return 1;
  }
  return 0;
}

function fromDir(dir, name) {
  const anim = path.join(dir, 'anim.html');
  if (!fs.existsSync(anim)) {
    log.err(`${dir} 不像一次渲染产物（缺 anim.html）`);
    return 1;
  }
  const video = path.join(dir, 'video.mp4');
  const voice = path.join(dir, 'voice.wav');
  const music = fs.existsSync(path.join(dir, 'music-src.wav'))
    ? path.join(dir, 'music-src.wav')
    : path.join(dir, 'music.wav');

  // 从 anim.html 里把分镜读回来（buildHtml 注入了 SCENES 和 DURATIONS）
  const html = fs.readFileSync(anim, 'utf8');
  const sm = /const SCENES = (\[[\s\S]*?\]);/.exec(html);
  const dm = /const DURATIONS = (\[[\s\S]*?\]);/.exec(html);
  if (!sm || !dm) {
    log.err('anim.html 里找不到 SCENES / DURATIONS，无法还原时间轴');
    return 1;
  }
  const scenes = JSON.parse(sm[1]);
  const durations = JSON.parse(dm[1]);

  try {
    const r = jy.exportDraft({
      name: name || path.basename(dir),
      video: fs.existsSync(video) ? video : null,
      scenes,
      durations,
      duration: durations.reduce((a, b) => a + b, 0),
      voiceFile: fs.existsSync(voice) ? voice : null,
      musicFile: fs.existsSync(music) ? music : null,
      coverDir: path.join(dir, 'frames'),
      fps: 30,
    });
    log.ok(`草稿已生成：${r.draftDir}`);
    for (const f of r.files) log.dim(`    ${f}`);
    log.info('');
    log.info(r.note);
    return 0;
  } catch (e) {
    log.err(e.message);
    return 1;
  }
}

async function main(args) {
  const sub = args[0] || 'doctor';
  if (sub === 'doctor') return doctor();
  if (sub === 'from') {
    const dir = args[1];
    if (!dir) return log.err('用法：dyops jianying from <渲染产物目录> [--name 草稿名]'), 1;
    return fromDir(dir, arg(args, 'name', null));
  }
  if (sub === 'env') return doctor();
  log.info('用法：dyops jianying <doctor|from>');
  return 1;
}

module.exports = { main };
