'use strict';
/**
 * secrets / cast / tts 三个命令。
 *
 *   dyops secrets set <name>     交互输入，不回显，DPAPI 加密保存
 *   dyops secrets ls             只看掩码，永远看不到明文
 *   dyops secrets rm <name>
 *   dyops cast ls                看角色
 *   dyops cast use <name>        设默认角色
 *   dyops cast bind <account> <name>
 *   dyops tts test [--cast x]    合成一句试听，验证 key 和音色
 */
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { log, p } = require('../util');
const secrets = require('../secrets');
const cast = require('../cast');
const tts = require('../tts');

function arg(args, name, dflt = null) {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return dflt;
  const v = args[i + 1];
  return v && !v.startsWith('--') ? v : true;
}

/** 隐藏输入的密码框 */
function promptHidden(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    const onData = (char) => {
      char = char.toString();
      if (char === '\n' || char === '\r' || char === '\u0004') {
        process.stdin.removeListener('data', onData);
      } else {
        // 抹掉回显
        process.stdout.clearLine(0);
        process.stdout.cursorTo(0);
        process.stdout.write(question + '*'.repeat(0));
      }
    };
    process.stdout.write(question);
    process.stdin.on('data', onData);
    rl.question('', (answer) => {
      rl.close();
      process.stdout.write('\n');
      resolve(answer.trim());
    });
  });
}

function cmdSecrets(args) {
  const sub = args[0];
  if (sub === 'ls' || sub === 'list') {
    const rows = secrets.list();
    if (!rows.length) {
      log.warn('还没有保存任何密钥');
      log.info('加一个：dyops secrets set dashscope');
      return 0;
    }
    log.title('已保存的密钥（只显示掩码）');
    for (const r of rows) {
      console.log(`  ${r.name.padEnd(14)} ${r.mask.padEnd(16)} ${r.mode}${r.env ? ' · 环境变量已设置' : ''}`);
    }
    return 0;
  }
  if (sub === 'set') {
    const name = args[1];
    if (!name) {
      log.err('用法：dyops secrets set <name>   例如 dashscope / openai');
      return 1;
    }
    const inline = args[2];

    // --stdin：从标准输入读，既不进 shell 历史也不进进程参数表
    // agent 代用户写入时用这个，比命令行参数安全
    if (args.includes('--stdin')) {
      return new Promise((resolve) => {
        let buf = '';
        process.stdin.setEncoding('utf8');
        process.stdin.on('data', (c) => (buf += c));
        process.stdin.on('end', () => {
          const v = buf.trim();
          if (!v) {
            log.err('标准输入是空的，未保存');
            resolve(1);
            return;
          }
          const r = secrets.set(name, v);
          log.ok(`已保存 ${r.name}（${r.mode}，${r.mask}）`);
          resolve(0);
        });
      });
    }

    const value = inline || process.env.DYOPS_KEY_INPUT;
    if (value) {
      const r = secrets.set(name, value);
      log.ok(`已保存 ${r.name}（${r.mode}，${r.mask}）`);
      log.dim('  密钥已按当前 Windows 用户加密，任何命令都不会回显明文');
      return 0;
    }
    if (!process.stdin.isTTY) {
      log.err('非交互环境：用 --stdin 管道传入，或 DYOPS_KEY_INPUT 环境变量');
      return 1;
    }
    log.info('请粘贴密钥后回车（输入不会显示）');
    return promptHidden(`  ${name}: `).then((v) => {
      if (!v) {
        log.err('空值，未保存');
        return 1;
      }
      const r = secrets.set(name, v);
      log.ok(`已保存 ${r.name}（${r.mode}，${r.mask}）`);
      return 0;
    });
  }
  if (sub === 'rm') {
    const name = args[1];
    if (!name) {
      log.err('用法：dyops secrets rm <name>');
      return 1;
    }
    log.ok(secrets.remove(name) ? `已删除 ${name}` : `没有 ${name}`);
    return 0;
  }
  log.info('用法：dyops secrets <set|ls|rm>');
  return 1;
}

