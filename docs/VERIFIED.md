# 验证状态

> 最后更新：2026-12-04 · Node v24.16.0 · Windows · ffmpeg 2025-05-19 · Edge（无 Chrome，走 Edge 内核）

## 端到端结论

**一条 HTML 动画 + 背景音乐的视频，已经真实发布到快手并通过平台审核队列。**

发布成功截图（页面顶部「内容发布成功」）：
`~/.dyops/runs/publish-kuaishou-1796376736147/05-success.png`

---

## 已实测通过

### 基础

| 项 | 命令 | 结果 |
|---|---|---|
| 全部 JS 语法 | `node --check` | 通过 |
| 环境自检 | `dyops doctor` | 6 项正常 |
| 配置解析 | `config init/check` | 嵌套、内联数组、内联对象、带冒号字符串全部正确 |
| 配置修改 | `config set` | 写入+校验；非法值拒绝并回滚 |
| 宿主注册 | `install`（假 HOME） | 写入正确，**保留原有 `other` server 与 `theme`** |
| 幂等 / 卸载 | `install` ×2 / `--uninstall` | 二次运行"已是最新"；卸载只删 dyops |
| BOM 兼容 | 带 BOM 的 `.claude.json` | 正常解析（曾因此丢配置，已修） |
| 状态机 | `start/pause/stop` | STOP(3) / GO(0) / TIMEOUT(2, 3 秒准时) |
| MCP 协议 | initialize / tools/list / tools/call | 合法 JSON-RPC，16 工具 |

### 渲染

| 项 | 结果 |
|---|---|
| 静帧版 `render --demo --static` | 4 帧 → mp4（193KB） |
| 动画版 `render --demo` | **30fps**，实测 `r_frame_rate=30/1`，538 帧 / 17.58 秒 / 4.3MB |
| 抓帧性能 | PNG 332ms/帧 → **JPEG 32ms/帧**（10 倍），30 秒视频约 30 秒渲染完 |
| 配音版 `--voice` | TTS 逐句合成 → 台词长度决定每屏时长（4.12/5.08/4.44/4.28 秒） |
| 文案自然度 | 旧文案 78 分（抓到「其实」+ 超长分句）→ 改后 100 分 |
| 画面元素 | 只有内容本身：无进度条、无标签、无 AI 水印 |
| 标题分行 | 平衡分行（canvas 量宽 + 均分），8 组标题全部无单字行 |
| 字号自适应 | 132 → 82px 自动降，超长标题 4 行内落进安全区 |
| 布局边界 | `tools/check-layout.js` 5 组用例全部在安全区内（左右 96/140，上下 260/380） |
| 音轨 | h264 + aac 44.1k 立体声；整体 −16~−17 LUFS |
| 混音 | 人声 −18.6 dB，音乐独奏段 −33 dB（sidechain ducking 生效） |

### 配音与音乐（能力验证）

| 项 | 结果 |
|---|---|
| TTS 引擎 | Windows SAPI `Microsoft Huihui`（zh-CN），离线 |
| 合成一段中文 | 41 字 → 8.47 秒，44.1k 单声道 |
| 人声铺轨 | 按场景起始时间 + 0.26s 偏移 adelay 对齐 |
| 曲库导入 | `music import` 导入 2 首并打标签，`pick` 正确命中 |
| 热歌榜 | 网易云热榜 200 首（曲名/歌手/热度），只做参考不下载音频 |
| 端到端（走 MCP 工具） | status → music_suggest → order_create → render(voice) → order_get → quota，全部通过，80 秒 |

### 云端 TTS（qwen，实测）

| 项 | 结果 |
|---|---|
| 引擎 | 阿里云百炼 `dashscope`，**模型名是 `qwen3-tts-flash`** |
| 重要发现 | `qwen-tts` / `cosyvoice-v1` 在该账号返回 **404 Model not exist**；`qwen3-tts-flash` 可用 |
| 合成 | ✅ narrator(Cherry) 5.52s、lively(Ethan) 4.48s |
| 返回结构 | `output.audio.url` → OSS 直链，需下载后转 wav |
| 计费 | 按字符数，`usage.characters` |
| 失败兜底 | 语气/语速参数不被支持时自动去掉重试一次 |
| 密钥 | DPAPI 加密；实测 `secrets.json` 无明文；日志经 `redact` 输出 `Bearer ***` |

