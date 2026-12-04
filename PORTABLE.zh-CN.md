# dyops 便携包 · 从这里开始

> **完整包**：内置 Node 运行时、ffmpeg、剪映安装包、node_modules。
> 拷到新机器解压就能跑，**不用装 Node、不用装 ffmpeg、不用 npm install**。

> ## ⚠️ 先读这个
>
> **包里没有、也永远不会有任何账号凭据**（key、Cookie、登录态）。
> 所有敏感数据都在 `~/.dyops/`，和这个目录分离。
>
> - **`~/.dyops/accounts/` 绝对不能发给别人** —— 里面是完整浏览器配置，等于把账号交出去
> - **API key 只用 `start.cmd secrets set <名字>` 输入**，永远不要贴进对话、写进配置、写进代码
> - 详细说明见 **[SECURITY.md](SECURITY.md)**，装之前花两分钟读一遍

---

## 一、包里已经带了什么

| 东西 | 位置 | 说明 |
|---|---|---|
| Node 运行时 | `runtime\node\node.exe` | v26 LTS，便携版，不写注册表、不改 PATH |
| ffmpeg + ffprobe | `runtime\ffmpeg\bin\` | 静态构建，解压即用 |
| 项目依赖 | `node_modules\` | playwright-core，已装好 |
| 剪映安装包 | `installers\JianyingPro-installer.exe` | 没装剪映时用它 |
| 技法库 | `src\craft\kb.json` | 47 条剪辑/文案规则 |

外部只剩一样：**Chrome 或 Edge**（几乎每台 Windows 都有，没有就让用户装个 Chrome）。

---

## 二、启动方式（重要）

**不要用 `node bin/dyops.js`**，用包里的启动器——它会自动指向内置运行时：

```bat
start.cmd doctor
start.cmd render --demo --voice
```

`start.cmd` = 设置 PATH 到 `runtime\` 下 → 调 `bin\dyops.js`。

---

## 三、完整部署引导

见 **[SETUP-GUIDE.md](SETUP-GUIDE.md)** —— 给 agent 看的分步手册，写清了：
- 哪些步骤 agent 自己做
- 哪些必须用户点鼠标（装剪映、扫码、给 key）
- 对应的引导话术，以及"做好了说继续"的停顿点

给人类看的简版：

```bat
start.cmd doctor                 :: 自检
start.cmd config init            :: 建配置
start.cmd jianying doctor        :: 看剪映装了没
start.cmd secrets set dashscope  :: 配置 qwen 配音（自己输，不要贴对话里）
start.cmd login --platform kuaishou
start.cmd render --demo --voice
```
会列出缺什么，并给修复命令。全部 ✓ 再往下。

---

## 三、如果你想让它真正干活（发布）

```bash
node bin/dyops.js config init        # 生成 config.yaml
node bin/dyops.js config check       # 按提示改
node bin/dyops.js install            # 注册到你的 agent 宿主（Claude Code / DSH / Cursor ...）
node bin/dyops.js login --platform kuaishou   # 扫码登录
```

**注意**：`install` 之后需要**重启 agent 宿主**才能真正调用 MCP 工具。重启前可以先用 CLI。

---

## 四、五分钟出一条片子（不需要登录）

```bash
node bin/dyops.js render --demo --voice
```

输出 mp4 到 `~/.dyops/media/demo-<时间>/video.mp4`。

不想配音就：`node bin/dyops.js render --demo --music calm`。

---

## 五、这份包里有什么

```
dyops/
├── README.md              ← agent 部署手册（Step 0~7，最详细）
├── AGENTS.md              ← agent 契约：权限、护栏、创作流程
├── SKILL.md               ← Claude Code / DSH 的技能清单
├── PORTABLE.md            ← 你正在读的这个
├── config.example.yaml    ← 全量配置示例
├── bin/dyops.js           ← 唯一入口（21 个命令）
├── src/                   ← 全部逻辑（零依赖运行时，只有 playwright-core）
│   ├── craft/kb.json      ← 47 条剪辑技法库
│   ├── templates.js       ← 预制模板加载
│   └── mcp/               ← MCP server（21 个工具）
├── templates/             ← 3 套视觉模板
├── python/jy_build.py     ← 剪映草稿生成（pyJianYingDraft 桥接）
├── tools/                 ← 布局/分行自检
├── docs/                  ← CUTTING（技法）/ DEPLOY（排障）/ DASHBOARD / VERIFIED
└── node_modules/          ← 已内置，13MB
```

**数据不在这里**：所有运行数据（登录态、视频、日志、密钥）都在 `~/.dyops/`，与项目目录分离。
换机器时项目可以直接拷，数据要单独迁移（含登录态，注意保密）。

---

## 六、它到底靠什么出片（架构）

```
文字/分镜 JSON
   ↓ HTML + CSS + JS（每帧由 window.__seek(t) 计算）
Chrome headless 逐帧截图（JPEG，30fps）
   ↓
ffmpeg 编码 mp4
   ↓
TTS 配音（qwen 云端 / edge）+ BGM + sidechain ducking
   ↓
发布（Playwright 驱动真实浏览器） 或 导出剪映草稿
```

**没有视频模型**。画面是代码画出来的（HTML/CSS），所以：
- 可控、可复现、零边际成本
- 上限是"排版好看"，做不出实拍/复杂特效
- 要更强的画面：导出剪映草稿，用剪映的模板和素材

---

## 七、常见问题

**Q：`doctor` 说找不到 Chrome？**
装个官方 Chrome 就行；代码会自动找 Chrome，找不到会退到 Edge。

**Q：qwen 配音报 404 Model not exist？**
模型名必须是 `qwen3-tts-flash`（不是 `qwen-tts`）。已内置默认值。
密钥设置：`node bin/dyops.js secrets set dashscope`

**Q：密钥安全吗？**
Windows 下用 DPAPI 按当前用户加密，文件里查不到明文，日志自动抹除，命令只显示掩码。
换到另一台机器后**需要重新设置**（DPAPI 绑定当前用户）。

**Q：能不用 Python 吗？**
能。不用 qwen TTS、不用剪映草稿的话，只靠 Node + ffmpeg + Chrome 就能跑（edge-tts 也要 Python，但可以完全不加配音）。
