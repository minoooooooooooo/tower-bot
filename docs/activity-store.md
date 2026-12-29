# Store Activity (optional Discord Activity storefront)

`/store` works entirely inside Discord messages. This adds an **optional**
embedded Activity — a full-screen dark storefront opened from an **Open store**
button — on top of the same catalogue, balances and purchase engine. Nothing in
this document is required for the bot to run: with `ACTIVITY_ENABLED` unset the
HTTP server never starts and `/store` behaves exactly as before.

## What it is

| Piece | File |
|---|---|
| HTTP server, static files, API routing, CSP | `src/activity/server.js` |
| OAuth exchange, guild/member auth, storefront shape | `src/activity/store-api.js` |
| Character catalogue, portraits and manual-delivery orders | `src/services/character-store.js` |
| Client shell / theme / logic | `src/activity/public/index.html`, `styles.css`, `app.js` (classic) and `src/activity/public/brass/{index.html,styles.css,app.js}` (Brass Vault) |
| Per-guild storefront theme switch | `src/services/store-ui.js`, `src/commands/moderation/store-ui.js` |
| Per-guild store open/closed switch | `src/services/store-access.js`, `src/commands/moderation/store-toggle.js` |
| Bundled Embedded App SDK (no CDN) | `src/activity/public/vendor/discord-sdk.js` |
| Optional free tunnel (`TUNNEL_ENABLED=1`), or a fixed-hostname named tunnel (`TUNNEL_TOKEN`) | `src/activity/tunnel.js` |
| Optional channel post of the address (`ACTIVITY_URL_CHANNEL_ID`) | `src/activity/announce.js` |

The Activity reuses `src/services/store.js`, so prices, per-guild overrides,
limits, immediate delivery and refunds are identical to the message commands.
There is no second source of truth.

## Requirements

1. An **HTTPS** URL with a valid certificate that Discord can iframe. Plain HTTP
   will not work, and neither will a self-signed certificate. `TUNNEL_ENABLED=1`
   provides one for free (Option A below), so a panel without inbound ports and
   without a domain is fine.
2. The bot must listen on a port the public URL forwards to: either directly
   (Option B) or through the tunnel the bot runs itself (Option A).
3. `CLIENT_ID` (already required for slash commands) and the **OAuth2 client
   secret** from the Developer Portal.

## 1. Enable it in the Developer Portal

1. <https://discord.com/developers/applications> → your application.
2. **Activities** → **Settings** → enable Activities.
3. **Activities → URL Mappings**: add the prefix `/` and point it at your public
   URL, e.g. `https://store.example.com`. The client requests everything through
   `/.proxy/...`, and `src/activity/server.js` strips that prefix, so one mapping
   for `/` is enough.
4. **Activities → Settings → Entry Point Command**: create the entry-point
   command (it appears as `/launch` by default). This is the command Discord uses
   to start the Activity from the app's profile; keep it enabled.
5. **OAuth2** → copy the **Client Secret** (`Reset Secret` if you never saved it)
   into `DISCORD_CLIENT_SECRET`.

The bot never asks for a redirect URI: the Activity's `authorize()` call returns
a one-time `code`, and the bot swaps it for a token server-side.

## 2. Configure the bot

```ini
ACTIVITY_ENABLED=1
DISCORD_CLIENT_SECRET=...          # OAuth2 tab, never commit this
TUNNEL_ENABLED=1                   # free public HTTPS address, no domain needed
# ACTIVITY_URL_CHANNEL_ID=123...   # optional: post the new address in a channel
# ACTIVITY_PUBLIC_URL=https://store.example.com   # only with your own host
# ACTIVITY_PORT=3000               # default
# ACTIVITY_HOST=0.0.0.0            # default; 127.0.0.1 behind a local proxy
```

Restart the bot. The log prints `Store activity listening on …`, and with the
tunnel on, a `[tunnel] Store activity public URL: https://…trycloudflare.com`
line a few seconds later. `/store` then gains the **Open store** button; the
plain-text `/store buy` flow still works.

If `ACTIVITY_ENABLED=1` but the client id or secret is missing, the bot logs a
warning and stays up with the Activity turned off. It never crashes over this.

## 3. Put HTTPS in front of it

Discord requires HTTPS on 443 (behind a proxy) for the iframe. Three setups, in
order of least effort:

### Option A: let the bot run its own tunnel (free, no domain)

Set `TUNNEL_ENABLED=1` next to the other activity values and restart:

```ini
ACTIVITY_ENABLED=1
DISCORD_CLIENT_SECRET=...
TUNNEL_ENABLED=1
```

