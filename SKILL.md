---
name: dyops
description: Create, publish, and analyze short videos on Douyin, Kuaishou, Bilibili, Weibo and Xiaohongshu. Includes a 41-entry editing-technique library with script scoring. Operates a local project; deploy it first by following README.md.
---

# dyops

短视频自动创作 · 发布 · 复盘。

## 首次使用

这个 skill 背后是一个**本地项目**，不是一组远程工具。首次使用必须先部署：

1. 读项目根目录的 `README.md`，按 **"如果你是一个 AI Agent"** 一节依次执行 Step 0~7
2. 读 `AGENTS.md` 了解你的权限边界、护栏和创作流程
3. 部署完成后，你会有一组 `dyops_*` MCP 工具（18 个）

**部署只需要人类做三件事**：给 API key、扫码登录、重启宿主软件。

## 创作时按这个顺序（不要跳）

```
dyops_craft(search)  → 取 2~3 条技法
写 scenes（每屏一个信息点，写 vo 台词）
dyops_craft(review)  → score < 65 就改，别渲染
dyops_render(voice:true) → 台词长度决定每屏时长
dyops_publish(dry_run) → 看截图 → 再真发
```

**技法库有 41 条**：钩子 5、结构 6、节奏 6、字幕 5、视觉 6、声音 5、结尾 4、平台 4。
不要凭感觉写，遇到不确定的情境就 `dyops_craft({action:"search", query:"..."})`。

## 部署之后

- 开场先调 `dyops_brief` 拿当前局面（≤1500 token）
- 等待用 `dyops_gate`，**不要轮询**
- 所有工具返回 `flow.next`，照它执行：`continue` / `gate` / `stop` / `heal`
- 收到 `STOP` 就结束，不要总结

## 关键约束

- 创作/发布/渲染次数有硬配额，超了工具会拒，不要绕
- 默认人工审批才发布
- 不绕过验证码，不自动回复评论
- 音乐只能参考热歌榜，**不要下载受版权保护的音频**
- 记忆在磁盘（`learnings.jsonl` / `orders/`），不在你的上下文里