### 发布（qwen 配音，第三次真实发布）

| 项 | 结果 |
|---|---|
| 流程 | craft 评审 100 → 渲染（qwen 配音 + BGM）17.2s → dryRun（按钮定位 ✓ / 描述回读 ✓）→ 真发 |
| 结果 | ✅ `PUBLISHED`，作品管理里 **共 1 个作品 · 审核中**，文案与话题正确 |
| 修复 | 成功后立刻截图会拍到"共 0 个作品"，改为跳转后等 4 秒再截 |

### 剪映草稿

| 项 | 结果 |
|---|---|
| 结论 | 剪映**没有对外 API**；可自动化的唯一正道是生成它的工程草稿 |
| 桥梁 | `pyJianYingDraft`（GitHub 5.2k★），`pip install pyJianYingDraft` |
| 实测环境 | 剪映专业版 **11.9.3.14954**（D:\App\JianyingPro） |
| 草稿目录 | `%LOCALAPPDATA%\JianyingPro\User Data\Projects\com.lveditor.draft`（已自动识别） |
| 生成 | ✅ `dyops jianying from <渲染目录>` 产出 `draft_content.json` + `draft_meta_info.json` |
| 轨道结构 | 视频 4 段 / 标题 4 / 副标题 4 / 人声 1 / BGM 1（BGM 音量 0.35） |
| 画布 | 1080×1920 @ 30fps，时长 30.38s |
| **剪映识别** | ✅ **草稿箱里出现 `dyops_v1`，显示 10.4M · 00:31**（说明剪映成功解析了草稿） |
| 未验证 | 双击打开后的时间轴画面（没做 GUI 点击自动化）；缩略图是黑块（剪映自己的封面缓存） |
| 踩坑 | 同轨文本重叠、音频容器时长比采样时长大几百微秒、视频段起止未重算、meta 是空模板——都已修 |

复现：

```bash
dyops jianying doctor
dyops jianying from <dyops-data>/media/<批次目录> --name 我的草稿
# 重启剪映 → 草稿箱
```

### 虚拟人物与模板

| 项 | 结果 |
|---|---|
| 人物创建 | ✅ `cast new host_laozhang --provider edge --voice ... --label 老张 --style ...` |
| 人物复用 | ✅ 渲染时 `--cast host_laozhang`，`persona` 正确带入 |
| 人物绑定 | ✅ `cast bind <账号> <人物>`，系列内音色不变 |
| 密钥加密 | ✅ DPAPI；实测 `secrets.json` 里查不到明文；`redact` 把日志中的 key 换成 `***` |
| 无 key 行为 | ✅ 默认人物走 dashscope，无 key 时明确报错，**不降级成机器音** |
| 模板库 | ✅ 3 个（base-anim / editorial / base-quote 静帧） |
| 模板差异 | ✅ editorial 实测：暖白纸感 + 描边序号 + 橙红，与深色版明显不同 |
| 布局自检 | ✅ 两个动画模板都过 `check-layout` |

### 技法库与创作能力

| 项 | 结果 |
|---|---|
| 技法条目 | **41 条**，8 类：钩子 5 / 结构 6 / 节奏 6 / 字幕 5 / 视觉 6 / 声音 5 / 结尾 4 / 平台 4 |
| 检索 | `craft search "开头 抓人"` → 反常识钩子 / 数字反差，每条含做法+例子+反例 |
| 评审（烂脚本） | **15 分**，7 条问题：首屏无钩子、自我介绍开头、标题 30 字、文字墙、无配音、结尾客套 |
| 评审（好脚本） | **100 分**，通过项：首屏有钩子、结尾有落点 |
| MCP 工具 | `dyops_craft`（search/list/review），渲染返回里自动附带 `craft_review` |
| 工具总数 | **18 个** |

评审规则覆盖：钩子特征、自我介绍拦截、单屏字数、文字墙、单屏时长、总时长、有无配音、语速区间、结尾客套、结尾落点、节奏单调、高亮过量。

### 布局自检工具

```bash
node tools/check-layout.js   # 越界 / 安全区
node tools/check-lines.js    # 分行质量（单字行、超 4 行）
```

实测输出：

