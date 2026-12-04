'use strict';
/**
 * 极简 MCP server（stdio 传输，按行分隔的 JSON-RPC 2.0）。
 *
 * 不依赖官方 SDK：协议本身很小，手写反而更稳、更能控制输出。
 * 注意：stdout 只能写协议消息，所有日志必须走 stderr，否则会污染协议流。
 */
const readline = require('readline');
const { TOOLS } = require('./tools');

const PROTOCOL = '2024-11-05';
const SERVER_INFO = { name: 'dyops', version: require('../../package.json').version };

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

function reply(id, result) {
  send({ jsonrpc: '2.0', id, result });
}

function replyError(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } });
}

function logErr(...a) {
  process.stderr.write(a.join(' ') + '\n');
}

async function handle(msg) {
  const { id, method, params } = msg;

  // 通知（没有 id）不需要回复
  if (method === 'notifications/initialized' || method === 'initialized') return;
  if (method === 'notifications/cancelled') return;

  switch (method) {
    case 'initialize':
      return reply(id, {
        protocolVersion: PROTOCOL,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
      });

    case 'ping':
      return reply(id, {});

    case 'tools/list':
      return reply(id, {
        tools: TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })),
      });

    case 'tools/call': {
      const name = params && params.name;
      const args = (params && params.arguments) || {};
      const tool = TOOLS.find((t) => t.name === name);
      if (!tool) return replyError(id, -32602, `未知工具：${name}`);
      try {
        const result = await tool.run(args);
        return reply(id, {
          content: [{ type: 'text', text: JSON.stringify(result) }],
          isError: result.ok === false,
        });
      } catch (e) {
        logErr(`[dyops] ${name} 失败：${e && e.stack ? e.stack : e}`);
        return reply(id, {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                ok: false,
                data: { error: e.message, code: e.code || 'TOOL_ERROR' },
                flow: { paused: false, stop: false, backend: 'up', next: 'stop' },
              }),
            },
          ],
          isError: true,
        });
      }
    }

    default:
      if (id !== undefined) replyError(id, -32601, `不支持的方法：${method}`);
  }
}

function start() {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    const text = line.trim();
    if (!text) return;
    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      logErr('[dyops] 收到无法解析的消息，已忽略');
      return;
    }
    if (Array.isArray(msg)) {
      msg.forEach((m) => handle(m).catch((e) => logErr('[dyops] ' + e.message)));
      return;
    }
    handle(msg).catch((e) => {
      logErr('[dyops] 处理失败：' + (e && e.message));
      if (msg.id !== undefined) replyError(msg.id, -32603, e.message);
    });
  });
  rl.on('close', () => process.exit(0));
  logErr(`[dyops] MCP server 已启动（${SERVER_INFO.name} ${SERVER_INFO.version}，${TOOLS.length} 个工具）`);
}

module.exports = { start };
