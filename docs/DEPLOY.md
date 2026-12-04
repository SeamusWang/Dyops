# 手动部署与排障

`node bin/dyops.js install` 会自动完成下面大部分步骤。这份文档给两种情况：
1. 自动安装失败，需要手工兜底
2. 你想知道它到底改了什么

---

## 依赖

| 依赖 | 版本 | 检查 | 装法 |
|---|---|---|---|
| Node.js | ≥ 20 | `node -v` | nodejs.org |
| ffmpeg | 任意新版 | `ffmpeg -version` | `winget install ffmpeg` / `brew install ffmpeg` |
| Chrome | 任意新版 | 见下 | 装官方 Chrome |
| 磁盘 | ≥ 5GB | — | — |

Chrome 路径：

- Windows：`C:\Program Files\Google\Chrome\Application\chrome.exe`
- macOS：`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`
- Linux：`which google-chrome`

---

## 手动注册 MCP

### Claude Code

配置在 `~/.claude.json`（用户级）或项目级 `.mcp.json`。加：

```json
{
  "mcpServers": {
    "dyops": {
      "command": "node",
      "args": ["/绝对路径/dyops/bin/dyops.js", "mcp"]
    }
  }
}
```

### DeepSeek Harness

在宿主设置里添加 MCP server，命令同上。

### Cursor

`~/.cursor/mcp.json` 或项目内 `.cursor/mcp.json`，格式同上。

### Cline / Windsurf / 其他

找到对应的 `mcp_config.json` / `mcpServers` 配置，粘贴 `.mcp.json.example` 的内容并把路径替换成绝对路径。

### 完全不支持 MCP 的宿主

用 CLI 兜底：

```bash
node bin/dyops.js gate --plain      # 阻塞等待，纯文本输出
node bin/dyops.js status
```

agent 用 shell 调用即可，功能不缩水，只是没有结构化返回。

---

## 数据目录

默认 `~/.dyops/`，结构：

```
~/.dyops/
├── config.yaml
├── state.json          当前 running/paused/stopped
├── accounts/<id>/      浏览器 profile（含登录态，注意保密）
├── orders/             制片单
├── runs/               执行记录 + 失败截图
├── media/              产物
├── trends/             热点池
└── learnings.jsonl     策略记忆
```

换位置（可选，**一般不用改**）：设 `DYOPS_HOME=D:\dyops-data` 再启动。
不设就用默认的 `~/.dyops`，程序会自动创建。

---

## 排障

### 登录后仍显示未登录

1. 确认 `runtime.headless: false`
2. `node bin/dyops.js logout && node bin/dyops.js login`
3. 检查 profile 目录是否可写

### 发布时卡在上传

看 `runs/<id>/failure.png` 和 `step.txt`。常见原因：

- 上传页 React 还没挂载完（正常要等 ~10s）
- 平台改版，选择器失效 → 需要更新 `src/publish/selectors.ts`
- 弹窗挡住了发布按钮（封面弹窗常见）

### 渲染失败

- 缺字体：装 `Noto Sans SC` / `PingFang SC`
- Chrome 路径不对：设 `runtime.chrome_channel`
- 内存不足：降分辨率或减分镜数

### 端口被占用

`web.port: 0` 会自动选空闲端口，不用管。

### 安全软件拦截

单文件二进制可能被误杀。改用 `node bin/dyops.js` 方式，或把项目目录加白名单。

---

## 卸载

```bash
node bin/dyops.js uninstall     # 回滚宿主配置
rm -rf ~/.dyops                 # 删数据（含登录态，不可恢复）
```

`uninstall` 会用安装时的备份恢复宿主配置，不会破坏你自己的其他 MCP 设置。
