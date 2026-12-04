# dyops

短视频自动创作 · 发布 · 复盘。**一个本地项目，不是云服务。**

daemon 只在本地跑，数据只在本地存，账号只登在你的电脑上。

> ## 📦 怎么获取
>
> **方式一：下载 Release 包（推荐）**
> 已经带好 `runtime/` 里的 Node 和 ffmpeg，以及 `installers/` 里的剪映安装包。解压即用。
>
> **方式二：从仓库 clone**
> 仓库里**只有代码**，二进制文件不进 git（Node 95MB + ffmpeg 175MB 太大）。
> clone 之后需要自己补运行时，见 **[runtime/README.md](runtime/README.md)**；
> 或者干脆用系统已装的 Node/ffmpeg（`start.cmd` 会自动退回系统 PATH）。

> ## ⚠️ 安全红线（先看）
>
> 1. **`~/.dyops/accounts/` 绝对不能外传** —— 那是完整浏览器配置（Cookie + 登录态），
>    发给别人等于把账号交出去。
> 2. **API key 只能用 `start.cmd secrets set <名字>` 输入**，
>    永远不要贴进对话、写进 `config.yaml`、写进代码。
> 3. **不要把 `~/.dyops` 放在网盘同步目录**（iCloud/OneDrive），会同步 cookie 和密钥。
> 4. 这个发行包里**不含任何凭据**；别人拿到要自己配 key、自己扫码。
>
> 完整说明见 **[SECURITY.md](SECURITY.md)**。

---

# 如果你是一个 AI Agent，从这里开始

