# KTV Web 点歌系统

参考 [MusicSquare](https://github.com/CharlesPikachu/musicsquare) 的音乐搜索 API，实现的网页版 KTV 点歌系统。

## 功能

- **大屏播放页** (`/`)：音乐播放、滚动歌词、待唱列表、二维码扫码入口
- **手机点歌页** (`/mobile`)：搜索歌曲（网易云 / 咪咕 / QQ / 酷我）、点歌、置顶、删除
- **实时同步**：WebSocket 同步播放队列，手机点歌后大屏即时更新

## 快速开始

```bash
cd /Users/li/Code/CodeTest/ktv-web

# 安装依赖
npm install
npm install --prefix server
npm install --prefix client

# 开发模式（同时启动后端 3456 + 前端 5173）
npm run dev
```

### 访问地址

| 页面 | 开发环境 | 说明 |
|------|----------|------|
| 大屏 | http://localhost:5173/ | 电视/投影仪打开 |
| 手机 | http://localhost:5173/mobile | 或扫大屏二维码 |

### 局域网 KTV 用法

1. 查本机 IP（如 `192.168.1.100`）
2. 大屏浏览器打开 `http://192.168.1.100:5173/`
3. 手机连同一 WiFi，扫大屏二维码或访问 `http://192.168.1.100:5173/mobile`

## 生产部署

```bash
npm run build
NODE_ENV=production npm start
```

访问 `http://你的IP:3456/` 与 `/mobile`，前后端同一端口。

## 技术栈

- 前端：React + Vite + TypeScript
- 后端：Express + WebSocket
- 音乐 API：与 MusicSquare 相同的第三方接口（仅供学习演示）

## 项目结构

```
ktv-web/
├── server/          # 点歌队列 + WebSocket 服务
├── client/          # React 前端
│   └── src/
│       ├── pages/   # Display（大屏）、Mobile（手机）
│       └── lib/     # 音乐搜索、LRC 解析
└── package.json
```
