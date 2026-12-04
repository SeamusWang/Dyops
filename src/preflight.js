'use strict';
/**
 * 安装前环境扫描（preflight）。
 *
 * 和 doctor 的区别：
 *   doctor   —— 装好之后能不能跑
 *   preflight —— 装之前先看有没有坑：旧数据、路径冲突、磁盘、代理、权限
 *
 * 只读，不改任何东西。结论分三档：blocked / warn / ok
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { p, RUNTIME, run, which, humanSize } = require('./util');

const MIN_DISK = 2 * 1024 ** 3;

function item(group, name, status, detail, fix) {
  return { group, name, status, detail, fix: fix || null };
}

/* ─────────── 系统 ─────────── */
function checkSystem() {
  const out = [];
  out.push(item('系统', '操作系统', 'ok', `${process.platform} ${process.arch} · ${os.release()}`));

  const totalMem = os.totalmem() / 1024 ** 3;
  out.push(item('系统', '内存', totalMem < 4 ? 'warn' : 'ok', `${totalMem.toFixed(1)} GB`, totalMem < 4 ? '渲染会比较吃力，建议 8GB+' : null));

  const cpus = os.cpus().length;
  out.push(item('系统', 'CPU 核心', 'ok', `${cpus} 核`));
  return out;
}

/* ─────────── 内置运行时 ─────────── */
function checkRuntime() {
  const out = [];
  const nodeExe = path.join(RUNTIME, 'node', 'node.exe');
  const ffmpeg = path.join(RUNTIME, 'ffmpeg', 'bin', 'ffmpeg.exe');
  const ffprobe = path.join(RUNTIME, 'ffmpeg', 'bin', 'ffprobe.exe');

  if (fs.existsSync(nodeExe)) {
    const r = run(nodeExe, ['-v'], { timeout: 15000 });
    out.push(item('运行时', '内置 Node', r.ok ? 'ok' : 'blocked', r.ok ? r.stdout.trim() : '存在但跑不起来，可能被杀软隔离', r.ok ? null : '重新解压，或把 runtime\\node 加白名单'));
  } else {
    out.push(item('运行时', '内置 Node', 'warn', '没有内置，将用系统 node', '确认系统有 Node 20+'));
  }

  // ffprobe 是可选加速件：没有就用 ffmpeg 自己解析时长，包体小 88MB
  const hasProbe = fs.existsSync(ffprobe);
  if (fs.existsSync(ffmpeg)) {
    const r = run(ffmpeg, ['-version'], { timeout: 20000 });
    out.push(item('运行时', '内置 ffmpeg', r.ok ? 'ok' : 'blocked', r.ok ? '可执行' : '存在但跑不起来，大概率被杀软隔离', r.ok ? null : '重新解压，或把 runtime\\ffmpeg 加白名单'));
    out.push(item('运行时', '内置 ffprobe', 'ok', hasProbe ? '有（取时长更快）' : '没有，改用 ffmpeg 解析时长', null));
  } else {
    out.push(item('运行时', '内置 ffmpeg', 'warn', '没有内置，将用系统 ffmpeg', '确认系统 PATH 里有 ffmpeg'));
  }

  // 系统里也有的话，记一下版本，避免"以为用的是内置"
  const sysFf = which('ffmpeg');
  if (sysFf && !sysFf.toLowerCase().includes('runtime')) {
    out.push(item('运行时', '系统 ffmpeg', 'ok', sysFf, '内置优先，系统版只是备份'));
  }
  return out;
}

/* ─────────── 环境变量 ─────────── */
function checkEnv() {
  const out = [];
  const home = process.env.DYOPS_HOME;
  out.push(
    item(
      '环境变量',
      'DYOPS_HOME',
      home ? 'warn' : 'ok',
      home || '未设置（用默认 ~/.dyops）',
      home ? `当前指向 ${home}，确认这是你要的数据目录` : null
    )
  );

  const proxy = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy;
  out.push(
    item('环境变量', '代理', proxy ? 'warn' : 'ok', proxy || '未设置', proxy ? '有代理时，云端 TTS 和平台访问可能失败；必要时设置 NO_PROXY' : null)
  );

  // 相关 key 只看"有没有设"，绝不打印值
  for (const name of ['DEEPSEEK_API_KEY', 'DASHSCOPE_API_KEY', 'OPENAI_API_KEY']) {
    if (process.env[name]) {
      out.push(item('环境变量', name, 'ok', '已设置（不显示内容）', 'dyops 不读这个变量，key 用 secrets 命令管理'));
    }
  }

  const pathHasNode = (process.env.PATH || '')
    .split(path.delimiter)
    .filter(Boolean)
    .some((d) => /node/i.test(d));
  out.push(item('环境变量', 'PATH 里提到 node', 'ok', pathHasNode ? '有' : '没有（不影响，start.cmd 会自己指路）'));
  return out;
}

