'use strict';
/**
 * 配音（TTS）。
 *
 * 引擎优先级（按"像不像真人"排）：
 *   1. dashscope —— 阿里云百炼 qwen-tts / CosyVoice，云端神经网络，有情绪，最像真人
 *   2. openai    —— OpenAI 兼容的 /v1/audio/speech（也覆盖一堆国产兼容网关）
 *   3. edge      —— 微软神经语音，免费但不是商用级情绪控制
 *   4. none      —— 不配音
 *
 * 明确不用 SAPI：2005 年的拼接合成，会把整条视频拉低一个档次。
 *
 * 密钥：一律通过 secrets 模块取，绝不打日志、绝不返回给调用方。
 */
const fs = require('fs');
const path = require('path');
const { run, which, ensureDir, fileExists } = require('./util');
const secrets = require('./secrets');

const VOICE_PRESETS = {
  // 实测 2026-12：qwen3-tts-flash 可用；qwen-tts / cosyvoice-v1 在该账号返回 404
  dashscope: { model: 'qwen3-tts-flash', voice: 'Cherry' },
  openai: { model: 'gpt-4o-mini-tts', voice: 'alloy' },
  edge: { voice: 'zh-CN-YunxiNeural' },
};

let edgeChecked = null;

function pythonExe() {
  const p = which('python') || which('python3');
  return p || null;
}

function hasEdge() {
  if (edgeChecked !== null) return edgeChecked;
  const py = pythonExe();
  if (!py) return (edgeChecked = false);
  const r = run(py, ['-c', 'import edge_tts; print("ok")'], { timeout: 20000 });
  edgeChecked = r.ok && /ok/.test(r.stdout || '');
  return edgeChecked;
}

function probeDuration(file) {
  // 走 util 的统一实现：有 ffprobe 用 ffprobe，没有就用 ffmpeg 解析
  const d = require('./util').probeDuration(file);
  return Number.isFinite(d) && d > 0 ? d : 0;
}

function httpJson(url, { headers = {}, body, timeoutMs = 60000, method = 'POST' } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const lib = u.protocol === 'http:' ? require('http') : require('https');
    const payload = body ? Buffer.from(JSON.stringify(body), 'utf8') : null;
    const req = lib.request(
      {
        hostname: u.hostname,
        port: u.port || (u.protocol === 'http:' ? 80 : 443),
        path: u.pathname + u.search,
        method,
        headers: Object.assign(
          { 'Content-Type': 'application/json' },
          payload ? { 'Content-Length': payload.length } : {},
          headers
        ),
        timeout: timeoutMs,
      },
      (res) => {
        let d = '';
        res.on('data', (c) => (d += c));
        res.on('end', () => {
          let json = null;
          try {
            json = JSON.parse(d);
          } catch {
            /* 非 JSON */
          }
          resolve({ status: res.statusCode, text: d, json });
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('请求超时'));
    });
    if (payload) req.write(payload);
    req.end();
  });
}

function download(url, out) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const lib = u.protocol === 'http:' ? require('http') : require('https');
    const req = lib.get(url, { timeout: 60000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return download(res.headers.location, out).then(resolve, reject);
      }
      if (res.statusCode !== 200) return reject(new Error(`下载音频失败 HTTP ${res.statusCode}`));
      const ws = fs.createWriteStream(out);
      res.pipe(ws);
      ws.on('finish', () => ws.close(() => resolve(out)));
      ws.on('error', reject);
    });
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('下载超时'));
    });
  });
}

/* ────────────────── 云端：阿里云百炼 ────────────────── */

/**
 * qwen-tts（推荐）：支持情绪/语气指令，声音最接近真人。
 * 文档：DashScope multimodal-generation 接口
 */