The bot downloads Cloudflare's tunnel client once (about 35 MB) into
`data/tunnel/` and runs it against its own port. No account, no card, no domain,
no inbound ports — it works from a panel that only allows outbound connections.
The log then prints:

```
[tunnel] Store activity public URL: https://calm-river-1234.trycloudflare.com
```

The same value is written to `data/tunnel-url.txt`, so you can read it from the
panel's file manager if the console scrolled. Use it as the portal **Target**.

**Getting the new address without opening the panel:** set
`ACTIVITY_URL_CHANNEL_ID` to a channel id and the bot posts the address there on
every start in a code block, so copying it gives exactly the value the portal
needs (no trailing slash), along with a one-line reminder of where to paste it:

```ini
ACTIVITY_URL_CHANNEL_ID=123456789012345678
```

It needs **View Channel** and **Send Messages** in that channel (the bot's
normal permissions are enough). A wrong id, a missing permission or a deleted
channel only logs a warning; nothing else is affected. This is off by default,
and only fires when the bot's own tunnel provides the address.

Two things to know:

- The address is tied to the running process. It **changes when the bot
  restarts** — update the URL mapping afterwards. Nothing else needs touching.
- A brand-new address can take a minute or two before DNS answers. If the portal
  rejects it, wait and save again; `curl` the `/healthz` until it returns JSON.

**When a fresh name never appears in DNS:** Cloudflare sometimes registers a
quick tunnel but never publishes its hostname (community reports of
`trycloudflare.com` names returning `NXDOMAIN` / `530`), and a name that did
answer can stop answering later. The bot therefore probes
`https://<name>/healthz` through the public edge after the address is printed.
If the address still does not answer after ~6 minutes
(`TUNNEL_DNS_WAIT_MS`; two failed probes in a row), the tunnel process is killed
and started again for a new address, up to 12 attempts; each new address is
logged and announced in the channel the same way. Once an address has answered
it is kept even if a later probe fails. Nothing else changes: the bot keeps
serving while this happens.

### Option A2: named tunnel — one fixed hostname (recommended)

A quick tunnel's address is random, so the portal mapping has to be re-entered
after every restart. A **named** (remotely managed) Cloudflare tunnel keeps a
hostname you choose, so the mapping is configured once and forgotten. It needs a
Cloudflare account and a domain on it (free plan is fine); the bot itself still
needs no inbound port.

1. In <https://one.dash.cloudflare.com> go to **Networks → Tunnels → Create a
   tunnel → Cloudflared** and copy the tunnel **token**.
2. Open the tunnel's **Public Hostname** tab and add e.g. `store.example.com`
   pointing at **HTTP** `localhost:3000`.
3. Put both values in `.env` and restart:

```ini
ACTIVITY_ENABLED=1
DISCORD_CLIENT_SECRET=...
TUNNEL_TOKEN=eyJhIjoi...            # turns the tunnel on by itself
TUNNEL_PUBLIC_URL=https://store.example.com
```

`TUNNEL_ENABLED` is not needed with a token. The token is passed to
`cloudflared` through the environment (`TUNNEL_TOKEN`), never as an argument, so
it does not appear in a process listing. The log prints
`Store activity public URL: https://store.example.com` at once (no waiting on
DNS because the name is already yours), the `ACTIVITY_URL_CHANNEL_ID` post is
skipped, and the DNS watchdog is off. If cloudflared exits, it is restarted
after 5 s (`TUNNEL_RETRY_MS`). Paste the same hostname into the portal mapping
once — no `https://`, so `store.example.com`.

If the download or the process fails (a host that blocks it, an unsupported
architecture), the bot logs a warning and carries on; no command is affected.
This machine runs Linux x64 or Windows x64; other platforms report "no build"
and stay off.

### Option B: Caddy on the same host (automatic certificates)

```caddyfile
store.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

Then run the bot with `ACTIVITY_HOST=127.0.0.1` so the port is not public.

**Docker Compose**: uncomment the published port and keep the container on the
host network bridge:

```yaml
ports:
  - "127.0.0.1:3000:3000"