```
✓ 1. 剪辑难的不是节奏      size=132px 行=[4+4]
✓ 5. 这是一个特别特别长的…  size= 82px 行=[10+10+10+7]
✓ 8. 为什么你剪了三个月…    size=132px 行=[5+5+4]
分行全部正常
```

### 采集与分析

| 项 | 结果 |
|---|---|
| 微博热搜采集 | **53 条真实热点（带热度）**，14 秒 |
| 抖音热榜 | ❌ 需要登录，当前回退微博 |
| 分析缓存 | pending 5 → 0，cached 5，同一条 6 小时内不重复分析 |
| 上下文体积 | 12 条待分析 = **550 token** |

### 发布（快手，真号实测）

| 项 | 结果 |
|---|---|
| 扫码登录 | ✅ 真实扫码成功，登录态持久化 |
| 未登录识别 | ✅ 返回 `NEED_LOGIN` + 自动截二维码 |
| 上传 | ✅ 视频上传，预览出现 |
| 填写 | ✅ 描述 + 话题写入 |
| **描述回读校验** | ✅ 填完回读比对，不一致会如实报 `descVerified:false` |
| 遮挡层 | ✅ 解决 react-joyride 新手引导挡住点击 |
| 危险操作防护 | ✅ 白屏检测、严格按钮匹配（不误点侧边栏「发布作品」） |
| 提交 | ✅ **两次真实发布成功**，`内容发布成功` toast |
| intent 记录 | ✅ 提交前落盘 |

**最终发布版本**（2026-12-04 18:07）：

- 30.04 秒 / 1080×1920 / h264+aac / 2.87MB / −17.2 LUFS
- 4 个分镜，时长 4.88 / 8.62 / 8.17 / 8.70 秒（由配音长度决定）
- 有配音、有曲库 BGM、有 ducking
- 画面无进度条、无标签、无 AI 水印
- 评审 100 分，渲染后复查仍 100 分
- 截图：`runs/publish-kuaishou-1796378878097/05-success.png`

---

## 踩到并修掉的坑（都是真问题）

1. **install 曾会清空用户整个 MCP 配置** —— Windows 带 BOM 的 `.claude.json` 解析失败，兜底 `{}` 覆盖原文件。已修为"解析失败就拒写"。
2. **删 DOM 节点导致 React 白屏** —— 快手的新手引导是 react-joyride，最初把整棵子树 `remove()`，应用直接崩成空白页。改为注入 CSS 隐藏 + 指针穿透，不动 DOM 树。
3. **模糊匹配会点错按钮** —— 页面上有「发布作品」（侧边栏）、「发布视频」（标题）、「发布」（真按钮）。改为：语义按钮优先 → 严格文本相等 → 排除 x<300 的侧边栏元素。
4. **PowerShell `Set-Content` 把中文源码写坏** —— 两次。教训：改含中文的文件只用编辑器工具，不用 shell 重定向。
5. **`findSubmit` 找不到 div 按钮** —— 快手按钮是 `div[class*="button"]` 不是 `<button>`，已扩选择器。
6. **场景边界闪黑** —— 淡出在 0.92、淡入在 0，中间有黑场。改为淡出延后到 1.0~1.12，形成真叠化。

---

## 未实现

| 项 | 状态 |
|---|---|
| 抖音 / B站 / 微博 / 小红书 的**真机验证** | ⬜ 只有适配器和选择器，未登录实测 |
| TTS 配音 + 逐字字幕 | ⬜ 只有背景音乐，没有人声 |
| 数据回收（播放/完播） | ⬜ 需要各平台的后台数据接口 |
| 看板服务端 | ⬜ 只有静态原型 |
| daemon 常驻 + 自启动 | ⬜ 目前靠 `dyops gate` 手动拉 |
| 打回重传 | ⬜ |

---

## 复现命令

```bash
cd dyops
node bin/dyops.js doctor
node bin/dyops.js config init && node bin/dyops.js config check

node bin/dyops.js render --demo                     # 动画 + 音乐，48 秒
node bin/dyops.js login --platform kuaishou         # 扫码
node bin/dyops.js publish --platform kuaishou \
  --file <上一步的 video.mp4> \
  --desc "剪辑难的不是节奏，是取舍。" --topics "#剪辑,#创作"        # 预览
node bin/dyops.js publish ... --no-dry-run          # 真发
```