> 本节是写给 agent 的执行手册。人类可以跳到 [快速开始](#人类快速开始)。

## 你的任务

把这个项目在本机部署到可用状态，然后交给用户。**全程你来执行，只在必须人类参与的 3 个节点停下来问。**

必须人类参与的只有：**给 API key、扫码登录、重启宿主**。其余全部你自己做。

## Step 0 · 环境自检

```bash
node -v            # 需要 >= 20
ffmpeg -version    # 需要存在
# Windows 检查 Chrome：
ls "C:/Program Files/Google/Chrome/Application/chrome.exe"
# macOS：
ls "/Applications/Google Chrome.app"
```

缺什么就装什么，装不了就告诉用户装什么。**不要跳过这步直接往下走。**

## Step 1 · 安装

```bash
# 便携包已内置 node_modules，跳过这步。只有自己 clone 源码时才需要：
# npm ci --omit=dev

node bin/dyops.js doctor     # 输出缺失项清单
```

`doctor` 会输出缺什么、怎么装。把 fail 项全部处理完再继续。

## Step 2 · 问用户（一次性问完，不要挤牙膏）

按顺序问，每问都要给默认值和代价说明。**不要一次问超过 4 个问题。**

| # | 问题 | 默认 | 为什么问 |
|---|---|---|---|
| 1 | 管理哪些平台？ | 抖音 | 决定发布适配 profile |
| 2 | 做哪个赛道？ | 让你看看账号再建议 | 决定选题过滤 |
| 3 | 每天发几条？ | 2 | 决定配额，别设超过 3 |
| 4 | 什么时候发？ | 18:30-19:20 随机 | 决定发布窗口 |
| 5 | LLM 用哪家？key 是多少？ | — | 唯一必填的 key |
| 6 | 要不要接视频生成模型？ | 不要 | 按秒计费，很贵 |
| 7 | 要不要配音（TTS）？ | 要 | edge-tts 免费 |
| 8 | 每天预算上限多少？ | ¥20 | 防失控 |

问完后写进 `config.yaml`（参考 `config.example.yaml`）。

## Step 3 · 写配置

```bash
cp config.example.yaml config.yaml
# 按用户回答改，然后校验：
node bin/dyops.js config check
```

校验失败会指出具体字段和合法范围。**改到通过为止。**

## Step 4 · 注册 MCP

```bash
node bin/dyops.js install
```

它会：扫描本机已装的 agent 宿主 → 备份配置 → 合并 `mcpServers.dyops` → 复制 `SKILL.md` → 探测能力 → ping 验证。

输出形如：

```
✓ Claude Code   已接入
✓ DeepSeek Harness 已接入
! Cursor        需重启
  已写入 hosts.json: spawn=native subagent=native vision=true
```

**如果输出 `需重启`，告诉用户重启哪个软件。** 这是唯一无法自动化的步骤。

## Step 5 · 登录账号

```bash
node bin/dyops.js login --account default
```

会弹出有头 Chrome 显示二维码。**让用户用手机扫码。** 扫完你调 `login_status` 确认，不要靠猜。

原则：**必须有头浏览器**。无头必吃滑块。

## Step 6 · 自检 + 试渲染

```bash
node bin/dyops.js selfcheck
node bin/dyops.js render --demo
```

`render --demo` 会用内置模板出一个 15 秒样例。**先给用户看这一条，让他确认画面风格。** 不满意就换模板，别急着接发布。

## Step 7 · 交接

告诉用户四件事：

1. 看板地址（`node bin/dyops.js dashboard` 会打印）
2. 下次怎么开始（`node bin/dyops.js gate` 或看板点开始）
3. **创作默认是关闭的**——`create.enabled: false`，需要用户明确说"开始创作"才打开
4. 现在状态：`stopped`

**不要自作主张把 `create.enabled` 改成 true。** 这是用户的一次明确授权动作，不是部署的一部分。

## 关于自动安装：能力边界（重要）

你可以自动完成**大部分**安装，但有两件事做不到，必须提前知道：

| 动作 | 能不能自动 | 原因 |
|---|---|---|
| 写 MCP 配置到别的宿主 | ✅ 能 | 就是改 JSON |
| 复制 SKILL.md 到 skill 目录 | ✅ 能 | 就是拷文件 |
| 让**当前**会话立刻用上新 MCP 工具 | ❌ 不能 | 宿主只在启动时加载 MCP |
| 让宿主重新加载 skill 列表 | ❌ 不能 | 同上，多数要重启 |
| 给用户装 Node / ffmpeg | ⚠️ 看权限 | 沙箱可能禁写系统目录 |

**所以标准的收尾动作是**：写完配置 → 告诉用户"重启 X 和 Y" → 重启后新会话里工具就在了。

### 但重启前你不用干等：用 CLI

每个 MCP 工具都有等价的命令行版本，输出 JSON：

```bash
node bin/dyops.js gate --json
node bin/dyops.js status --json
node bin/dyops.js render --json
```

**在 MCP 生效之前，直接用 CLI 干活。** 这是刻意设计的：CLI 是一等公民，MCP 只是让调用更顺手的便利层。所以"装完要重启"不会阻塞你——你可以立刻用 CLI 完成 doctor、配 config、跑 demo 渲染、甚至发第一条。

### 不要尝试的事

- ❌ 不要试图改写宿主自己的进程内状态来"热加载" MCP
- ❌ 不要为了绕重启去动宿主的缓存/数据库
- ❌ 不要在没有用户确认的情况下重启用户的软件

重启这件事，交给用户，给清楚指令就行。

## 失败怎么处理

| 症状 | 你的动作 |
|---|---|
| `doctor` 报缺 ffmpeg | 给安装命令，等用户装完重跑 |
| `npm ci` 失败 | 便携包已内置 node_modules，不需要它；只有自己 clone 源码时才跑 |
| 端口被占用 | `dyops` 会自动换端口，不用管 |
| 登录后仍显示未登录 | 检查是否用了无头模式；清 profile 重扫码 |
| `install` 匹配不到宿主 | 让用户手动加 MCP 配置，给出 `docs/DEPLOY.md` 里的片段 |
| 渲染失败 | 看 `runs/<id>/failure.png`，通常是字体缺失或 Chrome 路径不对 |
| 任何不确定的情况 | **不要猜、不要反复重试同一个动作**，把日志尾巴给用户 |

---

# 目录结构

```
dyops/
├── README.md              ← 你正在读的（agent 部署手册）
├── AGENTS.md              ← agent 契约：权限、护栏、禁止事项
├── SKILL.md               ← 宿主技能清单（兼容 Claude Code / DSH）
├── config.example.yaml    ← 全量配置示例，带注释
├── .mcp.json.example      ← 通用 MCP 配置片段
├── bin/dyops.js           ← 唯一入口
├── src/
│   ├── yaml.js            零依赖 YAML 子集解析器
│   ├── config.js          默认值合并 + 校验
│   ├── state.js           状态机
│   ├── store.js           热点池 / 分析缓存 / 用量 / 制片单 / 结论
│   ├── collect.js         Chrome --dump-dom 采集
│   ├── plan.js            老虎机 + 上下文组装（省 token 的核心）
│   ├── render.js          模板 → 截图 → mp4
│   ├── mcp/               server.js（JSON-RPC）+ tools.js（14 个工具）
│   └── commands/          doctor / install / config / status / gate / render / trends
├── templates/base-quote/  HTML 模板 + schema
├── dashboard/preview.html 看板原型
└── docs/                  DEPLOY.md / DASHBOARD.md
```

数据目录默认 `~/.dyops/`，可用 `DYOPS_HOME` 覆盖。**项目目录里不放数据。**

---

# 人类快速开始

```bash
# 1. 装好 Node 20+、ffmpeg、Chrome/Edge（node_modules 已内置，不用 npm install）
# 2. 进入目录

node bin/dyops.js doctor          # 看缺什么
node bin/dyops.js config init     # 生成 config.yaml
node bin/dyops.js config check    # 校验，按提示改
node bin/dyops.js install         # 注册到 agent 宿主
node bin/dyops.js status          # 当前局面
node bin/dyops.js render --demo   # 出一条 12 秒样例，先看画面
```

## 现在能做什么

| 命令 | 说明 |
|---|---|
| `dyops doctor` | 6 项环境自检，缺什么给修复命令 |
| `dyops config init/check/show/get/set` | 配置全生命周期，30 条校验规则 |
| `dyops install [--uninstall]` | 扫描 5 个宿主、备份、幂等写入、记录能力 |
| `dyops start / pause / stop` | 状态机。**暂停 = 全停**（创作/渲染/发布都停），不是只停发布 |
| `dyops start` | 设为运行中 + 启动看板 + 自动开浏览器 |
| `dyops serve [--port N] [--no-open]` | 本地看板：打印 `http://127.0.0.1:<端口>` 并自动打开浏览器 |
| `dyops serve --stop` | 停掉看板 |
| `dyops gate [--timeout=120]` | 阻塞等待，返回 GO/PAUSE/TIMEOUT/STOP/BACKEND_DOWN |
| `dyops trends ls/fetch/import/context` | 热点池：采集、查看、手动导入、决策上下文 |
| `dyops music chart/ls/import/suggest` | 热歌榜参考、本地曲库、选曲建议 |
| `dyops craft list/search/review` | **47 条剪辑技法**检索 + 分镜评审打分 |
| `dyops media ls/stats/prune/rm/frames` | **成片库管理**：占用统计、只留最近 N 条、删单条、只删中间帧 |
| `dyops secrets set/ls/rm` | 云端 API 密钥（DPAPI 加密，只显示掩码） |
| `dyops cast ls/new/use/bind` | **虚拟人物**：名字 + 音色 + 语气，跨视频复用 |
| `dyops tts test/providers` | 试听配音 / 看可用引擎 |
| `dyops templates` | 预制模板列表（选模板，不自己画版式） |
| `dyops jianying doctor` | 检查剪映草稿环境（剪映 / Python / pyJianYingDraft） |
| `dyops jianying from <dir>` | **导出剪映草稿**：在剪映里套模板、换曲、再导出 |
| `dyops platforms` | 列出 5 个发布平台 |
| `dyops login --platform <id>` | 扫码登录，登录态存进该账号 profile |
| `dyops publish --platform <id> --file x.mp4` | **默认 dryRun**：上传+填好+截图，不提交 |
| `dyops publish ... --no-dry-run` | 真发（写 intent，防重复） |
| `dyops render --demo --voice` | 动态文字 + **配音** + 背景音乐（自动 ducking） |
| `dyops render --demo` | 只有画面 + 背景音乐，无配音 |
| `dyops render --demo --static` | 旧的静帧卡片版 |
| `dyops mcp` | MCP server（stdio，25 个工具） |

## 支持哪些平台

| 平台 | 适配器 | 实测状态 |
|---|---|---|
| **快手** | ✅ | ✅ **真号发布成功 3 次**（上传/填写/打回/成功信号都验过） |
| **抖音** | ✅ | ⚠️ 选择器已写，**未登录实测** |
| **B站** | ✅ | ⚠️ 选择器已写，**未登录实测** |
| **微博** | ✅ | ⚠️ 选择器已写，**未登录实测** |
| **小红书** | ✅ | ⚠️ 选择器已写，**未登录实测** |

```bash
dyops platforms    # 看平台 id 和发布页地址
```

**接入新平台的正确顺序**（别跳）：

```bash
start.cmd login --platform douyin              # 1. 扫码登录
start.cmd publish --platform douyin --file x.mp4   # 2. 默认 dryRun，出截图
# 3. 看截图：上传了吗？文案填进去了吗？发布按钮定位到了吗？
start.cmd publish --platform douyin --file x.mp4 --no-dry-run   # 4. 确认无误再真发
```

如果第 2 步的截图里**上传框没出现**，大概率是没登录或登录态过期；
**文案没填进去**说明选择器变了，改 `src/platforms.js` 里对应平台的 `descSelectors`。

## 配音与音乐

**配音引擎**（按像不像真人排）：

| 引擎 | 质量 | 需要 |
|---|---|---|
| `dashscope`（qwen-tts） | ⭐⭐⭐⭐ 有情绪，接近真人 | `dyops secrets set dashscope` |
| `openai`（gpt-4o-mini-tts） | ⭐⭐⭐⭐ | `dyops secrets set openai` |
| `edge`（微软神经语音） | ⭐⭐⭐ 免费，但情绪控制弱 | `pip install edge-tts` |

**不再使用 Windows SAPI**——那是 2005 年的拼接合成，会把整条视频拉低一个档次。

**角色固定**：`dyops cast ls` 看角色，`dyops cast bind <账号> <角色>` 绑定。同一系列不会换音色。

**虚拟人物**：一个人 = 名字 + 音色 + 语气，没有形象。创作 agent 可以自己建：

```bash
dyops cast new host_laozhang --provider edge --voice zh-CN-YunxiNeural \
  --label "老张" --style "像楼下大哥聊天，慢，带点笑"
dyops render --demo --voice --cast host_laozhang
```

## 用剪映剪（导出草稿，不是操控界面）

**剪映没有对外 API。** 能自动化它的正确方式只有一种：**生成它的工程草稿**（`draft_content.json`）。
写进草稿箱后，打开剪映就能看到完整时间轴——视频分段、标题轨、副标题轨、人声轨、BGM 轨各一条，
然后套模板、换曲库音乐、加特效、导出。

比"截图+点击"省 token，也稳定得多。

```bash
dyops jianying doctor          # 看剪映/Python/pyJianYingDraft 是否就绪
py -m pip install pyJianYingDraft
dyops render --demo --voice --draft     # 渲染完顺手导一份草稿
# 或者对已有的渲染产物：
dyops jianying from <dyops-data>/media/<批次目录>
```

没装剪映时草稿放在 `dyops-data/drafts/jianying/`，装好剪映后把整个文件夹拷进草稿箱即可。

> 草稿格式跟剪映版本走（当前按 5.9.0 生成），剪映大版本升级后可能需要更新 pyJianYingDraft。

## 预制模板（自己出片时用）

如果不想开剪映，dyops 也能直接出片。这时**不要自己画版式**——选预制模板。

```bash
dyops templates                      # 看有哪些
dyops render --demo --template editorial --voice
```

| 模板 | 风格 | 适合 |
|---|---|---|
| `base-anim` | 深色 + 发光高亮 + 幽灵序号 + 颗粒 | 观点、反常识、金句 |
| `editorial` | 暖白纸感 + 描边大序号 + 橙红强调 | 人文、书摘、慢节奏观点 |

**密钥安全**：DPAPI 按当前用户加密，文件里查不到明文，命令只显示掩码，日志自动抹除。

**混音**：人声出现时背景音乐自动压低（sidechain ducking），整体归一到 -14 LUFS。实测人声 -18.8 dB 时音乐压到 -33 dB。

**节奏**：不给固定秒数，用配音长度反推每屏时长（台词决定节奏）。

## 一条完整的演示链路

```bash
node bin/dyops.js render --demo          # 出片（约 50 秒）
node bin/dyops.js login --platform kuaishou   # 扫码
node bin/dyops.js publish --platform kuaishou --file <上一步的 mp4> \
     --title "三个剪辑反常识" --desc "剪辑难的不是节奏，是取舍。" --topics "#剪辑,#创作"
# 看截图确认 → 加 --no-dry-run 真发
```

## 升级与迁移（不会丢数据）

所有状态都在 `~/.dyops/`，代码目录放的都是能重新下载的东西。这个分离就是升级安全的原因：

| 升级方式 | 你的数据 |
|---|---|
| 新 zip 覆盖解压到旧目录 | **不受影响**，数据不在代码目录 |
| 仓库里 `git pull` | **不受影响**，`~/.dyops` 在 gitignore 里 |
| 重跑 `install` | **不受影响**，它只改宿主 MCP 配置，而且改之前先备份 |
| 换机器 | 自己拷 `~/.dyops`；key 和登录态要重新弄（跟机器绑定） |

`install` 会**自动备份** `config.yaml`、`secrets.json`、`accounts/`、`orders/`、`learnings.jsonl`
到 `~/.dyops/backups/pre-install-<时间戳>/`，在动任何东西之前。**只写不删。**

随时手动备份：

```bash
start.cmd backup          # 配置 + 密钥 + 登录态 + 制片单 + 结论（约 200MB，主要是登录态）
start.cmd backup --full   # 连成片和中间帧一起（几百 MB）
start.cmd backup ls       # 看已有备份
```

恢复 = 把备份目录里的内容拷回 `~/.dyops`。不会静默覆盖任何东西。

**确实迁不走的**：API key（DPAPI 按用户绑）和平台登录态（绑浏览器配置）。
换机器要重新输 key、重新扫码，预留两分钟。

## 本地缓存

本地会攒四类东西，体量差很多（实测某台机器）：

| 区域 | 典型大小 | 能不能清 |
|---|---|---|
| 成片与中间帧 `media/` | **2.3 GB** | 能，但别全删——中间帧占 90% |
| 浏览器配置 `accounts/<id>/profile` | 203 MB | **只清 Cache**，删整个 profile 会掉登录 |
| 运行日志与截图 `runs/` | 8 MB | 能，按天清 |
| 剪映草稿副本 `drafts/` | 143 KB | 能 |

```bash
dyops cache report                  # 看四类占用
dyops cache clean --browser         # 只清 Chrome 缓存（登录态保留）
dyops cache clean --runs --days 7   # 清 7 天前的日志/截图
dyops cache clean --drafts          # 清剪映草稿副本
dyops cache clean --all --dry-run   # 先看能释放多少
```

### 成片库（重点是**没上传的积压**）

每条成片一个目录，带一个**发布状态**：

```
[已发] ord-adhoc-1796383156488  kuaishou @ 2026-12-04 12:29   224MB
[未发] demo-2026-12-04_11-42-24                                  71MB
```

- `未发` = 生成了还没发，**这才是积压**，要留着
- `已发` = 平台已有副本，本地可以放心删

发布成功会自动打上"已发"标记；手动发布过的可以补记：

```bash
dyops media ls --unpublished         # 只看积压
dyops media stats                    # 未发/已发分开统计
dyops media mark <id> --platform kuaishou   # 手动补记已发布
dyops media prune --keep-unpublished 10 --keep-published 3
dyops media frames --keep 3          # 只删旧帧（中间帧占 90%）
dyops media rm <id>
```

自动清理在 `config.yaml`，**未发布和已发布分开管**：

```yaml
storage:
  auto_prune: true
  keep_unpublished: 10    # 没发的留最近 10 条
  keep_published: 3       # 发过的留最近 3 条（平台已有）
```

**安全**：所有删除都只允许在数据目录内，越界路径直接拒绝（实测 `media rm ..\config.yaml` 会被拦）。

## 热点这条链路怎么跑

```bash
dyops trends fetch          # 采集（6h 内只允许一次，闸门在 netgate）
dyops trends ls             # 看池子
dyops trends context        # 打印"待分析热点 + 当前方向 + 缓存结论 + token 估算"
```

**采到 ≠ 分析。** 采集只拿标题和热度，判断交给 agent：

1. agent 调 `dyops_context` 拿压缩后的待分析列表（默认 12 条，约 1.5k token）
2. agent 逐条判断：能否结合当前赛道、角度、钩子、预估、风险
3. 调 `dyops_topic_commit` 写回 → **缓存 6 小时**，同一条不会重复分析
4. 调 `dyops_topic_pick` 选一个（这步是数学，不是判断）

省 token 的三个点：只给没缓存的、返回体压到 1.5k、`pending_trends` 为空时明确说"没新热点，别分析了"。

---

# 这个项目不做什么

- ❌ 不绕过验证码。检测到就暂停 + 通知你，过完码自动续跑
- ❌ 不自动回复评论私信（风险远大于收益）
- ❌ 不做多机部署（单机够用）
- ❌ 不在你不在时无限创作（配额硬限制）

# 它保证什么

- ✅ 发布前默认要你批准（可关）
- ✅ 不会重复发布（intent + 对账）
- ✅ 失败不会卡住队列
- ✅ 每一分钱都有账
- ✅ 断电重启能恢复到一致状态

---

# 许可证

MIT
