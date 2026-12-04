'use strict';
/**
 * 背景音乐：用 ffmpeg 现场合成，不下载任何素材，天然无版权风险。
 *
 * 做法：一条低频铺底 + 一条琶音，加回声和淡入淡出。
 * 听感是"安静的电子垫底"，做口播背景刚好不抢人声。
 */
const { run, which, fileExists } = require('./util');

const CHORDS = {
  // 半音频率表，A 小调五声：A C E G
  calm: { bass: 110.0, notes: [329.63, 392.0, 440.0, 523.25] }, // E4 G4 A4 C5
  warm: { bass: 98.0, notes: [293.66, 349.23, 392.0, 466.16] }, // D4 F4 G4 A#4
  clean: { bass: 130.81, notes: [392.0, 493.88, 523.25, 587.33] },
};

/**
 * 生成一段背景音乐。
 * @param {number} duration 秒
 * @param {string} out 输出 wav 路径
 * @param {string} style calm | warm | clean
 */
function makeMusic({ duration = 12, out, style = 'calm', volume = 0.85 } = {}) {
  if (!which('ffmpeg')) throw new Error('需要 ffmpeg 才能生成音乐');
  const c = CHORDS[style] || CHORDS.calm;
  const [n0, n1, n2, n3] = c.notes;

  // 琶音：每 0.6 秒一个音，四个音循环；包络 exp 衰减做成拨弦感
  // 注意：lavfi 里逗号是分隔符，表达式内的逗号要写成 \,
  const arp =
    `0.42*sin(2*PI*(if(lt(mod(t\\,2.4)\\,0.6)\\,${n0}\\,` +
    `if(lt(mod(t\\,2.4)\\,1.2)\\,${n1}\\,` +
    `if(lt(mod(t\\,2.4)\\,1.8)\\,${n2}\\,${n3}))))*t)` +
    `*exp(-7*mod(t\\,0.6))`;

  // 低音铺底：0.2Hz 的缓慢起伏
  const bass = `0.30*sin(2*PI*${c.bass}*t)*(0.55+0.45*sin(2*PI*0.18*t))`;

  const filter =
    `[0:a][1:a]amix=inputs=2:duration=longest:dropout_transition=0,` +
    `aecho=0.8:0.85:220:0.22,` +
    `highpass=f=60,lowpass=f=6000,` +
    `afade=t=in:st=0:d=0.8,afade=t=out:st=${Math.max(0, duration - 1.6).toFixed(2)}:d=1.6,` +
    `volume=${volume},alimiter=limit=0.92`;

  const args = [
    '-y',
    '-f', 'lavfi', '-i', `aevalsrc=exprs='${arp}':d=${duration}:s=44100`,
    '-f', 'lavfi', '-i', `aevalsrc=exprs='${bass}':d=${duration}:s=44100`,
    '-filter_complex', filter,
    '-t', String(duration),
    '-ar', '44100', '-ac', '2', '-c:a', 'pcm_s16le',
    out,
  ];
  const r = run('ffmpeg', args, { timeout: 120000 });
  if (!fileExists(out)) {
    throw new Error(`音乐生成失败：${(r.stderr || '').split('\n').slice(-3).join(' ')}`);
  }
  return out;
}

/** 把音轨混进视频 */
function muxAudio({ video, audio, out, fadeOut = true }) {
  const args = [
    '-y', '-i', video, '-i', audio,
    '-c:v', 'copy',
    '-c:a', 'aac', '-b:a', '160k',
    '-shortest',
    '-movflags', '+faststart',
    out,
  ];
  const r = run('ffmpeg', args, { timeout: 180000 });
  if (!fileExists(out)) {
    throw new Error(`混音失败：${(r.stderr || '').split('\n').slice(-3).join(' ')}`);
  }
  return out;
}

/**
 * 人声 + 背景音乐混音，带 ducking（人说话时音乐自动压低）。
 *
 * 这是口播视频听起来"专业"和"业余"的分水岭：
 * 音乐不压，人声就糊；压太狠，又显得断断续续。
 * 参数参考：阈值 0.03、压缩比 10、attack 8ms、release 320ms。
 */
function mixVoiceMusic({ voice, music, out, musicGain = 0.75, voiceGain = 1.0, duck = true }) {
  if (!which('ffmpeg')) throw new Error('需要 ffmpeg');
  if (!voice) throw new Error('缺少人声轨');

  // 统一到 -14 LUFS（短视频平台通用响度），并留 -1.5 dBTP 余量
  const norm = 'loudnorm=I=-14:TP=-1.5:LRA=11';
  const outArgs = ['-ar', '44100', '-ac', '2', '-c:a', 'pcm_s16le', out];

  let args;
  if (!music || !fileExists(music)) {
    args = ['-y', '-i', voice, '-af', `volume=${voiceGain},${norm}`, ...outArgs];
  } else if (!duck) {
    args = [
      '-y', '-i', voice, '-i', music,
      '-filter_complex',
      `[0:a]volume=${voiceGain}[v];[1:a]volume=${musicGain}[m];` +
        `[v][m]amix=inputs=2:duration=longest:normalize=0,${norm}[a]`,
      '-map', '[a]', ...outArgs,
    ];
  } else {
    // 人声做 sidechain 压音乐：说话时音乐自动退后，停顿时回弹
    const filter =
      `[0:a]volume=${voiceGain},asplit=2[v1][sc];` +
      `[1:a]volume=${musicGain}[m];` +
      `[m][sc]sidechaincompress=threshold=0.02:ratio=12:attack=5:release=300[duck];` +
      `[v1][duck]amix=inputs=2:duration=longest:normalize=0,${norm}[a]`;
    args = ['-y', '-i', voice, '-i', music, '-filter_complex', filter, '-map', '[a]', ...outArgs];
  }

  const r = run('ffmpeg', args, { timeout: 180000 });
  if (!fileExists(out)) {
    throw new Error(`混音失败：${(r.stderr || '').split('\n').slice(-3).join(' ')}`);
  }
  return out;
}

/**
 * 把多段人声按各自起始时间铺到一条时间轴上。
 * 用 adelay + amix，比生成一堆静音文件再 concat 更准、更省 IO。
 */
function mixVoiceClips({ clips, offsetsMs, out }) {
  if (!clips.length) throw new Error('没有人声片段');
  const parts = [];
  const args = ['-y'];
  clips.forEach((c, i) => {
    args.push('-i', c);
    parts.push(`[${i}:a]adelay=${Math.round(offsetsMs[i])}:all=1[a${i}]`);
  });
  const inputs = clips.map((_, i) => `[a${i}]`).join('');
  const filter =
    parts.join(';') +
    `;${inputs}amix=inputs=${clips.length}:duration=longest:normalize=0,alimiter=limit=0.95[a]`;
  args.push('-filter_complex', filter, '-map', '[a]', '-ar', '44100', '-ac', '1', '-c:a', 'pcm_s16le', out);
  const r = run('ffmpeg', args, { timeout: 180000 });
  if (!fileExists(out)) throw new Error(`人声铺轨失败：${(r.stderr || '').split('\n').slice(-3).join(' ')}`);
  return out;
}

module.exports = { makeMusic, muxAudio, mixVoiceMusic, mixVoiceClips, CHORDS };