```

**Oracle Cloud**: open 443 (and 80 for certificate validation) in the VCN
security list *and* in the instance's `iptables`/`ufw` — the image ships with
host rules that drop those ports even when the VCN allows them. See
[`deploy-oracle.md`](deploy-oracle.md).

### Option C: a manually run tunnel

Same idea as Option A, but outside the bot — useful when the host blocks the
download, or when you want a named tunnel with your own domain:

```bash
cloudflared tunnel --url http://127.0.0.1:3000        # quick, free, random URL
cloudflared tunnel run --token <named-tunnel-token>   # stable hostname + domain
```

The quick tunnel keeps a long-lived **outbound** connection, so no ingress rule
is needed. A named tunnel needs a domain in a Cloudflare account, but gives a
fixed address that never changes.

## 4. Verify

```bash
curl https://store.example.com/healthz      # {"ok":true,"activity":true}
curl -I https://store.example.com/           # text/html, CSP with frame-ancestors
```

Then in Discord: `/store` → **Open store**. First open shows the boot screen,
then the card grid. `/store` in a DM has no guild, so the Activity replies
"Open the store from a server".

### Demo mode without Discord

`https://store.example.com/?demo=1` renders the classic storefront with mock data
and no OAuth. `https://store.example.com/brass/?demo=1` renders the Brass Vault
shell the same way. They are for checking layout and theme changes; purchases
are disabled and say so. You can also open the static files from a local HTTP
server — the client only needs the API for the non-demo path.

### Brass Vault theme toggle (`/store-ui`)

The Activity has two shells that share the same API, Arabic copy, prices and
purchase engine:

- **Classic** — the original `index.html`, `styles.css`, `app.js`.
- **Brass Vault** — midnight-vault surfaces, warm ivory text and brass accents in
  `public/brass/`; the old files stay untouched and are still served by default.

The switch is **per server and off by default**, stored in
`store_settings.store_ui` and changed by a **Manage Server** slash/prefix
command:

```
/store-ui status
/store-ui on
/store-ui off
```

`GET /api/store` now includes `ui: "classic" | "brass"`. `src/activity/server.js`
picks the shell on the root `/` request from its `guild_id` query param
(`storeUiName`), so a Brass guild starts in the Brass shell with one SDK
handshake. The classic boot script still has its `/brass/` hand-off only as a
fallback; the previous always-redirect flow re-navigated the activity iframe and
could leave `sdk.ready()` pending on mobile (Discord only sends READY once per
iframe instance). The Brass shell uses absolute `/brass/...` and `/assets/...`
paths so it resolves the same at `/` and at `/brass/`; turning the flag off
restores the classic UI with no other change. `/brass/` is still served by
`src/activity/server.js` for demos and direct links.

### Store on/off switch (`/store-toggle`)

Managers can close the whole Activity store for a server while keeping it
available to staff for previewing. The setting is **per server and on by
default**, stored in `store_settings.store_enabled` in
`src/services/store-access.js`, and changed with:

```
/store-toggle status
/store-toggle on
/store-toggle off
```

Prefix aliases: `store-access`, `shop-toggle`. When it is off, only members with
**Manage Server** can open the store; everyone else gets the Arabic
`المتجر راجع قريبًا` reply from `/store` or the **Open store** button, and
`GET /api/store` answers `403` with `reason: "store_off"` and the same message.
The store engine, API payload fields and all other commands are unchanged while
the store is on. Brass Vault keeps four tabs (`عام`, `خدمات`, `الخلفيات`,
`الشخصيات`), where `عام` merges `xp`, `behavior`, `title`, `role` and `emoji`.

### Admin control panel (`/admin`)

The same server and tunnel also expose a password-protected staff panel at
`https://store.example.com/admin`. Set a long random value in `.env`:

```ini
PANEL_PASSWORD=choose-a-long-random-password
```

Leave it empty and `/admin` loads but says it is not configured; every
`/api/panel/*` call except the session check answers `503`. The panel edits the
same settings as the bot commands: store price/rent/visibility overrides and
price models, weekly rotation settings plus forced extras and an immediate
re-pick, economy log/report channels, earnings fields and transfer limits,
welcome channels/mode/styles/GIFs, birthday role/channel/time zone/message/GIF,
ticket log channel and type CRUD (plus close/reopen of recent tickets), and
member coins/profile points with a reason. The tickets tab shows the latest 25
saved tickets with counts of all of them; its transcript button walks every
saved ticket in small batches and posts a log message with a Link button to the
hosted web transcript (`/transcript/<token>`) instead of an HTML attachment
(skipping tickets that already have one unless "regenerate" is requested), so
older/archived tickets do not need to be listed in the UI. It lives in
`src/activity/panel.js` (API) and `src/activity/public/admin.{html,css,js}`
(Arabic RTL UI).

