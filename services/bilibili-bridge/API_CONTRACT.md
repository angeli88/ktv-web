# bilibili-bridge API Contract

Python service (recommended: FastAPI + `bilibili-api-python`), called by `server/bilibiliBridge.js`.
Behavior copied from PiliPlus public HTTP layer + bilibili-cli credential model.

Default listen: `http://127.0.0.1:8091`

## Common Envelope

```json
{
  "ok": true,
  "schema_version": "1",
  "data": {}
}
```

Error:

```json
{
  "ok": false,
  "schema_version": "1",
  "error": { "code": "not_authenticated", "message": "..." }
}
```

## Endpoints

### Auth

#### `POST /login/qr/start`
Upstream: `passport.../qrcode/auth_code` (AppSign)

Response data:
```json
{
  "auth_code": "...",
  "url": "https://passport.bilibili.com/...",
  "expires_in": 180
}
```

#### `GET /login/qr/poll?auth_code=`
Upstream: `passport.../qrcode/poll`

Response data statuses:
- `pending`
- `scanned`
- `confirmed` (+ credential fields)
- `expired` (upstream 86038)

#### `GET /login/status`
Upstream: `/x/web-interface/nav`

#### `POST /login/cookie`
Body: `{ "cookie": "SESSDATA=...; bili_jct=..." }`

#### `POST /login/logout`

### Search

#### `GET /search/video?q=&page=1&order=&duration=`
Upstream WBI: `/x/web-interface/wbi/search/type?search_type=video`

#### `GET /search/hot`
Upstream: hotword + trending

#### `GET /search/suggest?term=`

### Media

#### `GET /video/info?bvid=`
Upstream WBI view + pagelist (`cid`)

#### `GET /video/playurl?bvid=&cid=&qn=80`
Upstream WBI playurl (`fnval=4048`)

Normalized data:
```json
{
  "bvid": "BVxxx",
  "cid": 1,
  "duration": 0,
  "dash": {
    "video": [{ "id": 80, "url": "...", "codecs": "avc1" }],
    "audio": [{ "id": 30280, "url": "..." }]
  },
  "durl": null,
  "accept_quality": [80, 64, 32],
  "selected": { "video_qn": 80, "audio_id": 30280 }
}
```

#### `POST /video/download`
Body:
```json
{
  "bvid": "BVxxx",
  "mode": "audio" | "video",
  "qn": 80,
  "out_dir": "/abs/path"
}
```

Uses DASH audio-first strategy (PiliPlus download path), headers:
- Referer `https://www.bilibili.com/`
- UA `Bilibili Freedoooooom/MarkII`

## Node Mapping (`server/bilibiliBridge.js`)

| Express | Bridge |
|---|---|
| `GET /api/login/bilibili/qr` | `/login/qr/start` |
| `GET /api/login/bilibili/qr/check` | `/login/qr/poll` |
| `GET /api/login/bilibili/status` | `/login/status` |
| `POST /api/login/bilibili/logout` | `/login/logout` |
| `GET /api/music/search?sources=bilibili` | `/search/video` |
| `GET /api/music/details` (source=bilibili) | `/video/info` + `/video/playurl` |
| `POST /api/music/download` | `/video/download` |

Env:

```bash
BILI_API_URL=http://127.0.0.1:8091
```
