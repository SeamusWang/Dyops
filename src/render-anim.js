'use strict';
/**
 * 动画渲染：同一页面按时间参数逐帧截图，再合成 mp4。
 *
 * 两种模式：
 *  1. 纯画面：每个场景固定秒数
 *  2. 口播驱动：每个场景先合成配音，按配音长度决定该场景时长
 *     —— 这是"台词决定节奏"，而不是"先定时长再塞台词"
 */
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { ensureDir, run, which, humanSize } = require('./util');
const { openContext } = require('./browser');
const { makeMusic, muxAudio, mixVoiceMusic, mixVoiceClips } = require('./audio');
const { synthesize } = require('./tts');
const cast = require('./cast');

const templates = require('./templates');

const DEFAULT_TEMPLATE = 'paper'; // 亮底纸感：默认不再用暗色模板

function toHighlight(title) {
  return String(title || '').replace(/<em>/g, '\u0001').replace(/<\/em>/g, '\u0001');
}

function buildHtml(scenes, durations, fps, templateId = DEFAULT_TEMPLATE, customHtml = null) {
  const tpl = customHtml || templates.loadHtml(templateId);
  const data = scenes.map((s) => ({
    kicker: s.kicker || '',
    title: toHighlight(s.title || ''),
    sub: s.sub || '',
    // 字幕条用口播原句；没有 vo 就退回副标题
    vo: s.vo || s.sub || '',
  }));
  const total = durations.reduce((a, b) => a + b, 0);
  return tpl
    .replace('{{SCENES_JSON}}', JSON.stringify(data))
    .replace('{{DURATIONS}}', JSON.stringify(durations))
    .replace('{{FPS}}', String(fps))
    .replace('{{DURATION}}', String(total));
}

/**
 * 配音驱动时长：
 *   场景时长 = 起口播前的停顿 + 配音长度 + 句尾留白
 * 没写 vo 的场景退回固定秒数。
 */
function planDurations({ scenes, defaultSeconds = 3, leadMs = 260, tailMs = 340, minS = 2.2, maxS = 14 }) {
  return scenes.map((s) => {
    if (!s.voDuration) return Math.min(maxS, Math.max(minS, s.seconds || defaultSeconds));
    const need = leadMs / 1000 + s.voDuration + tailMs / 1000;
    return Math.min(maxS, Math.max(minS, need));
  });
}

/**
 * @returns {dir, frames, video, durations, sizeHuman}
 */
