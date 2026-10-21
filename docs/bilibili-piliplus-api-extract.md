# Bilibili API Extract (from PiliPlus)

Source: [bggRGjQaUbCoE/PiliPlus](https://github.com/bggRGjQaUbCoE/PiliPlus) public Dart HTTP layer.
Goal for `ktv-web`: login / search / stream+download only. No APK reverse engineering.

## Hosts

| Key | Base |
|---|---|
| web | `https://www.bilibili.com` |
| api | `https://api.bilibili.com` |
| passport | `https://passport.bilibili.com` |
| app | `https://app.bilibili.com` |

## Credential Model

Persist under `server/data/credentials.json` -> `bilibili`:

```json
{
  "sessdata": "",
  "bili_jct": "",
  "dedeuserid": "",
  "buvid3": "",
  "buvid4": "",
  "ac_time_value": "",
  "access_token": "",
  "refresh_token": "",
  "saved_at": 0
}
```

Minimum usable cookie set: `SESSDATA` (+ `bili_jct` for write). `buvid3/4` reduce `-412`.

## 1. QR Login (PiliPlus TV HD flow)

### Start QR

- `POST https://passport.bilibili.com/x/passport-tv-login/qrcode/auth_code`
- params (AppSign):
  - `local_id=0`
  - `platform=android`
  - `mobi_app=android_hd`
  - `appkey` / `ts` / `sign`
- response `data`: `{ auth_code, url }`
- UX: render `url` as QR, countdown 180s

### Poll QR

- `POST https://passport.bilibili.com/x/passport-tv-login/qrcode/poll`
- params (AppSign): `auth_code`, `local_id=0`
- poll every 1s while tab active
- success: `code=0` and `data.cookie_info.cookies` + optional `token_info`
- expired: `code=86038`
- otherwise keep showing `message`

### Optional Cookie Paste Login

- validate cookie string
- `GET /x/member/web/account` with `Cookie` header
- on `code=0`, save jar

### Status / Logout

- status: `GET /x/web-interface/nav` (also used for WBI keys)
- logout: `POST https://passport.bilibili.com/login/exit/v2` with `biliCSRF=<bili_jct>`

## 2. Search / Hot / Suggest

| Feature | Method | Path |
|---|---|---|
| type search | GET | `/x/web-interface/wbi/search/type` |
| all search | GET | `/x/web-interface/wbi/search/all/v2` |
| suggest | GET | `/x/web-interface/suggest` |
| hotword | GET | `https://s.search.bilibili.com/main/hotword` |
| trending | GET | `/x/v2/search/trending/ranking` |

KTV defaults:

- `search_type=video`
- WBI sign required (`wts`, `w_rid`)
- useful filters: `order`, `duration`, `tids`, `page`, `page_size=20`
- headers: `origin/referer = search.bilibili.com`
- if `data.v_voucher` appears => risk control

Normalize track:

```ts
{
  uid: `bilibili-${bvid}`,
  source: 'bilibili',
  bvid,
  aid?,
  title,
  artist, // owner/author
  cover,
  duration?,
  mediaType: 'video'
}
```

## 3. Play / Download Pipeline

### Resolve pages

- `GET /x/player/pagelist?bvid=...` (or aid)
- pick `cid` (part 1 by default)

### Detail

- `GET /x/web-interface/wbi/view?bvid=...` (WBI)

### PlayURL (UGC)

- `GET /x/player/wbi/playurl` (WBI)
- key params:
  - `bvid` / `avid`, `cid`, `qn`
  - `fnval=4048`, `fnver=0`, `fourk=1`
  - unlogged 1080 try: `try_look=1`
- response modes:
  - DASH: `dash.video[]` + `dash.audio[]`
  - legacy: `durl[]`

Quality codes (from PiliPlus):

- 127 8K / 126 Dolby Vision / 125 HDR / 120 4K
- 116 1080P60 / 112 1080P+ / 80 1080P
- 74 720P60 / 64 720P / 32 480P / 16 360P / 6 240P

Codec preference: DVH1 > AV1 > HEVC > AVC

Download headers:

- `Referer: https://www.bilibili.com/`
- `User-Agent: Bilibili Freedoooooom/MarkII`

KTV strategy:

1. prefer DASH audio track for karaoke play/cache
2. fallback DASH video or durl
3. proxy/cache under `/api/music/cache/bilibili/...`
4. optional `POST /api/music/download` to local library

## 4. Signing Helpers

### AppSign (QR/passport app endpoints)

1. set `appkey`, `ts`
2. sort params by key
3. `sign = md5(query + appsec)`

### WBI (web search/playurl/view)

1. read `wbi_img` from `/x/web-interface/nav`
2. mixinKey from imgKey+subKey permutation table
3. add `wts`, compute `w_rid = md5(sortedQuery + mixinKey)`

## 5. ktv-web Bridge Contract

```http
GET  /api/login/bilibili/qr
GET  /api/login/bilibili/qr/check?key=
GET  /api/login/bilibili/status
POST /api/login/bilibili/logout

GET  /api/music/search?sources=bilibili&q=&page=
GET  /api/music/hot?source=bilibili
GET  /api/music/suggest?source=bilibili&term=
GET  /api/music/details  # bilibili -> stream urls
POST /api/music/download # bilibili -> local file
```

Envelope (align bilibili-cli):

```json
{ "ok": true, "schema_version": "1", "data": {} }
```

## Implementation Notes

- Prefer wrapping `bilibili-api-python` (same stack as bilibili-cli) instead of reimplementing all signing in Node.
- Copy PiliPlus UX only: 1s QR poll, 180s expiry, search filters/hotword, DASH quality picker.
- Skip password/SMS/geetest for MVP; QR (+ cookie paste later) is enough for home KTV.
- Keep vocal separation as optional tool; local library plays original media by default.