Ticket transcript pages are served at `GET /transcript/<random-token>` from
`ticket_transcripts` (no password; the link is only posted in the private admin
log channel). They are sent `no-store`, `noindex`, `no-referrer`,
`X-Frame-Options: DENY` and a strict CSP. The Discord log message uses a Link
button to `${ACTIVITY_PUBLIC_URL}` if set, otherwise to
`https://<CLIENT_ID>.discordsays.com` (the stable Activity proxy host, whose
Developer Portal URL mapping must point at the current tunnel); if the Activity
server is off or a tunnel is not yet up, the transcript falls back to an HTML
attachment.

## API

All routes are served from the same origin (Discord proxies them under
`/.proxy`). JSON in, JSON out.

| Route | Auth | Purpose |
|---|---|---|
| `GET /api/config` | none | `{ enabled, client_id, activity_url }` |
| `POST /api/token` | none | Exchanges the SDK `code`; returns `{ access_token, expires_in }` |
| `GET /api/store?guildId=` | Bearer | Balance, items, backgrounds, characters, pending character orders (managers) and `ui` (`classic` or `brass`) |
| `POST /api/buy` | Bearer | Charges and delivers one item |
| `POST /api/equip` | Bearer | Equips an owned/unlocked background, or the custom one |
| `POST /api/background/custom` | Bearer | Uploads/replaces the caller's custom wallpaper |
| `POST /api/admin/background` | Bearer + Manage Server | Adds, edits or deletes a shop background |
| `POST /api/character/buy` | Bearer | Requests one character; holds the price and creates a pending order |
| `POST /api/character/confirm` | Bearer + Manage Server | Confirms delivery of a pending character order |
| `POST /api/character/cancel` | Bearer (buyer or Manage Server) | Cancels a pending character order and refunds it in full |
| `POST /api/admin/character` | Bearer + Manage Server | Adds, edits or deletes a character |
| `GET /transcript/<token>` | random token | Saved ticket transcript HTML page |
| `GET /healthz` | none | Liveness probe |

The Bearer token is the member's OAuth access token; `store-api.js` validates it
against `GET https://discord.com/api/users/@me` (cached 5 minutes) and then
checks that the bot is in the guild and the caller is still a member (cached 1
minute). Guilt by guild id alone is never trusted.

`POST /api/buy` accepts `{ guildId, key, quantity, name, color, image, imageName }`.
`image` is a `data:` URL (PNG/JPEG/WebP/GIF, 256 KB max) that the server turns
into a `Buffer` before handing it to the purchase engine; uploads are checked
before any coins are taken, and a delivery failure still refunds.

`POST /api/background/custom` accepts `{ guildId, image, imageName }` (up to
10 MB). It enforces the custom level (or Manage Server) and an existing custom
wallpaper, normalises the image exactly like `/background custom`, equips it and
returns the frame count. The store response includes a synthetic
`id: "custom"` background with a small JPEG preview data URL, so the member can
equip or replace the image from the Backgrounds tab.

`POST /api/admin/background` accepts `{ guildId, action, id, name, price, level,
image, imageName }` and checks **Manage Server** server-side. `create` and
`update` write the `data/backgrounds.json` overlay and
`data/backgrounds/<id>.jpg`; `delete` writes a `deleted` override for a bundled
design or removes an uploaded one. The running bot reloads the merged ladder in
place, so no restart is needed.

### Characters

