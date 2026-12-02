# KTV Web 点歌系统

网页版 KTV 点歌系统：大屏播放 + 手机扫码点歌，音乐搜索与播放通过自建的网易云 / QQ 音乐 API 服务提供。

## 功能

- **大屏播放页** (`/`)：音乐播放、滚动歌词、待唱列表、二维码扫码入口
- **手机点歌页** (`/mobile`)：本地曲库按歌手索引、搜索歌曲（网易云 / QQ 音乐）、点歌、置顶、删除
- **逐字 KTV 制作台** (`/studio`)：支持 B站链接或本地曲库视频，分离人声、歌词对齐、渲染逐字 KTV 视频
- **本地曲库管理** (`/library`)：B站链接下载入库、B站收藏夹逐条入库、歌手设置、文件名修改与视频删除
- **实时同步**：WebSocket 同步播放队列，手机点歌后大屏即时更新

## 逐字 KTV 制作

`/studio` 参考 [Trinkle23897/karaoke](https://github.com/Trinkle23897/karaoke) 的制作链路，提供可本地运行的轻量版本：

```text
B站链接 / 本地曲库视频 → 准备源视频 → 准备歌词（手工 / 网易云 / QQ / LRCLIB）
        → 分离主唱与伴奏 → Qwen3-ForcedAligner 逐字时间戳
        → ASS 逐字扫亮字幕 + 原始音轨 → MP4
```

人声分离主要用于获得干净的主唱轨做 Qwen 对齐；成片默认封装原始音轨（保留原唱）。需要纯伴奏版时设置 `KTV_RENDER_AUDIO=accompaniment`。

### 环境准备

需要系统已安装 `ffmpeg` 与 `ffprobe`（建议 ffmpeg 带 `libass`）以及 Python 3.11+，然后安装模型环境：

```bash
npm run ktv:setup
```

使用 Docker 部署时无需执行此步骤：`ktv-web` 镜像已包含运行依赖，模型会缓存在 `ktv-model-cache` 卷中。

首次对齐会下载 [Qwen3-ForcedAligner-0.6B](https://huggingface.co/Qwen/Qwen3-ForcedAligner-0.6B)（约 1.8 GB），首次分离也会下载分离模型。默认：

- `KTV_ALIGNER=qwen`（Qwen3-ForcedAligner-0.6B）
- `KTV_QWEN_MODEL=Qwen/Qwen3-ForcedAligner-0.6B`
- `KTV_SEPARATOR_MODEL=UVR-MDX-NET-Inst_HQ_3.onnx`（audio-separator）

如需离线或提前下载模型：

```bash
KTV_DOWNLOAD_QWEN=1 npm run ktv:setup
```

### 使用

1. 启动网易云、QQ、B 站解析服务与主服务（或直接 `npm run dev:all`）：

```bash
npm run services:start
npm run dev:server
npm run dev:client
```

2. 打开 `http://localhost:5173/studio`（或开发端口），选择「B站 / 在线视频」并粘贴链接，或选择「本地曲库」搜索并选中一个已入库视频。
3. 歌名/歌手可留空自动读取。展开「搜索 / 编辑歌词」可按歌名、歌手或关键词搜索网易云音乐、QQ 音乐、LRCLIB 候选；选择版本后歌词会填入编辑框，可删除错误段落、补字或直接改成该视频实际演唱版本，提交时以编辑框内容为准。
4. 提交后页面会显示下载、歌词、分离、对齐、渲染各阶段进度；完成后可播放并下载 MP4、ASS 字幕与时间轴 JSON。
5. 检查成片无误后点「提交到 LOCAL 曲库」，会把 MP4 复制到 `LOCAL_KTV_PATH`（默认 `/Users/li/KTV`）并登记到本地曲库数据库；同名曲目会覆盖视频并复用原记录。
6. 「最近制作」中的「删除」会清理该任务的下载、分离、字幕、成片和日志等全部任务资源；已入库的 LOCAL 副本不会被删除，正在处理的任务需等结束后再清理。

使用本地曲库视频时，服务端只接受曲库记录 ID，并在任务开始时把视频复制到该任务目录，不会按前端传入的任意路径读取文件。未开启自动入库时，成片只保留在制作任务中；提交到 LOCAL 曲库时沿用同名覆盖规则，因此同名 KTV 成片会替换原曲库视频并复用原记录。

### B站视频直接入库

如果不需要逐字字幕，可只下载原视频并登记到本地曲库：

1. 打开 `/library`，粘贴 B站视频链接后点「下载入库」；任务完成后自动写入 `LOCAL_KTV_PATH`。
2. 也可以进入手机点歌页选择「B站」，用收藏夹 Tab 切换视频列表；点「配置」可只展示需要的收藏夹，再在每条视频右侧单独点「入库」。
3. 在 `/library` 的「曲库文件」列表中可搜索、设置歌手、改名或删除视频。歌手支持新增、修改、清空和恢复文件名自动识别，并会同步到手机点歌页的本地歌手索引；改名会同步修改 MP4 文件名与曲库记录；删除会移除该视频及对应的分离音轨文件。

### 配置

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `KTV_PYTHON` | 优先 `.venv/bin/python` | 流水线 Python 解释器 |
| `KTV_ALIGNER` | `qwen` | 对齐器；`qwen` 或回退 `whisper` |
| `KTV_QWEN_MODEL` | `Qwen/Qwen3-ForcedAligner-0.6B` | Hugging Face ID 或本地模型目录 |
| `KTV_QWEN_DEVICE` | `auto` | `auto` / `cpu` / `cuda:0` 等 |
| `KTV_QWEN_DTYPE` | `auto` | CPU 默认 `float32`，CUDA 默认 `bfloat16` |
| `KTV_QWEN_LOCAL_ONLY` | 未设置 | 设为 `1` 时只读本地模型，不联网 |
| `KTV_QWEN_SINGLE_PASS` | `300` | 超过该秒数的歌曲分段对齐 |
| `KTV_QWEN_THREADS` | `4` | CPU 推理线程数 |
| `KTV_WHISPER_MODEL` | `small` | 仅 `KTV_ALIGNER=whisper` 回退时使用 |
| `KTV_SEPARATOR_MODEL` | `UVR-MDX-NET-Inst_HQ_3.onnx` | audio-separator 模型文件名 |
| `KTV_MIN_LYRIC_COVERAGE` | `0.45` | 歌词与对齐 token 的最低匹配度 |
| `KTV_MAX_DURATION` | `900` | 单条视频最长秒数 |
| `KTV_CONCURRENCY` | `1` | 同时制作的视频数（模型很吃内存） |
| `KTV_RENDER_AUDIO` | `original` | 成片音轨：`original` 保留原唱，`accompaniment` 输出纯伴奏 |
| `KTV_DATA_DIR` | `server/data/ktv-jobs` | 任务、日志与成片目录 |
| `KTV_FONT_NAME` | `PingFang SC` | ASS 字幕字体，Linux 可换成 `Noto Sans CJK SC` |
| `KTV_FONT_FILE` | 自动按字体名查找 | 自定义字体文件；需与 `KTV_FONT_NAME` 的内部家族名一致 |
| `KTV_FONT_INDEX` | `0` | TTC 字体集合中的字体索引 |
| `KTV_LYRIC_SUNG_COLOR` | `#0038FF` | 已唱字心颜色，可改为 `#0055FF` |
| `KTV_SWEEP_MIN_MS` | `80` | 单字扫色最短过渡毫秒数；调大可让扫色更慢更圆滑 |
| `KTV_LYRIC_SOURCES` | `netease,qq,lrclib` | 自动歌词源顺序，支持 `ncm` / `qqmusic` 别名 |
| `KTV_NCM_API_URL` | `http://127.0.0.1:3000` | 网易云 API 地址 |
| `KTV_QQ_API_URL` | `http://127.0.0.1:8080` | QQ 音乐 API 地址 |
| `KTV_LYRIC_TIMEOUT` | `10` | 单个歌词请求超时秒数 |
| `KTV_LYRIC_SERVER_URL` | 自动使用当前 `PORT` | 独立运行流水线时用于复用主服务的 QQ 请求队列 |

其他来源（YouTube 等）通过 `yt-dlp` 下载；B 站优先走项目内的 `services/bilibili-bridge`。任务日志位于 `server/data/ktv-jobs/<job-id>/pipeline.log`。

自动歌词顺序是「手工歌词 → 网易云音乐 → QQ 音乐 → LRCLIB」。网易云和 QQ 需要先启动对应服务；QQ 搜索会优先复用主服务的请求队列和登录 Cookie，避免上游 429。QQ 歌词如果是 QRC 加密格式，会先解密再解析；最终逐字时间仍由 Qwen 生成。两个音乐源都失败时会回退 LRCLIB，仍然失败才要求手工粘贴。

字幕采用台湾 KTV 双行轮唱布局：第 1、3、5…句在左上，第 2、4、6…句在右下。当前句在所在槽位逐字扫蓝，另一侧显示下一句白字；下一句开始演唱时，上一句的槽位立即换成再下一句的白色预览，因此任意时刻只有一句正在扫蓝，左右两侧轮流接唱。未唱为白字黑边，已唱为蓝字白边，并按逐字时间轴从左向右扫色。渲染时会把 Qwen 对齐中的异常短字时长重新分配，保证单字至少有约 80ms 的连续过渡，避免一帧跳字。

### 关于逐字精度

- 网易云/QQ/LRCLIB 的行时间只用于排序，逐字时间来自分离后主唱的 Qwen3-ForcedAligner，不把整行时间硬切成字。
- Qwen 直接对给定歌词做强制对齐；中文按字、英文按词。稀疏或缺失 token 用相邻锚点插值，并在 `cues.json` 的 `timingSource` 中标记 `qwen` 或 `interpolated`。
- 强制对齐会为提供的歌词分配时间，歌词版本不对时仍可能得到看似合理的时间轴；出现大量异常时间戳、过短字词或歌词明显不完整时，制作页会显示「对齐提示」，请优先核对歌词版本。
- 超过 `KTV_QWEN_SINGLE_PASS` 的歌曲会按歌词行分段对齐，`qwen-align.json` 的 `segmented` 会标记该情况；歌曲较短时建议保持单段以获得最稳定的结果。
- 匹配度过低会直接失败并提示粘贴本版本歌词，避免生成错误歌词的成片。
- 这是可本地跑通的轻量链路，不等同于官方仓库的 RoFormer / SOFA / MMS 全量方案；对音质差、和声重、说唱或现场版，建议提供该视频实际演唱版本的准确歌词。

Docker 镜像默认已安装 CPU 版 PyTorch、`qwen-asr` 和 `audio-separator`，并包含 `ffmpeg`。Qwen 与分离模型会在首次制作时下载到 `ktv-model-cache` 数据卷，重建容器不会重复下载；如需国内镜像，可在启动前设置 `HF_ENDPOINT=https://hf-mirror.com`。只部署点歌/曲库功能时可用 `INSTALL_KTV_PIPELINE=0` 构建精简镜像。

## 音乐 API 服务

本项目集成两个开源 API 服务（位于 `services/` 目录）：

| 服务 | 项目 | 默认端口 | 用途 |
|------|------|----------|------|
| 网易云 | [api-enhanced](https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced) | 3000 | 搜索、播放链接（含解灰）、歌词 |
| QQ 音乐 | [QQMusicApi](https://github.com/L-1124/QQMusicApi) | 8080 | 搜索、播放链接、歌词 |

KTV 后端通过 `server/musicBridge.js` 统一调用上述服务。QQ 歌曲若无法直接获取播放链接，会自动用网易云匹配同名歌曲作为回退。

### 首次安装音乐服务依赖

```bash
npm run services:install
```

### 启动音乐 API

**全套 Docker（推荐，含 KTV 主服务）：**

```bash
npm run docker:up
# 访问 http://localhost:5173/ 与 /mobile
```

**仅音乐 API（Docker）：**

```bash
docker compose up -d --build ncm-api qq-api
```

**本地进程（开发）：**

```bash
npm run services:start
```

### 扫码登录（推荐）

手机点歌页右上角 **「登录」**，或访问 `/settings`，可分别扫码登录：

| 平台 | 方式 | 说明 |
|------|------|------|
| 网易云 | 手机号 + 短信验证码 | `/captcha/sent` + `/login/cellphone`，参考 [登录文档](https://neteasecloudmusicapienhanced.js.org/#/?id=%e7%99%bb%e5%bd%95) |
| QQ 音乐 | QQ / 微信扫码 | 参考 QQ API `/login/qrcode/{login_type}` |

登录凭证保存在 `server/data/credentials.json`，搜索与播放请求会自动携带。未登录 QQ 时，QQ 歌曲仍会走网易云回退播放。

服务端默认每 **30 分钟**自动检查凭证状态（可通过 `CREDENTIAL_CHECK_INTERVAL_MS` 配置）：
- **QQ 音乐**：调用 `/login/check_expired`，过期或临期时自动 `/login/refresh_credential` 刷新
- **网易云**：调用 `/login/status` 校验会话；手机号登录支持 `/login/refresh` 自动刷新

也可在 `/settings` 页点击「立即检查」，或调用 `POST /api/login/refresh` 手动触发。

也可手动配置：复制 `services/QQMusicApi/web/accounts.example.toml` 为 `accounts.toml`（详见 [QQMusicApi Web 文档](https://github.com/L-1124/QQMusicApi/tree/main/web)）。

## 快速开始

```bash
cd ktv-web

# 1. 安装 KTV 依赖
npm install
npm install --prefix server
npm install --prefix client

# 2. 安装并启动音乐 API（另开终端可跳过 dev:all 中的音乐服务）
npm run services:install
npm run services:start

# 3. 开发模式（后端 3456 + 前端 5174，与 Docker 生产 5173 错开）
npm run dev

# 或一条命令启动全部（音乐 API + 后端 + 前端）
npm run dev:all
```

### 环境变量

复制 `.env.example` 为 `.env` 可按需修改：

```bash
NCM_API_URL=http://127.0.0.1:3000
QQ_API_URL=http://127.0.0.1:8080
PORT=5173
```

### 访问地址

| 页面 | 开发环境 | 说明 |
|------|----------|------|
| 大屏（开发） | http://localhost:5174/ | 电视/投影仪打开 |
| 手机（开发） | http://localhost:5174/mobile | 或扫大屏二维码 |
| 本地曲库（开发） | http://localhost:5174/library | 导入、改名、删除本地视频 |
| 大屏（Docker） | http://localhost:5173/ | `npm run docker:up` |

健康检查：`GET /api/health` 会返回音乐服务连通状态。

### 局域网 KTV 用法

1. 查本机 IP（如 `192.168.1.100`）
2. 大屏浏览器打开 `http://192.168.1.100:5174/`（开发）或 `:5173/`（Docker）
3. 手机连同一 WiFi，扫大屏二维码或访问同端口的 `/mobile`

## 生产部署（Docker 全套）

### 首次部署

```bash
# 1. 克隆音乐 API 上游仓库（若 services/ 目录为空）
git clone https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced.git services/api-enhanced
git clone https://github.com/L-1124/QQMusicApi.git services/QQMusicApi

# 2. 同步上游并应用本地补丁、安装依赖
npm run services:sync

# 3. 构建并启动三个容器（ncm-api + qq-api + ktv-web）
npm run docker:up
```

访问 `http://你的IP:5173/` 与 `/mobile`。

### 定期同步上游

```bash
# 拉取 GitHub 最新代码、打补丁、重装依赖
npm run services:sync

# 同步后自动重建并重启 Docker
npm run services:sync:docker
```

本地补丁位于 `patches/`（如 QQ 榜单 `songInfoList: null` 修复），同步后自动 `git apply`。

### 常用命令

| 命令 | 说明 |
|------|------|
| `npm run docker:up` | 构建并后台启动全套 |
| `npm run docker:down` | 停止并移除容器 |
| `npm run docker:logs` | 查看日志 |
| `npm run services:sync` | 同步上游 + 补丁 + 依赖 |
| `npm run services:sync:docker` | 同上，并重建 Docker |

### 持久化数据

| 路径 | 内容 |
|------|------|
| `server/data/` | KTV 登录凭证、发现页缓存、音视频缓存 |
| `services/QQMusicApi/web/data/` | QQ 音乐 API 登录态 |

### 本地进程部署（不用 Docker）

```bash
npm run services:start          # 音乐 API
npm run build && npm start      # KTV 主服务
```

## 技术栈

- 前端：React + Vite + TypeScript
- 后端：Express + WebSocket
- 音乐 API：[NeteaseCloudMusicApiEnhanced](https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced) + [QQMusicApi](https://github.com/L-1124/QQMusicApi)

## 项目结构

```
ktv-web/
├── services/
│   ├── api-enhanced/    # 网易云 API 服务
│   └── QQMusicApi/      # QQ 音乐 API 服务
├── server/              # 点歌队列 + WebSocket + 音乐桥接
├── client/              # React 前端
│   └── src/
│       ├── pages/       # Display（大屏）、Mobile（手机）
│       └── lib/         # 音乐搜索、LRC 解析
├── Dockerfile           # KTV 主服务镜像
├── docker-compose.yml   # ncm-api + qq-api + ktv-web
├── patches/             # 上游同步后自动应用的本地补丁
├── scripts/
│   └── services-sync.sh # 同步 GitHub 上游脚本
└── package.json
```
