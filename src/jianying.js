'use strict';
/**
 * 剪映草稿导出。
 *
 * 剪映没有对外 API，但它的工程是本地草稿（draft）。
 * 我们把时间轴、字幕、人声、BGM 写成草稿，用户在剪映里打开，
 * 就能用剪映的模板/特效/曲库接着改——这才是"真正用剪辑软件"。
 *
 * 底层用 pyJianYingDraft（Python，5k+ star），所以需要：
 *   python + pip install pyJianYingDraft
 *
 * 注意：不保证剪映版本兼容性，草稿格式随剪映升级会变；生成后请在剪映里确认。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { run, which, p, ensureDir } = require('./util');

const BRIDGE = path.join(__dirname, '..', 'python', 'jy_build.py');

/** 剪映默认草稿目录（装了剪映才有） */
function defaultDraftDir() {
  const la = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const candidates =
    process.platform === 'win32'
      ? [
          path.join(la, 'JianyingPro', 'User Data', 'Projects', 'com.lveditor.draft'),
          path.join(os.homedir(), 'AppData', 'Local', 'JianyingPro', 'User Data', 'Projects', 'com.lveditor.draft'),
        ]
      : [path.join(os.homedir(), 'Movies', 'JianyingPro', 'User Data', 'Projects', 'com.lveditor.draft')];

  const found = candidates.find((c) => fs.existsSync(c));
  return { path: found || null, candidates };
}

/** 没装剪映就放到自己的目录，等装了再拷进去 */
function workingDraftDir() {
  const d = defaultDraftDir();
  if (d.path) return { dir: d.path, external: true };
  const local = p('drafts', 'jianying');
  ensureDir(local);
  return { dir: local, external: false };
}

function hasBridge() {
  const py = which('python') || which('python3');
  if (!py) return { ok: false, reason: '没有 python' };
  const r = run(py, ['-c', 'import pyJianYingDraft; print("ok")'], { timeout: 30000 });
  if (!(r.ok && /ok/.test(r.stdout || ''))) {
    return { ok: false, reason: 'pyJianYingDraft 未安装（pip install pyJianYingDraft）' };
  }
  return { ok: true, python: py };
}

/** 媒体真实时长（秒），用来把时间段裁到素材范围内 */
function mediaDur(file) {
  const r = run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file], {
    timeout: 20000,
  });
  const d = parseFloat((r.stdout || '').trim());
  return Number.isFinite(d) ? d : 0;
}

/**
 * 由渲染结果生成剪映草稿。
 * @param {object} o {video, scenes, durations, texts?, voiceFile?, musicFile?, fps, name}
 */
function exportDraft(o) {
  const bridge = hasBridge();
  if (!bridge.ok) throw new Error(`剪映草稿需要：${bridge.reason}`);

  const { dir, external } = workingDraftDir();
  const name = o.name || `dyops_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}`;

  // 视频轨：整条渲染好的片子按场景切开，方便在剪映里逐段换模板/特效
  const segments = [];
  let acc = 0;
  for (const d of o.durations || []) {
    segments.push({ start: acc, duration: d, sourceStart: acc });
    acc += d;
  }

  // 文本轨：每屏标题 + 副标题拆两条，用户可单独调样式
  const texts = [];
  let cursor = 0;
  (o.scenes || []).forEach((s, i) => {
    const dur = (o.durations || [])[i] || 3;
    const title = String(s.title || '').replace(/<\/?em>/g, '').replace(/\u0001/g, '');
    if (title) {
      texts.push({ role: 'title', text: title, start: cursor, duration: dur, size: 11, bold: true, y: 0.12, color: [1, 1, 1] });
    }
    if (s.sub) {
      texts.push({
        role: 'sub',
        text: String(s.sub),
        start: cursor,
        duration: dur,
        size: 7,
        bold: false,
        y: -0.08,
        color: [0.82, 0.85, 0.9],
      });
    }
    cursor += dur;
  });

  const audios = [];
  const total = o.duration || acc;
  // ffprobe 的容器时长和按采样数算出的时长可能差几百微秒，
  // 剪映会按采样数校验，所以统一砍掉 50ms 余量
  const fitAudio = (file) => {
    const d = mediaDur(file);
    const safe = Math.min(total, d || total) - 0.05;
    return Number(Math.max(0.1, safe).toFixed(3));
  };
  if (o.voiceFile && fs.existsSync(o.voiceFile)) {
    audios.push({ path: o.voiceFile, start: 0, duration: fitAudio(o.voiceFile), volume: 1.0 });
  }
  if (o.musicFile && fs.existsSync(o.musicFile)) {
    audios.push({ path: o.musicFile, start: 0, duration: fitAudio(o.musicFile), volume: 0.35 });
  }

  // 视频段也要裁到素材时长内，否则剪映会报"超出素材时长"
  const videoDur = o.video ? mediaDur(o.video) : 0;
  if (videoDur) {
    let cur = 0;
    for (const s of segments) {
      // 留 2ms 余量，避开浮点误差导致的"超出一两微秒"
      const remain = videoDur - 0.002 - cur;
      s.duration = remain > 0.01 ? Math.min(Number(s.duration.toFixed(3)), Number(remain.toFixed(3))) : 0;
      s.start = Number(cur.toFixed(3));
      s.sourceStart = Number(cur.toFixed(3));
      cur += s.duration;
    }
  }

  // 封面：用第一帧，草稿箱里就不会是黑块
  let cover = null;
  if (o.coverDir) {
    const cand = ['f-0030.png', 'f-0010.png', 'f-0000.png'].map((f) => path.join(o.coverDir, f));
    cover = cand.find((f) => fs.existsSync(f)) || null;
  }

  const spec = {
    name,
    draftDir: dir,
    width: 1080,
    height: 1920,
    fps: o.fps || 30,
    cover,
    durations: o.durations || [],
    video: o.video && fs.existsSync(o.video) ? { path: o.video, segments: segments.filter((s) => s.duration > 0.01) } : null,
    texts,
    audios,
  };

  const specFile = path.join(os.tmpdir(), `dyops-jy-${Date.now()}.json`);
  fs.writeFileSync(specFile, JSON.stringify(spec, null, 2), 'utf8');

  const r = run(bridge.python, [BRIDGE, specFile], { timeout: 180000 });
  fs.unlinkSync(specFile);

  const out = (r.stdout || '').trim().split('\n').pop();
  let parsed = null;
  try {
    parsed = JSON.parse(out);
  } catch {
    /* fallthrough */
  }
  if (!parsed || !parsed.ok) {
    throw new Error(`草稿生成失败：${(parsed && parsed.error) || (r.stderr || '').slice(0, 300)}`);
  }

  return {
    draftDir: parsed.draft,
    files: parsed.files,
    external,
    note: external
      ? '已写入剪映草稿目录，打开剪映专业版 → 草稿箱即可看到'
      : '这台机器没装剪映，草稿放在 dyops 自己的目录；装好剪映后把整个文件夹拷进剪映草稿箱',
  };
}

module.exports = { exportDraft, defaultDraftDir, workingDraftDir, hasBridge, BRIDGE };
