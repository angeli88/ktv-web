# bilibili-bridge

ktv-web 的 Bilibili 侧车服务：扫码登录、搜索、取流/下载。

## 启动

```bash
# 仓库根目录
npm run services:bili
# 或
cd services/bilibili-bridge && PORT=8091 uv run bilibili-bridge
```

默认监听 `http://127.0.0.1:8091`，主服务通过 `BILI_API_URL` 访问。

## 凭证

登录成功后会同时写入：

- `server/data/bilibili_credential.json`（Python sidecar）
- `server/data/credentials.json` 的 `bilibili` 字段（Express）

两端互相同步，避免重启后状态不一致。

## 主要接口

见 `API_CONTRACT.md`。