async function synthDashscope({ text, out, model, voice, style, ratePct }) {
  const key = secrets.get('dashscope');
  if (!key) throw new Error('缺少 dashscope key。运行：dyops secrets set dashscope');

  const url = 'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation';
  const base = {
    model: model || 'qwen3-tts-flash',
    input: { text, voice: voice || 'Cherry' },
  };

  // 语气/语速是可选参数，不同模型支持度不同：先带参数试，400 就去掉重试一次
  let body = { ...base };
  if (style) body.parameters = { ...(body.parameters || {}), instructions: style };
  if (typeof ratePct === 'number' && ratePct !== 0) {
    body.parameters = { ...(body.parameters || {}), rate: 1 + ratePct / 100 };
  }

  let r = await httpJson(url, { headers: { Authorization: `Bearer ${key}` }, body });
  if (r.status === 400 && body.parameters) {
    body = { ...base };
    r = await httpJson(url, { headers: { Authorization: `Bearer ${key}` }, body });
  }

  if (r.status !== 200) {
    const msg = (r.json && r.json.message) || r.text.slice(0, 200);
    throw new Error(`dashscope ${r.status}：${secrets.redact(msg)}`);
  }

  const audio = (r.json && r.json.output && r.json.output.audio) || null;
  const audioUrl = audio && audio.url;
  if (!audioUrl) throw new Error('dashscope 返回里没有音频地址');

  await download(audioUrl, out);
  return out;
}

/* ────────────────── 云端：OpenAI 兼容 ────────────────── */

async function synthOpenAI({ text, out, model, voice, instructions, baseUrl, keyName }) {
  const key = secrets.get(keyName || 'openai');
  if (!key) throw new Error(`缺少 ${keyName || 'openai'} key。运行：dyops secrets set ${keyName || 'openai'}`);

  const body = {
    model: model || 'gpt-4o-mini-tts',
    input: text,
    voice: voice || 'alloy',
    response_format: 'wav',
  };
  if (instructions) body.instructions = instructions;

  const url = (baseUrl || 'https://api.openai.com/v1') + '/audio/speech';
  const buf = await new Promise((resolve, reject) => {
    const u = new URL(url);
    const lib = u.protocol === 'http:' ? require('http') : require('https');
    const payload = Buffer.from(JSON.stringify(body), 'utf8');
    const req = lib.request(
      {
        hostname: u.hostname,
        port: u.port || 443,
        path: u.pathname + u.search,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': payload.length,
          Authorization: `Bearer ${key}`,
        },
        timeout: 90000,
      },
      (res) => {
        if (res.statusCode !== 200) {
          let d = '';
          res.on('data', (c) => (d += c));
          res.on('end', () => reject(new Error(`openai tts ${res.statusCode}：${secrets.redact(d.slice(0, 200))}`)));
          return;
        }
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve(Buffer.concat(chunks)));
      }
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('请求超时'));
    });
    req.write(payload);
    req.end();
  });
  fs.writeFileSync(out, buf);
  return out;
}

/* ────────────────── 免费：edge 神经语音 ────────────────── */

function synthEdge({ text, out, voice, ratePct = -4 }) {
  const py = pythonExe();
  if (!py) throw new Error('没有 python，无法使用 edge-tts');
  ensureDir(path.dirname(out));
  const mp3 = out.replace(/\.wav$/i, '.mp3');
  const r = run(py, ['-m', 'edge_tts', '--voice', voice, `--rate=${ratePct}%`, '--text', text, '--write-media', mp3], {
    timeout: 120000,
  });
  if (!fileExists(mp3)) throw new Error(`edge-tts 失败：${secrets.redact((r.stderr || '').split('\n').slice(-2).join(' '))}`);
  const c = run('ffmpeg', ['-y', '-i', mp3, '-ar', '44100', '-ac', '1', '-c:a', 'pcm_s16le', out], { timeout: 60000 });
  if (!fileExists(out)) throw new Error('音频转码失败');
  fs.unlinkSync(mp3);
  return out;
}

/**
 * 合成一句。
 * @param {object} persona {provider, model, voice, rate_pct, style, instructions, base_url, key}
 */
