# KTV Web 点歌系统

网页版 KTV 点歌系统：大屏播放 + 手机扫码点歌，音乐搜索与播放通过自建的网易云 / QQ 音乐 API 服务提供。

## 功能

- **大屏播放页** (`/`)：音乐播放、滚动歌词、待唱列表、二维码扫码入口
- **手机点歌页** (`/mobile`)：搜索歌曲（网易云 / QQ 音乐）、点歌、置顶、删除
- **实时同步**：WebSocket 同步播放队列，手机点歌后大屏即时更新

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
