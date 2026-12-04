# runtime —— 内置运行时

这个目录**保留结构**，但二进制文件不进 git 仓库（Node 95MB + ffmpeg 88MB，太大）。

```
runtime/
├── node/
│   └── node.exe          ← 便携版 Node（约 95MB）
└── ffmpeg/
    └── bin/
        └── ffmpeg.exe    ← 静态构建（约 88MB）
```

**只带 `ffmpeg.exe` 就够**，不需要 `ffprobe.exe`：程序取时长时会先试 ffprobe，
没有就解析 `ffmpeg -i` 的输出，结果一样。省掉 88MB，打包后才能压进 100MB 以内。

## 怎么拿到二进制

**方式一（推荐）：下载 Release 包**

发行版 zip 里已经带了这两个文件，解压后放回对应位置即可。

**方式二：自己下载**

| 文件 | 下载地址 |
|---|---|
| Node 便携版 | https://nodejs.org/dist/ 选 `node-vXX-win-x64.zip`，解压后把 `node.exe` 放进 `runtime/node/` |
| ffmpeg | https://www.gyan.dev/ffmpeg/builds/ 下 `ffmpeg-release-essentials.zip`，把 `ffmpeg.exe` 放进 `runtime/ffmpeg/bin/`（`ffprobe.exe` 可选） |

**方式三：不装，用系统的**

删掉 `runtime/` 整个目录也行——`start.cmd` 会自动退回系统 PATH 里的 `node` 和 `ffmpeg`。
前提是系统里已经装了这两个（`node -v`、`ffmpeg -version` 能跑）。

## 为什么放这里而不是让用户装到系统

- 便携：删掉文件夹就是卸载，不写注册表、不改 PATH
- 可复现：每台机器版本一致，不会因为用户装的 ffmpeg 版本不同出怪问题
- 不打架：不会覆盖用户已有的 Node/ffmpeg

## 校验

放好之后跑：

```bat
start.cmd preflight
```

「内置 Node」和「内置 ffmpeg」两行显示 ✓ 就对了。
如果显示"存在但跑不起来"，多半是被杀软隔离了，把 `runtime/` 加白名单。