async function synthesize({ text, out, persona = {}, engine = 'auto' }) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) throw new Error('TTS 文本为空');

  // 默认给"像人"的读法：语速略慢、句尾下沉、不要播音腔。
  // 以前各 persona 不带 style，云端就按中性播音腔念，AI 味就是这么来的。
  const DEFAULT_STYLE =
    '像跟朋友当面聊天：语速中等偏慢，咬字放松，句尾自然下沉，' +
    '有轻微的思考和停顿感，不要播音腔、不要上扬的广告腔。';
  const DEFAULT_RATE = -6;

  persona = {
    ...persona,
    style: persona.style || DEFAULT_STYLE,
    rate_pct: typeof persona.rate_pct === 'number' ? persona.rate_pct : DEFAULT_RATE,
  };

  const provider = persona.provider || (engine !== 'auto' ? engine : null) || 'auto';
  const order =
    provider === 'auto'
      ? ['dashscope', 'openai', 'edge'].filter((x) => {
          if (x === 'dashscope') return secrets.has('dashscope');
          if (x === 'openai') return secrets.has('openai');
          if (x === 'edge') return hasEdge();
          return false;
        })
      : [provider];

  if (!order.length) {
    throw new Error(
      '没有可用的 TTS：需要 dashscope 或 openai 的 key（dyops secrets set dashscope），' +
        '或安装 edge-tts。这条可以不加配音。'
    );
  }

  let lastErr = null;
  for (const p of order) {
    // 网络抖动很常见：同一 provider 最多试 3 次
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        if (p === 'dashscope') {
          await synthDashscope({
            text: clean,
            out,
            model: persona.model || VOICE_PRESETS.dashscope.model,
            voice: persona.voice || VOICE_PRESETS.dashscope.voice,
            style: persona.style,
            ratePct: persona.rate_pct,
          });
        } else if (p === 'openai') {
          await synthOpenAI({
            text: clean,
            out,
            model: persona.model || VOICE_PRESETS.openai.model,
            voice: persona.voice || VOICE_PRESETS.openai.voice,
            instructions: persona.instructions || persona.style,
            baseUrl: persona.base_url,
            keyName: persona.key,
          });
        } else if (p === 'edge') {
          synthEdge({
            text: clean,
            out,
            voice: persona.voice || VOICE_PRESETS.edge.voice,
            ratePct: persona.rate_pct != null ? persona.rate_pct : -4,
          });
        } else {
          throw new Error(`未知 TTS provider：${p}`);
        }

        const duration = probeDuration(out);
        if (!duration) throw new Error('合成出的音频没有时长');
        // 记一笔成本：TTS 按字符计费，看板的成本页读这个
        try {
          const store = require('./store');
          const rate = 0.0002; // 元/字符，qwen3-tts 约价；实际账单以控制台为准
          const chars = clean.length;
          store.logUsage({
            kind: 'tts',
            cost_cny: Number((chars * rate).toFixed(6)),
            chars,
            model: `${p}:${persona.voice || 'default'}`,
            meta: { duration },
          });
        } catch {
          /* 记账失败不影响合成 */
        }

        return { file: out, duration, provider: p, voice: persona.voice || null, attempts: attempt };
      } catch (e) {
        lastErr = e;
        const retryable = /ECONNRESET|ETIMEDOUT|socket hang up|timeout|EAI_AGAIN|503|502|429/i.test(e.message);
        if (!retryable || attempt === 3) break;
        await new Promise((r) => setTimeout(r, 600 * attempt));
      }
    }
  }
  throw lastErr || new Error('TTS 全部失败');
}

function availableProviders() {
  const out = [];
  if (secrets.has('dashscope')) out.push('dashscope');
  if (secrets.has('openai')) out.push('openai');
  if (hasEdge()) out.push('edge');
  return out;
}

module.exports = { synthesize, probeDuration, hasEdge, availableProviders, VOICE_PRESETS };
