'use strict';
/**
 * render —— 演示渲染。
 *
 *   --demo          动态文字 + 背景音乐（默认）
 *   --demo --static 旧的静帧卡片版（快，用来对比）
 *   --fps N         帧率，默认 12（越高越顺，渲染越慢）
 *   --music <style> calm | warm | clean，或 --no-music
 */
const { p, ensureDir, log, ts } = require('../util');
const { renderScenes } = require('../render');
const { renderAnimated } = require('../render-anim');

const DEMO_SCENES = [
  {
    kicker: '剪了三个月',
    title: '问题不在<em>手速</em>',
    sub: '你只是删得不够狠。',
    vo: '剪了三个月还是没人看？问题多半不在手速。',
    tags: ['#剪辑', '#创作'],
  },
  {
    kicker: '第一条',
    title: '删掉<em>一半</em>空镜',
    sub: '完播从 12% 到 31%。',
    vo: '我把空镜删了一半，完播从百分之十二涨到百分之三十一。',
    tags: ['#剪辑'],
  },
  {
    kicker: '第二条',
    title: '前 3 秒别铺垫',
    sub: '第一句就说结论。',
    vo: '开头别铺垫。第一句话就把结论说出来。',
    tags: ['#钩子'],
  },
  {
    kicker: '所以',
    title: '先剪<em>一条</em>能看完的',
    sub: '再谈日更。',
    vo: '先剪一条你自己愿意看完的，再谈日更。',
    tags: ['#方法论'],
  },
];

function argVal(args, name, dflt) {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return dflt;
  const v = args[i + 1];
  return v && !v.startsWith('--') ? v : dflt;
}

async function main(args) {
  if (!args.includes('--demo')) {
    log.err('用法：node bin/dyops.js render --demo [--static] [--fps 12] [--no-music] [--html 你的.html]');
    return 1;
  }

  // 暂停时一律不渲染；停止状态允许人工试渲染（装环境要用）
  const gate = require('../state').guard({ allowStopped: true });
  if (gate.blocked) {
    log.err(gate.message);
    return 1;
  }

  const staticMode = args.includes('--static');
  const fps = Number(argVal(args, 'fps', 30));
  const wantVoice = args.includes('--voice');
  const noMusic = args.includes('--no-music');
  const style = argVal(args, 'music', 'calm');
  const explicitMusic = argVal(args, 'music-file', null);
  const templateId = argVal(args, 'template', 'paper');
  // 完全自己写版式：--html <文件> 用你自己的 HTML，不套任何模板
  const htmlPath = argVal(args, 'html', null) || argVal(args, 'html-file', null);
  const customHtml = htmlPath ? require('fs').readFileSync(htmlPath, 'utf8') : null;
  const castName = argVal(args, 'cast', null);
  const dir = p('media', `demo-${ts()}`);
  ensureDir(dir);

  if (staticMode) {
    log.title('演示渲染（静帧卡片）');
    log.dim('模板 base-quote · 4 场景 · 1080×1920');
    try {
      const out = renderScenes({
        scenes: DEMO_SCENES.map((s) => ({ ...s, seconds: 3, footerLeft: '' })),
        outDir: dir,
        onProgress: ({ phase, i, total }) => {
          if (phase === 'screenshot') process.stdout.write(`\r  截图 ${i}/${total} …`);
          if (phase === 'encode') process.stdout.write('\r  ffmpeg 合成中 …        ');
        },
      });
      process.stdout.write('\r');
      log.ok(`${out.frames} 帧已截取`);
      if (out.mp4) log.ok(`视频 ${out.mp4} (${out.sizeHuman})`);
      else for (const s of out.skipped) log.warn(s.msg);
      return out.mp4 ? 0 : 1;
    } catch (e) {
      process.stdout.write('\r');
      log.err(e.message);
      return 1;
    }
  }

  log.title('演示渲染');
  log.dim(
    `模板 ${templateId} · 4 场景 · 1080×1920 · ${fps}fps` +
      `${wantVoice ? ' · 配音' : ' · 无配音'}${noMusic ? ' · 无 BGM' : ` · BGM ${style}`}`
  );
  const t0 = Date.now();
  try {
    // 音乐：指定文件 > 曲库匹配 > 现场生成
    let musicFile = explicitMusic;
    if (!musicFile && !noMusic) {
      const picked = require('../music').pick({ tags: [style] });
      if (picked) {
        musicFile = picked.path;
        log.dim(`曲库选曲：${picked.title}（${(picked.tags || []).join(',') || '未标标签'}）`);
      }
    }

    const out = await renderAnimated({
      scenes: DEMO_SCENES,
      outDir: dir,
      fps,
      perScene: 3,
      music: !noMusic,
      musicStyle: style,
      musicFile,
      templateId,
      customHtml,
      castName,
      voice: wantVoice,
      onProgress: ({ phase, i, total }) => {
        if (phase === 'tts') process.stdout.write(`\r  配音 ${i}/${total} …          `);
        if (phase === 'frame') process.stdout.write(`\r  渲染帧 ${i}/${total} …          `);
        if (phase === 'music') process.stdout.write('\r  准备音乐 …                    ');
        if (phase === 'voice-mix') process.stdout.write('\r  铺人声 …                      ');
        if (phase === 'final-mix') process.stdout.write('\r  混音（人声压低音乐）…          ');
      },
    });
    process.stdout.write('\r');
    log.ok(
      `${out.frames} 帧 · ${out.duration} 秒 · ${out.sizeHuman} · 用时 ${((Date.now() - t0) / 1000).toFixed(1)}s`
    );
    log.dim(`分镜时长：${out.videoSeconds.join(' / ')} 秒（${out.hasVoice ? '由配音长度决定' : '固定 3 秒'}）`);
    log.dim(`音轨：${out.hasVoice ? '配音 ✓' : '无配音'} · ${out.musicSource === 'generated' ? '音乐=现场生成' : `音乐=${out.musicSource}`}`);
    log.ok(`视频 ${out.video}`);

    // 登记进成片库，并按配置清理旧片子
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
      const cfgmod = require('../config');
      if (cfgmod.exists()) {
        const { config } = cfgmod.load();
        const st = config.storage || {};
        if (st.auto_prune !== false) {
          const pr = media.prune({
            keepUnpublished: st.keep_unpublished != null ? st.keep_unpublished : 10,
            keepPublished: st.keep_published != null ? st.keep_published : 3,
          });
          if (pr.removed.length) log.dim(`  成片库自动清理 ${pr.removed.length} 条，释放 ${pr.freedHuman}`);
        }
      }
    } catch {
      /* 清理失败不影响出片 */
    }

    // 顺手导一份剪映草稿：用户可以在剪映里套模板、换曲、再导出
    if (args.includes('--draft')) {
      try {
        const jy = require('../jianying');
        const r = jy.exportDraft({
          name: `demo_${ts()}`,
          video: out.video,
          scenes: DEMO_SCENES,
          durations: out.durations,
          duration: out.duration,
          voiceFile: out.voiceFile,
          musicFile: out.musicFile,
          fps: 30,
        });
        log.ok(`剪映草稿 ${r.draftDir}`);
        log.dim(`  ${r.note}`);
      } catch (e) {
        log.warn(`剪映草稿没生成：${e.message}`);
      }
    }
    log.info('');
    log.dim('下一步：dyops publish --platform kuaishou --file "' + out.video + '" --dry-run');
    return 0;
  } catch (e) {
    process.stdout.write('\r');
    log.err(e.message);
    return 1;
  }
}

module.exports = { main, DEMO_SCENES };