async function renderAnimated({
  scenes,
  outDir,
  fps = 30,
  perScene = 3,
  width = 1080,
  height = 1920,
  music = true,
  musicStyle = 'calm',
  musicFile = null,
  templateId = DEFAULT_TEMPLATE,
  customHtml = null,
  voice = false,
  castName = null,
  voiceRate = 0,
  ttsEngine = 'auto',
  onProgress = () => {},
  abortCheck = null,
}) {
  const dir = outDir;
  ensureDir(dir);
  const framesDir = path.join(dir, 'frames');
  ensureDir(framesDir);
  const audioDir = path.join(dir, 'audio');
  ensureDir(audioDir);

  // 配音角色：固定身份，不在每条视频里随机换音色
  const persona = voice ? cast.resolve(castName) : null;

  // ── 1. 先做配音，拿到真实时长 ──
  let clips = [];
  if (voice) {
    for (let i = 0; i < scenes.length; i++) {
      const s = scenes[i];
      const text = s.vo || '';
      if (!String(text).trim()) continue; // 这一屏没有台词就不配音
      onProgress({ phase: 'tts', i: i + 1, total: scenes.length });
      const out = path.join(audioDir, `vo-${String(i + 1).padStart(2, '0')}.wav`);
      const r = await synthesize({ text, out, persona, engine: ttsEngine });
      clips.push({ index: i, file: r.file, duration: r.duration });
      s.voDuration = r.duration;
    }
    if (!clips.length) throw new Error('开了配音，但所有场景都没有写 vo（台词）');
  }

  const durations = planDurations({ scenes, defaultSeconds: perScene });
  const total = durations.reduce((a, b) => a + b, 0);

  // ── 2. 画面 ──
  const htmlFile = path.join(dir, 'anim.html');
  fs.writeFileSync(htmlFile, buildHtml(scenes, durations, fps, templateId, customHtml), 'utf8');

  const totalFrames = Math.round(total * fps);
  const { ctx, page } = await openContext({ headless: true, viewport: { width, height } });
  const frames = [];
  try {
    await page.goto(pathToFileURL(htmlFile).href, { waitUntil: 'load', timeout: 30000 });
    await page.waitForFunction(() => window.__ready === true, { timeout: 15000 });
    for (let f = 0; f < totalFrames; f++) {
      const t = f / fps;
      await page.evaluate((tt) => window.__seek(tt), t);
      // 用 JPEG 抓帧：比 PNG 快约 10 倍（32ms vs 332ms），30fps 才跑得动。
      // 反正最终要过一遍 H.264，这层压缩损失可以忽略。
      const file = path.join(framesDir, `f-${String(f).padStart(4, '0')}.jpg`);
      await page.screenshot({ path: file, type: 'jpeg', quality: 94 });
      frames.push(file);
      if (f % 10 === 0) onProgress({ phase: 'frame', i: f + 1, total: totalFrames });
      // 暂停要在长任务中间就能拦住，不能等渲完几十秒才响应
      if (abortCheck && f % 15 === 0) {
        const why = abortCheck();
        if (why) {
          const err = new Error(`任务被中断：${why}`);
          err.code = why;
          throw err;
        }
      }
    }
  } finally {
    await ctx.close().catch(() => {});
  }

  // ── 3. 编码 ──
  if (!which('ffmpeg')) throw new Error('需要 ffmpeg 才能合成视频');
  const silent = path.join(dir, 'video-silent.mp4');
  run(
    'ffmpeg',
    ['-y', '-framerate', String(fps), '-i', path.join(framesDir, 'f-%04d.jpg'),
     '-vf', `fps=${fps},format=yuv420p`,
     '-c:v', 'libx264', '-preset', 'medium', '-crf', '19',
     '-r', String(fps), '-movflags', '+faststart', silent],
    { timeout: 600000 }
  );
  if (!fs.existsSync(silent)) throw new Error('视频编码失败');

  // ── 4. 音频 ──
  // 人声：按场景起始时间铺到时间轴
  let voiceTrack = null;
  if (voice && clips.length) {
    onProgress({ phase: 'voice-mix' });
    const cumulative = [];
    let acc = 0;
    for (const d of durations) { cumulative.push(acc); acc += d; }
    voiceTrack = path.join(dir, 'voice.wav');
    mixVoiceClips({
      clips: clips.map((c) => c.file),
      offsetsMs: clips.map((c) => (cumulative[c.index] + 0.26) * 1000),
      out: voiceTrack,
    });
  }

  // 音乐：优先用指定文件（曲库），否则现场合成
  let musicTrack = null;
  let musicSource = 'none';
  if (music) {
    onProgress({ phase: 'music' });
    if (musicFile && fs.existsSync(musicFile)) {
      musicTrack = path.join(dir, 'music-src.wav');
      // 循环/裁剪到视频长度
      run('ffmpeg', ['-y', '-stream_loop', '-1', '-i', musicFile, '-t', String(total), '-ar', '44100', '-ac', '2',
        '-c:a', 'pcm_s16le', musicTrack], { timeout: 120000 });
      if (fs.existsSync(musicTrack)) {
        musicSource = `library:${path.basename(musicFile)}`;
      } else {
        musicTrack = path.join(dir, 'music.wav');
        makeMusic({ duration: total, out: musicTrack, style: musicStyle, volume: 2.2 });
        musicSource = 'generated';
      }
    } else {
      musicTrack = path.join(dir, 'music.wav');
      makeMusic({ duration: total, out: musicTrack, style: musicStyle, volume: 2.2 });
      musicSource = 'generated';
    }
  }

  let out = silent;
  if (voiceTrack || musicTrack) {
    onProgress({ phase: 'final-mix' });
    const mixed = path.join(dir, 'mix.wav');
    if (voiceTrack && musicTrack) {
      mixVoiceMusic({ voice: voiceTrack, music: musicTrack, out: mixed, musicGain: 0.4 });
    } else if (voiceTrack) {
      mixVoiceMusic({ voice: voiceTrack, out: mixed });
    } else {
      mixVoiceMusic({ voice: musicTrack, out: mixed, voiceGain: 1.0 });
    }
    out = path.join(dir, 'video.mp4');
    muxAudio({ video: silent, audio: mixed, out });
  }

  return {
    dir,
    frames: frames.length,
    video: out,
    duration: Number(total.toFixed(2)),
    durations,
    template: templateId,
    voiceFile: voiceTrack,
    musicFile: musicTrack,
    hasVoice: !!voiceTrack,
    hasMusic: !!musicTrack,
    musicSource,
    persona: persona ? { name: persona.name, label: persona.label, provider: persona.provider, voice: persona.voice } : null,
    videoSeconds: durations.map((d) => Number(d.toFixed(2))),
    fps,
    sizeHuman: humanSize(fs.statSync(out).size),
  };
}

module.exports = { renderAnimated, buildHtml, toHighlight, planDurations };
