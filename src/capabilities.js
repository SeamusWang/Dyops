'use strict';
/**
 * 能力探测与降级。
 *
 * 一个残酷的事实：**子代理是宿主的能力，不是 dyops 的**。
 * dyops 只能告诉 agent "该拆就拆"，拆不拆得看宿主支不支持。
 *
 * 所以这里定义一条降级阶梯，让 agent 在没有子代理时也能把活干完，
 * 而不是卡住或者硬套。
 */
const { p, readJson } = require('./util');

/** 降级阶梯：从好到差 */
const LADDER = [
  {
    level: 'L1',
    name: '原生子代理',
    how: '用宿主的子代理机制（Claude Code 的 Task、DSH 的 subagent），并行起 2~3 个',
    quality: '最好：上下文隔离、可并行、主控不被污染',
    cost: '每个子代理一次上下文重建',
  },
  {
    level: 'L2',
    name: '独立会话（CLI）',
    how: '用宿主 CLI 起一个 headless 会话，例如 claude -p "<角色提示词>"，标准输入输出纯文本',
    quality: '接近 L1：上下文完全隔离，只是串行、慢一点',
    cost: '进程启动开销',
  },
  {
    level: 'L3',
    name: '单 agent 顺序扮演',
    how: '你自己按角色依次做：先当选题官产出候选，再当编剧写分镜，最后当制作；每次只把**结构化结果**留在上下文，中间推理丢弃',
    quality: '能做完，质量略降（没有并行、容易串味）',
    cost: '上下文会变长，长对话要勤写盘',
  },
  {
    level: 'L4',
    name: '纯工具模式',
    how: '不做创作判断，只跑机械步骤：用现成脚本渲染、发布、拉数据',
    quality: '只能执行，不能创作',
    cost: '需要人把内容定好',
  },
];

/** 探测当前宿主能力（能确定的很少，别装懂） */
function detect() {
  const db = readJson(p('hosts.json'), {}) || {};
  const hosts = Object.entries(db).map(([id, v]) => ({
    id,
    name: v.name || id,
    file: v.file,
    subagent: v.subagent || 'unknown',
    spawn: v.spawn || 'unknown',
    vision: v.vision || 'unknown',
  }));

  // dyops 自己测不出来"宿主有没有子代理"——这只能由 agent 现场试。
  // 所以这里给的是"探测方法 + 降级路径"，不是假装知道。
  return {
    hosts,
    detected: hosts.length,
    note: '子代理能力只能由 agent 现场测试：试着起一个子代理，成功就用 L1，报错/无此能力就降级',
    try_order: ['L1', 'L2', 'L3'],
    ladder: LADDER,
    how_to_test: [
      '1. 调一次宿主的子代理机制（例如让一个子代理只回一句"ok"）',
      '2. 成功 → L1，按 AGENTS.md §6 编排',
      '3. 报错 / 宿主没这个概念 → 试 L2：宿主 CLI 能不能用 `-p` 起一次性会话',
      '4. 都不行 → L3：单 agent 顺序扮演，每个角色产完就把结构化结果写盘',
      '5. 一旦降级，**告诉用户一次**（见 AGENTS.md §15 的话术）',
    ],
  };
}

module.exports = { detect, LADDER };
