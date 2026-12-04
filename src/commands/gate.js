'use strict';
/**
 * gate —— 阻塞式等待。
 *
 * 这是整个系统的核心耦合点：agent 调一次，工具在内部轮询本地状态，
 * 直到状态变化或超时。轮询发生在工具进程里，不消耗模型 token。
 *
 * 返回词表只有 5 个：GO / PAUSE / TIMEOUT / STOP / BACKEND_DOWN
 * 退出码：0=GO  2=TIMEOUT  3=STOP  4=BACKEND_DOWN
 */
const fs = require('fs');
const { log } = require('../util');
const state = require('../state');

const EXIT = { GO: 0, TIMEOUT: 2, STOP: 3, BACKEND_DOWN: 4 };

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function envelope(gate, st, extra = {}) {
  const next = gate === 'GO' ? 'continue' : gate === 'STOP' ? 'stop' : gate === 'BACKEND_DOWN' ? 'heal' : 'gate';
  return {
    ok: gate !== 'BACKEND_DOWN',
    data: { gate, state: st ? st.state : null, reason: st ? st.reason : null, ...extra },
    flow: {
      paused: gate === 'TIMEOUT' || gate === 'PAUSE',
      stop: gate === 'STOP',
      backend: gate === 'BACKEND_DOWN' ? 'down' : 'up',
      next,
    },
  };
}

async function main(args) {
  const get = (name, dflt) => {
    const hit = args.find((a) => a.startsWith(`--${name}=`)) || args.find((a) => a === `--${name}`);
    if (!hit) return dflt;
    if (hit.includes('=')) return hit.split('=')[1];
    return true;
  };

  const timeoutS = Number(get('timeout', 600));
  const pollMs = Number(get('poll', 3000));
  const autoHeal = args.includes('--auto-heal');
  const plain = args.includes('--plain');

  const deadline = Date.now() + timeoutS * 1000;
  let last = null;
  let healAttempted = false;

  for (;;) {
    let st;
    try {
      if (!fs.existsSync(state.FILE())) throw new Error('state.json 不存在');
      st = state.read();
    } catch (e) {
      if (autoHeal && !healAttempted) {
        healAttempted = true;
        try {
          state.ensure();
          continue;
        } catch (e2) {
          return emit(envelope('BACKEND_DOWN', null, { error: e2.message }));
        }
      }
      return emit(envelope('BACKEND_DOWN', null, { error: e.message }));
    }

    last = st;

    if (st.state === 'running') {
      const pending = countPending();
      return emit(envelope('GO', st, { pending }));
    }
    if (st.state === 'stopped') return emit(envelope('STOP', st));
    // paused / degraded：继续等
    if (Date.now() >= deadline) return emit(envelope('TIMEOUT', st));

    await sleep(Math.min(pollMs, Math.max(0, deadline - Date.now())));
  }

  function countPending() {
    try {
      const f = `${require('../util').p()}/orders`;
      if (!fs.existsSync(f)) return 0;
      return fs.readdirSync(f).filter((n) => n.endsWith('.json')).length;
    } catch {
      return 0;
    }
  }

  function emit(env) {
    if (plain) {
      console.log(env.data.gate);
    } else {
      console.log(JSON.stringify(env, null, 2));
    }
    return EXIT[env.data.gate];
  }
}

module.exports = { main };