function cmdCast(args) {
  const sub = args[0] || 'ls';
  if (sub === 'ls') {
    const db = cast.load();
    const all = cast.all();
    log.title(`配音角色（默认：${db.default}）`);
    for (const [k, v] of Object.entries(all)) {
      const mark = k === db.default ? '★' : ' ';
      console.log(`  ${mark} ${k.padEnd(14)} ${(v.label || '').padEnd(12)} ${v.provider}/${v.voice || ''}${v.style ? '  语气：' + v.style.slice(0, 18) : ''}`);
    }
    if (Object.keys(db.bindings || {}).length) {
      console.log('\n  账号绑定：');
      for (const [a, c] of Object.entries(db.bindings)) console.log(`    ${a} → ${c}`);
    }
    console.log('');
    log.dim('换默认：dyops cast use <name>   ｜  账号绑定：dyops cast bind <account> <name>');
    return 0;
  }
  if (sub === 'use') {
    const name = args[1];
    if (!name) return log.err('用法：dyops cast use <name>'), 1;
    try {
      cast.setDefault(name);
      log.ok(`默认角色 → ${name}`);
      return 0;
    } catch (e) {
      log.err(e.message);
      return 1;
    }
  }
  if (sub === 'bind') {
    const [acct, name] = args.slice(1);
    if (!acct || !name) return log.err('用法：dyops cast bind <account> <name>'), 1;
    try {
      cast.bindAccount(acct, name);
      log.ok(`${acct} 固定使用 ${name}（系列内不会变音色）`);
      return 0;
    } catch (e) {
      log.err(e.message);
      return 1;
    }
  }
  if (sub === 'new') {
    const name = args[1];
    if (!name) return log.err('用法：dyops cast new <name> --voice Cherry --label 老张 --style "沉稳克制"'), 1;
    try {
      const c = cast.create({
        name,
        label: arg(args, 'label', null),
        voice: arg(args, 'voice', null),
        provider: arg(args, 'provider', 'dashscope'),
        style: arg(args, 'style', null),
        rate_pct: arg(args, 'rate', null) != null ? Number(arg(args, 'rate', -4)) : undefined,
      });
      log.ok(`人物已创建：${c.name}（${c.label}）`);
      log.dim(`  音色 ${c.provider}/${c.voice}   语气：${c.style || '未写'}`);
      log.info(`用它渲染：dyops render --demo --voice --cast ${c.name}`);
      return 0;
    } catch (e) {
      log.err(e.message);
      return 1;
    }
  }

  if (sub === 'rm') {
    const name = args[1];
    if (!name) return log.err('用法：dyops cast rm <name>'), 1;
    log.ok(cast.remove(name) ? `已删除人物 ${name}` : `没有人物 ${name}`);
    return 0;
  }

  log.info('用法：dyops cast <ls|new|use|bind|rm>');
  return 1;
}

async function cmdTts(args) {
  const sub = args[0] || 'test';
  if (sub === 'providers') {
    const avail = tts.availableProviders();
    log.title('可用的 TTS 引擎');
    console.log(`  ${avail.length ? avail.join(' / ') : '（无）'}`);
    if (!avail.includes('dashscope')) {
      console.log('\n  建议接入 dashscope（qwen-tts）：dyops secrets set dashscope');
    }
    return 0;
  }
  if (sub !== 'test') {
    log.info('用法：dyops tts <test|providers>');
    return 1;
  }
  const name = arg(args, 'cast', null);
  const persona = cast.resolve(name);
  log.title(`TTS 试听：${persona.name}（${persona.provider} / ${persona.voice || '-'}）`);
  if (persona.style) log.dim(`  语气：${persona.style}`);

  const out = p('media', `tts-test-${Date.now()}.wav`);
  const text = arg(args, 'text', '这是配音测试。剪辑难的其实不是节奏，是取舍。');
  try {
    const r = await tts.synthesize({ text, out, persona });
    log.ok(`合成成功 ${r.duration.toFixed(2)} 秒 · ${r.provider} · ${out}`);
    log.info('用播放器听一下，不满意就换角色：dyops cast ls');
    return 0;
  } catch (e) {
    log.err(secrets.redact(e.message));
    return 1;
  }
}

module.exports = { cmdSecrets, cmdCast, cmdTts };