/* ─────────── 旧数据 ─────────── */
function dirSize(dir) {
  let total = 0;
  const walk = (d) => {
    let items;
    try {
      items = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const it of items) {
      const f = path.join(d, it.name);
      try {
        if (it.isDirectory()) walk(f);
        else total += fs.statSync(f).size;
      } catch {
        /* 占用中跳过 */
      }
    }
  };
  walk(dir);
  return total;
}

function checkData() {
  const out = [];
  const home = p();
  if (!fs.existsSync(home)) {
    out.push(item('旧数据', '数据目录', 'ok', `${home}（不存在，首次安装会新建）`));
    return out;
  }
  const size = dirSize(home);
  const hasCfg = fs.existsSync(path.join(home, 'config.yaml'));
  const accounts = fs.existsSync(path.join(home, 'accounts')) ? fs.readdirSync(path.join(home, 'accounts')).filter((d) => fs.statSync(path.join(home, 'accounts', d)).isDirectory()).length : 0;
  const secrets = fs.existsSync(path.join(home, 'secrets.json')) ? Object.keys((JSON.parse(fs.readFileSync(path.join(home, 'secrets.json'), 'utf8')) || {}).secrets || {}).length : 0;

  out.push(
    item(
      '旧数据',
      '数据目录已存在',
      'warn',
      `${home} · ${humanSize(size)} · 配置${hasCfg ? '有' : '无'} · 账号${accounts}个 · 密钥${secrets}个`,
      'install 不会覆盖旧数据；如需全新开始，先把该目录改名'
    )
  );
  if (accounts > 0) {
    out.push(item('旧数据', '已有登录态', 'warn', `${accounts} 个账号的浏览器配置在里面`, '换机器不会带来这些，需要重新扫码'));
  }
  return out;
}

/* ─────────── 已有安装/冲突 ─────────── */
function checkExistingInstall() {
  const out = [];
  const hostsFile = p('hosts.json');
  if (!fs.existsSync(hostsFile)) {
    out.push(item('已有安装', '宿主注册记录', 'ok', '没有（首次安装）'));
    return out;
  }
  let db = {};
  try {
    db = JSON.parse(fs.readFileSync(hostsFile, 'utf8'));
  } catch {
    out.push(item('已有安装', 'hosts.json', 'warn', '存在但解析失败', '删掉后重新 install'));
    return out;
  }
  const ids = Object.keys(db);
  out.push(item('已有安装', '已注册宿主', 'warn', ids.length ? ids.join(', ') : '空', '会覆盖同名的 dyops 条目（有备份）'));

  // 检查各宿主配置里现有的 dyops 指向哪里
  const expected = path.join(__dirname, '..', 'bin', 'dyops.js');
  for (const [id, v] of Object.entries(db)) {
    const file = v.file;
    if (!file || !fs.existsSync(file)) continue;
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
      const entry = raw.mcpServers && raw.mcpServers.dyops;
      if (entry && entry.args && entry.args[0] && path.resolve(entry.args[0]) !== path.resolve(expected)) {
        out.push(
          item('已有安装', `${v.name} 路径不符`, 'warn', `现在指向 ${entry.args[0]}`, '装完会改成本包路径，原配置已备份')
        );
      }
    } catch {
      /* 配置读不了就跳过，install 会再处理 */
    }
  }
  return out;
}