The **Characters** tab is separate from the background/ladder system and has no
level requirement. Characters are never discounted. Members see the tab when
**Manage Server** enables the `character` rotation category (owned plus this
week's featured shelf); managers always see the whole catalogue and its tools.
`data/characters.json` is the catalogue and `data/characters/<id>.jpg` the
portrait. Every upload is cover-cropped to **225×350** and re-encoded as JPEG,
so the card never stretches the picture.

- `POST /api/character/buy` accepts `{ guildId, characterId }` and creates a
  pending order: it holds the full price (ledger `purchase_hold`), locks the
  character so no other buyer can request it, and writes a `pending`
  `character:<id>` row in `store_purchases`. Nothing is counted as final
  spending until delivery is confirmed.
- `POST /api/character/confirm` accepts `{ guildId, orderId }` and checks
  **Manage Server**. It marks the order `fulfilled`, converting the held ledger
  row to `purchase`, makes the character owned forever, and DMs the buyer.
- `POST /api/character/cancel` accepts `{ guildId, orderId }` and allows the
  buyer or a **Manage Server** member. It marks the order `cancelled`, refunds
  the full amount (`purchase_release`, repaying coin debt if any) and notifies
  the buyer and the economy log for management.
- `POST /api/admin/character` accepts `{ guildId, action, id, name, price, image,
  imageName }` and checks **Manage Server**. `create`/`update` write the JSON
  catalogue and portrait; `delete` removes both.

`GET /api/store` returns `characters` (name, price, portrait, owned, reserved,
`reservedByMe`, `orderId`, `buyerName`, `sold`) to members who can see the tab,
with pending or sold characters shown as **محجوزة** / **مباعة** while they are on
the current shelf. Manage Server members also get `characterOrders` (the pending
orders list, always present for managers). A character with a pending order or a
confirmed sale is excluded from every future weekly rotation pool; sold
characters disappear from the store after the current week's shelf ends.

The old paid name-reservation feature (`character-reservations.js`,
`/api/character/reserve`, `/api/admin/reserve`, `character-reserve` override) was
removed. A one-time startup migration refunds legacy fulfilled character
purchases and pending/approved paid reservations and deletes the stale override.

## Security notes

- The client secret never leaves the bot process; the browser only sees a
  short-lived access token.
- `Content-Security-Policy` allows framing only by Discord domains
  (`frame-ancestors`), and scripts/images only from this origin plus Discord's
  CDN. There are no CDN script tags: the Embedded App SDK is bundled at
  `src/activity/public/vendor/discord-sdk.js`.
- Bodies are capped at 16 MB for background/character uploads (a 10 MB image
  becomes ~13.4 MB as a `data:` URL), 2 MB for purchases and 64 KB for the
  token/equip/character-order calls; static paths are normalised and confined to
  `src/activity/public`, `assets/profile/backgrounds`, `data/backgrounds`,
  `data/characters` and the single `assets/profile/coin.png` mark, and no route
  writes files outside `data/`.
- The API mutates coins only through the store purchase paths, so all the
  existing checks (limits, enabled, price overrides, atomic charge) apply
  unchanged. The admin background/character routes re-check **Manage Server**
  from the fetched guild member; the browser's `canManage` flag is only a UI
  hint.
- `/admin` is not public: the password is compared with SHA-256 + timing-safe
  equality, 8 failed logins from one IP pause login for 5 minutes, sessions are
  in-memory (restart signs everyone out), the cookie is `HttpOnly; SameSite=Strict`
  (plus `Secure` behind HTTPS) with 12-hour sliding expiry, and every
  authenticated write needs the `X-Panel-Request: 1` header. The page is served
  with `X-Frame-Options: DENY`, `frame-ancestors 'none'`, `no-store` and a CSP
  allowing scripts only from this origin.

## Updating the bundled SDK

The bundle is committed, so production needs no build step and no dev
dependencies. After bumping `@discord/embedded-app-sdk`:

```bash
npm install
npm run build:activity     # rewrites src/activity/public/vendor/discord-sdk.js
```

## Troubleshooting

| Symptom | Cause |
|---|---|
| "The store activity is not enabled for this bot yet." | `ACTIVITY_ENABLED` unset, or `CLIENT_ID`/`DISCORD_CLIENT_SECRET` missing. Check the startup log. |
| Blank iframe / "refused to connect" | The URL is HTTP, the certificate is invalid, or the portal mapping points somewhere else. Check the browser console in the Activity (right-click → Inspect). |
| `invalid_origin` from `/api/token` | The request reached the server through a host the portal does not map (open the store from Discord, not a bare browser tab). |
| Bot in the guild but "You are not a member" | The member cache (1 minute) still holds an old state, or the user is not actually in that guild. Reopen after a minute. |
| `/.proxy` paths 404 | Missing `/` URL mapping in the Developer Portal. |
| Images missing in the Activity | The design's file is missing from `assets/profile/backgrounds/`, or `assets/profile/coin.png` was not deployed (only the coin pills/wallet are affected). |
| No `Store activity public URL` line | `TUNNEL_ENABLED` unset, the activity server is off, or the 35 MB download failed — check the warning just above it. |
| Portal rejects the tunnel address | A fresh `trycloudflare.com` name can take a minute or two to resolve. Wait, then save again. |
| Activity broke after a restart | The tunnel address changed. Copy the new one from the channel message, the log or `data/tunnel-url.txt` into the URL mapping. |
| The address keeps changing and the mapping keeps going stale | Use a named tunnel: set `TUNNEL_TOKEN` and `TUNNEL_PUBLIC_URL` (Option A2) and paste that hostname into the portal once. |
| The address was not posted in the channel | `ACTIVITY_URL_CHANNEL_ID` unset or wrong, the bot lacks View Channel / Send Messages there, or the channel is not text. The warning above the activity log names the reason. Also skipped with a named tunnel. |
