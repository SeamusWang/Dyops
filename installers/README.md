# installers —— 安装包

这个目录**保留结构**，但 `.exe` 不进 git 仓库（二进制文件不适合版本控制）。

## 这里放什么

```
installers/
└── JianyingPro-installer.exe    ← 剪映专业版安装包（约 3MB）
```

## 怎么拿到

**方式一**：发行版 zip 里已经带了，解压后放回来。

**方式二**：自己去官网下 https://www.capcut.cn/ （剪映专业版），
把安装包改名成 `JianyingPro-installer.exe` 放进这个目录。

## 为什么需要它

不是必须的。不装剪映也能出片（本项目的渲染器只依赖 ffmpeg）。

装剪映的价值：`dyops jianying from <渲染目录>` 会把成片导出成
**剪映工程草稿**（`draft_content.json`），打开剪映就能看到完整时间轴
——视频分段、标题轨、副标题轨、人声轨、BGM 轨各一条，
然后套模板、换曲库音乐、加特效、导出。

详见 `docs/CUTTING.md` 和 `docs/VERIFIED.md` 的"剪映草稿"一节。