/* ─────────── 磁盘 ─────────── */
function checkDisk() {
  const out = [];
  const target = path.parse(p()).root;
  try {
    const st = fs.statfsSync(target);
    const free = st.bavail * st.bsize;
    out.push(
      item(
        '磁盘',
        `${target} 剩余空间`,
        free < MIN_DISK ? 'blocked' : free < 10 * 1024 ** 3 ? 'warn' : 'ok',
        humanSize(free),
        free < MIN_DISK ? '至少要 2GB' : free < 10 * 1024 ** 3 ? '成片很占空间，建议留 10GB+' : null
      )
    );
  } catch {
    out.push(item('磁盘', '剩余空间', 'warn', '查不到', null));
  }

  // 写权限
  try {
    fs.mkdirSync(p('.'), { recursive: true });
    const probe = p(`.preflight-${Date.now()}`);
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    out.push(item('磁盘', '数据目录可写', 'ok', p()));
  } catch (e) {
    out.push(item('磁盘', '数据目录可写', 'blocked', e.message, '换个目录：设 DYOPS_HOME，或改权限'));
  }
  return out;
}

/* ─────────── 可选依赖 ─────────── */
function checkOptional() {
  const out = [];
  const py = which('python') || which('python3');
  out.push(item('可选', 'Python', py ? 'ok' : 'warn', py || '没有', py ? null : '没有也能跑，但用不了 qwen 云端配音和剪映草稿'));

  if (py) {
    const r = run(py, ['-c', 'import pyJianYingDraft; print("ok")'], { timeout: 30000 });
    out.push(item('可选', 'pyJianYingDraft', r.ok ? 'ok' : 'warn', r.ok ? '已安装' : '未安装', r.ok ? null : '要导出剪映草稿才需要：pip install pyJianYingDraft'));
  }
  const edge = which('edge-tts');
  out.push(item('可选', 'edge-tts', edge ? 'ok' : 'warn', edge || '没有', edge ? null : '免费备用音色；有 qwen key 就不需要'));

  const jy = fs.existsSync(path.join(process.env.LOCALAPPDATA || '', 'JianyingPro'));
  out.push(item('可选', '剪映专业版', jy ? 'ok' : 'warn', jy ? '已安装' : '未安装', jy ? null : '不装也能出片，装了可以在剪映里套模板'));
  return out;
}

/* ─────────── 网络 ─────────── */
function tcpPing(host, port = 443, timeout = 3000) {
  return new Promise((resolve) => {
    const sock = net.connect({ host, port });
    const done = (ok) => {
      sock.destroy();
      resolve(ok);
    };
    sock.setTimeout(timeout);
    sock.on('connect', () => done(true));
    sock.on('timeout', () => done(false));
    sock.on('error', () => done(false));
  });
}

async function checkNetwork({ skip = false } = {}) {
  if (skip) return [item('网络', '连通性', 'ok', '已跳过（--no-net）')];
  const out = [];
  const targets = [
    ['dashscope.aliyuncs.com', '云端 TTS'],
    ['cp.kuaishou.com', '快手'],
    ['creator.douyin.com', '抖音'],
    ['member.bilibili.com', 'B站'],
    ['weibo.com', '微博'],
    ['creator.xiaohongshu.com', '小红书'],
  ];
  for (const [host, label] of targets) {
    const ok = await tcpPing(host);
    out.push(
      item(
        '网络',
        `${label}（${host}）`,
        ok ? 'ok' : 'warn',
        ok ? '可达' : '连不上',
        ok ? null : '只影响该平台；被代理/防火墙拦的话先解决代理'
      )
    );
  }
  return out;
}

/* ─────────── 汇总 ─────────── */
async function scan({ skipNet = false } = {}) {
  const checks = [
    ...checkSystem(),
    ...checkRuntime(),
    ...checkEnv(),
    ...checkData(),
    ...checkExistingInstall(),
    ...checkDisk(),
    ...checkOptional(),
    ...(await checkNetwork({ skip: skipNet })),
  ];

  const blocked = checks.filter((c) => c.status === 'blocked');
  const warns = checks.filter((c) => c.status === 'warn');
  const verdict = blocked.length ? 'blocked' : warns.length ? 'warn' : 'ok';

  return {
    verdict,
    summary: blocked.length
      ? `${blocked.length} 项阻塞，先解决再装`
      : warns.length
      ? `${warns.length} 项提醒，可以直接装`
      : '环境干净，可以直接装',
    counts: { ok: checks.filter((c) => c.status === 'ok').length, warn: warns.length, blocked: blocked.length },
    checks,
    dataHome: p(),
  };
}

module.exports = { scan };
