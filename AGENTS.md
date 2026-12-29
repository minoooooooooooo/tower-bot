# Project: Discord bot

Node.js + discord.js v14 bot with **both slash and prefix commands**, SQLite storage via Node's built-in `node:sqlite`.

## Read first

- `docs/HANDOFF.md` — current state, decisions, pending work. Read this before continuing feature work.
- `docs/adding-commands.md` — command template and CommandContext API.
- `docs/deploy-oracle.md` — Oracle Cloud Always Free deployment.

## After every update — mandatory deploy (do this without being asked)

An update is not finished until it is live on the Wispbyte host **and** the Discord Activity URL mapping points at the new tunnel. Do all of this automatically at the end of every change:

1. **Push to GitHub `main`** — Wispbyte runs `git pull` on start (`AUTO_UPDATE=1`). Stage only the files you changed; never commit `.env`, `data/`, or unrelated untracked files.
2. **Restart in the in-app browser** (`tools.browser.*` — it is already logged in to both sites; do not use an external browser):
   - Console: <https://wispbyte.com/client/servers/10e3e7fb/console>
   - If it shows **Offline**, press **Start**; if already **Online** after a push, press **Restart**. A rewarded-ad prompt can appear — click through it (or Cancel); the panel returns to the console and the server boots in ~15–20 s.
   - Wait for these console lines: `[boot] Runtime Node …`, `[ready] Logged in as …`, `[ready] Build <new hash>`, and
     `[tunnel] Store activity public URL: https://<name>.trycloudflare.com`.
   - **The trycloudflare hostname changes on every restart** — always use the freshly logged URL.
   - **Exception:** if `TUNNEL_TOKEN` is set (named tunnel with `TUNNEL_PUBLIC_URL`) the hostname is fixed: the mapping needs no edit on restarts, and steps 4–5 are skipped.
3. **Verify the new tunnel** before touching the portal: `GET https://<host>/healthz` and `GET https://<host>/.proxy/healthz` should both return `200 {"ok":true,"activity":true}` (a brand-new name can take 1–2 minutes for DNS; retry).
4. **Update the Discord Developer Portal** in the same in-app browser:
   - URL mappings: <https://discord.com/developers/applications/1558788065873371138/embedded/url-mappings> (route is `embedded`, not `activities`).
   - Root mapping `/` → **Target**: the new hostname **without** `https://` (e.g. `transit-desperate-fathers-everybody.trycloudflare.com`).
   - Click **Save Changes**, confirm the "All your edits have been carefully recorded." notice, reload the page and verify the new Target persisted.
5. **Report** the deployed build hash/commit, server status (Online), new URL, portal save result, health-check result, and anything concerning in the panel (e.g. disk at 100%).

Full details and history live in `docs/deploy-panel.md` and `docs/deploy-github.md`.

## Toolchain

Node is **not** installed system-wide. The portable toolchain lives in `.tools/node/`:

```
.tools\node\node.exe
.tools\node\npm.cmd
```

PowerShell script execution is blocked on this machine, so `npm.ps1` fails. Always use the `.bat` wrappers:

| Script | Purpose |
|---|---|
| `start.bat` | Run the bot |
| `dev.bat` | Run with `--watch` (auto-restart on file changes) |
| `deploy.bat` | Register slash commands without starting the bot |
| `package.bat` | Build `dist/bot.zip` for server upload |

## Conventions

- One command per file under `src/commands/<category>/`, default-exporting `{ data, name, execute, ... }`.
- Commands receive a `CommandContext` (`src/lib/context.js`); use `ctx.reply` / `ctx.editReply` so one handler serves slash and prefix.
- Read slash options via `ctx.getString(name)` etc., falling back to `ctx.args` for prefix.
- Log with `createLogger(scope)` from `src/lib/logger.js`, never bare `console.log`.
- Never commit `.env` or `data/`. The token lives only in `.env`.
- Validate changes with `node --check` on every edited file, then a load test with a fake token:
  `DISCORD_TOKEN=fake node src/index.js` (it should load all commands/events, then fail login cleanly).

## Architecture

- `src/index.js` — client, loaders, signal handling, shutdown (closes SQLite).
- `src/lib/loaders.js` — recursive command/event discovery.
- `src/lib/run-command.js` — shared pipeline: guild check, owner check, permissions, cooldown, error handling.
- `src/services/birthday-*.js` — store, role add/remove, daily scheduler.
- Slash commands are re-registered on every startup (guild-scoped when `GUILD_ID` is set).
