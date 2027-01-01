# Handoff — Discord bot

Last updated: 2027-01-01. Read this before continuing work. It exists so a fresh
OpenCode session can resume without the original conversation.

## Status

**Economy report windows and auto-publish switch (added 2027-01-01).** The
economy report now accepts `day` (آخر يوم), `week` (آخر أسبوع), `30d` (آخر 30
يومًا), `month` (الشهر الماضي) and `all` (كل الفترات) in `resolvePeriod`.
`/economy action:post period:…` (prefix `:-economy post [يوم|اسبوع|شهر|30d|all]`)
publishes the card immediately in the channel the command was written in, not
the configured report room. New `/economy action:auto state:on|off|status`
(prefix `:-economy auto on|off|status [#channel]`, hub words `تلقائي`/`auto`)
toggles the automatic first-of-month report via
`economy_settings.auto_report_enabled` (migration, default 1 = old behaviour);
turning it on also saves an optional `channel`, or the current channel when no
report room is configured. `reportGuilds()` now only returns guilds with the
switch on. The hub's `rotation-delete` action moved to prefix-only to keep the
25 slash choices. Card/embed footers no longer say "شهري".

**Admin AI assistant (added 2027-01-01).** Mentioning the bot in a server
(`@bot question`) answers through the existing OpenAI-compatible AI layer.
Access is role-gated: only `OWNER_IDS` and roles in `ASSISTANT_ROLE_IDS`
(default `1588552364921716756`) get a reply; every other member is ignored
silently (no refusal message). `ASSISTANT_ENABLED=off` disables it;
`ASSISTANT_COOLDOWN_MS` (default 8000) throttles one member. Files:
`src/services/assistant.js` (mention handler, prompt, history, change-request
extraction), `assistant-knowledge.js` (in-memory keyword index over `docs/` and
`src/`, built on startup and never including `.env`/`data/`), `assistant-server-card.js`
(cached 60s per-guild server snapshot: channels, roles, bot settings, counters),
`assistant-store.js` (SQLite `assistant_change_requests` + `assistant_audit`),
and `/assistant` (`src/commands/moderation/assistant.js`) with `ask`, `status`,
`reset`, `requests`, plus owner-only `resolve` and `reindex`. The system prompt
always injects the server card plus top knowledge excerpts for the question;
when the user asks for a bot change the model appends a ```` ```change-request ````
JSON block which the bot stores as a request row and shows as a confirmation.
The bot never edits its own live code: the owner reviews/resolves requests.
AI calls go through the new `chat()` helper in `src/lib/ai.js`. Tested with
`assistant-test.mjs` (19 checks: knowledge index/search/exclusions, server card
content + cache, change-request store + parsing, askAssistant prompt/history/
reset, mention role gating/owner/bare-mention/cooldown, AI error handling,
reply splitting, command-alias/server-alias prompt injection, store-config
rotation-categories prompt + knowledge), `node --check`, and the 77-command load
test (76 slash).

**Assistant command answers (fixed 2027-01-01).** The prompt used to list only
command name + description, so "what aliases exist for the role command?" was
answered with "no alias info". Now the prompt includes a per-question relevant
commands section with full `usage`, built-in `aliases` and slash option shape,
the compact full command list also lists aliases/usage, the server card shows
custom server aliases (e.g. `رول → role`) before the long settings list and is
truncated less aggressively (8500 chars), and knowledge search expands Arabic
question words (اختصارات/رتبة/صلاحيات/…) to their English code terms. The
prompt instructs the model to state exact slash/prefix syntax and both built-in
and server aliases, and not to claim none exist when they are in the context.

**Assistant persona (updated 2027-01-01).** The assistant now speaks as a cute
anime maid (gentle Arabic/English tone, light «حاضر~»/«من عيوني»/«سيدّي» wording,
minimal emoji), keeps replies concise and proportional to the question, explains
only when the user explicitly asks for an explanation, and when asked how to do
a direct action gives the ready-to-copy command immediately in a code block
(plus any required steps in order, without extra prose). Canned cooldown, bare
mention, and error replies use the same light tone.

**Assistant store-config answers (fixed 2027-01-01).** Asked how to hide only the
characters section of the store, the assistant said there was no direct way and
filed a change request. The real way is `/store-config rotation-categories` with
`character` removed (e.g. `background title`): the `character` category controls
the members' characters tab, and managers still see the tab tools. Fixes:
relevant-command details now include every subcommand description and option
description/choices, highlighting subcommands matching the question (so
`rotation-categories` shows `character`); the server card reports the rotation
categories and whether the characters tab is visible to members; knowledge
search expands اخفي/قسم/شخصيات/متجر and caps two chunks per file, and excludes
`assistant.js`/`assistant-knowledge.js` so the assistant's own prompt cannot
crowd out real docs; the system prompt tells the model to inspect all options
of relevant commands before saying a setting does not exist.

**Countdown timers (added 2026-12-31).** `/timer` (prefix aliases `تايمر`,
`مؤقت`, `countdown`, `ساعة-تنازلية`; options `duration` required, `label`
optional) starts a flexible countdown in the channel. `parseTimerDuration` and
`formatTimerSpan` live in `src/lib/durations.js`: it accepts `90s`, `10m`,
`1h30m`, `1.5h`, `1w 2d`, a bare number (minutes), Arabic unit words and
letters (`ساعة`, `ساعتين`, `1 ساعة و30 دقيقة`, `٣٠ ثانية`), `and`/`و` joiners,
and caps at one year. The reply is a Discord relative timestamp
(`<t:…:R>`) so the countdown ticks on every client without message edits, plus
a red **إلغاء المؤقت** button (`timer:cancel:<id>`, creator only, routed in
`interactionCreate` to `handleTimerButton`). Timers are stored in the new
`timers` SQLite table (no migration needed) and a 1-second scheduler started in
`ready.js` (`src/services/timers.js`) posts the expiry ping that mentions the
creator, edits the original message into `انتهى المؤقت`, and removes the
button. Rows survive restarts; `firing` rows left by a crash are re-queued on
startup, transient send failures retry up to 3 ticks, and a missing channel is
retired immediately. Limit is 10 running timers per member per server. Tested
with the temp harness `timer-test.mjs` (**41 checks**: parser grammar, expiry
ping + edit, no duplicate ping, cancel button ownership/double-cancel, missing
channel retirement, active cap, prefix multi-word duration + label, invalid
duration via `fail`) plus `node --check` on every edited file, the events
import check, and the load test (76 commands / 75 slash; the only reported
problem is the stale `محفظة` hub check in the harness).

**Cancelling a quiz (added 2026-12-31).** `/quiz-cancel` (prefix aliases
`cancel-quiz`, `unquiz`, `:-الغاء-كويز`; option `member`, optional `reason`,
**Manage Server**) stops a member's open attempt — pending or running — and puts
their original roles back immediately, with no closing delay. `cancelQuizForMember`
in `src/services/quiz.js` clears the in-memory run (timer, question message
components), empties the start message's button, calls the same
`restoreMemberRoles` the natural finish uses (drops everything that was not in
`originalRoleIds`, restores every original role), posts a one-line notice in the
quiz report room and writes the session as `aborted`. The row is parked on the
new `cancelling` status while the roles are being restored, so an in-flight
finish/timeout callback cannot grade or pay coins for a cancelled attempt, and a
partly failed restore stays retryable. No score, no report embeds and no coin
payout happen on a cancel. Tested with `quiz-cancel-test.mjs` (25 checks: no
session refusal, active cancel restores roles, aborted row, no double cancel, a
cancelled session never grades on recovery, pending cancel, and a 50013 restore
failure kept retryable) plus `node --check` and the 75-command load test.

**Freed the `متجر` word (2026-12-31).** `متجر` was a hard-coded alias of
`/game-store` in `src/commands/general/game-store.js`, which made
`/alias add متجر …` refuse it ("اسم أمر أصلًا"). It was never a
`command_aliases` row, so nothing was deleted from the database; the alias was
just removed from the array (`game-shop`, `minishop`, `العاب` stay). The word is
now free for a server alias, and `/game-store` is still reachable by its name.

**Game shop (added 2026-12-30).** A second, separate shop ships under
`/game-store` (prefix aliases `game-shop`, `minishop`, `العاب`;
subcommands `browse`/`buy <item>`/`owned`, plus the undocumented-in-slash
`status`). Its six team-challenge items are `src/services/game-store-catalog.js`
(`game:lens` عدسة 6, `game:key` مفتاح ذهبي 15, `game:heal` جرعة شفاء 8,
`game:hourglass` الساعة الرملية 10, `game:guide` دليل سري 20, `game:revive`
جرعة إحياء 30) with the operator's Arabic summaries. They are **not** in
`storeCatalog`, never join a weekly shelf, never go on sale, and stay out of
`/store`, `/store owned` (`memberPurchases` filters `game:%`) and the Activity —
`storeSales` filters them too so `/store-config list` totals stay cosmetic-only.

Purchases are "charge, then post the order": `buyGameStoreItem` in
`src/services/game-store.js` deducts the price (price model applied via
`guildPrice`) and writes a `store_purchases` row with `item_key='game:…'`,
`mode='permanent'`, ledger type `purchase`, so `/spending`, `/coin-log` and the
economy report count it as normal spending. It then posts in the staff room
**1585001594536075354** (`GAME_STORE_LOG_CHANNEL_ID`) as a plain message —
`<@member>` - `<@&highest role>` - item + price + new balance + the item's own
Arabic summary as a quote line, with `allowedMentions` limited to that member
and that role. A missing room/50001
refunds the coins and marks the row `refunded`; nothing is charged when the room
cannot be reached. Every item is repeatable (no limit, quantity 1 per order).
Delivery detail stores `channelId`, `messageId`, `roleId`, `roleName`. The
buyer's own confirmation (command reply and button reply) repeats the summary too,
so what the item does is visible at the moment of purchase; `/game-store owned`
prints it under each order.

The section has its **own switch**, `/game-store-toggle [on|off|status]`
(prefix aliases `minishop-toggle`, `game-shop-toggle`, Manage Server,
grantable), stored as `store_settings.game_store_enabled` (1/absent = open,
column migration added 2026-12-30). It is independent of `/store-toggle`: closing
the game shop leaves the cosmetic store alone, and `/game-store` answers «قسم
المتجر مقفل» to non-managers when either switch is off (managers keep access so
they can buy for a member who asks). `store_settings` gains no other column.

Buy also works by button (`game:buy:<key>` under the browse card, handled by
`src/services/game-store-buttons.js` → `interactionCreate`) and by name from
prefix (`:-game-store buy عدسة`, `hourglass`, `game:guide` all resolve through
`matchGameStoreItem`). `/store browse` carries a one-line pointer to
`/game-store` while the section is enabled. Tested with the temp harness
`game-store-test.mjs` (34 checks: prices, both switches, room message shape and
mention allow-list, repeat purchase, funds refusal, refund on a 50001, missing
room, name matching, and that game rows never leak into `memberPurchases` /
`storeCatalog`) plus `node --check` on every edited file and a 74-command load
test.

**Fix after 426d309 (2026-12-30).** Two live bugs: the catalogue card showed only
the buttons (no embed) and a member who saw 200+ coins in `/coins` was shown 2 in
the game shop. Causes: `handleBrowse` spread an `EmbedBuilder` into the reply
payload instead of wrapping it in `embeds: [...]`, and the shop read the stored
`profiles.coins` after `settleProfile(guildId, userId)` **without** the linked
VEX/Nightmare points that `/coins` passes. Now `linkedPoints(client, guildId)` is
fetched before browse/buy/button purchases (the slash command defers ephemerally
first because the linked read can exceed 3 s), `ensureCoinBackfill` runs, and
`settleProfile(..., linked)` is the source of the balance — `gameStoreBalance`
is the read used by the catalogue card. Verified with a temp harness (profile
with 2 stored coins + linked points settles to 600, browse returns
`embeds` with 6 fields each carrying its description and 2 button rows, deferred
reply via `editReply`) plus `node --check` and the 74-command load test.

**Shared coin wallet (2026-12-30, after d7c7c29).** Coins are now one balance per
member across every server. Cause of the "2 coins" report: `profiles.coins` was
keyed by `(guild_id, user_id)`, so the 200+ earned in the old server stayed
there and the new server showed its own small balance. New `wallets(user_id PK,
coins, updated_at)` table (`src/services/wallet.js`: `walletBalance`,
`setWalletBalance`, `addWalletCoins`) is the source of truth; `profiles.coins` is
kept as a mirror rewritten on every change, and `wallet_meta(id=1, seeded_at)`
marks the one-time merge (`migrateWallets` in `src/lib/db.js`): each member's
merged balance is the **sum** of their `profiles.coins` rows across guilds, and
every mirror row is rewritten to that total. `getProfile`, `rankedProfiles`,
`topCoinHolders`, `settleProfile`/`writeSettlement`, `ensureCoinBackfill`,
`addProfilePoints`, `transferCoins`, `chargeCoinsWithDebt`/repay,
`store.js`, `game-store.js`, `auctions.js`/`auction-channel.js`,
`character-store.js`, `earnings.js`, `economySnapshot` and the legacy refunds in
`db.js` all read/write the wallet. Levels (`xp_seen`, `level_coins_paid`),
points, backgrounds, the ledger `coin_transactions`, `coin_debts`, `/top`
filtering (members of this guild), and `/coin-log`/`/spending`/`/income` stay
per guild. Tested with a temp harness (`wallet-test.mjs`, 26 checks: migration
sums two guilds 200+2→202, mirrors rewritten, idempotent reopen, cross-guild
read/spend, backfill tops up once without doubling, level-up pays into the
wallet, transfer, game-shop buy, economy supply) plus `node --check` and the
74-command load test.

## Status (previous)

The bot is **built and running locally** from `start.bat`. Sixty-seven commands are
implemented: `/ping`, `/help`, `/botinfo`, `/color`, `/colors`, `/birthday`, `/welcome`,
`/clear`, `/top`, `/rank`, `/topchannels`, `/compare`, `/serverstats`, `/topemojis`, `/summary`, `/watch`,
`/glossary`, `/autoreport`, `/alias`, the profile lookup and moderation packages, the
generated profile cards (`/profile`, `/profile-edit`, `/background`), `/rank`, the emoji package
(`/topemojis`, `/emojibackfill`), the ticket package (`/ticket`), the exile package
(`/exile-setup`, `/exile-role`, `/exile`, `/exile-release`, `/exile-list`, `/exile-log`), the
graveyard package (`/graveyard-setup`, `/graveyard-list`, `/graveyard-revive`), the
quiz package (`/quiz`), the
economy package (`/coins`, `/daily`, `/missions`, `/income`, `/coin-log`,
`/spending`, `/guide`, `/economy`, `/store`, `/store-config` — the `/محفظة` hub
was removed 2026-12-25 and each of its actions is its own slash command again;
`/economy` is the staff hub with English command/option names and Arabic
replies/reports, and its handlers live in `moderation/_economy.js`), the
auction package (`/auction`), and the Activity store toggles (`/store-ui`, `/store-toggle`).

The economy update archive was merged on 2026-12-11 (`d06b2dd`, real 3-way merge
on `4f3da20`): hubs, price models, the earnings payouts, the Friday lottery, the
5% transfer fee, 10 coins per level, the new store items and the Activity services
tab. Everything in it was validated before the merge — 165 files pass
`node --check`, the load test prints `LOAD OK`, and the rotation (63), economy
(23), rental (13) and hub (8) suites pass on a fresh temp database.

**Room rentals (added 2026-12-25).** Six rentable text rooms live in
`src/services/store-catalog.js` (`ROOM_ITEMS`, type `room`): لور البرج
(`room:lure`, 40 coins / 5h, featured), الكبسولة (`room:capsule`, 20 / 4h),
ركن البرج (`room:corner`, 20 / 2h), مستودع الرياكشنات (`room:reactions`,
15 / 24h), البنك (`room:bank`, 10 / 24h) and المارد (`room:goblin`,
10 / 24h — reuses the existing `مارد` role).
Rooms are rent-only and sold through the Activity storefront (classic and
brass, services tab); لور البرج shows a gold ribbon/glow. Delivery lives in
`src/services/room-rentals.js`: it grants view-only channel access roles
(configured role id or auto-created `وصول <channel>` and remembered in
`room_access_roles`) and expiry removes only the roles it added. Per-guild
hours/featured/channels overrides live in `room_rental_settings` and are
editable in the panel Store tab; price/enabled reuse `store_items`. The
rental scheduler now ticks every 5 minutes for hour-based rooms.

**Admin control panel (added 2026-12-19).** The existing Activity HTTP server
(`src/activity/server.js`) now also serves `GET /admin` from
`src/activity/public/admin.{html,css,js}` — a password-protected staff panel on
the same tunnel, no extra port. The password lives in `.env` as
`PANEL_PASSWORD` (`config.activity.panelPassword`); when empty `/admin` answers
"not configured" and every panel API is 503. Panel API routes are
`/api/panel/*` (`src/activity/panel.js`) with a SHA-256 + timing-safe
password compare, 8 failed logins per 5 minutes per IP, a 12-hour sliding
HttpOnly + SameSite=Strict cookie (`panel_session`, `Secure` behind HTTPS),
and an `X-Panel-Request: 1` CSRF guard on every authenticated write. Tabs:
Overview, Store (overrides for price/rent/enabled + price models),
Rotation (weekly settings, forced extras, immediate re-pick),
Economy (log/report channels, earn fields, transfer switch/limits),
Welcome (channels, mode, enabled styles, per-style GIFs),
Birthdays (role, channel, timezone, message, GIF), Tickets (log channel, type
CRUD, recent 25 tickets with close/reopen using `closeTicketChannel` /
`reopenTicketChannel`, counts of all saved tickets, and a batch transcript
backfill that walks every saved ticket with `ticketsAfter` and skips tickets
that already have a transcript unless asked to regenerate), Members (search by
name/ID, coins and profile points delta with reason via `addProfilePoints`,
ledger type `admin`). `storeCatalog()` also returns `priceOverridden`,
`rentPriceOverridden`, `enabledOverridden` now.
Validated: `node --check` on all edited files, the temp-DB panel test
(`C:\Users\mino\AppData\Local\Temp\opencode\panel-test.mjs`, **123 checks
passed** - static page/headers, login/rate-limit/logout, CSRF/bad-JSON,
every GET, store/price-model/rotation/economy/welcome/birthdays/tickets/member
writes, 28-ticket transcript backfill/pagination/skip/regenerate, hosted
transcript link buttons and `/transcript/<token>` pages, unconfigured
mode), the scoped-password test (`panel-scope-test.mjs`, **49 checks** — master
vs section logins, server-side 403 per route, restricted overview, shared
password opening two sections, logout revoke, section-only config), plus
`loadtest` LOAD OK (59 commands / 54 slash) and
the rotation (63), economy (23), rental (13) and hub (8) suites.

**Panel section passwords (added 2026-12-29).** `PANEL_PASSWORD` stays the
master password and opens every tab. Each tab can also have its own password via
`PANEL_PASSWORD_<SECTION>`: `PANEL_PASSWORD_STORE`, `PANEL_PASSWORD_ROTATION`,
`PANEL_PASSWORD_ECONOMY`, `PANEL_PASSWORD_WELCOME`, `PANEL_PASSWORD_BIRTHDAYS`,
`PANEL_PASSWORD_QUIZ`, `PANEL_PASSWORD_TICKETS`, `PANEL_PASSWORD_MEMBERS`
(section list is `PANEL_SECTIONS` in `config.js`). A section session sees only its
tabs (overview is master-only and scoped `/api/panel/overview` returns a reduced
payload without ticket/rotation stats); every panel API route is gated
server-side in `panel.js` (`SECTION_ROUTES`, 403 `reason: "forbidden"`) and the
client hides the other tabs. Setting the same value on several section variables
opens all of those sections. Store scope covers store, characters and
backgrounds endpoints. Passwords still live only in `.env` (not the DB); on
Wispbyte add the new lines over SFTP or download/edit/upload `.env`. `ensureDefaultRotations()` is now actually wired: the rotation scheduler seeds the shipped shelves before its pick, and the panel's rotation GET/pick seed them too (it had no callers after the economy merge, so a fresh DB picked an empty manual shelf). The panel does
not backfill birthdays; it edits the same settings as the
commands. Deploying needs `PANEL_PASSWORD=...` added to the server's `.env`
(Wispbyte Files editor refuses dotfiles; use SFTP or download/edit/upload).

**Source is on GitHub:** <https://github.com/minoooooooooooo/tower-bot>
(public, branch `main`). Pushed 2026-10-31 with Git 2.56.0 + `gh` browser auth; no
token lives in the repo or in any local config.

**Deploying is `git push` + panel Restart + Developer Portal URL mapping refresh.** The egg's startup command runs `git pull` when `.git` exists and `AUTO_UPDATE=1`; verified end to end on 2026-10-31 (`a40e925..1d65c0d  main -> origin/main` printed in the console). Every restart changes the Cloudflare quick-tunnel hostname, so after the restart copy the new `[tunnel] Store activity public URL` from the console into the portal's URL mapping — the checklist with the exact links is in `AGENTS.md` ("After every update — mandatory deploy").

The birthday package now includes automatic greeting messages with a
configurable channel, template placeholders (`{user}`, `{age}`, …) and an
optional GIF, plus per-member time zones and a manual `send` for testing the
template.

**Hosting: Wispbyte free panel, rebuilt 2026-10-31.** The original server died
twice: the node's shared IP was rate limited by Discord (`HTTP 429` on
`discord.com/api/v10/gateway`, gateway closed instantly, `ws=CLOSED`) and its
install script could never clone because stray files from a bad zip were
undeletable. The server was deleted and recreated; the new node logged in on the
first attempt. Current state (boot 10:29 UTC): Node **26.12.1**, `Logged in as
11/10#8627`, `SQLite ready at /home/container/data/bot.db`, scheduler running,
slash commands registered instantly in "𝗧𝗵𝗲 𝗧𝗼𝘄𝗲𝗿 v2". The process now loads
**59 commands / 8 events** (birthday, welcome, clear, lock/unlock, colors, color, activity,
emoji stats, profile lookups and cards, backgrounds, nicknames, roles, moderation, summary, watch,
glossary, autoreport, alias, tickets, the six exile commands, and the `/economy` hub). The profile cards add `@napi-rs/canvas`, so the panel
must run an install on the next restart before `/profile` can import.

The profile card's status panel also reads **live presence**, so the bot now
requests `GatewayIntentBits.GuildPresences`. **Presence Intent must be enabled in
the Developer Portal** before this build can log in; otherwise Discord answers
`Used disallowed intents` and the process exits.

Two consequences worth remembering: the install/reinstall script on this panel
does **not** run (two reinstalls produced an empty directory), so the code is
placed with `dist/bot-git.zip` (code + `.git`) and kept current by the pull; and
the new server's directory is clean, with none of the old junk files.

Oracle Cloud is kept as the card-verification alternative in
[`deploy-oracle.md`](deploy-oracle.md).

**Tower Control Center (added 2026-11-14).** `src/tcc/tcc-agent.mjs` (outbound
WebSocket agent) and `src/tcc/adapter.js` (bot-specific commands) are merged
from the site owner's `tcc-11-10.zip`. They are additive: with `TCC_URL` and
`TCC_AGENT_SECRET` unset the agent returns immediately and the bot behaves
exactly as before. `src/boot.js` calls `bootGuard()` before the database opens
(staged restore / automatic rollback of a failed deploy); `src/index.js` calls
`startTowerAgent(client)` after commands and events load, inside `try/catch`.
The zip's older `src/index.js` and `src/boot.js` were **not** copied — the repo
keeps `rest.rejectOnRateLimit` and its own ticket-close guard. `.tcc/` is
runtime state and is git-ignored. Setup and security notes:
[`tcc.md`](tcc.md).

**Coins and punishment XP (added 2026-11-15).** `assets/profile/card.png` is now
template v5: the old RANK panel split into **COINS** (wide, left), **LEVEL**
(narrow) and **RANK** (small, right); the other panels and the XP track did not
move. The six panels are still controlled by `PANELS` / `PANEL_LABELS` in
`src/services/profile-card.js`, and the background ladder was not touched.

Members earn **10 coins per level** (raised from 5 in December 2026; level 1
pays nothing) plus a **25-coin bonus at every fifth level** (`levelUpCoins`).
Transfers carry a burned 5% fee (`transfer_fee` ledger rows), and an auction
cannot open with a start or reserve above the richest balance. Existing members are backfilled once per guild at startup
(`ensureCoinBackfill`, flagged by `profile_meta.coins_seeded_at`, linked-bot
points included). Coin editing moved out of `/profile-edit` into the separate
`/coin-edit` command (aliases `coins-edit`, `editcoins`; slash `user` + signed
`amount`, prefix `:-coin-edit @member +25` or `coins -10`; **Manage Server**,
grantable). It works like the old `coins` field (`addProfilePoints` with
`coinType:'admin'`, `detail.source:'coin-edit'`, clamping at zero) and also
posts every actual grant/cut in the economy log channel via `logAdminCoins()`.
`/profile` (COINS panel) and `/rank` (per-row coins) display the balance.

**Coin transfers (added 2026-11-17).** `/coins [user] [amount]` is the slash
surface (prefix aliases `coin`, `balance`, `wallet`, `محفظة`, `محفظه`, `فلوس`,
`عملات`) and reads the caller's balance, another member's balance, or sends
coins (`/coins user:@member amount:50`, `:-coins @member 50`). A transfer
also burns a 5% fee (`transfer_fee`). The balance view and a
transfer both run `ensureCoinBackfill` + `settleProfile` first, so the shown
number includes a level the member just reached. Transfers go through
`transferCoins` in `src/services/profile-store.js`: one SQLite transaction, the
sender's balance read and checked inside it, so a refusal leaves both sides
untouched; bots, self-pay and members who left are refused in the command;
every success is logged.

`/economy action:transfers` (prefix `:-coins-config`, aliases `coin-config`,
`coinsconfig`) is the management switch: `on`, `off` or `status` (**Manage
Server**, grantable through `/perm grant`). The state lives in the
`coin_settings` table (`guild_id`, `transfer_enabled`, `updated_at`; a missing
row means on), read by `transferEnabled()` and written by
`setTransferEnabled()`. Turning transfers off only blocks `transferCoins` calls;
balances stay readable and no balance changes.

**Coin ledger and `/coin-log` (added 2026-11-20).** Every signed coin movement
writes a `coin_transactions` row in the same SQLite transaction as the
`profiles.coins` update: `id`, `guild_id`, `user_id`, `amount`,
`balance_after`, `type`, `actor_id`, `detail`, `created_at`. The type set is
`earn` (level reward), `backfill` (one-time import/opening balance),
`transfer_in`/`transfer_out`, `purchase`, `refund`, `admin_add`/`admin_remove`,
and `adjust`. Instrumented paths: `settleProfile()` (level coins),
`ensureCoinBackfill()`, `addProfilePoints()` (staff `/coin-edit` changes;
callers pass `{ coinType:'admin', actorId, detail:{ source:'coin-edit' } }`, and
`logAdminCoins()` posts the grant/cut to the economy log channel), `transferCoins()` (two rows with a
shared `transferId`), `buyStoreItem()` (purchase), and `refundPurchase()`.
`services/coin-ledger.js` owns the insert/query helpers and the 8-per-page
command query. `/coin-log` (prefix `:-coin-log`, aliases `coins-log`,
`coin-history`, `coinlog`, `ledger`, `bank-log`) shows the caller's history or,
with **Manage Server**, another member's; it filters by type and page, and shows
the current balance plus filtered in/out totals. `global:true` on slash (or
`all` / `global` on prefix) switches to `guildCoinHistory`/`guildCoinTotals`: one
server-wide list with a `<@member>` on each line, the guild's filtered in/out
totals and a distinct-member count. It is **Manage Server** only and does not
create opening rows for every member; those remain a personal view.
`ensureOpeningBalance()` gives a member whose balance predates the ledger one
**Opening balance** row at their current balance instead of inventing history; it
only runs when the member has no ledger rows at all.

**Removing a bad adjustment (2026-11-27).** `/coin-remove` (prefix
`:-coin-remove`, aliases `coin-delete`/`coin-purge`, **bot owner only**) lists
`admin_add`/`admin_remove`/`adjust` rows with their `#id` when called without
one, fifteen per page with the shared five-button pager, so adjustments older
than the first page stay reachable; `user:<member>` (prefix
`:-coin-remove @member` or the raw id) filters the list to one member, and
`page:<n>` (prefix: a number after the member) jumps to a page. Naming a row
with `id:<n>` shows its details and waits for the owner to type `confirm` (or
`تأكيد`) in the channel; `confirm:true` (prefix: `:-coin-remove <n> confirm`)
deletes it immediately. Deletion is history-only: current balances stay as they
are, and later rows for the same member get `balance_after` re-based by the
removed amount inside one SQLite transaction. Only admin adjustments can be
removed; level rewards, transfers, purchases and refunds are real history.
Guild totals, the distinct-member count and the page count drop immediately, so
test adjustments stop skewing `/coin-log`.

**Typed confirmations (2026-11-27).** Destructive commands no longer rely on a
`confirm:true` option alone. `src/lib/confirm.js` sends a second message asking
the caller to type **confirm** / **تأكيد** (or **إلغاء** to cancel) in the same
channel within two minutes, then runs the action. `messageCreate` intercepts
that word before alias dispatch, and the pending entry is keyed by guild,
channel and user, so nobody else and no other channel can answer it. Prompts
are ephemeral on slash and normal replies on prefix, are deleted when answered,
and change to an expiry notice if the window closes. `askConfirmation()` is
used by `/coins` transfers, `/coin-remove`, `/ticket delete`,
`/ticket button remove` and `/ticket panel remove`; the in-command `confirm`
option still skips the wait. Each action re-checks its own guards when the
confirmation arrives (funds, transfer switch, open tickets, a button that
already disappeared).

**Store (added 2026-11-17).** `/store` (prefix `:-store`, alias `shop`) browses
the catalogue, `buy` spends coins and delivers, `owned` lists a member's
purchases. The catalogue is code: `src/services/store-catalog.js` holds the
static items (`xp-10`, `behavior-1`, `profile-title`, `emoji-slot`,
`custom-role`) and derives one `design:<id>` item from every manifest design
whose `price > 0`. Adding an item is one object there plus a `case` in
`deliver()`; adding a paid design is only a `price` in `backgrounds.json`.

`src/services/store.js` owns the purchase engine. Prices and visibility are
per-guild overrides in `store_items` (`price`, `enabled`, both nullable — NULL
means "use the code default"); purchases live in `store_purchases` with
`status` `pending`/`fulfilled`/`refunded`/`void` and a JSON `detail` column
(role id, emoji name, design id, title, XP). Charging is one transaction: read
the balance, refuse on funds, subtract, insert `pending`, commit. Delivery runs
after that; on failure `refundPurchase` adds the coins back and marks the row
`refunded`, so a crash or a Discord error never keeps the money. Limits are
counted from `fulfilled` rows, and `/store-config reset-user` marks a member's
rows `void` so they can buy again (roles and emojis already created are not
deleted).

Delivery is immediate (the user chose this): the bot creates and assigns the
role (`Manage Roles`), or uploads the emoji (`Manage Expressions`, 256 KB,
checked against the guild's boost-tier slots), and refunds with a clear message
when Discord refuses. Good behaviour and XP purchases call `addProfilePoints`
(one point per `behavior-1`, or `10 × POINTS_PER_XP` Nightmare points for
`xp-10`), and the title purchase calls `setProfileTitle`. Items with
`stackable: true` (`behavior-1`) also accept a `quantity` (`1`–`100`), which
multiplies both the price and the delivered amount; `buyStoreItem` stores the
total in `store_purchases.price`, so sales totals stay correct.

Paid designs are continuously owned: `ownedBackgroundIds()` feeds
`isBackgroundUnlocked(background, level, owned)` and `resolveBackground({...,
owned})`, so `/background set`, the ladder listing and `/profile` all accept a
bought design at any level, forever. The free ladder and its auto-equip rules
are unchanged (`price > 0` already meant "never auto-equip").

`/store-config` (prefix `:-store-config`, aliases `store-admin`, `shop-config`,
**Manage Server**, grantable) lists items with sales, changes a price (`0`
makes it free), enables/disables, resets one item to its default, and clears a
member's purchases. All mutations are additive rows in `store_items`.

**Weekly Friday shelf (added 2026-12-09).** The store now rotates on a weekly
shelf. `/store` is a read-only catalogue plus an **افتح المتجر** button;
`/store buy` and its options were removed, prefix `buy` replies with a signpost
to the Activity, and `/store owned` still lists purchases. All buying now goes
through the Store Activity.

Settings live in `store_rotation_settings` (`enabled` default on, `mode`
`auto`/`manual`, `slots` default 8 for backgrounds+titles, `character_slots`
default 8 for characters, `discounted` default 4, `min_discount` 15,
`max_discount` 40, `categories` default `background,title`, `hide_rest`
default on). Each week's shelf is one `store_rotation_shelves` row; per-week
admin edits are `store_rotation_overrides` rows. `/store-config` owns them:
`rotation-toggle`, `rotation-mode`, `rotation-slots`,
`rotation-character-slots`, `rotation-discounted`,
`rotation-discount-range`, `rotation-categories`, `rotation-hide`,
`rotation-force`, `rotation-clear`, `rotation-list`, `rotation-pick`, and the
manual-bundle commands. `/economy` repeats only the older store actions; the
rotation settings are `/store-config` only. Every setting is baked into the
shelf row when it is
picked, so changing it mid-week cannot rearrange the live week; the next pick
(or `rotation-pick`, which applies immediately) uses the new values.

Auto mode picks server-wide and is idempotent per local Friday week (a restart
cannot re-roll). Items featured in the previous two shelves are excluded; when
the eligible pool is too small the missing slots are filled with the
least-recently-featured items and the shelf is flagged `relaxed`. Discounts are
random per discounted item within the configured range, and never apply to
characters (`character:*` always resolves to 0% in `shelfDiscount`). Characters
are drawn as their own weekly shelf when the `character` category is enabled
(`character_slots`, default 8) on top of the regular `slots` draw, so enabling
characters gives 8 backgrounds/titles + 8 characters rather than sharing one
pool. Fewer eligible items than slots shows all of them, and the discounted
count is `min(discounted, chosen)`. Manual mode shows the full shop plus one
staff bundle shelf and never hides the rest; characters are auto-pick only.

Hiding is a sale-visibility layer, not a catalogue change: `isItemVisible` in
`store-rotation.js` is used by `/store` and the Activity, while
`/store-config`, `/store owned`, auctions and admin tools still see everything.
Owned/rented items, free or level backgrounds (effective price ≤ 0), forced
items, and XP/behavior/role/emoji/nickname/voice/lottery stay visible (the last
three share the Activity's **خدمات** tab). In auto mode the rest of the
shop is hidden and the shop says "رف جديد كل جمعة". A shelf with no
picked keys hides nothing even when overrides exist, so a misconfiguration
cannot empty the shop.

Admin overrides are extra: they never replace an auto slot. `rotation-force`
makes an item visible and optionally sets its discount (an omitted discount
keeps the shelf's, `0` removes it); `rotation-clear` removes the override.
Overrides belong to the week and `rotation-pick` clears them after confirmation
(it asks only when overrides exist, and refuses when rotation is off).

The scheduler (`src/services/store-rotation-scheduler.js`) runs every 30
minutes over the bot's guilds plus guilds with saved settings, builds the
eligible pool with `rotationEligibleItems` (enabled priced catalogue items plus
priced characters as `character:<id>`), picks, and announces the auto or
manual shelf with the discount range and the hide note.

Enabling the `character` category gives members a Characters tab in the
Activity listing owned characters plus this week's featured shelf; manager tools
and admin controls stay manager-only. Characters are never discounted
(`shelfDiscount` returns 0 for `character:*`). Character purchases go through
the manual-delivery order flow in `character-store.js` (pending hold ->
manager confirm or buyer/manager cancel), described below.

There is no per-category hide switch for the backgrounds tab. `rotation-categories`
only chooses which categories the weekly auto shelf draws from: dropping
`background` (e.g. `categories:title`) stops backgrounds being featured and, when
rotation is enabled in `auto` mode with `rotation-hide on`, hides paid
backgrounds that are not on the shelf from members. Free ladder backgrounds, the
custom background, and owned/selected/rented backgrounds always stay visible, so
the backgrounds tab never fully disappears. Settings changes apply from the next
Friday pick or immediately after `rotation-pick`. To show the whole store again
use `rotation-hide off`, `rotation-mode manual`, or `rotation-toggle off`
(disabled rotation has no shelf, so nothing is hidden).

Every purchase row now stores `list_price` and `discount` alongside the
charged `price`. `/economy` reports the monthly **خصم ممنوح (مو محروق)** line
(the sum of `list_price - price` over fulfilled, non-refunded purchases) next
to the burn numbers, because granted discounts are coins that never left the
member's balance.

Punishment points now cost XP. The profile row stores `xp_penalty` (XP taken so
far), `xp_seen` (high-water **base** XP) and `xp_adjust` (the staff correction).
Every time base XP `floor((nightmare + vex) / 5)` reaches a new high, the gain is
reduced by `2 × displayed punishments` XP, capped at the gain, so nobody goes
backwards. 3 punishments turn a +10 point-earned XP gain into +4. `xpFor()` uses
`max(0, baseXp + xp_adjust - xp_penalty)` everywhere (level, XP bar, rank,
backgrounds); a staff `xp` edit adjusts `xp_adjust` and is not tolled. The first
observation of a profile seeds history instead of charging it, and staff point
corrections never lower the high-water mark (no double charging when linked bots
fail and recover). SQLite columns `coins`, `level_coins_paid`, `xp_penalty`,
`xp_seen`, `xp_adjust` are added by `COLUMN_MIGRATIONS`.

**Store Activity (added 2026-11-18).** The store also has an optional Discord
Activity: a dark, Fizbo-style card grid opened from an **Open store** button on
`/store`, with rarity labels, coin pills, quantity steppers, a title/role/emoji
form and the full background collection. It is a separate HTTP server
(`src/activity/server.js`) serving `src/activity/public/` plus a small JSON API
(`src/activity/store-api.js`); purchases go through the same `buyStoreItem`, so
prices, limits, immediate delivery and refunds are unchanged. Auth is real: the
client uses the Embedded App SDK to get a one-time `code`, the bot swaps it for
an OAuth token server-side (the client secret never reaches the browser), and
every mutating call re-checks the token at `/users/@me` plus guild membership
through the live client.

It is **off unless `ACTIVITY_ENABLED=1`**: `startActivityServer()` returns `null`
without touching the bot, and the launch button only renders when the flag is
on. It also needs `CLIENT_ID` + `DISCORD_CLIENT_SECRET`, and (for real use) an
HTTPS URL mapped in the Developer Portal. The SDK is bundled offline into
`src/activity/public/vendor/discord-sdk.js` (`npm run build:activity` regenerates
it); the bundle is committed so the Docker image and the panel need no build
step. `?demo=1` renders mock data without auth for layout work. Setup, the
reverse-proxy/tunnel options and the API table live in
[`activity-store.md`](activity-store.md).

**Brass Vault storefront theme (added 2026-12-24).** The Activity has a second
shell under `src/activity/public/brass/` with midnight-vault surfaces, ivory
text and brass accents; its CSS keeps the same Arabic RTL logical-property
rules and the client logic is shared (the copy in `brass/app.js` only changes the
SDK import path and isolates numbers with LRI/PDI). The classic
`index.html`/`styles.css`/`app.js` stay as shipped and are still the default.
Per-guild selection is stored in `store_settings.store_ui` (`src/services/store-ui.js`,
default `0`), exposed as `ui: "classic" | "brass"` in `GET /api/store`, and
changed with the **Manage Server** `/store-ui [on|off|status]` command
(prefix aliases: `store-theme`, `store-style`, `shop-ui`). The classic boot
script performs the one explicit hand-off to `${base}/brass/` only when
`ui === 'brass'`; `/brass/` is served statically by `src/activity/server.js`.
Turning the flag off returns the classic UI unchanged. The Brass `?demo=1` page
is `/brass/?demo=1`.

**Mobile Activity fix (2026-12-24).** Mobile clients only issue the Embedded App
SDK `READY` handshake once per iframe, so redirecting from the classic shell to
`/brass/` with `location.replace()` left Brass stuck on `نتصل بديسكورد…`.
`src/activity/server.js` now serves the Brass shell directly on `/` when the
request's `guild_id` maps to `store_ui = brass` in `store_settings` (classic and
unknown guilds still get the classic shell). Brass `index.html` uses absolute
`/brass/...` and `/assets/...` URLs so the same document works at `/` and
`/brass/`, and `brass/app.js` now times out a stuck `sdk.ready()` after 20s with
a retry message instead of spinning forever. Classic files are untouched.

**Brass Vault polish and store switch (added 2026-12-24).** Brass Vault's tabs
are now four: `عام` (combined `xp`, `behavior`, `title`, `role`, `emoji`), `خدمات`
(`nickname`, `voice`, `lottery`), `الخلفيات`, and `الشخصيات` (still hidden when
disabled and empty for members). The hero, auction panel and rotation strip were
tightened so the first card row and its price docks fit above the fold on desktop;
the tabs rail gets a trailing-edge mask only when it is scrollable on narrow
screens; auction stats use separators and `مزايدتك محجوزة` is a translucent green
pill; medallion glyphs use a vertical gradient and drop-shadow glow. The per-guild
store on/off switch lives in `store_settings.store_enabled` (`src/services/store-access.js`,
default `1`/enabled) and is changed with the **Manage Server**
`/store-toggle [on|off|status]` command (aliases `store-access`, `shop-toggle`).
When off, only members with **Manage Server** can open the store: `/store`, the
`store:launch` button and `GET /api/store` refuse other members with the Arabic
"`المتجر راجع قريبًا`" message (`reason: "store_off"` from the API). The classic
store engine, endpoints and payload fields are unchanged while the store is on.

**Fixed hostname and self-healing tunnel (added 2026-12-29).** Cloudflare's
quick tunnel started returning `NXDOMAIN` / `530` for freshly assigned
`trycloudflare.com` names (community reports since 2026-12-16), so a restart
could leave the store unreachable no matter how fast the portal mapping was
updated. `src/activity/tunnel.js` now has two modes:

- **Named tunnel** — `TUNNEL_TOKEN` (remotely managed Cloudflare tunnel, fixed
  hostname from the dashboard) turns the tunnel on by itself and
  `TUNNEL_PUBLIC_URL` is what the bot logs, saves and announces. The token is
  passed to cloudflared through the environment, not argv, so it stays out of
  process listings. No quick-tunnel watchdog, no per-restart portal edit, and
  `announceActivityUrl` stays silent. Exits are restarted after 5 s.
- **Quick tunnel** — when a fresh hostname does not answer `/healthz` through the
  public edge within ~6 min (`TUNNEL_DNS_WAIT_MS`, polled every
  `TUNNEL_DNS_POLL_MS`, replaced after two consecutive misses), the supervisor
  kills cloudflared and starts another attempt (up to 12), clearing the cached
  URL so the new address is announced. Once an address answers it is kept.
  It also replaces a process that exits before printing an address or prints
  none within 60 s.

`ticket.js` `transcriptPublicBase()` treats a named tunnel's URL as ready
immediately. Tests: `scripts`-style temp harnesses
`tunnel-test.mjs` / `tunnel-named-test.mjs` in the opencode temp dir (fake
cloudflared = a copy of node.exe plus a `tunnel` script, the public edge
stubbed).

**Free public address (added 2026-11-18).** `TUNNEL_ENABLED=1` makes the bot
run Cloudflare's quick tunnel itself: `src/activity/tunnel.js` downloads the
cloudflared binary once into `data/tunnel/` (about 35 MB), spawns it against the
activity port with `--protocol http2` (panels block UDP), parses the public URL
out of its output, logs `Store activity public URL: …` and writes it to
`data/tunnel-url.txt`. No account, domain, card or open port is involved, so the
Wispbyte panel can host the whole Activity. The address changes whenever the bot
restarts and needs to be re-pasted into the portal mapping; a new name can take
a minute or two to resolve. Every failure path only logs a warning, and the
whole module is inert without the flag.

**Address in a channel (added 2026-11-18).** `ACTIVITY_URL_CHANNEL_ID` makes the
bot post that fresh address in a channel on every start (`src/activity/announce.js`),
so the portal mapping can be updated from Discord instead of the panel console.
The address goes in a code block (and trailing slashes are stripped), because
Discord renders a bare URL as a link and can show a slash the value does not
contain. `tunnel.js` hands the URL to the callback in `index.js`; an unset/invalid
id, a missing channel, missing View Channel / Send Messages or a non-text channel
only logs a warning. Off by default; it only fires when the bot's own tunnel
produces the address.

**Activity levels and the coin mark (fixed 2026-11-19).** `storefront()` and
`equipFromActivity()` now await `linkedPoints(client, guildId)` and pass the
`{ vex, nightmare }` map to `profileLevel()`, exactly like `/background` and
`/profile`. Before this, the Activity computed the level from stored points only:
a member whose level came from E Bot 1 or Al-Kabus saw higher designs locked, and
after switching to a lower tier the storefront refused the higher one again.
The official coin artwork is `assets/profile/coin.png` (512×512, trimmed from
the supplied transparent source, 3% padding). The Activity serves it at
`/assets/coin.png` (also reached through Discord's `/.proxy` prefix) and uses it
in the wallet and every price pill; `renderProfileCard()` draws it immediately
right of the COINS value, shifting the number left by the icon width plus gap.
A missing file is not fatal: the card simply renders without the mark. The
Activity client builds the URL as `${base}/assets/coin.png`, while `index.html`
uses the relative `assets/coin.png`, so both the tunnel and the Discord proxy
resolve it.

**Store background seam (fixed 2026-11-20).** The Activity iframe can give
`body` a one-viewport box while the card grid overflows. With the default
`background-attachment: scroll`, the body's radial-gradient layers tiled at that
boundary, so scrolling crossed a hard blue→brown seam. `styles.css` now pins the
ambient gradient with `background-attachment: fixed; background-repeat:
no-repeat`; the colour stays smooth and identical at every scroll position. The
fix was verified in a one-viewport-body harness at multiple scroll offsets.

**Store characters and manual-delivery orders (updated 2026-12-26).** The
Activity has a **Characters** tab that is deliberately separate from the
background/ladder system: no level unlocks, only a name, a portrait and a coin
price. The catalogue is `data/characters.json`, the art is
`data/characters/<id>.jpg`, and every admin upload is cover-cropped to exactly
**225×350** then re-encoded as JPEG (`src/services/character-store.js`).
`createCharacter`/`updateCharacter`/`deleteCharacter` are the Manage-Server CRUD
path used by `POST /api/admin/character`. Characters never appear in `/store`
or `storeCatalog`, and they are never discounted.

Characters are sold through **manual delivery**, not instant purchase:

- `requestCharacterPurchase()` (backing `POST /api/character/buy`) checks the
  character is not already pending/sold in the same transaction as the coin
  hold, deducts the full price, writes a `pending` `store_purchases` row with
  `item_key='character:<id>'` and a `purchase_hold` ledger row, and locks the
  character.
- `confirmCharacterOrder()` (Manage Server via `POST /api/character/confirm`)
  sets the order `fulfilled`, converts the held ledger row to `purchase`, so
  the sale counts as final spending exactly once and the character becomes owned
  forever.
- `cancelCharacterOrder()` (buyer or Manage Server via
  `POST /api/character/cancel`) sets the order `cancelled`, refunds the full
  amount with a `purchase_release` ledger row and repays coin debt. Pending
  holds and releases net to zero in `/spending` and the economy report; they
  are not counted as final spending.
- Manager-only **طلبات الشخصيات** card (always visible in the Characters tab)
  lists pending orders with **تأكيد التسليم** and **إلغاء واسترجاع**. Cards show
  **محجوزة** while pending (buyer sees their own pending state and can cancel)
  and **مباعة** after delivery until the current weekly shelf ends. Buyer is
  DMed on delivery/cancellation; every step is posted to the economy log
  channel, including buyer cancellations for management.
- `rotationEligibleItems()` excludes characters with any pending or fulfilled
  character purchase, so sold characters never return to a weekly shelf.
- The legacy paid name-reservation feature (`character-reservations.js`,
  `character_reserve` table rows, `/api/character/reserve`,
  `/api/admin/reserve`, `character-reserve` store override and its UI) was
  removed. On first boot after the update, `migrateLegacyCharacterSales()` runs
  once per guild (flag `store_settings.character_orders_migrated`) and refunds
  every legacy fulfilled character purchase and pending/approved paid
  reservation with a `refund` ledger row (and debt repayment), marking rows
  `refunded`/`cancelled` and deleting the stale override. New orders/auction
  character wins mark the guild migrated so they can never be rolled back.

**Arabic, short replies (pilot started 2026-11-21).** The operator asked for the
whole bot in Arabic with one-or-two-line replies instead of embeds, while command
names stay English. The shared layer is `src/lib/replies.js` (`okReply`,
`warnReply`, `errorReply`, plus `infoReply` for neutral settings/status) and
`src/lib/permissions.js` for Arabic permission names. `run-command.js` and
`commands/moderation/_shared.js` now use those, so every moderation command speaks
Arabic plain text even where its own strings have not been translated yet.
Converted in the pilot: `lock`, `unlock`, `clear`, `kick`, `ban`, `unban`, `mute`,
`unmute`, `timeout`, `untimeout`, their slash descriptions/options and their
audit-log reasons; `services/moderation.js` refusals are Arabic too. Batch 2
converted `nickname`, `role`, `perm`, `profile-edit`, `coins-config` and
`store-config`. Batch 3 converted the exile package (`exile`, `exile-release`,
`exile-role`, `exile-setup`, `exile-log`, `exile-list`, `services/exile.js`):
replies, slash descriptions/options, audit reasons, the level labels
(`الرئيسي` / `المستوى n`) and the Arabic log embed. Batch 4 converted the general
and activity commands, the shared activity formatting (`formatVoiceTime`,
period labels), the coin ledger labels and the store catalogue. List/table
commands keep embeds (`/help`, `/store`, `/coin-log`, `/exile-list`,
`/exile-role list`, `/perm list`, `/store-config list`, `rank`, `background`,
`alias`, `lastseen`, `compare`, `serverstats`, `top*`, backfill status). Batch 5a
converted `glossary` and `birthday`, including the default greeting template and
its placeholder descriptions; batch 5b converted `watch` and its alert embed.
Batch 5c converted `welcome` (six Arabic card styles, defaults, modal labels),
`ticket` (panels, the claim/close/reopen/transcript buttons, the close notice,
the HTML transcript now `dir="rtl"`), `summary`/`autoreport` (report labels,
window text, export button and export notes) and `aiProblemHint`. Batch 6
converted the profile card (panels, status block, presence, dates, age and the
`قبل …` last-seen line), the background design names (61 designs), the
store-address announcement, the automatic exile-release log, the alias
runner's two error replies, the activity verbs on the profile card, and a few
leftover English replies (`birthday` timezone, `unban`, `store` hint). The
bundled `card.png` no longer bakes labels: the bot draws the Arabic ones.
Batch 7 converted the Store Activity web UI and the messages it gets from the
server. Batch 8 cleaned up the leftovers (the store-launch failure reply, the
ticket/store/mute audit reasons) and renamed the mute role to `مكتوم`. Still
English: console logs, code comments and docs.

**Role command hierarchy (fixed 2026-11-24).** `role` checked the *bot's* highest
role against the target role, but never the *invoker's*. Discord's API does not
enforce the invoker's rank for a bot, so any member holding **Manage Roles**
(including a custom `perm grant`) could add or remove a role above their own top
role, as long as the bot outranked it. `roleProblem()` now also requires the
role to sit strictly below `ctx.member`'s highest role, and `memberProblem()` now
also requires the target member to sit below the invoker (a mod can no longer
edit someone ranked above them). The guild owner is exempt from both checks.
Bulk runs skip those members and say `(فوق رتبتي أو رتبتك)` in the summary, and
the same guards cover the slash and prefix paths, including `/role bulk`.

**List pagination (2026-11-25).** `src/lib/pager.js` packages the five-button
pager `/top` already used (`« الأول`، `‹ السابق`، page counter، `التالي ›`،
`الأخير »`) with the shared collector: buttons live for ten minutes, the counter
is disabled, first/last disable at the edges, and the collector strips the
buttons when it ends. It is wired into the list embeds that can outgrow one
message — `help`, `store` (browse and owned), `background`, `coin-log`,
`exile-list`, `alias list` and `store-config list` — at ten rows per page
(`coin-log` keeps its eight). Prefix replies get the same buttons as slash
replies, and the store keeps its launch button below the pager. The collector
rebuilds the button row on every click, so the arrows never freeze at the page
the list opened on. `top`, `rank` and `topemojis` keep their existing local
pagers.

## What exists

### Economy hubs

Two slash commands replace most of the economy slash commands; the old files keep their prefix commands and handlers and are marked `hub:` so the registry skips their slash registration. `/store-config` keeps its own slash command because its rotation settings are richer than the hub's shared options.

- Member side is now one command per action (2026-12-25; the `/محفظة` hub was removed): `/coins` (balance, transfer; also the prefix aliases `محفظة`, `محفظه`, `فلوس`, `عملات`), `/daily` (prefix `:-daily`, alias `:-يومية`), `/missions` (`:-مهام`), `/income` (`:-دخل`), `/coin-log` (`:-coin-log`), `/spending` (`:-spending`), `/guide` (`:-شرح`). All are registered slash commands again (`data` instead of `slashData` + `hub:`), and `src/commands/hub/wallet.js` was deleted. `commands.js` / `coin-log.js` / `spending.js` keep their handlers.
- `/economy action:…` (ManageGuild): report, channels, price models, server ledger, transfer limits, earning settings, event prizes, guide images, and all `store-config` actions (25 choices; `سحب-رف` and the newer rotation settings are prefix or `/store-config` only). Command and option names are English to match the other slash commands; descriptions, choices, replies, embeds, logs, announcements and the monthly card stay Arabic. Prefix: `:-economy`, plus the old `:-اقتصاد` alias. Handlers live in `moderation/_economy.js` and the hub delegates through `command-hub.js`.
- Earnings (`src/services/earnings.js`, ticked by `earnings-scheduler.js` every 10 min): daily 1→3 with streak, activity income (1 per 20 messages / 30 voice minutes, 3+3 per day, today's bucket only so /backfill mints nothing), weekly top 3 (30/20/10) and missions (10 each + 10 bonus) paid on Friday, birthday 50, good behaviour 15/month (first run only snapshots), event prizes 10/25/50 within a 300/month budget. Accounts under 30 days earn nothing from these. Every payout has a claim row in `economy_rewards`, so ticks and restarts never pay twice; the first weekly settlement only marks the week.
- New store items (`store-catalog.js`): `nickname` (25, the bot sets the member's server nickname; needs Manage Nicknames, fails for the owner and higher roles and refunds), `voice-room` (200 or 17/week, a voice channel the owner manages inside an auto-created "الغرف الخاصة" category, deleted when the rental lapses), `lottery-ticket` (10, stackable; `services/lottery.js` draws one ticket each Friday for 80% of the week's ticket value, 20% stays burned; prize ledger type `lottery`). The Activity shows them under a "خدمات" tab.
- Fixed: rental expiry never revoked anything because `revoke()` switched on `detail.type`, which deliveries never stored. It now reads the type from the item key.
- Guide images: `assets/guides/guide-*.png`, attached by `/guide` (`:-شرح`) and `/economy action:guides`. They are rendered from `scripts/render-guides.mjs` (`node scripts/render-guides.mjs`) — update the copy/numbers there and re-run instead of editing the PNGs by hand. Regenerated 2026-12-25 for the standalone commands (`/coins`, `/daily`, `/missions`, `/store`), Activity-only buying, room rentals, the auction channel bid flow, and `/economy action:prices` naming.
- Price models (`src/services/price-models.js`): one guild-wide multiplier over every price in code and in a manifest, including rent and characters. Defaults are 100/125/150/200%, editable from 50% to 500%; a manual `/store-config price` or `rent` override is never scaled. `/economy action:prices` shows and switches the active model, and `action:price-model` retunes one. `storeCatalog` applies the model once, so the shop, Activity, rents and rotation quotes all read the same number.


| Command | Aliases | Notes |
|---|---|---|
| `/ping` | `pong` | WebSocket + roundtrip latency |
| `/help [command]` | `commands`, `h` | Autocomplete, grouped by category |
| `/botinfo` | `info`, `stats` | Uptime, servers, memory, versions |
| `/color [primary] [secondary]` | `colour` | Recolor or clear the highest role that only you have |
| `/colors` | `colours`, `palette` | Every color name in Arabic and English |
| `/top [messages\|voice\|coins] [all\|7d\|30d] [limit]` | `leaderboard`, `ranking`, `rank` | Member activity ranking or richest coin holders |
| `/rank [per page]` | `rank`, `levels`, `levelboard`, `ranks` | Member level ranking with coins, Vex and Nightmare points |
| `/topchannels [all\|7d\|30d] [limit]` | `channels`, `top-channels` | Text-channel ranking by messages |
| `/compare <@member> <@member> [period]` | `versus`, `vs` | Messages and voice time side by side |
| `/serverstats` | `activity`, `serveractivity`, `sstats` | Server totals, top member and top channel |
| `/lastseen [user]` | `lastactive`, `lastactivity`, `seen`, `last` | Last activity, first message and join date |
| `/backfill [start\|status\|audit\|cancel]` | `importactivity`, `historyimport` | Import older messages into activity stats (owner-only) |
| `/topemojis [most\|least] [today\|7d\|30d\|all] [limit]` | `emojis`, `emoji`, `emojistats`, `topemoji` | Custom-emoji ranking by in-message and standalone uses, 10 per page |
| `/emojibackfill [start\|status\|cancel]` | `importemojis`, `emojihistory` | Import older messages into the emoji stats (owner-only) |
| `/birthday <sub>` | `bd`, `bday`, `birthdays` | 11 subcommands, see below |
| `/welcome <sub>` | `greet` | 8 subcommands, six card styles with editable text |
| `/ticket <sub>` | `tickets`, `ticket-tool`, `support` | Named customizable panels with your own buttons, private channels, claim/close and HTML transcripts |
| `/clear <amount> [user]` | `purge`, `prune` | Bulk-delete recent messages, optionally from one member |
| `/lock [#channel]` | - | Deny talking to `@everyone`, saving the previous permissions |
| `/unlock [#channel]` | - | Restore the permissions saved by `/lock` |
| `/avatar [user]` | `av`, `pfp` | Global + per-server avatar |
| `/profile [user]` | `card`, `profilecard` | Generated PNG card: title, coins, rank, level, points, XP |
| `/coin-log …` (prefix) | `coins-log`, `coin-history`, `coinlog`, `ledger` | Recent signed coin movement (now a slash command too); `global:true` / `all` shows the whole server |
| `/coin-remove [@member \| id] [page] [confirm]` | `coin-delete`, `coin-purge` | Owner-only: paged list of admin adjustments, member filter, typed confirmation before delete |
| `/coins-config …` (prefix) | `coin-config`, `coinsconfig` | Turn coin transfers on/off through `/economy` (Manage Server, grantable) |
| `/store [browse\|owned]` | `shop` | Read-only catalogue with the weekly shelf; buying happens in the Activity |
| `/store-config <sub>` | `store-admin`, `shop-config` | Prices, visibility, rentals, weekly rotation and `reset-user` (Manage Server, grantable) |
| `/game-store [browse\|buy\|owned]` | `game-shop`, `minishop`, `العاب` | Team-challenge shop (عدسة 6، مفتاح 15، شفاء 8، ساعة رملية 10، دليل 20، إحياء 30); orders post to room 1585001594536075354 |
| `/game-store-toggle [on\|off\|status]` | `minishop-toggle`, `game-shop-toggle` | Opens/closes the game shop only, separately from `/store-toggle` (Manage Server, grantable) |
| `/banner [user]` | `userbanner` | Profile banner, fetched fresh |
| `/server-avatar [server]` | `serverav`, `servericon`, `sicon` | Server icon; another server only if the bot is in it |
| `/server-banner [server]` | `serverbanner`, `sbanner` | Server banner; another server only if the bot is in it |
| `/mute <@member> [duration] [reason]` | `mute-member` | Muted role, optionally timed |
| `/unmute <@member> [reason]` | — | Remove the Muted role and its timer |
| `/timeout <@member> [duration] [reason]` | `to` | Native timeout; default 10m, max 28d |
| `/untimeout <@member> [reason]` | `untimedout` | End a timeout early |
| `/kick <@member> [reason]` | — | Kick with hierarchy checks |
| `/ban <@user\|id> [duration] [reason]` | — | Permanent or timed ban; an id works for users outside the server |
| `/unban <@user\|id> [reason]` | — | Remove a ban and its timer |
| `/perm grant\|revoke\|list` | `perms`, `commandperm` | Bot-side per-role command grants |
| `/nickname [user] [name]` | `nick` | Self-rename; **Manage Nicknames** for others; empty resets |
| `/role toggle\|add\|remove <@role> [user]` | `roles` | Single role change; `bulk` for every human or bot (**Manage Roles**) |
| `/profile-edit <@member> ...` | `editprofile`, `profile-points` | Title and point/XP edits (Manage Server, grantable) |
| `/coin-edit <@member> <±amount>` | `coins-edit`, `editcoins` | Add or subtract a member's coins and post it in the economy log (Manage Server, grantable) |
| `/summary <sub>` | `summarize`, `report` | AI summary of any channel into the management channel + HTML export |
| `/watch <sub>` | `alert`, `keywords` | Post an alert in a channel when a keyword appears anywhere in the server |
| `/glossary <sub>` | `jargon` | Server terms sent to the summarizer as context |
| `/autoreport <sub>` | `schedule`, `digest` | Scheduled summaries: interval (`6h`) or daily (`09:00`) |
| `/exile <@member> [level] [reason]` | `jail`, `prison` | Give a member an exile role; main or severity 1–10 |
| `/exile-release <@member> [reason]` | `unjail`, `unexile` | Remove the exile role and record the release |
| `/exile-setup <@role> [#except ...]` | — | Deny View Channel everywhere except the listed channels |
| `/exile-role set\|clear\|list` | — | Map main / 1–10 to the roles you created |
| `/exile-list` | `exiles` | Every currently exiled member |
| `/exile-log <#channel\|off>` | — | Audit channel for exile, level change and release |
| `/graveyard-setup <@role> <#channel>` | — | Hide the server from a role except one ticket channel; auto-bury after a week unseen |
| `/graveyard-list` | `graveyard`, `dead`, `graves` | Every member currently in the graveyard |
| `/graveyard-revive <@member> [reason]` | `revive`, `resurrect`, `unbury` | Remove the graveyard role, close the record and restore the access role |
| `/quiz <@member>` | — | Hide a member in the quiz channel, run the timed quiz and send the report out of 10 |

### Birthday package

Subcommands: `set`, `remove [user]`, `list`, `today`, `next [user]`, `role [role]`,
`channel [#channel]`, `message [text] [gif]`, `send [user]`, `timezone [zone] [user]`.

Behavior that must be preserved:

- `set` validates real dates (Apr 31 rejected; Feb 29 accepted, celebrated Feb 28 in non-leap years).
- `set` accepts a `user` option/target so members with **Manage Server** can register someone else's birthday. Without that permission, targeting anyone but yourself is refused.
- `remove` accepts the same target: yourself by default, someone else with **Manage Server** (added 2026-10-31). It syncs the member afterwards, so a birthday role granted today is revoked immediately.
- `show` is the member's own privacy switch for the profile-card birthday block (`visible:true/false`; prefix `show on/off`). It writes `profiles.show_birthday`, defaults to shown, and can be set before a birthday exists. Staff cannot toggle it for someone else.
- `list` is generated live from SQLite and has a button in the reply that switches between **nearest first** and **calendar order** (January → December). Only the member who ran the command can press it, and the button is removed after five minutes. Each row is a fixed-width `08 Nov 2026` date plus the member's **mention** — Discord draws the current display name and role colour, renames need no re-render, and no REST lookup is made. The payload sends `allowedMentions: { parse: [] }`, so listing 60 members pings nobody. The calendar view drops the year because it spans years anyway. Members with no time zone of their own end the row with `⚠️`, and the footer carries the count, the active order, and the server default — that is the admin's checklist for setting 60 members' zones. `today` lists members the same way.
- `role`, `channel`, `message`, and `send` require **Manage Server** at runtime (slash has no per-subcommand default permissions).
- The role is granted on the member's birthday and removed the next day, driven by a scheduler that checks every minute **per member, using that member's own time zone**.
- Assignments are persisted in `birthday_assignments`, so restarts are idempotent. Reconcile runs on startup.
- If the bot is offline for an entire day, that day's roles are not applied retroactively.
- Role setup requires the bot's own role to sit **above** the birthday role, and the bot needs **Manage Roles**.
- `channel` verifies the bot can **Send Messages** and **Embed Links** in the target channel. Setting it greets everyone whose birthday is today immediately; clearing it (no option, `off`, `none`) stops greetings.
- `message` stores a template and an optional GIF URL. Placeholders: `{user}` (mention), `{name}` (display name), `{age}`, `{server}`, `{date}`. Unknown placeholders are left literal and reported back to the admin.
- `send` posts the current template immediately for you or a mentioned/selected member, pinging `@everyone` exactly like a real greeting. It does **not** write to `birthday_greetings`, so the automatic greeting for that day is unaffected.
- `next` renders the countdown as a Discord timestamp (`<t:…:R>`, so it reads "in 5 months" and shows the exact date on hover), with the full date as `<t:…:F>` and the fields stacked vertically instead of side by side. The timestamp is real midnight in the member's zone (`zonedMidnightUnix`), not a UTC stand-in — otherwise the day would be off for anyone east or west of UTC. On the day itself it says "Today" instead of a countdown.
- `{age}` renders as **0** when the member did not save a birth year, so a template sentence never reads blank. The renderer still collapses leftover double spaces.
- Greetings are one embed per member. The message content carries **`@everyone`** outside the embed, so the whole server is notified on a birthday; the member's own mention is added to the content only when the template lacks `{user}`. `allowedMentions` is `{ parse: ['everyone'], users: [id] }`, so the ping works without allowing role or arbitrary-user mentions.
- Discord silently drops an `@everyone` ping when the bot lacks **Mention Everyone** in that channel. The scheduler logs this (throttled to once an hour) and `/birthday send` says so in its confirmation instead of claiming a ping that did not happen.
- Delivery is recorded per member per local day in `birthday_greetings`, so restarts and the once-a-minute scheduler never double-post. A failed send is not recorded and is retried on the next pass.
- Greetings are independent of the role: a channel can be configured with no birthday role, and vice versa. The scheduler only skips a guild when **both** are unset.
- Changing `message` does not rewrite greetings that were already sent; it applies from the next greeting.
- Time zone resolution: `birthdays.timezone` (member override) → `guild_settings.timezone` (server default) → `config.timezone` (`TIMEZONE` env). `/birthday timezone <zone>` sets your own; the `user` option lets an admin set another member's; `default:true` changes the server fallback (admins only).
- A time zone can only be stored once the member has a birthday row; otherwise the command replies "No birthday saved". Clearing the zone sets it back to `NULL`.
- Failed role additions are retried hourly, and repeated warnings (missing permissions, deleted channel) are throttled to once per hour to survive minute-level reconciliation.

### Welcome package

`/welcome` (prefix `:-greet`) posts a card when a member joins, chosen from six styles.

Subcommands: `channel`, `mode`, `toggle`, `list`, `test [style]`, `edit`, `reset [style]`, `links [rules] [general]`.

Behavior that must be preserved:

- Six styles live in `src/services/welcome-styles.js`: `ledger`, `classic`, `poster`, `story`, `whisper`, `concierge`. A style owns its skeleton; only text *pieces* are stored, so editing can never break a layout. `modalInputs(style)` is pieces plus settings, and every style stays at five or fewer because that is Discord's modal limit.
- All six are enabled by default (`welcome_settings.enabled = NULL` means "all"). `mode` is `random` (default), `rotate`, or `single`.
- `random` excludes the previous style, so the same card never appears twice in a row; the choice is remembered in `last_style`.
- Only *edited* pieces are stored in `welcome_texts`. Typing the default back, or emptying a box, deletes the override — the database never accumulates noise.
- `/welcome edit` is slash-only (Discord modals cannot open from a plain message). The modal id is `welcome:edit:<style>`; `interactionCreate` routes modal submits to `command.modal`.
- Editing is admin-only (**Manage Server**). `list` and `test` are open to everyone; `test` is ephemeral so previews never spam the channel.
- A card pings **only the new member**: `allowedMentions = { users: [id], parse: [] }`. The mention goes in `content` when no style text uses `{user}`.
- **Discord does not render mentions in embed titles, footers, or author lines** — only in descriptions and field values. The mention that decides `content` is therefore scanned from descriptions and field values only; a `{user}` left in a title would otherwise suppress the ping and print raw. The Concierge default keeps `{user}` in the description for exactly this reason, and the edit modal warns when `{user}`, `{rules}`, or `{general}` is typed into a title or footer.
- `poster` uses the guild banner, then splash, then icon as its image. `concierge` links `rules` and falls back to the welcome channel for "Say hi", so it always has at least one button.
- Every style has an optional **GIF of its own**, stored in `welcome_gifs` (one row per guild+style). It is edited inside that style's modal as the fifth input (`GIF_INPUT` in `modalInputs`), and `/welcome gif [style] [url]` is the outside-the-form equivalent. A bad URL rejects the whole submit so a card never half-saves. `poster` prefers its GIF over the server banner; every other style shows the GIF under the text.
- Discord allows five modal inputs, so three styles pair two labels into one box split on `|`: Classic `fieldLabels` (`Created | Joined`), Ledger `rowLabels` (`account | next`), Concierge `buttonLabels` (`📜 Rules | 👋 Say hi`). `splitPair` handles them; one value names both.
- The first version stored the Classic GIF in `welcome_settings.gif_url`; `migrateLegacyWelcomeGifs` copies it into `welcome_gifs` and nulls the column on boot, so `/welcome reset` cannot resurrect it.
- Bots are never greeted, and a failed send does not record `last_style`.
- **Requires the Server Members privileged intent** (`GatewayIntentBits.GuildMembers`, enabled in the Developer Portal). `guildMemberAdd` does not fire without it. `members.fetch` (used by birthdays) works without the intent, which is why it was never needed before.

### Clear command

`/clear <amount> [user]` (prefix: `:-clear 100`, `:-clear 50 @someone`, order-independent) bulk-deletes recent messages.

- Requires **Manage Messages** for the member; the bot needs **Manage Messages** and **Read Message History** in the channel.
- Amount is 1–1000. Requests over 100 are split into batches of 100 (Discord's per-request cap).
- Messages older than 14 days are skipped, because Discord refuses to bulk-delete them. The reply reports this.
- With a `user` filter, history is walked newest-first until enough matching messages are found, capped at 2,000 scanned messages. The reply reports partial matches and when the scan cap was hit.
- Slash defers ephemeral first because deletion can exceed the 3-second acknowledgement window; prefix sends the result as a normal channel message.
- The invoking command message is **never counted**: `collectMessages` receives its id as `excludeId` and skips it, so `:-clear 1` removes the message above the command. A consequence: the bot's own confirmation embed from a previous clear *is* a normal message, so a following `:-clear 1` deletes that instead.
- After a **prefix or alias** run, the command message and the bot's confirmation are deleted **2 seconds** later (`tidyPrefixRun`, `PREFIX_LIFETIME_MS`), so a purge leaves no banner behind. Slash replies are ephemeral, so only the prefix path schedules a cleanup. A failed delete is debug-logged; the clear itself has already succeeded by then.
- **Prefix args never contain the command name** — `messageCreate` splits it off (`const [rawName, ...args]`). `clear.js` originally did `ctx.args.slice(1)` and threw away the first argument, which made `:-clear 1` report "Invalid amount" and `:-clear @someone 1` drop the mention and delete the newest messages from anyone. Never slice prefix args; a token is an amount only when it is 1–4 digits, otherwise a member reference.
- A **role** mention (`<@&…>`) is refused with "Unknown member" rather than ignored, so a mis-pinged filter can never quietly clear the whole channel.

### Personal role colors

`/color [primary] [secondary]` (prefix `:-color`, alias `colour`; the palette is `/colors` or `:-color list`) recolours the highest role in the member's profile that nobody else has.

- **One or both colors.** Everything is optional: `/color primary:#ff0000` changes only the first color and keeps the current second one, `/color secondary:#00ff00` changes only the second, and two values set the gradient. Prefix is the same, with `-`/`_`/`keep` as a placeholder for the color to keep: `:-color #ff0000`, `:-color - #00ff00`, `:-color #ff0000 #00ff00`. Omitted values are echoed back with a `(kept)` marker.
- **`clear` resets the role.** `/color clear:true`, `/color primary:clear`, or prefix `:-color clear` (`reset`, `none`, `default`, `مسح`, `افتراضي`, `إلغاء`, `إزالة` also work). It sends `setColors({ primaryColor: 0, secondaryColor: null, tertiaryColor: null })`, which is Discord's default colour, and reports "Color cleared". Clear cannot be combined with colors; that is refused with "Pick one". A lone second color on a role with no first color is refused with "First color needed", because Discord needs a primary before a gradient.
- **The role is chosen, not passed as an option.** `findPersonalRole` sorts the member's roles by position, skips `@everyone` and `role.managed` (integration roles cannot be edited), and takes the first role whose member count is exactly 1. No member-permission check: a member can only change a role they alone hold.
- **Member counts are read from Discord, not the cache.** `guild.roles.fetchMemberCounts()` (`GET /guilds/{id}/roles/member-counts`) gives an exact count even when the member cache is cold. `role.members` is the fallback if that endpoint fails; a full `members.fetch()` only runs when the cache is also incomplete.
- **The reachable role wins, with a note.** The command takes the highest personal role that sits *below* the bot's highest role. If the member's top personal role is above the bot, the next editable one is used and the reply names the skipped role, so the colour change is never silently applied to the wrong role. It refuses only when **every** personal role is above the bot.
- **The bot needs Manage Roles** (or Administrator); the role must be strictly below the bot's highest role. `role.managed`, `@everyone`, and the hierarchy are checked before any API call.
- **Colors:** `#rgb`, `#rrggbb`, `0xrrggbb`, bare hex, a small English palette (`red`, `blue`, `purple`, `blurple`, …), and an Arabic palette (`أحمر`, `أخضر`, `أزرق`, `بنفسجي`, …). Names are looked up through `normalizeForMatch`, so hamza variants, diacritics, tatweel and a leading `ال` all match (`أَحْمَر` = `احمر` = `الأحمر`). Arabic-Indic and Persian digits are normalized inside `parseColor`, so `#FF٠٠٠٠` works. `parseColor` is pure and tested.
- **`setColors({ primaryColor, secondaryColor, tertiaryColor: null })`** writes a two-color gradient and clears a holographic third color, so a role that was holographic becomes a normal gradient instead of keeping a stale third color.
- **`/colors` lists everything.** It answers `:-colours` and `:-palette` too, and is a normal command so a server alias can point at it (`:-alias add ألوان colors`). `:-color list` and a bare `:-color` show the same palette.
- **Black is not zero.** Discord reserves color `0` for "no color", so `#000000` would silently clear the role. The parser turns black into `#000001`, the closest visible black; use `clear`/`مسح` to actually remove the color.
- **A 10-second per-member cooldown** protects Discord's role-update limits. Failures give it back: `ctx.fail(...)` marks the run as failed and `run-command.js` deletes the reserved entry, so a typo in a hex code is retryable immediately while a real change still waits. A no-op ("Already set"/"Already clear") also releases it. There is no database table: the role itself is the state.
- **The reply previews the primary color** as the embed color; it is ephemeral on slash and a normal message on prefix. `50013` (permissions/hierarchy), `50035` (gradient not available / invalid form) and `429` (rate limit) get specific messages.

### Moderation package

`mute`, `unmute`, `timeout`, `untimeout`, `kick`, `ban`, `unban`, and `perm`.

- **Durations** live in `src/lib/durations.js`: `40s`, `10m`, `2h`, `7d`, `1w`, or combinations (`1d12h`). Minimum 10s, maximum 365 days. `/timeout` additionally caps at Discord's 28-day limit.
- **Mute is role-based.** `ensureMuteRole` reuses the stored role id, then a role named **Muted**, and only creates one as a last resort. Discord role permissions are additive, so the mute is enforced with channel overwrites (`SendMessages`, `SendMessagesInThreads`, `AddReactions`, `CreatePublicThreads`, `CreatePrivateThreads`, `Speak`) applied to every channel and category once, and to new channels by `channelCreate`.
- **Temporary actions persist.** `moderation_expiries` holds one row per member and kind (`mute`/`ban`); `startModerationScheduler` (wired in `ready.js`) runs `processDueExpiries` every minute, removes the role or the ban, and deletes the row. Failures keep the row so the next tick retries. A short timer can fire up to a minute late.
- **Hierarchy is enforced in the command**, not by run-command: `targetProblem` refuses self, the server owner, the bot itself, bots for mute/timeout, and targets at or above the bot; `actorProblem` refuses targets at or above the invoker unless the invoker owns the server or has Administrator. A member with Administrator is refused by `/mute` because the overwrite would do nothing.
- **`/perm` is a bot-side allowlist, not a Discord permission edit.** `run-command.js` falls back to `hasGrantForMember` only when the Discord permission check fails; the command's own hierarchy checks still run. Rows live in `command_permissions`, `@everyone` is refused, `perm` cannot be granted, and commands without a `permissions` list cannot be granted.
- **Required permissions:** mute/unmute `ManageRoles`; timeout/untimeout `ModerateMembers`; kick `KickMembers`; ban/unban `BanMembers`; perm `ManageGuild`.

### Nicknames and roles

`/nickname` (prefix `nick`) and `/role` (prefix `roles`).

- **Nickname rules mirror Discord's.** Anyone may rename themselves; renaming another member is checked at runtime for **Manage Nicknames**, so the command declares no command-level permission (the `/help` entry stays visible). The bot also needs **Manage Nicknames**, a role above the target, and cannot rename the server owner or itself.
- **Empty means reset.** `/nickname` with no name, or with a reset word (`reset`, `clear`, `remove`, `none`, `-`, `_`, `default`), calls `setNickname(null)`. Values are capped at Discord's 32 characters and the confirmation escapes markdown so a name like `*bold*` cannot reformat the reply.
- **`/role` is staff-only.** It declares `permissions: ['ManageRoles']` and `setDefaultMemberPermissions(ManageRoles)`, including for self-service toggles. It refuses `@everyone`, integration-managed roles, and roles at or above the bot's highest role; it refuses members at or above the bot's highest role.
- **Prefix grammar.** `:-role @Role` toggles on the invoker; `+@Role`/`-@Role`, `+ @Role`/`@Role -`, and the words `add`/`remove`/`toggle` set the action. A member mention or id in front targets that member. `all` means every human member and `bots` means every bot.
- **Role names are searched.** `findRoleMatches` in `lib/resolve.js` normalizes both sides (`normalizeForMatch`: case, Arabic diacritics, alef/ya/ta-marbuta variants) and scores exact name (`3`), starts-with (`2`), contains (`1`). Only the best-scoring roles are returned. One match is used; several are refused with **Ambiguous role** and up to ten candidate names, so `سكان` resolves **سكان البرج** while `رون` lists **رون الاستدعاء**, **رون العش** and **رون العد** and changes nothing. Mentions and ids stay exact.
- **Add/remove are idempotent.** `add` does nothing when the role is already present and `remove` does nothing when it is absent; both reply **Nothing to change** and release the cooldown. `toggle` picks the opposite of the current state.
- **Bulk is bounded.** Members are read from the cache when it is complete, otherwise fetched with `guild.members.fetch()`. Runs process at most `BULK_LIMIT = 500` members, skip those the bot cannot outrank, continue past individual API failures, and report added/removed/unchanged/skipped/failed counts plus the first failure. Slash exposes the same logic through `/role bulk action: target:`.
- **Every change is audited.** `setNickname` and `roles.add`/`roles.remove` receive a `Nickname command: user` / `Role command: user` reason, so Discord's audit log names the invoker.

### Profile lookups

`avatar`, `banner`, `server-avatar`, `server-banner`.

- `avatar` prefers the member's per-server avatar and links both pictures; `banner` forces a user fetch because banners are absent from cached payloads.
- `server-avatar` shows `guild.iconURL()` and `server-banner` shows `guild.bannerURL()`. Both accept a server id or exact name, and can only resolve servers the bot has joined (`client.guilds.fetch`), which is a Discord limitation rather than a choice.

### Profile cards

`/profile` (prefix `:-profile`, aliases `card`/`profilecard`) renders `assets/profile/card.png` at 1868×1200 with `@napi-rs/canvas` and sends only the image. `/rank` (prefix `:-rank`/`:-levels`/`:-levelboard`/`:-ranks`) is the level leaderboard. `/top` still lists `rank` as an alias, but the loader makes a real command name win, so `:-rank` reaches `/rank`; `help` only prints built-in aliases that actually resolve there. `/profile-edit` (aliases `editprofile`/`profile-points`) writes the numbers and requires **Manage Server**; `/perm grant @Role profile-edit` opens it without that permission. `/background` (prefix `:-background`, aliases `bg`/`theme`/`wallpaper`) lists the level designs and lets a member choose one or upload a custom wallpaper at level 50, or at any level with **Manage Server**.

Behavior that must be preserved:

- **Layout is measured from the template.** Avatar circle at `(108,126)` size 168, name/username at `x=300`, title right-aligned to `x=1750` baseline `198`, six value panels, and the XP track at `x=681 y=980 w=1059 h=49 r=24` in flat `#3c3c42`. `drawXpBar` repaints the track before filling it, so 0% is truly empty and 99% leaves a tiny gap at the right edge. Values are right-aligned to each panel's bottom-right.
- **The lower-left status block sits directly on the artwork.** The template has no panel there, only cloud and rainbow art, so `drawStatusPanel` paints no card: white text carries a soft dark halo and the tiles and pills are light glass, which stays legible over both the grey clouds and the bright streaks while leaving the art visible. Content anchors are fixed: presence/activity header, Messages and Voice tiles, Joined/Account created rows, a centred TOP ROLES pill block, and a bottom birthday block. Roles shrink to two rows when the birthday block is present and three when it is not; the birthday placeholder always closes the block so cards with little data do not end in a void.
- **Presence, activity and roles come from the live member.** Online/idle/DND/offline colour, custom status, and the first non-custom activity (`Playing`, `Streaming`, `Listening to`, `Watching`, `Competing in`). Top roles are sorted by position, exclude `@everyone`, and cap at eight. Without `GuildPresences` every member would look offline, which is why the intent is required.
- **The birthday block is opt-in per member per server.** `profiles.show_birthday` defaults to `1`; `/birthday show visible:false` hides the date, current age and time zone together. The card shows `Hidden by member` (or `Not shared` when no birthday exists) instead of leaking either value. Age is today's age, not `ageTurning`, and a missing birth year simply omits it.
- **Fonts are bundled and registered once.** Inter Medium/SemiBold/ExtraBold for Latin; `Noto Sans Arabic` is selected whenever the nickname matches `/[\u0600-\u06ff…]/`. Canvas shapes Arabic correctly with no HarfBuzz workaround. Long names shrink to a floor and then truncate with `…`, so a renamed member cannot leave the panel.
- **Members who left still render.** The card falls back to the `user` for the name and avatar and reads stored points; `rankFor` returns `null` because the id is not in the current member list. The rank field is left empty in that case.
- **XP:** `baseXp = floor((nightmare + vex) / 5)`, `xp = max(0, baseXp + xp_adjust - xp_penalty)`, `level = floor(xp / 100) + 1`, bar progress `xp % 100`. The bar text reads `progress / 100`. `xp_adjust` is the staff correction from `/profile-edit xp:<±n>`; the punishment high-water (`xp_seen`) remains base XP, so earned points are still tolled while a direct staff XP edit is not.
- **Rank:** nightmare + vex among current members. Ties share the rank; a score of zero has no rank; members who left do not push anyone down.
- **Manual points are deltas, never replacements.** Nightmare, vex, good behavior and raw punishment mini points clamp at zero in SQL (`MAX(0, …)`). Good behavior accepts both signs. `/profile-edit` with no options shows the current block instead of changing anything. The `xp` option is a direct XP delta: a positive change can raise the level and pay level coins; a negative change lowers XP/level but never reclaims coins already paid. The command adjusts `xp_adjust` so the effective XP never drops below zero, using the same merged level (linked points included) for the cap.
- **Punishments are raw mini points.** Seven raw points display as one punishment, and the remainder carries over. Mute/timeout/kick/ban = +1. Exile follows its level: `main` = 0, levels 1–9 = their number, level 10 = ten punishments (70 mini).
- **Only fresh, successful bot actions count.** A failed API call returns before the award. A re-mute while the Muted role is still present, a timeout extension (`member.isCommunicationDisabled()` was true), a ban of someone already banned (`guild.bans.fetch` succeeds before the call), and a level change on an active exile add nothing. A fresh action after release/expiry counts again.
- **Exile history is imported once per guild.** `profile_meta.exile_seeded_at` gates `ensureExileBackfill`, which groups the rows by member and level and adds each level's value (`main` 0, 1–9 = level, 10 = 70). `/exile` calls it **before** `createExile`, so the new row cannot be counted by both the import and the live hook. `/profile` and `/profile-edit` call it too, so old points appear without needing an exile first.
- **The slash reply defers before any fetch or render.** Avatar download, full member fetch for rank and the canvas render can exceed Discord's three-second window; `ctx.defer()` happens first and the error path uses `ctx.fail`.
- **Other bots' points arrive through Discord, not a shared database.** `services/ebot-vex.js` reads one message with a JSON attachment (`vex-balances.json` from E Bot 1, `nightmare-balances.json` from Al-Kabus) in a private channel, trusts only the configured bot id, ignores a `guildId` for another server, caches for 60 seconds and returns `null` on any failure so the card still renders. `profileStats`/`rankFor` take an optional `{ vex, nightmare }` map and add it to every member's stored numbers, which keeps the card and the ranking consistent. Env: `EBOT_VEX_CHANNEL_ID`/`EBOT_BOT_ID` and `NIGHTMARE_CHANNEL_ID` (defaults to the Vex channel)/`NIGHTMARE_BOT_ID`.
- **Backgrounds are a data-driven ladder plus a shop.** `services/profile-backgrounds.js` loads the bundled `assets/profile/backgrounds/backgrounds.json` and merges `data/backgrounds.json` over it by id (new ids append, `deleted: true` hides a bundled design). It validates every entry, keeps the live `BACKGROUNDS` array mutable and exposes `reloadBackgrounds()`, so admin edits take effect without a restart. Each design has a `level`, optional `price`/`auto`, an optional `artMode`, and a `theme`. The manifest now ships 11 free designs and 182 shop designs (`bg-01-sakura-dusk` … `bg-182-dreamcatcher`, four tiers: 50 · 125 · 200 · 325 coins). A paid design (`price > 0`) is unlocked only by ownership, never by level alone; it never auto-equips. The storefront/shop sorts the custom item first, then paid designs by price, then the free ladder. `BACKGROUND_CUSTOM_LEVEL` overrides the custom-wallpaper level; `BACKGROUND_AUTO_EQUIP=0` disables auto-equipping. Artwork is checked in `data/backgrounds/<id>.<ext>` first and then `assets/profile/backgrounds/<id>.<ext>`; the renderer cover-crops `wallpaper` art and draws the glass panels, while `template` art is a complete card.
- **Custom wallpapers are normalised, not stored raw.** At the configured custom level (50 by default) or once a file already exists, `/background custom` downloads the attachment, checks type/size/dimensions, cover-crops it to 1868×1200 and re-encodes JPEG at quality 90 under `data/profile-backgrounds/<guild>/<user>.jpg`. Re-encoding strips metadata and bounds disk use. The renderer redraws the glass panels over the picture so text stays legible. **Manage Server** can reset another member, upload a custom wallpaper at any level for themselves, and upload one for another member with `/background custom user:@member` (prefix: `:-background custom @member`, image attached). The level bypass is deliberately scoped to custom wallpapers: a level design set on a low-level member would still fall back to Classic at render time, because `resolveBackground` re-checks the ladder. `reset` deletes the wallpaper and stores `'default'`; a level correction never deletes it on its own.
- **The custom wallpaper is also a store item.** `storefront()` puts a synthetic `id: "custom"` entry at the top of the Backgrounds tab with a 480×308 JPEG preview (data URL, cached by file mtime) whenever the member has an upload. `POST /api/background/custom` accepts a data URL up to 10 MB, enforces level 50 / Manage Server / existing ownership, reuses `saveCustomWallpaper()` and equips it. The sheet can equip it, replace the image, and shows “unlocks at level 50” when the member has none. It stays in the collection after switching away, so it can be re-equipped later.
- **Manage Server can edit the shop from the Activity.** The Backgrounds tab shows an **Add background** tile for managers, and every non-default design sheet has **Edit** and **Delete**. `POST /api/admin/background` re-checks Manage Server, then `services/background-admin.js` writes the `data/backgrounds.json` overlay and `data/backgrounds/<id>.jpg` (cover-cropped, quality 90, auto theme) and reloads the ladder. Delete writes `{id, deleted: true}` for a bundled design or removes an uploaded one and its art; per-guild store overrides for the design are cleared. `profile-card` caches art by file mtime/size, so a replacement is picked up on the next render.
- **GIF wallpapers animate the card at their own resolution.** `@napi-rs/canvas` encodes GIFs but only decodes the first frame, so `services/wallpaper-gif.js` uses `omggif` to read frames and composites them with their disposal methods. An uploaded GIF is normalised once at upload into a sibling `data/profile-backgrounds/<guild>/<user>.gif`; the JPEG remains the first frame and the fallback. The stored animation keeps the source's card-proportioned resolution (cover-cropped, never upscaled, 1280 px long-edge cap) and its source delays, clamped to 30 fps. Limits are a **130 megapixel-frame** budget, 15 s / 450 frames, 9.5 MB encoded and 10 MB upload; a long GIF is **trimmed** at the ceiling (metadata decides the cut before any pixel is decoded) instead of rejected. If the encoded file passes 9.5 MB the width steps down 1280 → 1100 → 960 → 800 at the same fps and duration. `/profile` draws the chrome, avatar and values once, downscales that static layer to the animation size, then rebuilds and encodes every wallpaper frame underneath it, stepping the width down the same way and falling back to the still JPEG only if even 800 px is too large. `reset` removes both files, and a new still upload removes an old GIF. The command reports frames, duration and animation size.
- **Finished cards are cached.** `renderProfileCard()` keys a cache on everything that changes pixels: points, title, rank, avatar URL, the status snapshot, the selected design, and the wallpaper file's size/mtime. A repeat view within 60 s (32 MB / 32 entries, LRU) returns the exact buffer without touching the encoder, and concurrent requests for the same key share one render. The activity counters in the status block (`messages`, voice time, last active) are excluded from the key because the `/profile` message itself bumps them; that keeps them at most a minute stale instead of forcing a full GIF encode on every command.
- **Animated rendering is cooperative and serialized.** `eachGifFrame()` is async and `await`s a `setImmediate` between frames, and `normaliseAnimatedGif()` / `saveCustomWallpaper()` await it, so decoding and encoding no longer hold the event loop for the whole animation. It keeps every frame with its own delay (no sampling), so the loop speed is the source's. `renderProfileCard()` also takes a FIFO slot (`RENDER_CONCURRENCY = 1`), so two members opening GIF profiles cannot run two heavy renders at once; `/profile` already defers, so the extra wait is invisible. Old 800×514 GIFs from the previous pipeline still render, now at their stored size instead of being sampled down. `package.json` therefore also depends on `omggif` (pure JS, no install script).
- **The coin mark needs help at GIF scale.** Animated cards downscale the 1868×1200 card to the animation size (480–1280 px wide), so at the small end the old 62 px coin became ~27 px. Its palest facets then landed between the white digits and the dark panel in the per-frame GIF palette, and the icon visibly lost chunks or turned into a white wedge. The card now draws it at `COIN_ICON_SIZE = 76` (≈32.5 px at 800 wide, ≈52 px at 1280), and the reserved 14 px gap keeps it off the digits. The still PNG uses `saturate(1.35) contrast(1.08)`; the animated overlay uses the stronger `saturate(2.2) contrast(1.3) hue-rotate(6deg)` (`ANIMATED_COIN_FILTER`), because a dark wallpaper leaves the per-frame palette very little room for gold. Both stay recognisably the official mark.
- **Storage:** `profiles` (`guild_id`, `user_id`, `title`, `nightmare`, `vex`, `punish_mini`, `good_behavior`, `show_birthday`, `background`, `created_at`, `updated_at`) and `profile_meta` (`guild_id`, `exile_seeded_at`, `updated_at`). A missing row reads as zeroes, so the card can render before any write; the auto-equip check may create/update the row with the chosen background. `show_birthday` and `background` are added to existing databases by `applyMigrations()`. Custom wallpapers live under `data/`, never in the zip.
- **Title:** capped at `MAX_TITLE_LENGTH = 32`; empty/`reset`/`clear`/`none`/`-` clears it, and the card draws `No Title`.
- **Shipping:** `assets/` is copied by the Dockerfile and included by `scripts/package.ps1`. `package.json` now depends on `@napi-rs/canvas` (prebuilt native binary) and `omggif` (pure-JS GIF frame reader). The panel must install on restart or the import fails.

### Activity stats

`/top` (prefix `:-top`, aliases `leaderboard`/`ranking`; its old `rank` alias now resolves to `/rank`; `metric:coins` or `:-top coins`/`:-top اغنى` ranks current coin balances, richest first), `/topchannels`
(`channels`, `top-channels`), `/compare` (`versus`, `vs`), `/serverstats`
(`activity`, `serveractivity`, `sstats`), `/lastseen` (`lastactive`,
`lastactivity`, `seen`, `last`) and `/backfill` (`importactivity`,
`historyimport`, owner-only).

- **Tracking is live by default.** The first message or voice join creates the
  guild's `activity_meta` row and covers voice. Messages older than that can be
  imported once with `/backfill start` (owner-only); there is no automatic
  backfill, and voice history cannot be recovered at all.
- **Messages:** every human message, commands included. `messageCreate` skips bots
  and system messages and folds thread messages onto the parent text channel.
  Each message updates the all-time member row, the member's day bucket, the
  all-time channel row and the channel's day bucket, inside one transaction.
- **Voice:** a new `voiceStateUpdate` event needs the non-privileged
  `GuildVoiceStates` intent (added in `index.js`). Joins open a row in
  `activity_voice_sessions`; leaves and moves close it and add rounded seconds to
  the member, the old channel and their day buckets. The guild's AFK channel and
  bots are ignored.
- **Restarts:** a five-minute heartbeat advances `last_seen_at`. `ready.js` calls
  `reconcileVoiceSessions` to close stale rows at their last heartbeat (downtime
  is not charged) and reopen sessions for members already in voice. A graceful
  `SIGINT`/`SIGTERM` closes every session before SQLite closes; `index.js` calls
  `stopActivityTracking()`.
- **Backfill:** `/backfill start` reads each text channel backwards from
  `tracking_since` with `before: snowflakeFor(tracking_since)`, so only messages
  the live tracker never saw are imported. Each 100-message page updates the
  member, day and channel totals in one transaction together with the channel's
  `cursor_id`; a restart resumes there. `done` channels are skipped, failed
  channels keep their cursor and are retried on the next start. `activity_meta`
  keeps `messages_since` (moves back with imports) and `voice_since` (stays at the
  live start), and `/backfill status` reads the persisted `activity_backfill`
  rows. Threads are skipped because only the live tracker folds them into their
  parent, and importing a partial set of threads would be misleading.
- **Audit:** `/backfill audit` walks the same channels (newest-first) and writes
  only to `activity_backfill_audit`. Every fetched message is classified as
  system, bot/webhook, live-window human (`>= tracking_since`) or importable human
  (`< tracking_since`). Its `human` total should match `activity_backfill.fetched`
  for the same history; `/backfill status` prints the report as a second embed.
  Cancelling or restarting resumes from the audit cursor, and the import and audit
  refuse to run at the same time.
- **Periods:** `all` reads the totals tables; `7d`/`30d` sum the daily tables from
  `periodStart`, with days keyed by the bot's `TIMEZONE` via `dateKey`. Prefix
  parsing accepts `messages`/`msg`/`رسائل`, `voice`/`vc`/`صوت`, `all`/`كل`,
  `7d`/`week`/`اسبوع`, `30d`/`month`/`شهر`, and a numeric limit (clamped 1–25).
- **Readability:** `/top` and `/topchannels` print a zero-padded code-span rank
  (`01`) and start every row with a left-to-right mark, with another LRM after
  the mention, so an Arabic display name cannot reorder the rank or push the value
  to the wrong side. Footers use the bot's `formatDate` ("05 Nov 2026") because
  Discord does not render `<t:…>` inside a footer; the two rankings also omit the
  embed timestamp so the footer is the only date shown. `/compare` gives each
  member a full-width card headed by their display name (Discord does not render
  mentions in field names) and starts every value with an English label, so an
  Arabic name cannot reorder the numbers. `/lastseen` prints one field per value
  so nothing is squeezed into a narrow inline column.
- **Last seen:** `/lastseen [user]` defaults to the author and reads one member's
  all-time row: last activity, last message, message count, voice time, first
  message and Discord join date. The timestamps are Discord `<t:…>` markup inside
  fields (where it renders), never in the footer.
- **Safety:** the five read commands are guild-only, cost 3–5 seconds of
  cooldown, send `allowedMentions: { parse: [] }` so a leaderboard cannot ping
  anyone, and release the cooldown only on invalid prefix input (`ctx.fail`).
  `/backfill` is guild-only and **owner-only**, costs 10 seconds of cooldown, and
  runs in the background so its interaction never waits for the import.
- **Storage:** `activity_members`, `activity_channels`, `activity_member_days`,
  `activity_channel_days`, `activity_voice_sessions`, `activity_meta` (with
  `tracking_since`, `messages_since`, `voice_since`) and `activity_backfill`
  (`cursor_id`, `oldest_at`, `done`, `fetched`, `error`) plus
  `activity_backfill_audit` (`cursor_id`, `oldest_at`, `done`, `seen`, `bots`,
  `system`, `newer`, `human`, `error`). The richer per-member card now lives in
  the profile package above; activity still stores
  `first_message_at`/`last_message_at`/`last_active_at` for it.

### Emoji stats

`/topemojis` (prefix `:-topemojis`, aliases `emojis`/`emoji`/`emojistats`/`topemoji`) and
`/emojibackfill` (aliases `importemojis`/`emojihistory`, owner-only). `/top` is untouched.

- **Custom emojis only.** `parseEmojis` reads `<:name:id>` and `<a:name:id>` tokens
  from message content; Unicode emojis are ignored because only custom emojis have
  a stable id that survives renames.
- **Inline vs standalone.** A message whose content is nothing but custom-emoji
  tokens and whitespace increments `standalone_count` for each token; any other
  content (including Unicode emoji) makes every token in that message an
  `inline_count`. A message is never split, so the two buckets add up to the
  number of tokens actually sent.
- **Live counting.** `messageCreate` calls `recordEmojiMessage` beside the activity
  tracker, using `message.createdTimestamp` as the day bucket. `emoji_meta.tracking_since`
  is created on the first actual emoji use, not on login, so messages sent before
  the feature existed stay importable.
- **Backfill.** `/emojibackfill start` walks `backfillableChannels` backwards from
  its own live boundary with `before: snowflakeFor(tracking_since)`. Each 100-message
  page writes usage, catalog and channel cursor in one transaction; a restart
  resumes from that cursor. Only human, non-system messages older than the boundary
  are counted, so live and imported totals never overlap. Threads are skipped, like
  activity backfill. `/emojibackfill status` reads the persisted `emoji_backfill`
  rows and `/emojibackfill cancel` stops after the page in flight; `index.js` calls
  `stopEmojiBackfill()` on shutdown.
- **Periods.** `1d` is today in the bot's `TIMEZONE`; `7d`/`30d` reuse
  `periodStart` from the activity store; `all` sums the daily rows. Prefix accepts
  `today`/`day`/`24h`/`اليوم`, `week`/`اسبوع`, `month`/`شهر`, `all`/`كل`, and
  `most`/`least` (also `top`/`bottom`/`اكثر`/`اقل`).
- **Least view includes zero use.** `rankedEmojiUsage` returns used emojis only;
  the least view merges the current guild emoji cache in so unused emojis appear
  with `0`. The most view drops zero rows. Both are sorted by total, then
  last-used (most) or name/id (least) for a stable order.
- **Rename and delete handling.** Usage is keyed by emoji id; `emoji_catalog`
  stores the newest known name/animation, so a rename does not rewrite history and
  a deleted emoji still has a label. Current emojis render as real tokens; deleted
  or foreign ones render as `` `name` *(not in server)* ``.
- **Readability and safety.** Rows use the fixed `rankBadge` column and LRM pins;
  the footer dates `emojiCoverageSince` (the earlier of the live and backfilled
  boundaries); replies send `allowedMentions: { parse: [] }`. The pager has
  **First / Previous / Page / Next / Last**, expires after 10 minutes and removes
  its buttons on expiry. `/topemojis` is guild-only with a 5-second cooldown;
  `/emojibackfill` is guild-only, owner-only and costs 10 seconds.
- **Storage:** `emoji_usage` (guild, emoji, day, `inline_count`,
  `standalone_count`, `last_used_at`), `emoji_catalog` (latest name/animation and
  first/last seen), `emoji_meta` (`tracking_since`, `backfilled_since`) and
  `emoji_backfill` (`cursor_id`, `oldest_at`, `done`, `fetched`, `emoji_uses`,
  `error`). All four live in the same `data/bot.db`.

### Ticket package

`/ticket` (prefix `:-ticket`, aliases `tickets`/`ticket-tool`/`support`), with
the `button` group (`add`, `edit`, `remove`), the `panel` group (`add`, `edit`,
`post`, `list`, `remove`), plus `list`, `buttons`, `log`, `open`, `close`,
`reopen`, `claim`, `add`, `remove`, `rename`, `delete` and `transcript`.

There are **named panels and no predefined types**. The admin creates every panel
and every button. The previous four seeded types (`general`, `complaint-submod`,
`complaint-mod`, `complaint-owner`) are deleted once on upgrade by
`legacy_cleared`; after that nothing is recreated.

Behavior that must be preserved:

- **Every panel owns its embed and message.** `ticket_panels` stores `key`,
  `label`, `channel_id`, `message_id`, `title`, `description`, `color`, `footer`,
  `image`, `thumbnail` and `position`. Re-posting edits the stored message and
  removes a copy left in another channel. `listTicketPanels` is ordered by
  `position`, then key; a server is capped at 10 panels.
- **Every button belongs to exactly one panel** (`ticket_types.panel_key`,
  default `main`). `listTicketTypes(guildId, panelKey)` filters the panel, and
  `buildPanel` only renders that panel's buttons. Moving a button to another
  panel appends it there instead of keeping its old position.
- **Each button owns its whole ticket:** label, emoji, button text, button style,
  category, support roles, ping roles, log channel, welcome text, channel-name
  template, max open, embed colour and close action. Rows live in `ticket_types`
  (the table name is historical; one row = one button).
- **Buttons are ordered by `position`, then key**, and each panel supports the
  Discord limit of 25 buttons (five per row).
- **Each button counts on its own.** `ticket_types.number_start` (default 0) is
  the first number that button hands out. `nextTicketNumber(guildId, typeKey)`
  returns `max(number_start, highest number already used by that button + 1)`,
  so raising the start jumps forward, lowering it never reuses a number, and
  other buttons are unaffected. `createTicketChannel` passes `type.key`, and
  `/ticket number key:... start:...` is the admin surface (0–999999; `0` means
  count from 1). The no-`typeKey` form keeps the old guild-wide counter.
  Uniqueness follows the same rule: `tickets` is unique on
  `(guild_id, type_key, number)`, so two buttons may both hand out `#1`. The
  original table had `UNIQUE (guild_id, number)` from the single-counter design;
  `migrateTicketNumberScope` rebuilds it once on startup (SQLite cannot drop a
  table constraint). Without that rebuild a second button's `#1` aborted the
  insert **after** the channel was created, so the bot deleted the new channel
  and showed the generic "Something went wrong while creating the channel"
  error.
- **Button appearance:** `button_style` is `primary`/`secondary`/`success`/
  `danger`; missing means Primary. `button_label` overrides `label`, and `emoji`
  is the icon. A complaint panel is just three danger-styled buttons on their own
  panel.
- **Upgrade path:** the first time a guild is touched, `migrateTicketPanels`
  copies the old `ticket_settings` panel columns into a `main` panel, assigns
  every existing button to it and sets `panels_migrated`. The older
  single-panel columns stay in `ticket_settings` but are no longer read.
- **Any button change refreshes every posted panel** through `refreshPanels`, so
  admins do not repost them by hand. `publishPanel(guild, channel, panelKey,
  patch)` still accepts `publishPanel(guild, channel, patch)` as shorthand for
  `main`.
- **Discord validates the slash payload, not just the handler.** Required
  options must come before optional ones, otherwise `guild.commands.set` fails
  with `50035 APPLICATION_COMMAND_OPTIONS_REQUIRED_INVALID`, the bot still boots
  and logs the new build, but Discord keeps the **previous** registration. That
  is why `addButtonOptions` puts `key`, `label` and `category` first and the
  optional `panel` afterwards. Check a registration change with
  `node src/deploy-commands.js`; it exits non-zero on a bad payload.
- **Custom ids:** `ticket:open:<key>`, `ticket:claim:<channelId>`,
  `ticket:close:<channelId>`, `ticket:transcript:<channelId>`,
  `ticket:reopen:<channelId>` and `ticket:delete:<channelId>`.
  `interactionCreate` routes buttons and the close-reason modal; `channelDelete`
  marks a manually deleted ticket `deleted`.
- **The welcome message pings the opener and the ping roles.** Discord never
  notifies for mentions inside an embed, so the mention string lives in
  `content`: `<@opener> <@&pingRole>…` (falling back to the support roles when no
  ping roles are set). `allowedMentions` allows only those ids, so the welcome
  text can never ping anyone else.
- **Permissions:** everyone is denied View Channel; the opener, support roles,
  ping roles and the bot are allowed. Staff is the owner, Administrator, Manage
  Server, Manage Channels, or a support/ping role. Claiming is idempotent: the
  same staff member pressing Claim again unclaims it.
- **Close needs the support team:** `/ticket close`, the **Close** button and its
  modal accept the server owner, **Manage Server**, **Manage Channels**, or a
  member holding the button's support/ping roles. The opener — and anyone else —
  is refused, so members cannot close their own tickets.
- **Close safety:** hide the opener first, then collect the transcript and close
  the row. Delete only when a log channel exists *and* the button uses
  `close_action = delete`; if the transcript send fails, or no log is set, the
  ticket is archived instead. Archiving renames the channel `closed-…`, removes
  **View Channel**, **Send Messages** and **Read Message History** from the opener
  (the archived channel disappears for them) and posts Reopen, Transcript and
  Delete buttons. If the transcript or close throws, the opener's access is
  restored and the ticket stays open. Reopening restores all three permissions.
  The opener is denied before the transcript is fetched so a slow transcript
  (up to 600 messages, six pages) cannot leave them watching the channel. The
  category move happens first; the rename is skipped immediately when Discord's
  channel-edit limit is active (`rest.rejectOnRateLimit`), instead of letting
  discord.js wait minutes for the bucket to reset.
- **Closed category:** `ticket_types.closed_category_id` is optional and per
  button (`closed_category:#closed` / prefix `closed=#closed`, cleared with
  `closed=none`). The archive path calls
  `channel.setParent(closedCategory, { lockPermissions: false })` before renaming,
  and reopening moves the channel back to the button's `category_id`. A category
  deleted in the meantime logs a warning and leaves the channel where it is, so a
  close never fails because of it.
- **Opening and force-deleting on demand.** `/ticket open [key] [user]` (prefix
  `:-ticket open [key] [@member]`) opens a ticket for a member and is staff-only.
  It refuses inside an existing ticket and points to `reopen`/`close`. `key` is
  optional only while the guild has exactly one button; with several buttons the
  handler refuses and lists the keys. `/ticket reopen` (prefix `:-ticket reopen`)
  is the opposite of close: staff-only, refuses an already-open ticket, and calls
  `reopenTicketChannel` so the name, category, opener permission and fresh
  Claim/Close buttons come back. `/ticket delete`
  (prefix `:-ticket delete`) deletes the channel **without** a
  transcript, marks the row `deleted`, then confirms inline on slash and by DM
  on prefix; without `confirm` it first asks the caller to type `confirm` /
  `تأكيد` in the channel. `/ticket close` remains the path that
  keeps a transcript.
- **Transcripts** are standalone HTML pages saved in `ticket_transcripts` and
  served by the Activity server at `GET /transcript/<token>` (random 24-byte
  token, no login: the link button is only posted in the admin/log channel).
  The log message carries a Link button "عرض سجل التذكرة" instead of a file
  attachment; `/ticket transcript` and the Transcript button also include that
  button in their ephemeral reply. The link uses `ACTIVITY_PUBLIC_URL` when set,
  otherwise the stable `https://<CLIENT_ID>.discordsays.com` Activity proxy host
  (keep the Developer Portal URL mapping pointed at the current tunnel). If the
  Activity server is off, or a tunnel is enabled but not up, it falls back to
  the old `ticket-0001.html` attachment. Regenerating keeps the same token and
  updates the stored HTML, so old buttons keep working. Pages are sent with
  `no-store`, `noindex`, `no-referrer`, `X-Frame-Options: DENY` and a strict CSP;
  message content, embeds and attachment links are escaped.
- **Placeholders:** channel names and welcome text survive Unicode/Arabic names;
  names support `{number}`, `{user}`, `{username}`, `{type}`, and welcome text
  additionally supports `{mention}` and `{server}`.
- **Storage:** `ticket_panels` (one row per panel and its posted message),
  `ticket_types` (one row per button, `panel_key`), `ticket_settings` (log
  channel plus the legacy single-panel columns and migration flags), `tickets`
  (one row per channel, status `open`/`closed`/`deleted`, opener, claimer, close
  reason, transcript message) and `ticket_transcripts` (latest HTML page per
  ticket plus its public token).
  All live in the same `data/bot.db`.

### Exile package

`/exile` (prefix `:-exile`, aliases `jail`/`prison`), `/exile-release`, `/exile-setup`,
`/exile-role`, `/exile-list`, `/exile-log`.

The operator creates eleven roles by hand: one main exile and severity levels 1–10.
`/exile-setup role:@Exile1 except:#exile-1` denies **View Channel** for that role on
every channel and category except the listed ones, so a member holding it sees only
the exceptions. Each role stores its own exception list. `/exile-role set level:1
role:@Exile1` maps a level, and `/exile user:@member level:3` assigns exactly that
one role, removing any other exile role first.

Behavior that must be preserved:

- **One role at a time and full role swap.** `assignExileRole` uses
  `services/role-swap.js` to snapshot every held role except `@everyone` and all
  exile roles (`allExileRoleIds` plus the chosen role), remove every manageable
  role (not managed by an integration, below the bot), and add only the chosen
  role. Changing a level updates the same active row and keeps the existing
  `original_role_ids` snapshot; legacy active rows gain a snapshot on their next
  level change. If a removal/add fails, `applyHidingRole` rolls the member back to
  the exact roles they had before the call and no record is written. Levels are
  severity only — there is no timer and no automatic expiry.
- **Snapshot storage and release.** `exiles.original_role_ids` is JSON (NULL on
  legacy rows). `/exile-release` removes every exile role, then for snapshot rows
  `restoreRoleSet` removes roles gained during exile and re-adds every missing
  original role (deleted roles are skipped, failures reported). Legacy rows (NULL
  snapshot) keep the access-role fallback. The fixed all-access role
  `EXILE_ACCESS_ROLE_ID` (`1402366805153939667`) is part of the normal strip and
  snapshot, so it comes back automatically when the member had it; if it is
  unmanageable (above the bot or integration-managed) `/exile` still refuses
  before touching any role.
- **Schema:** `exile_settings` (log channel), `exile_setups` (a role was configured),
  `exile_roles` (one role per level, unique per guild), `exile_channels` (per-role
  exceptions), `exiles` (active rows plus released rows and `original_role_ids`). A
  partial unique index (`WHERE released_at IS NULL`) allows re-exiling after release
  but never two active rows for one member.
- **`exile_setups` is separate from `exile_channels` on purpose.** A setup with zero
  exceptions stores no channel rows, and "no rows" must not be read as "never set up".
  `/exile` refuses a mapped role that was never configured, because it would hide
  nothing.
- **`/exile-setup` is idempotent.** `reconcileRole` skips an overwrite that already
  matches, reports failed channels instead of claiming success, and runs with a
  concurrency of 3. Re-running replaces that role's exception list; it never stacks.
- **Categories containing an exception are made neutral**, not allowed. A
  channel-level allow already beats the category deny; clearing the bot's own deny is
  enough for the exception to be findable in the sidebar.
- **New channels are hidden automatically.** `channelCreate` calls
  `applyCreationRules`, which applies every set-up role. A new exception channel also
  clears the deny on its parent category. `channelDelete` removes the deleted channel
  from every exception list.
- **Role validation is strict:** `@everyone`, integration-managed roles, roles with
  **Administrator** (it bypasses channel overwrites) and roles at or above the bot's
  highest role are refused. The bot also needs **Manage Roles**.
- **Target validation:** the owner, anyone with **Administrator**, bots, the bot
  itself and members whose highest role is at or above the bot are refused.
- **Release is two-step:** the role must actually be gone before the row is marked
  released. Otherwise `/exile-list` would say a member is free while they are still
  restricted; the command says the role is still applied and keeps the exile active.
- **Leaving the server auto-releases.** `guildMemberRemove` marks the row released
  with "Member left the server"; roles disappear with the member anyway.
- **Audit embeds never throw.** `sendExileLog` checks the channel and its
  View/Send/Embed permissions, logs failures once an hour, and lets the exile succeed
  even when logging is impossible. `allowedMentions` is always `{ parse: [] }`.
- **Every exile command requires Manage Server** (runtime `permissions: ['ManageGuild']`
  and slash `default_member_permissions`). Prefix args never include the command name,
  so `:-exile @member 3 spam` parses member → level → reason.
- Prefix role/channel/member tokens accept mentions, raw ids and names through
  `lib/resolve.js`. Slash `/exile-setup` takes a `role` option plus an `except` string
  of channel mentions/ids, because Discord has no repeatable option.

### Graveyard package

`/graveyard-setup <@role> <#channel>`, `/graveyard-list` (aliases `graveyard`, `dead`,
`graves`), `/graveyard-revive <@member> [reason]` (aliases `revive`, `resurrect`, `unbury`).

The graveyard mirrors exile's one-channel visibility: the configured role denies
**View Channel** everywhere except the configured ticket channel (whose category is
neutralised), and new channels are hidden by `channelCreate` through the shared
`applyRoleCreationRule` helper in `services/exile.js`.

Behavior that must be preserved:

- **Schema:** `graveyard_settings` (one row per guild: `role_id`, `channel_id`,
  `panel_message_id`, `configured_at`, `updated_at`) and `graveyard_records` (the active
  burial plus released history, including `removed_access_role` and
  `original_role_ids` JSON). A partial unique index (`WHERE released_at IS NULL`)
  allows re-burial after release but never two active rows per member.
- **Revive button panel:** `/graveyard-setup` and every scheduler tick ensure the
  configured channel contains an auto-posted Arabic embed with a primary button
  (`graveyard:revive`). The panel message id is stored so it is edited in place, and
  recreated if deleted or the setup channel changes. Clicking it runs
  `reviveGraveyardMember` (restoring exact original roles / legacy access role) and
  charges **5 coins** via `services/coin-debt.js`: if the balance is short, the paid
  part is deducted and the remainder is saved in `coin_debts`; every later coin credit
  (earnings, activity, transfers, refunds, auctions, admin/panel coin additions, level
  rewards) repays the debt first with a `debt_repay` ledger row. Ledger labels:
  `graveyard_revive`, `debt_repay`. Every paid/debt revival also posts to the
  economy log channel via `logGraveyardRevive()` in `services/economy-log.js`
  (paid amount, debt added, balance after and total debt).
- **Burial is automatic and swaps to the graveyard role only.** `graveyard-scheduler.js`
  polls every 30 minutes (and once on ready). Eligible members and adopted existing
  holders are snapshotted (all held roles except `@everyone` and the graveyard role),
  stripped of every manageable role through `services/role-swap.js`, and given only the
  graveyard role. If the swap or record write fails, the member is rolled back to their
  exact previous roles and `failed` increments. A member is eligible when unseen for
  `GRAVEYARD_UNSEEN_MS` (7 days). Last seen is the latest of:
  `activity_members.last_active_at` (messages, voice finish, live presence),
  `activity_voice_sessions.last_seen_at` (open voice heartbeat),
  `member.joinedTimestamp`, `activity_meta.tracking_since`, and the member's latest
  `released_at` (revival/manual-removal grace). Online members (`presence.status` not
  offline) count as seen at `now`. If none of those dates exist, the member is skipped
  rather than buried immediately.
- **Presence recordings:** `events/presenceUpdate.js` calls
  `activity-store.recordPresence`, which adds a zero-message/zero-voice row to
  `activity_members` with `last_active_at = MAX(old, seen_at)`. Online, idle, dnd and
  offline transitions are recorded (throttled 5 min per member, bots ignored). Offline
  matters so a member who was online until they disconnected is not buried immediately
  after; the scheduler also tests live presence directly.
- **Skipped members:** bots, the server owner, anyone with **Administrator**, the bot
  itself, and members whose highest role is at or above the bot's. `member.roles.add`
  needs the bot's role above the graveyard role and **Manage Roles**.
- **Access role:** `EXILE_ACCESS_ROLE_ID` (`1402366805153939667`) is removed by the
  same full role swap whenever the member held it (its View Channel allow would defeat
  the hide); `removed_access_role` stays for legacy rows and reporting
  compatibility. If the access role is unmanageable the burial is counted as failed
  and skipped.
- **Removal and revival are snapshot-driven.** The scheduler never removes the
  graveyard role for activity. `/graveyard-revive`, the revive button, and scheduler
  release on a manually removed role all restore `original_role_ids` exactly: remove
  any graveyard role, drop roles gained while buried, and re-add missing original roles
  (reporting failures). Legacy records with NULL `original_role_ids` keep the old
  access-role-only revival fallback. `/graveyard-revive` only marks release after
  checking the cache no longer holds the role and writes a released row (or closes the
  active one). The scheduler closes active rows when the role was manually removed or
  the member left (reason recorded, release timestamp becomes the fresh-week grace
  baseline). Adopting an existing graveyard role snapshots/strips other roles and
  creates an active row with reason "رتبة المقبرة موجودة مسبقًا".
- **`channelDelete` clears `channel_id`** when the configured ticket channel is deleted
  (role stays). Until setup is re-run the scheduler and creation rules pause
  (`unconfigured`). `guildMemberRemove` releases the active row automatically like
  exile.
- **`/graveyard-list`** filters current human members holding the configured role,
  sorted by `buried_at`, paged 10 per page, and shows buried/last-seen Discord
  timestamps. Empty state says no one is in the graveyard. Requires **Manage Server**.
- **`/graveyard-setup`** validates the role (`@everyone`, managed, Administrator, above
  bot, missing Manage Roles refused) and channel (non-category hideable channel
  only), saves settings before reconciling (same as exile), and reports updated,
  skipped and failed channels. Already-matching overwrites are skipped, so re-running
  is idempotent.
- **Presence intent:** `GuildPresences` is already enabled in `src/index.js`; without
  it live online checks and `presenceUpdate` would not work, though message/voice
  history still counts as sightings.
- Replies are short Arabic plain text for setup/revive, an Arabic embed for the list;
  command names, aliases and usage stay English.

### Quiz package

`/quiz <@member>` (prefix `:-quiz @member`, **Manage Server** or `/perm grant`).
Configured entirely from the **الكويز** tab in the control panel
(`GET /api/panel/quiz`, `POST /api/panel/quiz/settings`, `POST /api/panel/quiz/question`,
`.../delete`, `.../move`).

Behavior that must be preserved:

- **Schema:** `quiz_settings` (role, quiz channel, optional report channel, editable
  start/end embeds JSON, `end_delay_seconds`), `quiz_questions` (per-question
  `duration_seconds`, ordered by `position`), `quiz_choices` (ordered; `score_kind`
  `full` / `half` / `wrong`), and `quiz_sessions` (durable attempt with original role
  ids, question snapshot, answers, status and start/report ids). Missing settings rows
  return defaults with a 5-second delay and Arabic embeds.
- **Panel:** the quiz tab edits the role, the one visible quiz channel, an optional
  report channel, the delay before role restore, and the start/end embed fields
  (title, description, color, image, thumbnail, footer, plus the start button label).
  Questions have 2–25 choices (Discord select limit), free text per choice, per-choice
  score kind ("درجة كاملة" / "نصف درجة" / "خطأ"), per-question duration, ordering
  buttons and delete. At least one full-score choice is required. Saving role/channel
  validates both together, then reconciles the role's overwrites (same
  `reconcileRole` helper as graveyard/exile).
- **Start:** `/quiz @member` validates role/channel/member/questions and refuses a
  member with an open attempt. It snapshots questions, stores original roles (minus
  `@everyone`, including the quiz role if already held), removes every removable role
  and adds the quiz role. Then it sends the configured start embed with a primary
  `quiz:start:<sessionId>` button into the quiz channel. Failures after the session row
  is created restore roles and mark the attempt aborted.
- **Running:** only the target member can press Start or answer. Start atomically
  flips the session from `pending` to `active` (`markQuizSessionStarted`), removes the
  button, and posts question 1 as an embed plus a `quiz:answer:<sessionId>:<index>`
  string select menu. Choices are Fisher-Yates shuffled (`shuffleQuizChoices`) when the
  session snapshot is created, so each attempt sees a random option order while the
  persisted snapshot keeps answer indexes and the report tied to what the member saw.
  The original question bank keeps its configured order. The first answer or the
  per-question timer advances to the next question; the old menu is removed without
  revealing correctness. Every question and answer is stored in the session snapshot
  so editing the bank mid-quiz cannot affect a running attempt.
- **Closing and report:** after the last question the configured closing embed is
  posted, then the configured delay (0–60s) runs before `restoreMemberRoles`: it removes
  any role added during the quiz (quiz role, manageable extras) and restores every
  original role. The report then goes to the configured report channel (fallback: quiz
  channel) as the summary embed (score out of **10**, counts, coin result) plus separate
  embeds for correct / half-score / wrong-or-unanswered questions with the chosen and
  correct answers. One embed per message keeps every payload under Discord's
  6,000-character total embed limit. Score normalisation is `scoreQuizQuestions`: each
  question has equal weight, full earns its whole share, half earns half;
  `Math.round(score*100)/100` always scales to 10 regardless of question count.
  Mentions in the report are quiet (`allowedMentions: { parse: [] }`).
- **Automatic coins:** `quizCoinOutcome` pays **+3** for 7–10, **+2** for 5–6.99, and
  charges **−(3 + displayed punishments)** for a fail (every 7 mini punishment points =
  one displayed punishment). `settleQuizCoins` in `services/earnings.js` applies the
  result once per session using a `quiz` claim row in `economy_rewards` keyed by the
  session id. Rewards are ledger type `quiz_reward` (counted as income, repay debt like
  any credit); penalties are `quiz_penalty` (burned, deduct only the available balance,
  never below zero and never creating debt). Both are in `COIN_TYPE_LABELS` and shown in
  `/coin-log`; report colors use 7 / 5 thresholds.
- **Restart recovery:** `ready.js` calls `recoverUnfinishedQuizzes(client)` before
  schedulers. Every non-finished/non-aborted session has its roles restored and is
  marked `aborted`; a warning is posted to its report/quiz channel. This covers crashes
  while preparing, pending, active or finishing. A session recovered during `finishing`
  is not paid twice: the session-id claim row guards any already-applied result.
- **New channels:** `channelCreate` applies the quiz role rule through
  `applyQuizCreationRules` (hides every new hideable channel/category except the
  configured quiz channel, neutralising the quiz channel's category like graveyard).
- Replies are short Arabic plain text; command names/usage stay English.

### Command aliases

`/alias` (prefix `:-alias`, also `:-shortcut`), subcommands `add`, `remove`,
`channel`, `list`.

- An alias maps one **word** to a real command; `مسح 100` runs `clear [100]`. The rest of the message is parsed with the same `parseArgs` as the prefix path, so quotes work.
- **Channel rules** live in `command_aliases.channel_mode` (`allow`/`deny`/NULL) plus `command_alias_channels`. `allow` means only the listed channels; `deny` means everywhere except them; NULL means everywhere. Adding the first channel in a different mode clears the previous list, so the two meanings never mix. Removing the last channel or running `channel clear` resets the mode to NULL.
- **Threads and categories inherit.** `aliasAllowsChannel` tests the message channel, its `parentId` (a thread's parent), the parent's `parentId` (a category), and the cached parent's category. A category rule therefore covers every channel and thread under it.
- Enforcement happens in `runAliasCommand` before the broken/slash-only checks: a restricted alias outside its scope returns false and becomes ordinary chat, matching the existing silent permission behavior. The `:-`-prefixed fallback in `messageCreate` checks the same rule.
- Rows live in `command_aliases` (`guild_id`, normalized `trigger`, `label`, `command`, `channel_mode`). `label` keeps what the admin typed; `trigger` is `normalizeForMatch` (case, Arabic diacritics, alef/ya/ta-marbuta), the same normalization keyword alerts use — it now lives in `lib/text.js`.
- `messageCreate` asks the alias table **only for messages without the prefix**, and `:-مسح 100` reaches the same row through a fallback when the command lookup fails. The prefix always wins.
- **Silent when the member could not run the command.** `canRunAlias` checks `ownerOnly`/`permissions` first and returns false, so the message falls through to normal chat and keyword alerts. Without that, every sentence starting with the trigger would earn a public "Missing permissions" reply.
- **A real command name always wins.** `runAliasCommand` returns false if the first word is a command or a built-in alias, so adding a command later cannot be swallowed by an old shortcut. `add` also refuses those words up front.
- Broken rows are never silent: a deleted command answers "Broken alias" with the exact `alias remove` line, and a `slashOnly` target explains there is no prefix form.
- The trigger must be one word (`\p{L}\p{M}\p{N}_-`, 32 chars). Spaces are refused because everything after the word is the command's arguments; punctuation/emoji are refused because they make matching ambiguous.
- Common words (`من`, `في`, `هذا`, …) are accepted but the save reply warns that every message starting with them will run the command. Alias creation is **Manage Server**; `list` is open.
- Limit 50 per server. Rows are read through a 30-second per-guild cache, invalidated on every write, because every non-prefix message asks for an alias.
- **`/help <command>` shows the server's own aliases.** The detail view merges `command.aliases` (built in) with `command_aliases` rows whose `command` matches, so `مسح → clear` appears next to `purge`/`prune`. `help <custom-alias>` also resolves to the real command, and duplicates of a built-in alias are printed once.

### Report package (summaries, alerts, glossary)

`/summary` (prefix `:-summary`), `/watch` (prefix `:-watch`), `/glossary` (prefix `:-glossary`).

`/summary` subcommands: `run`, `channel`, `export`, `history`.

Behavior that must be preserved:

- **A summary is delivered to the configured management channel, never into the channel it reads.** `/summary channel #room` stores it in `summary_settings`; with nothing set, the report lands where the command was run. This was the user's core complaint about the original bot.
- `run` options: `channel` (read), `hours` (1–168, default 24), `kind` (`general` / `tasks` / `targeted`), `prompt` (required for `targeted`), `private`. Prefix form is order-independent: `:-summary run #general 7d ask when is the next event`, `:-summary #general 24h tasks`, `:-summary 1h general private`.
- Prefix subcommand detection shifts the action off `ctx.args` (`run`, `channel`, `export`, `history`); anything else is a `run`. Prefix args never include the command name.
- **No message archive.** `collectRangeMessages` pages through `channel.messages.fetch` newest-first until `since`, then returns oldest-first. Cap is 3,000 scanned messages; hitting it sets `truncated` and the report footer says to narrow the window.
- Three kinds are prompt emphases in `SUMMARY_KINDS`, not different pipelines. The model always returns one JSON shape; `normalizeSummary` clamps lengths, accepts strings-instead-of-objects, and caps item counts so a drifted reply cannot break rendering.
- Long windows go through map-reduce: `chunkLines` splits the transcript at `AI_MAX_INPUT_CHARS`, each part is summarized, then a merge call deduplicates. The merge call is the only one whose system prompt says "merge".
- Reports are persisted in `summaries` **with the structured body JSON**, so `/summary history` and `/summary export` never call the model again.
- `/summary export [id]` (latest by default) sends a **self-contained HTML file**, not a PDF. Arabic PDFs need font embedding plus shaping; every browser already has both and prints to PDF with `Ctrl/Cmd + P`. The export detects RTL content, escapes HTML, and hides the "print to PDF" hint under `@media print`. Filename: `summary-<channel>-<YYYYMMDD-HHMM>.html`.
- The export button under a report is routed **globally** from `interactionCreate` (`summary:export:<id>`, handled by `handleExportInteraction`), not through a per-message collector. A scheduled report is read hours after it is posted, and a five-minute collector — or any restart — left its button dead, which is exactly what happened to the 07:00 report on 2026-11-02. The payload is stored in SQLite, so the button works at any age; moderators (`ManageMessages`) and the original requester can press it, and a press in DMs is refused politely.
- Reports send `allowedMentions: { parse: [] }`, so a summary can never ping a member or `@everyone`.
- **Names come from `resolveDisplayNames`, not from the raw handle.** Priority is inline `message.member.displayName` → guild member cache → one bounded REST fetch per author (`maxFetches: 30`) → `author.globalName` → `author.username`. History pages often arrive without a `member`, which is why the handle used to leak into reports. `buildSpeakerRoster` then gives the model `- Display Name (handle)` pairs for speakers whose two spellings differ.
- **Names are transliterated when the report is Arabic.** The system prompt forbids raw handles and asks for `It's Emad → عماد` (translation) and `ShinIsekai → شين ايسكاي` (transliteration); the merge prompt forbids one person appearing as `عماد` in one section and `e_a_0` in another.
- **Section labels follow the language of the body**, decided by `isArabicContent` (Arabic share of letters > 30%, the same threshold as the export's direction check). `LABELS.ar` supplies `ملخص عام` / `المواضيع` / `القرارات` / `المهام` / `أسئلة مفتوحة` / `أبرز المقولات` / `233 رسالة`; `LABELS.en` reproduces the previous English strings exactly. `summaryFields(data, labels)` defaults to English so older callers and tests keep their output.
- **Reports are complete but concise.** The system prompt requires every distinct subject/decision/announcement/request/number/link, but each topic is 2–3 sentences and a full day targets 300–500 words; decisions/announcements/questions are one or two sentences. The merge prompt still says merging is not compressing, so map-reduce cannot thin a report. Caps are 12 topics, 15 decisions, 10 announcements, 20 tasks, 10 questions, 6 highlights; `max_tokens` is 4096 (2048 per map part), timeout 180s, because JSON that is cut off mid-answer is worse than a shorter one.
- **The rendered shape is the SummaryBot layout.** Title `نظرة عامة: #channel` (or `Overview: #channel`), sections `📋 مناقشات رئيسية` / `✅ قرارات متخذه` / `📢 إعلانات` / `❓ أسئلة مطروحة` (plus tasks/highlights), each item a bold heading plus a paragraph. Decisions/questions/announcements are stored as `"title — details"` strings so old reports and the arrays stay simple; `splitItem` renders the two parts. Topics carry a `[Jump](url)` built from the `[id:…]` tag the model copies from the transcript; ids not present in the window are dropped rather than linked to the wrong message. The footer is `${scheduleText | last N hours} | N messages analyzed`. Arabic continuations are `الجزء 2/2`.
- **Long reports become multiple messages, never cut.** Discord's 6,000-character limit is the **sum across every embed in one message**, so `renderSummary` still packs fields into embeds of ~5,600 characters and 25 fields, but `reportPayloads` sends each embed as its own message and puts the export button on the last one. Past 8 embeds it sets `truncated` and adds a footer note pointing at the export instead of dropping text silently. Sending the old multi-embed payload as one message was what produced "Could not deliver the summary" on detailed reports.
- **The free key is not the length limit.** Free Gemini quotas are rate limits (per minute/day), not a shorter completion; the length ceiling was our prompt ("2-3 sentences", 8 topics) and a 2,200-token budget. A paid key only helps with volume.
- **`AI_THINKING=off` is the DeepSeek switch.** `deepseek-flash` enables thinking by default (effort high); reasoning tokens are billed as output and can consume the whole `max_tokens` budget before the JSON. Unset sends no `thinking` field, so Gemini is unchanged; `on`/`off`/`enabled`/`disabled` are accepted.
- **Cost is output-dominated.** On `deepseek-flash` off-peak ($0.15/M input, $0.60/M output; peak is double) a ~30k-character day is ~15k input tokens: about $0.003–0.007 per daily report, ~$0.02–0.04/day hourly, ~$0.10–0.20/day at a 15-minute cadence before thinking tokens. Every successful call logs `AI usage (model): X input, Y output tokens`, so the panel log is the spend meter.
- Missing `AI_API_KEY` is a **setup hint reply**, not an exception. Provider errors are translated by `aiProblemHint` (401/403 key, 404 model+URL, 429 rate limit, 5xx retry later). The client retries once on 429/5xx.
- **A 429 shows the provider's own reason.** The hint includes the provider message and `retry-after`, because "rate limiting" alone cannot tell a daily quota from a busy model. The bot cannot bypass Gemini's free-tier limits: the options are waiting for the reset, a smaller window, the lighter `gemini-3.5-flash-lite` model, or a paid key. Scheduled runs now advance `last_run_at` on failure, so the same window is not retried every minute and the quota is not burned twice.
- `chatJson` demands JSON, strips code fences, and re-tries once if the model returns prose — cheaper than failing a 20-message summary.

`/watch` subcommands: `add`, `remove`, `list`, `clear`, `channel`, `test`, `ignore`, `unignore`, `ignored`.

- **The list is shared per server and alerts go to one channel.** `watch_terms` is keyed by `(guild_id, term)` with `created_by`/`created_at` for attribution; the destination is `watch_settings.channel_id`. There is no per-member list and no DM path at all. This replaced the original per-member DM feature after a real report that an admin's keyword never arrived (closed DMs are silent and unverifiable).
- **Ignored channels are a second table, not a term filter.** `watch_ignored_channels` holds channel ids (categories included) with `created_by`/`created_at`, so `/watch ignored` can show who silenced what. A message is skipped when its channel, its parent (a thread's channel) or its grandparent (the category) is on the list; a category therefore covers everything beneath it. The check happens after the terms check and before matching, so ignored traffic costs no regex work and never counts against the burst limit. A deleted channel is dropped by the `channelDelete` event.
- **Choosing the channel needs Manage Server**, every other subcommand needs **Manage Messages**. The slash command also sets `default_member_permissions` to Manage Messages so it is hidden from ordinary members.
- **One alert per message, not one per keyword or per subscriber.** All matching terms are listed in the footer, so `leak` + `secret` in one message is one embed.
- **Bots are skipped, attachments-only messages are skipped, and moderators' own messages are not special** — typing the word is the easiest live test.
- Matching is Unicode whole-word (`(?<![\p{L}\p{N}])term(?![\p{L}\p{N}])`) after `normalizeForMatch`, which strips Arabic diacritics/tatweel and folds alef/ya/ta-marbuta variants. `ass` must not fire on `classic`; `محمد` must match `مُحَمّد`. Duplicate detection uses the same normalization, so both spellings cannot be added twice.
- **The migration rebuilds the old table once.** If `watch_terms` still has `user_id`, `migrateWatchTerms` creates `watch_terms_v2`, copies rows oldest-first while deduplicating on the normalized term (earliest spelling/author wins), drops the old table and renames. `broken` is discarded because it described a DM that no longer exists. The `watch_settings` table is created by the schema.
- **The alert carries the keyword, author, channel, a quote and a `message.url` jump link.** Its `content` is `@everyone` — outside the embed, because Discord does not render mentions inside embeds — with `allowedMentions: { parse: ['everyone'] }`, so every alert notifies the server without allowing role or arbitrary-user pings. The birthday greeting uses the same shape. Without **Mention Everyone** in the alert channel Discord drops the ping silently, so that is logged once per half hour.
- **Rate limit per guild: 2s quiet and 12 per 10 minutes.** A raid cannot flood the alert channel; several words in one message are still one alert.
- `/watch test` posts a real sample in the configured channel, so a wrong channel or a missing **View Channel / Send Messages / Embed Links** permission is visible immediately.
- **Failures are logged once per half hour, never thrown.** A deleted channel, a non-text channel, a rejected send or a missing channel is skipped; chat keeps working and `/watch list` shows the missing-channel warning.
- The guild cache (terms + channel id + ignored channel ids) TTL is 30s; `invalidateWatchCache(guildId)` is called by every mutation, including `/watch channel` and the ignore list.
- The old per-member `listUserTerms`/`markWatchBroken` API is gone. Anything touching watch must use `listWatchTerms`/`findTerm` and `getWatchChannelId`.

`/glossary` subcommands: `add`, `remove`, `list`, `clear`.

- `add` and `remove`/`clear` need **Manage Server**; `list` is open to everyone.
- Terms are stored in `glossary` (max 200, term ≤60, meaning ≤200) and rendered into every summary prompt by `glossaryPrompt`, capped at ~1,800 characters so a runaway glossary cannot crowd out the transcript.
- Prefix syntax is `:-glossary add term | meaning` (split on the first `|`).

`/autoreport` (prefix `:-autoreport`, aliases `schedule`, `digest`) subcommands: `set`, `remove`, `pause`, `resume`, `list`.

- **One schedule per channel**, enforced by `UNIQUE (guild_id, channel_id)`. Saving again updates in place and restarts the countdown (`last_run_at = now`), so "every 6h" begins now instead of inheriting the old clock.
- Cadence is `mode = 'interval'` (`interval_ms`) **or** `mode = 'daily'` (`minute_of_day`), never both. Slash takes `every:` or `time:`; the prefix form decides by shape — a colon means a clock, otherwise a duration; a bare number means hours.
- Intervals are clamped to `MIN_INTERVAL_MS`/`MAX_INTERVAL_MS` (15 minutes – 7 days) in `parseInterval`, so a nonsense value is rejected at the command, not inside the tick.
- **A schedule requires the management channel to exist.** Without one the report would land in the very channel it read, which is the bug `/summary` was built to avoid; `set` refuses and says so.
- The window is `max(last_run_at, now - 7 days) … now`, i.e. time since the last run, capped. An empty window is skipped (no model call, no empty embed).
- The window a scheduled report covers starts at `last_run_at`; `upsertSchedule` sets it to the save time. Re-saving a schedule therefore **restarts the window**, and a first run one minute after `set` summarizes one minute. `/autoreport set` says so in its reply, because "I set 11:43 at 11:42 and got nothing" is otherwise indistinguishable from a scheduler bug.
- `runScheduledReport` touches `last_run_at` before posting and again in the catch, so a failed send or a 429 cannot make the next tick re-read and re-charge the same window. A failed run loses that window's report but waits for the next real cadence instead of hammering the provider every minute.
- Never throws: a deleted channel, missing guild, rate limit or provider outage is logged and skipped, because the tick loop must survive. A `Set` of running schedule ids prevents the boot tick and the interval tick overlapping.
- `startSummaryScheduler` is called from `ready.js` next to the birthday scheduler. It ticks every 60s and runs one **immediately** via `setImmediate`, so a report that came due while the bot was offline still fires (bounded by the 7-day cap).
- `daily` fires once per local day: due when `now >= today's minute_of_day` and `last_run_at <` that instant, which makes the tick idempotent even if it runs several times inside the same minute.
- The manual `/summary run` and the scheduled path share `produceSummary`/`reportPayloads`/`exportPayload` in `services/report-runner.js`, so the two can never drift into different embed shapes.
- **An empty report is never posted.** `produceSummary` returns `data: null` with `reason: 'no-messages'` or `reason: 'empty-summary'` (the model replied with nothing usable, checked by `isEmptySummary`). The scheduler logs the reason and sends nothing; the manual command explains which case it was. Before this, a model that answered with empty arrays produced a message that was only a button — the broken 07:00 report.
- Max 10 schedules per server; mutations need **Manage Server**, `list` is open to everyone.
- `zonedClock` in `lib/dates.js` supplies the wall clock; `dailyInstant` converts a local midnight via `zonedMidnightUnix` so the report fires at the right minute in `Asia/Riyadh`, DST zones included.

`/economy` (prefix `:-economy`, alias `econ`; old `:-اقتصاد` still works) actions: `عرض الاقتصاد`, `نشر التقرير`, `قناة السجل`, `قناة التقرير`, plus `نماذج الأسعار` and `price-model`.

- **Phase 0 of the economy study is measurement, so nothing new is stored.** `economySnapshot` in `services/economy.js` computes every number from the two tables that already exist: `coin_transactions` (the ledger `/coin-log` reads) and `profiles.coins` (balances). There is no `economy_meta` table, no second ledger and no cached totals to drift.
- **Minted is every coin created, burned is every coin destroyed.** Minted = `earn` + `backfill` + `admin_add` + positive `adjust`; burned = `purchase` + `admin_remove` + negative `adjust` − `refund`, because a refund un-burns a purchase. Transfers (`transfer_in`/`transfer_out`) never count on either side: they move coins, they do not print or destroy them, and counting them would double every movement.
- **`show` takes `30d` (rolling) or `month` (the calendar month that just ended).** The window is half-open `[since, until)`, built from `zonedMidnightUnix` in the guild's own time zone, so a report for November covers local November and not UTC November. `previousMonth` is unit-tested across a year boundary and against a zone behind UTC.
- **The numbers are the study's five signals:** circulating supply and holders, minted vs burned with a burn ratio, the top-10% share of the supply, the median balance, and the median member's weekly income from level rewards (`earn` rows divided by the weeks in the window). `periodNotes` turns the thresholds into one-line Arabic findings instead of leaving the admin to read a table.
- **The monthly report card is one PNG per month** (`services/economy-card.js`, 1000×640, `@napi-rs/canvas`), posted with an embed that repeats circulating/minted/burned and the same notes, so the message is readable before the image loads. Arabic is shaped by Skia and drawn right-aligned with an RLM anchor; labels and numbers are drawn as separate strings so bidi never reorders a number.
- **The report is idempotent per calendar month.** `economy_settings.last_report_month` holds the local `YYYY-MM` already published; `startEconomyScheduler` (30-minute tick, one immediate tick) skips guilds whose month matches. A failed send is retried on the next tick, but a deleted channel is marked anyway so a dead channel cannot retry forever. `/economy action:post` marks the month too, so a manual publication is not repeated half an hour later.
- **The public log covers transfers and purchases only.** Level rewards would be dozens of messages a day and the one-time backfill is history, so those stay in `/coin-log`. `services/economy-log.js` is wired from `transferCoins` and `buyStoreItem` as best-effort `void` calls: the coins already moved or the purchase is already committed, so a missing channel or permission is logged once an hour and never turns a success into an error. Every log message pings the members involved **outside the embed** (`content` line plus `allowedMentions.users`): buyer on purchases/rentals, sender and recipient on transfers and alerts, renter on rental reminders, and weekly winners/lottery winner on the weekly summary. Roles and `@everyone` stay suppressed, and the rotation announcement has no member to ping.
- **One settings row per guild, not new columns on `guild_settings`.** `economy_settings` (`log_channel_id`, `report_channel_id`, `last_report_month`, `updated_at`) is created by the schema and needs no `ALTER TABLE`, which keeps the two channels and the publish marker in one place. An unset channel means the feature is off, not broken.
- `/economy` needs **Manage Server**, both to read the numbers and to set channels. Choosing a channel checks View Channel, Send Messages and Embed Links (plus Attach Files for the report) before saving, so a wrong channel is refused at the command instead of failing at midnight on the first of the month.
- **The transfer law is enforced in `transferCoins`, not in the command.** Four settings live on `coin_settings`: sender cap per rolling 7 days (default 100), receiver cap (300), minimum Discord account age (30 days) and a large-transfer alert threshold (200). `0` disables any of them. The sums come from `coin_transactions`, so the caps need no new table and survive a restart; the age check takes the account dates from the command and skips a missing one rather than guessing from a cold cache. A transfer at or above the alert threshold posts a red alert to the economy log channel (silent if no channel is configured).
- **`/coins-config` is the transfer-law surface:** `on`/`off`/`status`, plus `cap|receive|age|alert <value>` (0 = open). The status reply always prints all four numbers, so nobody has to remember the defaults.

### Store rentals (`/store` + `/store-config`)

The recurring sink: permanent purchases stay available, and the same cosmetics can be rented for a period.

- **One row per (member, item), not per purchase.** `store_rentals` holds `expires_at`, `reminders` and the JSON `detail` needed to revoke (role id, emoji id, title, background id). Renewing pushes `expires_at` forward — it never resets the clock. The money history stays in `store_purchases`, where `mode` is `rent` or `permanent`.
- **Prices:** backgrounds, titles and the custom role cost permanent ÷ 12 per 7 days (role 180 → **15/week**), the emoji slot permanent ÷ 4 per 30 days. A renewal costs `ceil(rent × 0.9)`. A month (`mode: rent-month`) is four weeks for 3.5× the weekly rent. Buying an item for good credits half of the rent paid since the last permanent buy (last 4 payments, at most half the price), and a live rental of a one-per-member item converts instead of hitting the limit. `store_items.rent_price` overrides one item; `/store-config rent <key> <coins>` sets it, and `0` restores the default.
- **The custom role is rent-only.** `mode:permanent` is ignored for it. Every other rentable item offers a `دائم` / `إيجار أسبوع` / `إيجار شهر` toggle in the Activity (the month pill appears for the 7-day items only); `:-store buy` is just a signpost to the Activity now.
- **Grandfathering:** `store_purchases.mode` defaults to `permanent`, so every purchase made before this feature is permanent, never reminds and never expires.
- **Revocation is scoped:** the role is deleted, the emoji is deleted, the title is cleared only if it still matches, and the background is cleared only if it is still selected. The purchase row is kept and marked `expired`; no coins move.
- **Reminders:** a DM at 2 days and 12 hours before the deadline; a closed DM is skipped. When a log channel is configured, the same reminder is also posted there with a real ping to the renter; the stage is marked once either the DM or the log post succeeds, so a closed DM with a working log channel does not repeat hourly. `/store owned` is the authoritative list, with expiry and a renew button per live rental.
- **The renter role** is `store_settings.rental_role_id`. `syncRentalRole` adds it while `memberHasRental` is true and removes it when the last rental lapses. Setting it also badges current renters (`syncGuildRentalRole`); clearing it strips the old role. `/store-config rental-role [role]` (omit the role to clear).
- **The scheduler** `services/rental-scheduler.js` ticks hourly (and once immediately on boot): `sendRentalReminders` then `expireDueRentals` (100 rows per tick). Rentals bought without a configured client are still granted; the role sync is simply a no-op.
- **Renting something already owned permanently is refused** (`reason: owned`), and buying the permanent version of a live rental retires the rental without revoking the entitlement.

### Friday bundle shelves (manual mode)

A staff-defined bundle of catalogue items sold at a discount for one week. Manual mode uses these bundles; auto mode draws its own shelf from the catalogue (see the weekly shelf section above).

- `store_rotations` holds the key, display name, discount and item keys (JSON); the live shelf row in `store_rotation_shelves` records which bundle the current week uses, so a restart cannot re-pick mid-week. The legacy `store_rotation_state` table is no longer read.
- The scheduler ticks every 30 minutes (and immediately on boot). It computes the most recent Friday 00:00 in the guild time zone (`rotationPeriod`), and when the week has no shelf row it picks a bundle at random, excluding the previous one while at least two exist. Bundles with no items are never picked.
- The discount applies to the permanent price and the rent; a renewal takes the loyalty 10% off the already-discounted rent for that week. Valid range is 1–90%; `applyDiscount` rounds up and never reaches 0.
- `/store-config rotation-list`, `rotation-add <key> <discount> [name]`, `rotation-item|rotation-unitem <key> <item>`, `rotation-delete`, `rotation-pick` (re-roll for testing). Manage Server, like the rest of the store surface. The `/economy` hub exposes the same actions.
- `/store browse` gets a `🛍️ رف الجمعة` field with the bundle name, discount, item count and countdown; discounted lines show the old price struck through.
- The pick is announced in the economy log channel when one is configured. No channel means no announcement, not an error.
- A pick is idempotent for the week; `rotation-pick` is the only way to re-roll inside the same week.

### Renting in the Store Activity

The Activity storefront mirrors the slash surface, including rent, so a member never has to leave the app to rent or renew.

- `storefront()` shapes every item and design with `rentable`, `rentOnly`, `rentDays`, `rentPrice` (the amount charged), `rentBasePrice`, `renewalPrice`, and a live `rental` (`{ startedAt, expiresAt }`) when `activeRentals` has a row. The Friday shelf discount is applied to the permanent and rent prices, with `basePrice`/`discount` kept for the struck-through original.
- Item sheets (titles, emoji, the custom role) show a **دائم / إيجار** toggle; the role is rent-only, so it has a single rent pill. A live rental defaults the toggle to rent and the action becomes **تجديد** at the renewal price, with the deadline in the sheet. Permanently owned items hide the rent option, because the server refuses that purchase.
- **The role sheet no longer asks for a colour.** The role is created with Discord's default colour, and the sheet says so in a highlighted hint that points at the server's `لون` alias (and `ألوان` for the palette); `/color` edits the member's highest personal role, which is the purchased one.
- Background sheets offer the same toggle while the design is not owned. Once it is rented (the rental unlocks it like a purchase), the sheet's action is **تفعيل** and a **تجديد** button appears next to it, since the design is already unlocked.
- `POST /api/buy` accepts `mode: 'rent' | 'permanent'` and passes it to `buyStoreItem`, so pricing, role/emoji/title/background delivery, the renter role and the expiry scheduler are the exact same code path as `/store buy` used to be.
- **Characters stay permanent.** The Characters tab and `/api/character/buy` are untouched: no rent metadata is shaped for them and no mode is sent.

### Auctions (`/auction` + the bid channel)

One unique lot at a time, dropped by staff, with bids typed as plain numbers in a dedicated channel. All subcommands live under `/auction`; there is no `bid` command.

- **Schema.** `auction_lots` (status, start/reserve, `ends_at`, fixed `end_cap`, `extended_ms`, `close_reason`, winner, `delivered_at`, reminders JSON), `auction_bids` (`held | outbid | won | refunded`), `auction_settings` (the one bid channel per guild). `store_purchases.auction_id` plus a unique partial index make an auction delivery retry-safe.
- **Setting the channel.** `/auction channel [#channel]` (Manage Server) stores it and checks Send Messages, Embed Links, Read Message History and Manage Messages. With no row, auctions are disabled and `/auction drop` refuses.
- **Typed bids.** `handleAuctionMessage` runs after the confirmation handler in `messageCreate`. A message that is only a whole number (Arabic-Indic/Persian digits and `1,500` accepted) is a bid in that channel; anything with words is ordinary chat. A numeric message while no lot is live is ignored silently.
- **Escrow, exactly like a transfer prompt.** The number triggers a reply that names the lot and warns that the amount is held until outbid; `confirm`/`تأكيد` runs `placeBid`, `إلغاء` drops it. The number, the prompt and the confirm word are all deleted; a successful bid then posts the same lasting `🔨 <@member> زايد … عملة على …` announcement the Activity posts (`bidAnnouncement` in `auctions.js`, with `(من قناة المزاد)` for channel bids), and the personal success/error replies auto-delete after 10–15s.
- **The hold is a real movement.** `placeBid` deducts from `profiles.coins` and writes `auction_hold` (burned). An outbid bid is returned with `auction_release` (a refund) in the same transaction. The winner's hold simply stays deducted at settlement, so settlement cannot half-charge anyone and the bidder cannot spend escrowed coins elsewhere.
- **Rules enforced in `checkBid`:** bid > current top, at least the start price when there are no bids, no self-outbidding, enough balance, and **refused when the bidder already owns the item** (permanent background or owned character).
- **Anti-snipe:** a bid inside the last 10 minutes moves the end to 10 minutes after the bid, capped at `end_cap` (original end + 60 minutes). `extended_ms` records the total extension; the clock is re-rendered in the pinned card.
- **Settlement is status-guarded:** `live → settling → sold | unsold | refunded | failed`, and `live → cancelled`. A 30-second scheduler finishes interrupted `settling` rows first, then closes due lots, sends the 1-hour/10-minute reminders (only when a bid exists), edits the card to the result embed, posts one result line and DMs the winner. Two ticks or a restart cannot close a lot twice.
- **Delivery.** Catalogue `background`s and `title`s and `character`s are handed over automatically (the purchase row is the entitlement, with `auction_id`). Every other type is a **custom** lot: it settles as `sold` awaiting manual handover, `/auction deliver <id>` marks it delivered and DMs the winner, and `/auction refund <id>` returns the winning bid if it cannot be delivered. A live rental of a won background or title is retired because the entitlement is permanent now.
- **Staff surface:** `view` (public), `history` (public), `list`, `channel`, `drop`, `cancel`, `close`, `deliver`, `refund` (Manage Server). `drop` takes `type` (`custom | catalog | character`), `title`, `description`, `start`, `reserve`, `hours`, `image`, and autocompleted `key`/`character`. `catalog` refuses items that need member input (role/emoji/xp/behavior) — those go through `custom`.
- **Starting price:** when the lot is already priced (a catalogue item or a character), the bot suggests **half the price, rounded up**; `start` overrides it. A custom lot has no reference, so staff must type a start.
- **Defaults:** 12-hour duration (1–48 allowed), no bids or reserve not met → `unsold` with the top bid refunded and no automatic relist; staff cancel refunds every held bid.

### Auctions in the Store Activity

- `storefront()` adds `auction` (`auctionShape`: title, art, current bid, `minNext`, `mine`, `bidCount`, `endsAt`, `extended`, `custom`) or `null`.
- The storefront shows a gold banner above the tabs with the art, a countdown refreshed every 30 seconds, the current top bid and **زايد**. The bid sheet explains the hold, defaults the input to `minNext`, and blocks bidding in `?demo`.
- `POST /api/auction/bid` → `bidFromActivity` runs the same `placeBid`, so the Activity and the channel share escrow and rules. A successful Activity bid also posts `🔨 <@member> زايد …` in the bid channel and refreshes the pinned card; the API model returns the new balance and shape, so the banner and wallet update without a reload.

### Spending (`/spending`)

The outflow view of the same ledger `/coin-log` reads, so staff do not have to filter a mixed history by hand.

- **What counts as spending:** `purchase` (store items, rentals and characters), `transfer_out` and `auction_hold`. `refund` and `auction_release` are money coming back, so they are subtracted, which makes a refunded purchase or an outbid bid net to zero.
- **What is deliberately excluded:** `admin_remove` and negative `adjust` rows are staff cuts, not spending. They are shown as a separate **خصومات إدارية · مو محسوبة** field when they exist; positive adjustments and level rewards never reduce the cut. Admin cuts never enter the log or the total.
- **The summary:** net spent, gross purchases, gross transfers sent, net auction (holds minus releases), current balance, money returned, the cut, then the log. Net can go negative for a period when a refund lands for a purchase made before it; the field keeps the minus sign instead of clamping to zero.
- **Periods:** all time (default), last 7 days, last 30 days — `period` on slash, `all|7d|30d` (plus `week`/`month` aliases) for prefix. `page` / a trailing number pages the log, 8 rows per page with the same pager as `/coin-log`.
- **Privacy:** your own spending is visible to you; another member needs **Manage Server**, exactly like `/coin-log`. Slash replies are ephemeral, prefix replies are normal messages.
- **Queries:** `coin-ledger.js` exports `spendingTotals` and `spendingHistory`; both take an optional `since`. The summary is a `GROUP BY type` with a separate `COUNT` of `amount < 0` spend rows so the page count matches the log.

### Rotation automation (idea only — not built)

The operator wants the bot to eventually show only 8 items, hide the rest, and pick 4 of those 8 for a random discount, instead of staff bundling items by hand. **Not implemented** and not part of this change; it would replace or sit on top of `store-rotations`, so revisit it only when the operator asks.

## Key decisions

- **Node 26.13 LTS portable** in `.tools/node` (no admin install, no system changes).
- **discord.js 14.27**, ESM (`"type": "module"`).
- **SQLite via `node:sqlite`** — built in, no native build step, works on Alpine ARM. Do not swap in `better-sqlite3` (needs a compiler in the image).
- **Unified CommandContext** so commands are written once for slash + prefix.
- **The typing indicator lives in `run-command.js`, not in each command.** `ctx.typing()` sends `channel.sendTyping()` for prefix contexts and does nothing for slash contexts (which use Discord's native "thinking…" via `ctx.defer()`). It runs after the guild/owner/permission/cooldown gates and before `command.execute`, so a refusal stays silent. Discord drops the indicator after ten seconds, so `run-command.js` re-sends it every 8s while a slow command runs (AI summaries) and clears the timer in `finally`. A failed `sendTyping` is swallowed so it cannot block the command, but it is logged at **warn** (`[context] Could not show the typing indicator: …`) because a silent failure looks exactly like an indicator that never rendered.
- **The running commit is visible from chat.** `/botinfo` shows a **Build** field and the boot log prints `Build <hash> (<date>)`. `lib/build-info.js` asks `git rev-parse` first, because in git mode the startup pull moves `.git` forward; `build.json` is the fallback for a plain zip host with no `.git` (plain `bot.zip` embeds it, `bot-git.zip` deliberately does not). This also settled why panel restarts appeared to do nothing: the panel identifier (`#10e3e7fb`) is a server id, not a release.
- **Greeting config lives in `guild_settings`** (`birthday_channel_id`, `birthday_message`, `birthday_gif_url`) and deliveries in `birthday_greetings`. New columns are applied with `ALTER TABLE` from `applyMigrations()` in `lib/db.js`, because `CREATE TABLE IF NOT EXISTS` does not upgrade an existing file.
- **Greeting text is a template, not code.** Placeholders are substituted with a regex; unknown placeholders are left literal and surfaced to the admin instead of being silently dropped.
- **Time zones are per member.** The override lives in `birthdays.timezone`; the old guild-wide value is kept as the fallback so servers that already configured it keep working. Resolution order is member → guild default → `TIMEZONE` env.
- **Names resolve over REST, not just the cache.** `displayName()` and the greeting path fetch the user/member when Discord's cache is cold, which is the normal state right after a restart. Without that, `/birthday list` printed raw `<@id>` mentions, which render as a stray `@` inside Arabic names (seen in production on 2026-10-30).
- **`send` is a preview, not a delivery.** It intentionally skips the `birthday_greetings` claim so testing the template cannot cancel the real greeting.
- **Docker** for deployment: `node:24-alpine`, non-root `node` user, `restart: always`, named volume `bot-data` at `/app/data`.
- **Free panel hosting (Wispbyte) over Oracle Cloud.** The operator will not put a card on file, which rules out Oracle and GCP. Wispbyte was chosen over Raven Host on **track record, not specs**: it is three years old with 350k+ users, a public status page and an independent review history, whereas Raven Host launched in 2026, has no third-party reviews, and its own pages disagree on the free tier (45% CPU / 512 MB / 5 GB vs 100% CPU / 1.5 GB / 10 GB). Disk size was not a factor — the whole database is kilobytes.
- **`src/boot.js` is the entry point everywhere.** A version guard must run *before* `src/index.js` is linked, or `node:sqlite` fails with an unhelpful "Cannot find module". `boot.js` imports `node:sqlite` inside a `try`, then dynamically imports the bot. `start.bat`, `dev.bat` and `npm start` all use it; `node src/index.js` still works directly.
- **`node:sqlite` needs Node 22.5+, and the flag until 23.4.** Panels ship older images, so `lib/runtime.js` decides whether to tell the operator to upgrade or to add `--experimental-sqlite`, rather than printing a raw module error.
- **AI is provider-agnostic through one OpenAI-compatible endpoint**, configured entirely in `.env` (`AI_API_KEY`, `AI_BASE_URL`, `AI_MODEL`, `AI_THINKING`, `AI_MAX_INPUT_CHARS`). Default is Google's compatibility layer with `gemini-3.5-flash-lite` (the free-tier model; `gemini-3.6-flash` can answer 429 quota exceeded on a free key); OpenAI, OpenRouter, Groq, DeepSeek and local servers work unchanged. DeepSeek needs `AI_BASE_URL=https://api.deepseek.com`, `AI_MODEL=deepseek-flash` and `AI_THINKING=off`. No provider SDK, no lock-in, and `fetch` is the only dependency.
  **Models expire under you.** Google retired `gemini-2.5-flash` for new keys in 2026 and now answers `404 no longer available to new users`; Google's newest key format is `AQ.…` and the old `AIza…` keys are being shut down. The 404 hint therefore quotes the provider's own message (it names the replacement model) instead of printing a generic "not found".
- **Summaries read Discord history live instead of storing messages.** A local archive would need a full retention policy, disk on a 512 MB panel, and would duplicate data the user did not ask to keep. Discord already has the history; the cost is a `fetch` loop bounded by a 3,000-message cap.
- **The export is HTML, not PDF.** Arabic PDF generation needs an embedded font and shaping (HarfBuzz), which is a native dependency and a whole failure mode; every browser prints HTML to PDF with correct Arabic. The report is delivered as one self-contained file that also opens readably on a phone.
- **Readability beats literal transcripts.** Members are shown by nickname, never by handle, and Latin names are transliterated into Arabic script when the report is Arabic: a report a moderator has to decode is not a report. Section labels are localized from the body text rather than a guild setting, because one server can have Arabic and English channels.
- **Saved reports keep the structured JSON body.** Exporting must not depend on the model still being reachable, and must not produce a *different* report than the one the team approved.
- **Keyword alerts are a server-wide moderation feed, not personal subscriptions.** The first version DMed each subscriber; a real report of a keyword that "never arrived" showed the failure mode is invisible (closed DMs, no retry, no record) and that a per-member list is the wrong shape for a moderation tool. One shared list plus one channel is verifiable with `/watch test`, survives members leaving, and makes "who added this?" answerable via `created_by`. Rate limiting moved from per-user to per-guild because the destination is now shared.
- **Tasks/to-do management was deliberately left out.** The user marked it optional; automatic action-item extraction (`kind:tasks`) already produces the useful part of a to-do list without a second, half-used scheduling feature. Revisit only if asked.
- **Summary depth is a prompt and budget decision, not a model-tier decision.** The first version asked for "2-3 sentences" with only 8 topics and 2,200 output tokens, which read thin; the middle version over-corrected to every distinct point with 4–8 sentences and 700–1,200 words. The current balance keeps the wide caps and the "every point" instruction but shortens the prose to 2–3 sentences per topic and 300–500 words per day, which matches the SummaryBot samples without dropping sections. `max_tokens` stays 4096 with a 180s timeout so JSON is never cut off; no paid key is required for that.
- **Automatic reports are one schedule per channel with two cadences, not two commands.** The user asked for both an interval and a fixed daily time; `mode` in the row carries which one, so `/autoreport set` is the only entry point and there is no ambiguity about which schedule wins. A channel either has a schedule or does not.
- **Scheduled reports reuse the manual pipeline instead of a second implementation.** `produceSummary`/`reportPayloads`/`exportPayload` live in `services/report-runner.js`; the command and the scheduler are thin callers. A scheduled report and a manual one are therefore byte-identical in shape, and a fix to one is a fix to both.
- **The export button is global, not a per-message collector.** A collector ties the button to the process that posted the message: it expires (five minutes) and it dies on restart. A scheduled report is read hours later, so its button was dead on arrival and Discord answered "The application didn't respond in time". Routing `summary:export:<id>` from `interactionCreate` costs one `if`, needs no state, and survives restarts because the report body is already in SQLite.
- **An empty model answer is a skipped report, not a message.** A report with no topics, decisions, tasks, questions or quotes says nothing, and posting it as a heading plus a button reads as a broken bot. `isEmptySummary` turns it into `data: null` with a reason, and the scheduler treats it like an empty window: log, consume the window, send nothing.
- **A schedule needs a management channel before it can be created.** The alternative — delivering into the channel being summarized — is exactly the behavior `/summary` exists to prevent, so the command refuses rather than quietly doing the wrong thing.
- **The scheduler marks the run before posting.** If Discord rejects the message, the window is still consumed; otherwise the next tick would re-read the same messages and bill the model twice for a failure the user may never see.
- **Interval schedules survive downtime; the window is capped at 7 days.** A boot tick runs immediately, so a report that came due while the process was stopped is delivered with a bounded window instead of being silently lost or summarizing a month of history in one call.
- **Command aliases are a word-to-command row, not generated commands.** The operator wanted `مسح 100` instead of `:-clear 100`. Creating a command per alias would mean re-registering slash commands and a command map that mutates at runtime; one row in `command_aliases` plus a first-word lookup in `messageCreate` gives the same result while permissions, cooldowns and errors stay the real command's. A side benefit: `:-مسح 100` also works, because the prefix path falls back to the table when the name is not a command.
- **An alias stays quiet when the member could not run the command.** `canRunAlias` checks the command's own `permissions`/`ownerOnly` before dispatch, and also accepts a `/perm grant` for that command (the grant follows the command, so the alias and `:-name` agree). Otherwise anyone typing a sentence that starts with the trigger word would get a public "Missing permissions" from the bot, which is worse than the message being ignored. The prefixed form still reports the refusal, because there the member explicitly invoked a command.
- **A real command always beats an alias.** `runAliasCommand` ignores the alias when the first word is a command or built-in alias, so shipping a command named like an old shortcut cannot have its messages swallowed. `add` also refuses command names, built-in aliases, `alias` itself, and multi-word triggers (everything after the trigger is arguments).
- **Alias triggers use the same normalization as keyword alerts.** Case, Arabic diacritics and alef/ya/ta-marbuta variants are folded, so `مُسح` and `مسح` are one alias. The function moved to `lib/text.js` and `watch.js` re-exports it, keeping existing callers unchanged.
- **Exile is roles with per-role exceptions, not timed jails.** The operator asked for one main level plus ten severities and manual release; the number therefore selects a role and nothing else. Adding durations would create a second, invisible state (a timer) that the role list could not explain.
- **One active exile row, enforced by the database.** A partial unique index on `(guild_id, user_id) WHERE released_at IS NULL` makes "two active exiles" impossible even if two commands race; changing a level updates the same row instead of stacking history.
- **A separate `exile_setups` marker.** A role set up with no exceptions stores zero `exile_channels` rows, so the presence of channel rows cannot mean "configured". The marker is what lets `/exile` refuse a mapped-but-unconfigured role instead of silently doing nothing.
- **Administrator is refused on both sides.** A role with Administrator ignores channel overwrites, and a member with Administrator ignores the role too. Accepting either would produce a successful reply with no effect, which is worse than a clear refusal.
- **Categories are neutral, exceptions are allowed.** Discord resolves a channel overwrite above its category. Denying the category while explicitly allowing the exception keeps the exception visible; clearing the bot's own category deny keeps it findable without granting the whole category.
- **Setup is idempotent and reports partial failure.** Hundreds of overwrite edits can hit rate limits or a channel the bot cannot manage. Skipping matching overwrites makes re-running cheap, and listing failed channels lets the admin fix the cause and retry rather than believing a false success.
- **New channels are covered by an event, not a sweep.** `channelCreate` applies every configured role immediately, which closes the obvious loophole (create a channel to talk to the exiled member) without a background job that would need its own schedule and rate-limit budget.
- **Release checks the role, then the record.** Marking the row released while `roles.remove` failed would make `/exile-list` lie. The row is only released after the member no longer holds the role.
- **The all-access role is removed before the exile role is assigned.** Its View
  Channel allow is server-wide, so no channel overwrite can beat it. Treating its
  removal as a prerequisite (and refusing when the bot cannot manage it) prevents a
  "successful" exile that still sees everything; restoring it on a failed assignment
  prevents collateral damage.
- **Leaving the server releases automatically.** Roles vanish with the member, so keeping an active row would leave a permanent ghost in `/exile-list` and in the audit channel. `guildMemberRemove` closes the record with an automatic reason.
- **The profile card is a canvas render, not an embed.** The operator supplied the artwork and asked for the exact layout; a generated PNG is the only way to place values inside its panels. `@napi-rs/canvas` ships prebuilt binaries (no compiler in the Docker image, works on Alpine ARM), and the template plus fonts live in `assets/profile/` so the card is identical on every host.
- **Editing is a separate, grantable command.** `/profile` stays open to everyone, while `/profile-edit` requires **Manage Server**. `/perm grant` already existed for exactly this shape, so an editor role can be delegated without handing out Discord permissions. Coin editing is its own separate grantable command, `/coin-edit`, so coin grants/cuts can be delegated independently and every one is logged in the economy log channel.
- **Punishment dedupe reads live state, not a new table.** Mute role presence, `member.isCommunicationDisabled()`, an active exile row and Discord's idempotent ban endpoint already say whether the punishment is still in force; a second "last punished" table could disagree with reality after a manual change. The pre-ban `bans.fetch` is the one extra call, and it is only needed because the ban endpoint succeeds on an already-banned user.
- **Only exiles can be backfilled.** Mutes, timeouts, kicks and bans have no history table (the bot never stored them), so the one-time import is limited to `exiles`, at each row's level value (`main` 0; levels 1–9 their number; level 10 = 70). `/exile` runs the import first, which is the only ordering that avoids counting a new row twice.
- **Raw punishment points are stored, not the displayed count.** `punish_mini` keeps the remainder, so `13` becomes one punishment now and the next one after two more events, and staff can correct the count without losing history.
- **A locked channel still accepts reactions.** Locking exists to stop new messages, and AddReactions was only in the first version's deny list; the operator asked for reactions to keep working on messages already posted. `AddReactions` was removed from `TEXT_LOCK_PERMISSIONS` but kept in `TEXT_RESTORE_PERMISSIONS`, so `/unlock` repairs a channel locked by the older build and a repeated `/lock` does the same in place without dropping the lock.
- **Locking is a saved snapshot, not a fixed deny/allow pair.** `/unlock` has to put back *that* channel's permissions, not blindly allow `@everyone`: a read-only channel must stay read-only, and a channel with a custom `SendMessages` allow must get it back. `lockChannel()` therefore writes the current `@everyone` allow/deny bits to `channel_locks` before the first edit and `unlockChannel()` replays only the lock bits from them; every other permission is never touched. Locking twice is a no-op so the snapshot cannot be replaced by the deny state it just wrote.
- **A channel locked by hand is reported as locked, not snapshotted.** If the bot has no row and every lock permission is already denied, `/lock` answers **Already locked** without writing anything, so a later `/unlock` opens it instead of restoring the manual lock. A missing row on unlock clears the lock bits and says the earlier state was unknown.
- **Categories are refused.** Denying `SendMessages` on a category silently changes every child channel at once and mixes voice and text rules; the reply points at the children instead. Threads are refused for a mechanical reason: `ThreadChannel` in discord.js has no overwrite manager, and a thread follows its parent, so `/lock` in a thread tells the moderator to lock the parent.
- **Replies are plain Arabic text, not embeds.** The operator wants short answers and a fully Arabic bot. A translation dictionary was rejected: the server has one language, so a second lookup table would add a file to edit for every command and a way for keys to drift. Instead `src/lib/replies.js` renders `✅ **عنوان**` plus one optional line, and the Arabic lives next to the logic it explains. The icon replaces the embed colour, so tone survives. Commands that are really tables (`/help`, `/store`, `/coin-log`, `/exile-list`, `/perm list`, `/store-config list`) keep their embeds until a text layout is approved. Command names, aliases and `usage` stay English, because the prefix parser and slash names are Latin; descriptions and options are Arabic. `RLM` (`\u200F`) is exported for lines that mix Arabic with a mention, id or number, and every mixed line was checked for reordering — the failure mode is visual, so it needs eyes, not tests.
- **The coin economy stays in this bot.** The study (an Arabic PDF the operator supplied, "دراسة تطوير اقتصاد عملة البرج") assumed the coin would be handed to the Vex economy in **E Bot**; the operator changed course after seeing that this bot already owns the balance (`profiles.coins`), the ledger (`coin_transactions`), the store and the level pipeline. Splitting the balance across two bots would mean one authoritative copy, one mirror, and a reconciliation job for a benefit nobody asked for. "بوت عماد" in the study means E Bot, and "11/10" means this bot.
- **Economy work starts with measurement, not mechanics.** Phase 0 is `/economy` + a public log + a monthly card; minting rates, caps, a floor price or a market must wait until minted/burned numbers exist for at least one full month. Building a sink before knowing the source is how a currency gets a second, unrelated balance.
- **The mint rate is uncapped on purpose, and any future cap must be a cutover.** 5 points → 1 XP, 100 XP → 1 level, 10 coins per level (plus 25 at every fifth level) is **about 1 coin per 50 linked Vex+Nightmare points**, with no ceiling. `profiles.level_coins_paid` is the ratchet that says what has already been paid, so introducing a cap must pay new levels under the new rule from a chosen level onward. Recomputing `level_coins_paid` from scratch would retroactively change every balance and every purchase.
- **`/coins` still has no transfer law.** There is no weekly cap, no account-age check and (before this change) no public record. The public log now makes transfers **visible**, which is the measurement half; a cap is a product decision that belongs with the Phase 1 numbers, and it must land in `transferCoins` (the single write path) rather than in the command.
- **Escrow exists now, as a signed movement.** An auction hold deducts from `profiles.coins` and writes an `auction_hold` row, so the coins are genuinely unavailable; an outbid writes `auction_release`. Treating the hold as a burn and the release as a refund keeps `/economy` self-correcting instead of inventing a third balance column that could drift from `profiles.coins`. A future contract system should reuse this pair rather than add a second escrow table.

## Known issues / caveats

1. **Invite permissions bug (fixed in docs).** The original invite link granted only View Channel, Send Messages, Read Message History, Send Messages in Threads. It was missing **Embed Links**, **Manage Roles** and (for `/clear`) **Manage Messages**. The corrected permissions integer is `275146697792`. Verify the bot has been re-invited.
2. **Docker image is untested locally** — Docker is not installed on this PC. The Node app is tested; the first image build happens on the server.
3. **`.env` currently has** `CLIENT_ID=1558788065873371138`, `PREFIX=:-`, `TIMEZONE=UTC`, `LOG_LEVEL=info`. The token is filled in locally and must never be committed.
4. **The repo is on GitHub.** <https://github.com/minoooooooooooo/tower-bot> — public, `main`. Git + `gh` are installed and authenticated (browser flow, no token in any file). See `deploy-github.md`.
5. **`{age}` is `0` without a birth year.** `/birthday set` accepts a year optionally; members who skip it show `0` wherever the template uses `{age}` (2026-10-31 change, so sentences never read blank).
6. **GIF links must be direct media URLs.** Tenor/Giphy page links do not render as embed images. The `/birthday message` preview shows the result immediately, so a wrong link is caught before a birthday.
7. **Schema upgrades are automatic.** `lib/db.js` runs `ALTER TABLE` for new `guild_settings` columns, `birthdays.timezone` and `profiles.show_birthday` on startup, so an existing `data/bot.db` (or the Docker volume) upgrades in place. Tested against a pre-feature database.
8. **Time zones need a birthday row first.** `/birthday timezone` refuses members who have not run `/birthday set` yet; there is no separate user-settings table.
9. **Panel hosts are not verified yet.** The Wispbyte image's Node version and disk persistence are unknown until the first deploy. `docs/deploy-panel.md` has a restart test for the disk and the boot guard covers the Node version. Raven Host's advertised specs are unconfirmed and inconsistent across its own pages.
10. **Free panel caveat: log in every two weeks** or Wispbyte stops the server. If it stops, birthdays are missed for that window — the scheduler keys everything to the current local date, so missed days are skipped, not backfilled.
11. **`package.bat` used Windows zip separators (fixed 2026-10-30).** The old script used `Compress-Archive`, which stores entries as `src\boot.js`; extracting on Linux created files literally named that, so no `src/` directory existed and the panel reported "Missing Main File". `scripts/package.ps1` now builds entries through `ZipArchive.CreateEntryFromFile` with `/` separators and aborts if any entry contains a backslash. **Any `dist/bot.zip` built before this fix is unusable on Linux hosts.** The stray `src\*` / `docs\*` entries already extracted on Wispbyte cannot be deleted there ("One or more filenames are invalid" — the panel rejects backslashes on delete) and do not need to be: they are ordinary oddly-named files and coexist with a real `src/` directory.
12. **A silent gateway failure used to be invisible (fixed 2026-10-31).** `client.login()` resolves only after Discord's READY packet, so if the host cannot reach `gateway.discord.gg:443` the process logs "Loaded N commands" and then nothing — no error, bot offline, console looks healthy. `src/index.js` now logs `Connecting to the Discord gateway...`, watches shard events (`shardError`, `shardDisconnect`, `shardReconnecting`, `invalidated`), fails an attempt after 60s with the ws state, and **retries forever** with backoff capped at 60s, so a host network blip heals without a manual restart. On the first failure it also runs `src/lib/net-check.js`, which probes DNS → TCP → TLS → HTTPS against Discord and logs one line per layer for support tickets. Invalid token and disallowed intents still exit immediately — no retry fixes those.
   **Real incident:** on Wispbyte node `FREE-EU-RO-15` the container reached GitHub (`git pull`) and npm, but every gateway attempt ended with `ws=CLOSED, ping=NaN` and no shard error, while the same token returned HTTP 200 from another machine. The probe found DNS, TCP and TLS all healthy but `https://discord.com/api/v10/gateway` returning **HTTP 429** — a per-IP rate limit/block on a shared node IP, not a code or credential problem. The probe also reports `retry-after`, `x-ratelimit-scope`, `x-ratelimit-global` and the first 160 characters of the body, because `error code: 1015` (Cloudflare block) and Discord's own `You are being rate limited` need different tickets.
13. **`-IncludeGit` exists for hosts that cannot clone.** `scripts/package.ps1 -IncludeGit` produces `dist/bot-git.zip` (code + `.git/`, ~190 KB). Used on Wispbyte because the install script needs an empty directory and the stray files from #11 refuse to be deleted, so `Reinstall` can never clone. With `.git/` present the egg's `AUTO_UPDATE` command (visible in the console as `Already up to date.`) pulls normally.

## Next steps

- [x] **Enable the admin panel on Wispbyte:** `PANEL_PASSWORD` added to `/home/container/.env` on 2026-12-19, server restarted on build `1ce03e4`; `/admin` login, overview and all eight `GET /api/panel/*` endpoints verified through the tunnel. Note the Wispbyte Files editor does open `.env` (no SFTP needed). First live load exposed `guild.iconURL({ size: 96 })` throwing (discord.js only allows powers of two); fixed to `128` in `1ce03e4`.
- [ ] Confirm the bot was re-invited with permissions `275146697792` (includes **Manage Messages** for `/clear`).
- [ ] Restart `start.bat` and confirm `Loaded 57 command(s)` and `Registered 57 slash command(s)`.
- [ ] Create a `Birthday` role, drag the bot's role above it, run `/birthday role @Birthday`.
- [ ] Set the real fallback time zone: `/birthday timezone default:true <IANA zone>`, then have members run `/birthday timezone <IANA zone>` for their own.
- [ ] Pick a greeting channel with `/birthday channel #birthdays` and confirm it has Send Messages + Embed Links.
- [ ] Preview a custom greeting with `/birthday message text:"..." gif:<direct-url>`; `reset:true` restores the default.
- [ ] Test the template immediately with `/birthday send @member`; confirm the later automatic greeting still posts.
- [ ] Test end to end: `/birthday set <today's month> <today's day>` should grant the role and post one greeting within a second; running it again must not post a second greeting; `/birthday remove` should revoke the role.
- [ ] Test admin flows: `/birthday set user:@member month:... day:...` and `/birthday timezone user:@member zone:...` as an admin, then confirm a non-admin gets "Missing permissions" when targeting someone else.
- [ ] Test moderation: `:-clear 10` in a scratch channel, then `:-clear 5 @member`; confirm older-than-14-days messages are skipped and reported, and that a member without Manage Messages is refused.
- [ ] **Set up exile:** create 11 roles (`Exile Main`, `Exile 1` … `Exile 10`), drag the bot's role above all of them, then run `/exile-setup role:@Exile1 except:#exile-1` for each role (different exceptions per level if wanted).
- [ ] Map every level with `/exile-role set level:<main|1-10> role:@Role`, then `/exile-role list` to confirm all eleven and no `⚠️ not set up`.
- [ ] Test on an alt: `/exile user:@alt` (main) and `/exile user:@alt level:3 reason:test`; the alt should see only that level's exceptions, and their other roles must be untouched. Confirm `/exile-list` and `/exile-log` show the action, and that re-running `/exile` at the same level says "Already exiled".
- [ ] Create a channel and confirm the exiled alt cannot see it; delete an exception channel and confirm `/exile-setup` can be re-run cleanly. Then `/exile-release user:@alt` and confirm the alt sees the server again while the audit row remains.
- [ ] Confirm a role with **Administrator** and a member with **Administrator** are both refused, and that a non-admin gets "Missing permissions" on every exile command.
- [ ] **Set up the graveyard:** create a graveyard role (e.g. `Dead`), drag the bot's role above it, then run `/graveyard-setup role:@Dead channel:#tickets`; the bot posts the revive button panel in that channel automatically (5 coins, debt if short).
- [ ] Test the graveyard on an alt: confirm the alt sees only the ticket channel, a newly created channel is hidden automatically from the role, `/graveyard-list` shows buried members, `/graveyard-revive user:@alt reason:test` restores visibility (and the server-wide access role if it was removed). Confirm an inactive account (no messages/voice/presence for more than a week, with `activity_meta.tracking_since` at least a week old) gets the role on the next 30-minute tick, a member currently online is not buried, and a revived member is not re-buried for a full week. Do not run with a live production database until you have backed up `data/bot.db`.
- [x] Deploy to Wispbyte per `docs/deploy-panel.md` — **done 2026-10-30**, Node 26.12.1, all 5 slash commands registered instantly.
- [ ] First-deploy checks: restart the server and confirm `data/bot.db` survives (the panel guide's restart test). Node version is confirmed good.
- [ ] **Check `TIMEZONE`.** The operator's clock is UTC+3 (console shows 15:48 local / 12:48 UTC). If `.env` still says `Asia/Manila` from the template, greetings fire 5 hours early. Fix with `/birthday timezone default:true zone:<IANA>` or by editing `.env`.
- [ ] Download `data/bot.db` once the first birthdays are saved, and keep it outside the host.
- [ ] Finish the deploy checks before changing anything else: restart test (`data/bot.db` survives), default time zone, birthday role + channel.
- [x] **GitHub auto-deploy is live** (2026-10-31). Code reaches the host by `git pull` on Restart; nothing is uploaded. See `deploy-github.md` for the fields and `recreate-server.md` for how the server was rebuilt.
- [ ] **Fix the two rows dated 31 October 2026** left behind by testing: user `492043876538908692` should be `month:4 day:6 year:2003`, and user `758686823437697044` needs its real date. As stored, both look like birthdays on every 31 October with age 0.
- [ ] **Give user `1271481754779389983` a time zone** (it is null, so it shows the ⚠️ marker) and re-set `758686823437697044`, whose zone is stored lowercase as `asia/amman`.
- [ ] **Take a fresh `bot.db` backup** now that 25 birthdays exist — stop the server first, then download, then verify the count.
- [ ] Try the alias feature after the next restart: `/alias add مسح clear`, then type `مسح 5` in a scratch channel as a moderator (it should delete 5), and as a member without Manage Messages (it should do nothing and the message should stay). `:-alias list` shows it, `:-alias remove مسح` stops it.
- [ ] **Set up the reports feature on the host:** add `AI_API_KEY` (and optionally `AI_MODEL` / `AI_BASE_URL`) to the panel environment, restart, then run `/summary channel channel:#management`.
- [ ] Test `/summary run channel:#general hours:24` (expect the report in the management channel, not in `#general`), then `/summary run channel:#general kind:Action items`, then a targeted one with `prompt:"..."`.
- [ ] Test the export: press **Export as HTML** under a report (or `/summary export`), open the file, check Arabic direction if the channel is Arabic, and print it to PDF once.
- [ ] Test alerts end to end: `/watch channel channel:#mod-log` (or any channel), then `/watch add keyword:<a word you can post>`, post it from an alt or ask a member, and confirm one alert in that channel with a working jump link. Run `/watch test` and confirm the sample appears. Then remove the channel or the bot's Send Messages permission and confirm chat still works and `/watch list` warns.
- [ ] Add a few real terms with `/glossary add` so summaries stop guessing at server vocabulary.
- [ ] Test automatic reports: `/autoreport set channel:#general every:6h`, then `list` to confirm the next run, then force one by waiting or by lowering the interval to `15m` temporarily. Also confirm `/autoreport set channel:#general time:09:00` fires once per day at 09:00 in the server time zone, that a silent channel produces no empty report, and that `pause`/`resume`/`remove` behave.
- [ ] After the next restart, test activity stats: send a few messages, join and leave a voice channel, then run `/serverstats`, `/top`, `/topchannels`, `/compare` and `/lastseen`. Voice tracking uses the non-privileged `GuildVoiceStates` intent, so no portal toggle is needed. On `/top`, press **Next**/**Last** to reach ranks 11–20 and beyond, try `:-top 5` and `/top per_page:25`, and confirm the buttons disappear after 10 minutes.
- [ ] Run `/backfill start` once, watch `/backfill status` until it finishes, then check `/serverstats` shows an older **Messages since** date and the same **Voice since** date, and the message totals stop changing after a second start. Use `/backfill cancel` once mid-run and confirm the next start resumes instead of double-counting; a restart during the import should resume the same way.
- [ ] Run `/backfill audit` after the import and compare its **Human · importable** field with **Imported by backfill**; they should match. Use the **Bots / webhooks** and **Live window · human** fields to explain any gap against Discord search.
- [ ] Test emoji stats: use a few custom emojis in ordinary text and in emoji-only messages, then run `/topemojis` and `/topemojis order:least period:7d`; confirm the standalone and in-message counts add up, an unused emoji appears with 0 in the least view, the pager reaches page 2, and `:-emojis least week` works. Run `/emojibackfill start`, watch `/emojibackfill status` until complete, then confirm `/topemojis period:all` totals stop changing on a second start. Cancel one run mid-way and confirm the next start resumes without double-counting.
- [ ] **Set up tickets:** create a `#tickets` category, a `#ticket-logs` channel, a `#tickets` panel channel, optionally a `#complaints` panel channel, and optionally one category per complaint rank. Run `/ticket panel add key:support label:"Support desk" channel:#tickets title:"Need help?" description:"Choose an option" color:#5865f2 footer:"We reply fast"`. Then run `/ticket panel add key:complaints label:Complaints channel:#complaints title:"Complaint against administration" color:#ed4245`, and add buttons to it with `/ticket button add key:complaint-submod label:"Complaint against sub-mod" panel:complaints category:#complaints-submod ping_roles:@Admins emoji:🛡️ style:danger`, plus `complaint-mod` and `complaint-owner`. Add the normal support button with `/ticket button add key:help label:Help panel:support category:#tickets support_roles:@Support ping_roles:@Mods log_channel:#ticket-logs emoji:🎫 style:primary`.
- [ ] Confirm each panel shows only its own buttons and its own title, description, color, footer and image/thumbnail, and `/ticket panel list` shows both panels plus their buttons. Press a button from each panel on an alt and confirm it opens in that button's own category and pings only its roles. Claim, close with a reason, and verify the transcript HTML lands in the log channel and the channel is deleted; test a button without a log to confirm it archives instead, then Reopen it. Try a second ticket of the same button to confirm `max_open` refuses it. Run `/ticket button edit key:help panel:complaints` and confirm both posted panels refresh and the button moves; move it back. Run `/ticket panel edit key:complaints title:"..."` and confirm that panel refreshes in place. Delete a scratch panel with `/ticket panel remove key:...` and type `confirm` when asked, then confirm its buttons go with it while the other panel stays. Confirm the default types removed on upgrade are not recreated after a restart.
- [x] **Last-activity command** (`/lastseen`) — last active, last message, message count, voice time, first message and join date.
- [x] **Profile cards** (`/profile`, `/profile-edit`) — 2026-11-06. Avatar, title, rank, level, nightmare/vex, punishments, good behavior and XP bar on the supplied artwork.
- [x] **Member status panel** (`/profile`) — 2026-11-07. Lower-left panel: presence dot/custom status/activity, message and voice totals, joined/account dates, last seen, top-role pills, and the opt-in birthday/age/time-zone block. `/birthday show` controls the block per member.
- [ ] After the next restart (which must run `npm install` for `@napi-rs/canvas`), run `/profile` and confirm the image arrives with the avatar, name, status panel and an empty rank. Run `/profile-edit @member title:The Keeper nightmare:10 vex:5 punishment:7 behavior:3`, then `/profile @member` and check every panel and the XP bar.
- [ ] Check the status panel on a real member: online/idle/DND/offline dot, custom status, current game, message count, voice time, joined/created dates, last seen, and the top-role pills. Then set a birthday and confirm the date, age and effective time zone. Run `/birthday show visible:false`, re-render, and confirm the block says `Hidden by member`; restore it with `visible:true`.
- [ ] Test the automatic points on an alt: mute (+1), a second mute while still muted (+0), timeout (+1), extending it (+0), unmute, mute again (+1), kick (+1), ban (+1), re-ban (+0). For exile, check `main` (+0), then level 3 (+3), then level 6 (+3 more, total 6), then back to `main` (+0), then level 10 (+64 more, total 70). Confirm `/profile` shows `floor(mini / 7)`.
- [ ] Confirm `/perm grant @Role profile-edit` lets that role edit without **Manage Server**, and that an ordinary member cannot run `/profile-edit`.
- [ ] Test backgrounds: as a low-level member run `/background` and confirm locked designs are marked, `set 15` is refused, and crossing a tier level equips the new free design without running `set` (re-check `/profile` shows Ember at level 5 and Verdant at level 10). Confirm `set default` stays Classic after the next unlock, and `set` on a paid design says purchasing is not enabled. As a level-50 member run `/background custom` with an image, confirm the card uses it and the file exists under `data/profile-backgrounds/<guild>/<user>.jpg`, then `/background reset` removes it. Confirm an admin with **Manage Server** can reset someone else, and that restarting the bot keeps all wallpapers (they live in `data/`, which is preserved on deploy). If real tier art is added under `assets/profile/backgrounds/`, set that entry's `artMode` to `template` (whole card) or `wallpaper` (raw picture) and confirm it overrides the generated palette. If `data/backgrounds.json` is used, confirm the override levels appear after a restart.
- [ ] Confirm the linked-points links at boot: the console prints `E Bot 1 Vex link enabled → channel …` and, when configured, `Al-Kabus nightmare link enabled → channel …` (a missing id prints a disabled warning). Run `/profile` for a member with E Bot 1 Vex and confirm **VEX POINTS** is higher than the staff-entered value and the rank matches. The bot needs **View Channel** + **Read Message History** in that channel. Set `NIGHTMARE_CHANNEL_ID` only if Al-Kabus posts in a different channel, and `NIGHTMARE_BOT_ID` to enable the nightmare link.
- [ ] After the next restart, run `/rank` and confirm it orders members by level with Vex and Nightmare points. Check the pager reaches pages 2+ and that `/rank per_page:25`, `:-rank`, and `:-levels 5` all reach the level board.
- [ ] Run a slow prefix command (`:-profile`, `:-color`, `:-top`) and confirm **bot is typing…** appears while it works and vanishes with the reply. Confirm a command refused by cooldown or permissions shows no typing. Check `/botinfo`'s **Build** field against the commit the host actually pulled (the console shows the `git pull` range); a failing typing call now logs `[context] Could not show the typing indicator: …`.
- [ ] Ask the user for the next batch of commands (games were mentioned).
- [ ] **Enable the Server Members and Presence intents in the Discord Developer Portal** before the next restart. The bot requests `GuildMembers` for welcome cards and `GuildPresences` for the profile status panel; without both portal toggles Discord refuses the login (`Used disallowed intents`) and the bot stays offline until they are enabled.
- [ ] After that restart: `/welcome channel #welcome`, then `/welcome test` to see each of the six styles, then join with an alt (or ask a member to rejoin) to confirm `guildMemberAdd` fires.
- [ ] Decide whether `poster` should use a custom banner. It currently falls back banner → splash → icon, so it works with no setup.
- [ ] Test `/nickname` and `/role` on an alt: rename yourself, reset with an empty name, and confirm a member without **Manage Nicknames** is refused when targeting someone else. As staff, try `:-role @Role` (toggle), `:-role +@Role`, `:-role -@Role`, `:-role @member +@Role`, and `:-role all +@Role` / `:-role bots -@Role`; confirm the bot's highest role sits above the role and the members, and that the bulk summary counts match.
- [ ] **Tower Control Center:** push this commit, restart Wispbyte, then add `TCC_URL` and `TCC_AGENT_SECRET` (the site owner's exact values) to the host `.env` and restart again. Confirm the console prints `[tcc] Tower Control Center agent started`.
- [ ] Confirm the website shows the bot online, then test one read command (member lookup or stats) and one write command (send an embed) before trusting the rest. Only enable TCC if you trust the site owner: it can write files, deploy, restore the database and restart the bot. See `docs/tcc.md`.
- [ ] If the close button still feels slow after this deploy, read the `[ticket] transcript` timing line in the console; the rename is already skipped when Discord rate-limits it.
- [ ] **Set up the economy surfaces on the host:** restart so the new build pulls, then `/economy action:log channel:#coin-log` (or whatever the public log channel is) and `/economy action:report channel:#economy-reports`. Both channels need **View Channel**, **Send Messages** and **Embed Links**; the report channel also needs **Attach Files** or the monthly card will not upload. Leaving a channel empty simply turns that surface off.
- [ ] Run `/economy action:show period:month` as an admin and confirm the numbers look sane against `:-coin-log` totals; run it as a non-admin and confirm the refusal. Paste a small transfer and a store purchase in the log channel and confirm both appear there (not in `:-coin-log`'s channel, which is a separate view of the same ledger).
- [ ] Test `/economy action:post period:month` and confirm one card arrives in the report channel; then confirm the scheduler does not post the same month again after a restart (it is recorded in `economy_settings.last_report_month`).
- [ ] Decide the three open Phase 1 questions after the first month of numbers: who is the economy minister (who may change prices), which privileges the price floor applies to, and whether a price change needs a delay/cool-down before it takes effect. None of them are code yet.
- [ ] **Set up rentals on the host:** restart, then `/store-config rental-role role:@مستأجر` (create a role for it first and keep the bot's role above it) and confirm `/store-config list` shows the 10-coin weekly role and the per-item rent prices. `rent` defaults are already the intended ones.
- [ ] Rent one background/title and one role: confirm the coins are burned, the renter role appears, `/store owned` shows the deadline and a renew button, and renewing stacks 7 more days instead of resetting. Confirm the 2-day and 12-hour DMs at least once with a shortened deadline.
- [ ] Let one rental lapse (or force `expires_at` back on a test row) and confirm only the rented entitlement is revoked, the renter role drops when the last rental is gone, and the purchase stays in `/store owned` as expired.
- [ ] **Set up two or three Friday rotations** (3–4 items each) with `/store-config rotation-add` + `rotation-item`, run `/store-config rotation-pick`, and confirm `/store browse` shows the shelf, a discounted line and a discounted purchase. Leave one bundle current and confirm the next Friday tick picks a different one.
- [ ] **Check renting from the Activity:** open the store, pick a title or background and switch the sheet to **إيجار**; confirm the charge, the deadline and the renter role match the prefix `:-store buy <key> rent` path. Renew from the sheet (the action becomes **تجديد**) and confirm the deadline stacks. Confirm a rented background shows **تفعيل** plus a **تجديد** button, and that the Characters tab has no rent option.
- [ ] **Set up auctions on the host:** restart so the new build pulls, then `/auction channel channel:#auctions`. The bot needs **Send Messages**, **Embed Links**, **Read Message History** and **Manage Messages** there (it deletes bid messages and edits the pinned card).
- [ ] `/auction drop type:custom title:"..." description:"..." start:100 hours:12`; confirm the card is posted and pinned. Type `150` in the bid channel as an alt, expect the hold warning, then `تأكيد`; confirm the card, the bidder's balance and `/coin-log` (filter `auction`) all update.
- [ ] Bid from a second alt and confirm the first bidder's coins return; try a low bid, a self-bid, a bid above the balance and a bid on an item the member owns — all must be refused with the right line.
- [ ] Test a `catalog` background/title and a `character` lot: settlement should deliver automatically, the character should appear in the Activity collection, and a title should be visibly applied. Test one `custom` lot and finish it with `/auction deliver`. Use `/auction refund` on a paid custom lot that cannot be delivered.
- [ ] Test the clock: `/auction close` (early close), `/auction cancel` (refund), a reserve above the top bid, and a bid inside the last 10 minutes (the card should show the extension). Restart the bot mid-lot and confirm the scheduler finishes a settlement and still closes the lot exactly once.
- [ ] Open the Store Activity during a live lot: the gold banner should show the countdown and the top bid; press **زايد**, enter a number, and confirm the balance, the banner and the bid-channel announcement all update.
- [ ] After the auction passes, push and **panel Restart**; the new tables are created by `applyMigrations` on the first boot.
- [ ] Try `/spending` (prefix `:-spending`) as yourself and confirm it matches the purchase/transfer lines in `:-coin-log`; try `period:7d` and the pager. Then check another member as a manager and confirm a non-manager is refused. A member with a refund should show the return subtracted from the total, not added to it. Also verify `/daily`, `/missions`, `/income`, `/guide` and the prefix forms (`:-محفظة`, `:-يومية`, `:-دخل`, `:-مهام`, `:-شرح`) after the `/محفظة` hub was removed.

### Arabic conversion batches

- [x] **Batch 1 (pilot):** shared reply layer, `run-command` errors, `services/moderation` refusals, and `lock`, `unlock`, `clear`, `kick`, `ban`, `unban`, `mute`, `unmute`, `timeout`, `untimeout` — replies, slash descriptions and audit reasons.
- [x] **Batch 2:** `nickname`, `role`, `perm`, `profile-edit`, `coins-config`, `store-config` — replies now text (the two lists keep Arabic embeds), slash descriptions/options Arabic, audit reasons Arabic.
- [x] **Batch 3:** the six exile commands plus `exile-list` — text replies, Arabic slash descriptions/options, Arabic audit reasons and log embed; `exile-role list` and `exile-list` keep Arabic embeds. `levelLabel` is Arabic and `formatDurationArabic` renders dual/plural spans.
- [x] **Batch 4:** general and activity - `help`, `ping`, `botinfo`, `avatar`, `banner`, `server-avatar`, `server-banner`, `profile`, `rank`, `coins`, `coin-log`, `store`, `background`, `color`/`colors`, `alias`, the stats commands (`top`, `topchannels`, `compare`, `serverstats`, `lastseen`, `topemojis`), `backfill`, `emojibackfill`. Replies are text except the tables (`help`, `rank`, `store`, `background`, `coin-log`, `alias`, `lastseen`, `compare`, `serverstats`, `top*`, backfill status) which keep Arabic embeds.
- [x] **Batch 5a:** `glossary` and `birthday` - text replies for every confirmation/refusal, Arabic embeds for the list/today/next/message-preview/overview tables, Arabic slash descriptions and options, and an Arabic default greeting plus Arabic placeholder descriptions.
- [x] **Batch 5b:** `watch` - text replies, Arabic keyword and ignored-channel tables, and the alert embed itself.
- [x] **Batch 5c:** `welcome` (card text + six Arabic styles), `ticket` (panels, buttons, transcript), `summary`/`autoreport` (report labels, export), `aiProblemHint`.
- [x] **Batch 6:** profile card labels and formatters (Arabic dates, age, last-seen, presence, voice time), the 61 background design names, the store-address announcement, the automatic exile-release log, the alias runner errors, the profile activity verbs, and the leftover English `birthday`/`unban`/`store` replies. `card.png` ships without baked labels; the renderer draws them in Arabic. Canvas values that mix Arabic with digits carry an explicit right-to-left mark, so the card reads `5 نوفمبر 2026` (not month-first) and the greeting's `{date}` now uses the Arabic month (`5 نوفمبر`).
- [x] **Batch 7:** the Store Activity UI (`src/activity/public`) and the messages it receives from the server. `index.html` is `lang="ar" dir="rtl"` with Arabic boot/top bar/hero/sheet copy; `app.js` covers the tabs, shop cards and item sheets, the buy/equip flow, backgrounds (including the custom wallpaper upload), characters, reservations (member and manager views), the admin sheets (add/edit/delete a design or character, reservation settings) and the `?demo` sample data; `styles.css` uses logical properties plus an Arabic font stack, so the layout mirrors without a separate RTL sheet. Server-side text is Arabic too: `store-api.js`, `activity/server.js`, `services/background-admin.js`, `services/character-store.js`, `services/profile-backgrounds.js` (wallpaper errors) and the closed-reservations message. List dates read `23 نوفمبر 2026` (Arabic month, Latin digits, matching the bot). Log lines stay English.
- [x] **Batch 8 (cleanup):** the leftovers outside batches 1–7 — the ephemeral "store app is not ready" reply when `launchActivity` fails, the ticket audit reasons (open/close/delete/rename), the store role audit reasons, the mute-role audit reasons, and the mute role itself, which is now created as `مكتوم` while still adopting an existing `Muted` role (so old servers keep working). The English report-export print hint stays bilingual on purpose: it follows the report's own language.

## Verification used so far

- `node --check` across all `src/**/*.js`.
- Load test with a fake token: 51 commands, 8 events, clean login failure.
- Coin ledger test on a temp DB: an admin credit, a paid design purchase, a role delivery that fails (purchase + refund rows), a member-to-member transfer (two rows with a shared `transferId`), a level reward (11 levels → 50 coins), and an opening balance for a pre-ledger balance. `coinTotals` and the type filter matched the rows, and `/coin-log` rendered the balance, in/out totals and the signed history lines (transfer, purchase, admin/opening). The guild-wide query returns every member’s rows with a distinct-member count; the `global:true` command path is Manage Server only. The formatter test checks bold signed amounts/balances, compact ages, zero out rendered as `0` (not `-0`), and an LRM-pinned LTR line so an Arabic mention name cannot flip the amount to the right.
- Store integration test on a temp DB (126 checks): catalogue and paid-design items, per-guild price/visibility overrides, funds/limit/disabled refusals, atomic charge + purchase row, XP/behaviour/title delivery, design ownership, role creation and assignment, emoji name/type/size/slot checks, refund after a failed delivery, `reset-user` + rebuy, sales totals, `/store` and `/store-config` slash and prefix paths, and selecting a bought design on `/background`.
- Economy snapshot test on a temp DB (30 checks): a seeded guild with ten balances and nine ledger rows produced the expected circulating supply (986), holder count (8), top-10% share (50.7% — one holder), median (35), minted (197), burned (25 after the refund), burn ratio, transfer volume/count, purchases, transaction count, earners, weekly median income and buyer count; `medianOf` for even/odd/empty input; `previousMonth` for the month key, Arabic label, UTC boundaries, a year rollover and a zone behind UTC (Nov 30th in Los Angeles is still October); the rolling 30-day window; settings defaults/save/clear and `reportGuilds`; and a rendered card that starts with the PNG signature. The card was inspected visually: Arabic shaped, right-to-left tile order, and the burn bar coloured by the ratio.
- Activity integration test on a temp DB (41 checks): storefront shape (guild/user/balance/level, `behavior-1` price and stacking, rarity banding, the full background collection with locked/unlocked/selected flags), buying through `buyFromActivity` (3 behaviour points for 300 coins with the balance after, custom role created, emoji uploaded from a `data:` URL, an SVG data URL refused), stock checks before charging, `equipFromActivity` refusing a locked paid design and accepting Classic, and the HTTP layer (consent-free `/api/config`, `/healthz`, HTML/CSS/JS and the vendored SDK served, a background image served as `image/jpeg`, `/api/store` refusing an unauthenticated call with 401, and the `/.proxy` prefix stripped).
- Activity linked-level regression test on a temp DB with a stubbed E Bot 1 attachment: with 2,500 linked Vex points and no local points, `profileLevel` is 1 without the linked map and 6 with it; `storefront` reports level 6 and unlocks Ember (`tier-05`); `equipFromActivity` equips Ember, switches to Classic and re-equips Ember successfully.
- Rental integration test on a temp DB (stubbed guild/roles/member): title rent charged `ceil(60/24)=3` for 7 days, renewal stacked exactly 7 more days at `ceil(3×0.9)=3` and added no second `/store owned` line, the custom role forced rent at 5/week and renewal reused the created role instead of creating another, a permanent title purchase retired the live rental and stopped the clock, `expireDueRentals` cleared a lapsed title only because it still matched, an unrelated role rental stayed active, and the rental-role setting round-tripped. A second temp-DB test serialised `/store` and `/store-config` (the `mode` choices and the two new subcommands), exercised the rent-price override and its `0` reset, and checked the role setting. Boot with a fake token loaded 55 commands / 8 events.
- Rotation integration test on a temp DB: the local Friday window for Monday 2026-12-07 came out as `2026-12-04T00:00Z`–`2026-12-11T00:00Z`; a second pick in the same week returned the same bundle with `changed:false`; a forced pick excluded the current bundle while another existed; a 20% rotation priced a 60-coin title at 48 and a 3-coin rent at 3, and a real purchase charged 48; adding and removing an item round-tripped; deleting the live bundle cleared the shelf state. A serialisation check confirmed the six new subcommands and their options, and that `/store-config` stays under Discord's 25-subcommand cap.
- Activity rent test on a temp DB (stubbed client/guild/member): `storefront` marked the title rentable at 3/week with a 3 renewal, the role rent-only at 5, left XP unrentable, and shaped the background design with the same rent; `buyFromActivity` with `mode:rent` charged 3, reported `mode:rent` and a week-long deadline; the next call was a renewal that stacked another week at 3; `mode:permanent` charged 60 and retired the rental; renting the permanently owned title returned `reason:owned`; a 20% Friday shelf produced `basePrice:60`/`price:48` and rent 3 (role 5→4). The `?demo` storefront was also driven in a real browser: the title card shows the rent line and a rented deadline, its sheet defaults to **تجديد**, the role card shows the weekly rent as its only price (no permanent 120), the role sheet has only the rent pill and no colour inputs (a highlighted hint points at the `لون` and `ألوان` aliases), an unowned design shows the دائم/إيجار toggle and charges the rent label, a rented design shows **تفعيل** plus **تجديد**, and a permanently owned design shows no rent line. No console errors.
- Coin mark check: `assets/profile/coin.png` is 512×512 with a transparent background (trimmed to the artwork); the demo storefront loads the wallet icon and all five price pills from `assets/coin.png` at 18/17 px with no console errors; a profile-card render places the logo beside `1,234` and still returns a PNG. The card draws the mark at 76 px; the still PNG uses `saturate(1.35) contrast(1.08)` and the animated overlay uses `saturate(2.2) contrast(1.3) hue-rotate(6deg)`. A regression render over a dark panning wallpaper confirms every GIF frame keeps an intact octagon and white tower instead of white/dark blobs (the earlier 1.35 lift was not enough on dark wallpapers).
- Auction integration test on a temp DB (35 checks): the channel setting round-trips; a custom lot escrows a bid (`auction_hold`, balance drops), a higher bid refunds the previous holder in full (`auction_release`), and low bids, self-bids, over-balance bids and items the member already owns are refused. Settlement of a custom lot lands as `sold` awaiting delivery with the winner and amount recorded, a second settle is refused, `markDelivered` sticks, and a refund after delivery is blocked. A character lot delivers automatically (the `store_purchases` row carries `auction_id`, ownership reads back), the owner cannot bid on the same character again, a reserve above the top bid ends `unsold` with the hold returned and `close_reason='reserve'`, staff cancel refunds in full, a bid inside the last 10 minutes extends to +10 minutes and records `extended_ms`, and a lot with no bids ends `unsold` with `close_reason='no-bids'`. The Activity shape reports the top bid, `minNext` and `mine`; `parseBidAmount` accepts Latin/Arabic/Persian digits and `1,500`, and rejects words, decimals, negatives and blanks.
- Auction Activity test on a temp DB with a stubbed client/guild/channel (15 checks): `POST`-level `bidFromActivity` escrows the amount, returns the new balance and shape, and posts the `<@member> زايد …` line in the bid channel; a self-bid, an insufficient balance (the message names the balance) and a stale lot id are all refused without moving coins.
- The `?demo` storefront was driven in a real browser with the auction banner: the gold banner renders the title, description, top bid, `minNext`, bid count, held bid and a live `3س 25د` countdown; **زايد** opens the bid sheet with `261` prefilled (input `min=261`) and the held-funds/no-withdrawal note; pressing the action in demo shows the demo toast. No console errors.
- Spending test on a temp DB (31 checks): a synthetic ledger with a 150 gross purchase pair (one inside the 7-day window, one older), a 200 transfer out, a 300 transfer in, a 100 refund, a 150 hold + 150 release, an 80 winning hold, a 40 admin removal, a −10 adjustment and a +25 credit produced purchases 150, transfers 200, holds 230, releases 150, refunds 100, auction net 80, returned 250, an admin cut of 50 (the 40 removal plus the −10 adjustment, with the +25 credit ignored), and a net of 330; the spend log held exactly the five negative purchase/transfer/hold rows, newest id first, with decoded detail. A 7-day pass excluded the older purchase (100 gross, 4 rows, net 280). The command serialised as `spending` with `user,period,page` and three period choices; a fake slash run rendered `مصروفاتك`, the net field, the admin-cut field and the four log lines, a prefix run parsed `7d`, and a non-manager targeting another member was refused.
- The activity server was also exercised without `ACTIVITY_ENABLED` during the normal fake-token load test, where it correctly does not start.
- Tunnel integration test on this PC (real network): `TUNNEL_ENABLED=1` downloaded `cloudflared` into the temp `data/tunnel/`, spawned it against a local server, printed `Store activity public URL: https://…trycloudflare.com`, saved `data/tunnel-url.txt`, and a `fetch` through the public address returned the local server's `200 hello from the bot`. A newly created name needed about two minutes before DNS answered (documented).
- Address announcement test with a mocked client: the configured channel receives a message containing the URL with mentions suppressed, an unset id never touches Discord, an invalid id is ignored, a failed fetch is swallowed, and a non-text channel is refused without throwing. A trailing slash (single or repeated) is stripped, the address is wrapped in a code block, and an empty address is ignored.
- Background manager test on a temp DB: a level-1 member is refused a custom wallpaper, the same member with **Manage Server** gets the upload hint, a normal member cannot target someone else, a manager can target another member, and a manager's real upload (served PNG over HTTP) is saved under the target's id, switches the target's background to `custom`, and leaves the author's untouched.
- Shop background test on a temp DB: the manifest loads 61 designs (11 free + 50 shop), all 50 paid designs become `design:*` store items with prices, and `isBackgroundUnlocked` refuses a paid design at level 99 until it is owned. A custom upload appears as the first storefront background with a JPEG preview; equipping it marks it selected. The admin path adds a design (art in `data/backgrounds/`, manifest + store item updated), renames/reprices it, replaces a bundled design's art with a data override, deletes both an uploaded and a bundled design, and reloads the live ladder (62 → 61 → 60). A level-1 non-manager is refused a custom upload with `reason: 'level'`. `POST /api/background/custom` re-encodes the data URL and stores the JPEG.
- Animated wallpaper test on a temp DB with a generated 1200×800, 8-frame GIF served over HTTP: `/background custom` stores the 1868×1200 JPEG and the animation at its source-derived size (1200×771, or the first width that fits 9.5 MB), reports frames, duration and animation size, and `renderProfileCard` returns a GIF89a buffer with all 8 frames. A later PNG upload removes the old `.gif` and renders a PNG, and `deleteCustomWallpaper` removes both files. The module also rejects still images, junk bytes and single-frame GIFs.
- Wallpaper size + CPU regression test on a temp DB: 120×90 and exactly 64×64 PNGs are accepted (stored as 1868×1200 JPEGs), while 32×32 and 6200×80 are refused with `dimensions`; a 480×320 source GIF normalises to 480×308 and keeps every frame; two concurrent animated card renders both return valid GIF89a buffers while a 10 ms interval keeps ticking, proving the render queue yields instead of freezing the gateway.
- Profile cache regression test on a temp DB with a 640×412, 40-frame GIF: the first animated render returns a GIF with all 40 frames, a second call with only `messages`/`lastActiveAt` changed returns the identical buffer in ~0 ms, changing coins re-renders, and two concurrent calls for the same profile share one render (identical buffer).
- Animated wallpaper rework test (108 checks) over `wallpaper-gif.js`, the upload path and the renderer: source-derived sizes (1600×1000 → 1280×822, 1200×800 → 1200×771, 480×320 → 480×308, 200×100 → 156×100, never upscaled), the 130 MP-frame budget (123 frames at 1280×822, 316 at 800×514, 450 at 480×308), metadata reads without decoding, frame walking that keeps every frame and its own delay, trimming at 450 frames / 15 s (a 19.8 s GIF keeps 450 frames and 14.85 s with `trimmed: true`), a 1280-wide 200-frame GIF trimmed to 123 frames, a byte cap that steps 1280 → 1100 at the same frame count and duration, still fallback when even the smallest step fails, an upload that reports 480×308 / 8 frames / 800 ms and keeps the source delay, a rendered card that stays 480×308 with all 8 frames, a legacy 480×308 stored GIF that renders at 480×308 with all 6 frames instead of being upscaled, and a 1280×822 upload that renders at 1280×822 with all 30 frames while a later PNG renders a PNG.
- Date math: Feb 29 in leap/non-leap years, timezone date shift (`America/New_York`), year rollover.
- Scheduler: role added on birthday, removed the next day, removed immediately when the birthday is deleted.
- Command paths: set (valid/invalid), list, next, today, remove, admin guards, role set/clear, timezone invalid/valid.
- Birthday integration test on a temp DB (132 checks): legacy-schema migration (including `birthdays.timezone`), placeholder rendering and whitespace cleanup, unknown-placeholder detection, message/GIF validation, greeting payload (age, image, mention de-duplication), settings roundtrip, idempotent delivery across repeated passes, atomic claim that blocks a concurrent second pass, release + retry after a failed send, greeting without a role, greeting still sent when the member lookup fails (user-record name fallback), live sync on `set`, prefix and slash parsing, `|` separator, GIF clear/reset, unknown-placeholder warning, channel set/clear with permission guard, non-admin block, admin set-for-others (mention, raw id, slash user), bot rejection, timezone self/admin/default/clear/invalid/no-birthday, per-user greeting and role dates across UTC and Asia/Tokyo, manual `send` (admin-only, no delivery recorded, automatic greeting still fires, `test` alias, missing channel), timezone autocomplete, `list` missing-time-zone flagging (count in the header, per-row marker, custom zone shown, zone equal to the default hidden, warning cleared once every row has one, singular/plural wording, suggestion of the fix command), `list` resolving an uncached name over REST instead of printing a mention, slash subcommand schema, and Feb 29 / time zone date edges.
- Clear integration test on a mocked channel (49 checks): basic 100-message purge, author filter (mention, raw id, either argument order, authorship actually respected), amount-before-mention regression (`:-clear 1 @member` keeps the filter and deletes nothing else), role mention refused without deleting, the command message excluded (alone and inside a filtered scan), partial matches, 100-message batching above 100, empty channel, invalid/missing amounts, bot permission failure, 14-day-old messages skipped, 2,000-message scan cap, slash defer/editReply path, and slash schema. The mock feeds args **without** the command name, matching `messageCreate`.
- `package.bat` produces `dist/bot.zip` with no `node_modules`, `.tools`, `.env`, or `data`, and no entry containing a backslash (the script verifies this and fails loudly).
- Runtime guard test (20 checks): `hasSqliteModule` across Node 18/20/22.4/22.5/24/26 and a malformed version, `needsSqliteFlag` across the 22.5–23.3 boundary, and the three message branches (unsupported version, flag required, unexpected failure).
- Profile/status integration test on a temp DB (126 checks): schema and `show_birthday` migration, points/titles/rank, card PNG dimensions and XP pixels, status-block artwork visibility and presence-dot colours, long/Arabic values, `/profile` slash and prefix replies, `/profile-edit`, birthday visibility defaults, the `/birthday show` slash/prefix toggle, exile level points (per-level backfill, `main` = 0, level 10 = ten punishments, escalation deltas, no subtraction on a downgrade), and linked-bot points (`profileStats`/`rankFor` adding `{ vex, nightmare }` to the stored numbers and the ranking).
- XP edit test on a temp DB: `xp:+25` adds to the effective XP without changing Nightmare/Vex, `xp:-100` clamps at zero and stores only the removable offset, later base points do not inherit a debt, a direct +100 XP reaches level 2 and pays exactly 5 level coins (written as an `earn` ledger row), and the slash `/profile-edit xp:25` path renders `**XP:** 30 → 55` plus the new level block.
- Character store test on a temp DB: Manage-Server create with a 400×600 upload stores a 225×350 JPEG, the storefront returns the catalogue and default visible/100-coin reservation settings, buying charges atomically and marks the card owned (a second buy is refused as a limit), a non-manager is refused admin edits, hiding reservations blocks new ones but a pending one can still be renamed, a second pending reservation is refused, update keeps the id while changing name/price/art, delete removes the row and portrait, and both the character purchase and the reservation write `purchase` rows to the coin ledger. The new `character_reservations` table and its columns are checked directly.
- Channel lock test on a temp DB with a fake guild and a permission-overwrite stub that merges patches like discord.js: `/lock` denies the four text permissions (reactions stay allowed) and saves the old bits, a second lock keeps the snapshot, an older lock that denied `AddReactions` is repaired by a repeat `/lock` (still locked) and by `/unlock`, `/unlock` restores a custom `SendMessages`/`AddReactions` allow and removes the empty overwrite it created, a hand-locked channel is reported as locked without a row and opens on `/unlock`, an open channel says **Not locked**, voice channels use `Connect`/`Speak`/`Stream`, categories are refused, threads are refused and point at their parent, a bot without **Manage Channels** refuses and writes nothing, and the command layer resolves `#mention`, raw id, the invoking channel and the slash channel option, plus the unknown-channel and unsupported-channel replies. The `channel_locks` row is read back from SQLite.
- Arabic pilot test: `okReply`/`warnReply`/`errorReply` render `{ content }` with the right marker and one optional line, `permissionName` maps both string flags and flag values and falls back for unknown ones, the lock test asserts the Arabic replies and the `قفل قناة بواسطة` audit reason, and the fake-token boot still loads 53 commands / 8 events before failing cleanly on the token.
- Arabic batch 2 test on a temp DB (182 checks): every `nickname`/`role`/`perm`/`profile-edit`/`coins-config`/`store-config` reply is `{ content }` with the right marker and no embed, except the `/perm list` and `/store-config list` tables which keep an Arabic embed. It checks the nickname set/reset/too-long/permission/owner/API paths, role add/remove/unchanged/bulk/usage/unknown/ambiguous/@everyone/managed/above-bot/higher-member/bot-without-permission paths, the grant running under the canonical command name and the alias, revoke/not-granted/not-grantable/unknown-command, the profile view and edit plus prefix field errors, coin-transfer status/on/off/unknown against SQLite, and store price/disable/enable/reset/unknown-item/reset-user. Audit reasons are asserted in Arabic, and `infoReply`/`note` is covered for neutral output.
- Arabic batch 3 test on a temp DB with fake guild/member/channel/role objects (126 checks): `levelLabel` and `formatDurationArabic` (singular, dual, 3–10 plural, hours, days), the empty `exile-list` text state and its Arabic table embed (title, `بواسطة`), every `/exile` refusal (unknown member, bad level, unset level role, deleted mapping, role problems, setup missing, server owner, bots), a fresh exile and a re-exile at the same level, a level change (old role removed, new role added, previous level reported), `/exile-release` (release, not-exiled, stale role cleanup), `/exile-role` set before/after setup, clear, and the Arabic level table, `/exile-setup` (unknown channel, allow-list applied, Arabic audit reason), and `/exile-log` (unknown channel, set, off) plus the Arabic audit embed for exile and release (`محجوز لمدة 3 أيام`).
- Arabic batch 4 test on a temp DB with fake guild/member/role objects (159 checks): the shared formatters (`formatVoiceTime` in seconds/minutes/hours, period labels, the Arabic "unknown" date), emoji/coin/store label tables, `/help` (Arabic category and footer, per-command fields, Arabic cooldown, text refusal for an unknown command), `/ping` and `/botinfo` embed fields, `/avatar` and `/banner` (refusal text, Arabic title and links, the no-banner state), `/server-avatar` and `/server-banner`, `/rank` (invalid page text, empty board text), `/top`, `/topchannels`, `/lastseen`, `/serverstats`, `/compare`, `/topemojis` empty and refusal texts, `/backfill` and `/emojibackfill` cancel states, `/coins` (balance view, unknown member, too many arguments, not enough coins), `/coin-log` (permission refusal, Arabic table fields and footer), `/store` (Arabic catalogue groups, unknown item, owned table), `/background` (Arabic ladder table, unknown design, default and reset), `/color` (palette, unknown colour, primary update, clear and already-clear), and `/alias` (unknown command, save, Arabic list table, remove).
- Arabic batch 5a test on a temp DB with a fake guild (73 checks): `/glossary` add/list/remove/unknown/clear paths (text replies, Arabic term table and footer), `/birthday set`/bad date/`list`/`next`/`show`/`role`/`channel`/`message`/`timezone`/`remove`/empty-remove/overview (text confirmations, Arabic birthday table, Arabic template and placeholder fields, Arabic validation and time-zone errors), the Arabic default greeting, and Arabic slash descriptions for both commands.
- Batch 5b (`watch`) verified with `node --check` on the command and service, `git diff --check`, and the fake-token boot (53 commands / 8 events); the keyword list, ignored list and alert embed were reviewed against the existing watch behaviour.
- Arabic batch 5c test on a temp DB with fake guild/channel objects (67 checks): the default panel embed (Arabic title/description/footer), the button label, the Arabic welcome default with its `{mention}`, the RTL HTML transcript (Arabic header, `2 رسالة`, no `message(s)`), the transcript log embed and its Arabic fields, archive close (Arabic notice, reason, footer, `إعادة فتح`/`نسخة المحادثة`/`حذف` buttons, `closed-` rename), reopen (Arabic notice and `استلام`/`إغلاق` buttons), the three Arabic `ticket-store` throws and the 10-panel limit, and the command replies: overview, `number` view, `log` view, panel list, setup list, the `مو تذكرة` refusal, the `صلاحيات ناقصة` refusal, and the prefix `number` path.
- Welcome render test (`welcome-render-test.mjs`, 66 checks): all six styles render with Arabic names, summaries, piece labels and defaults, no raw placeholders, correct ping behaviour per style, and the rotate/random/single selectors.
- Alias/grant test on a temp DB: `canRunAlias` accepts the command's real Discord permission, accepts a `/perm grant` for that command, still refuses `ownerOnly` commands for non-owners, and `رول` (a runtime alias for `role`) runs the command end to end for a granted member, then goes silent again once the grant is removed.
- Nickname/role integration test with fake guild/member/role objects (107 checks): `/nickname` slash and prefix self-renames, reset words and an empty name, renaming another member with and without **Manage Nicknames**, mention targeting, the bot renaming itself, the server owner, hierarchy and bot-permission refusals, the 32-character cap, escaped markdown in the confirmation, and API failure messages; `/role` schema and Manage Roles default, toggle on/off, `+`/`-` in every accepted position, the words `add`/`remove`, idempotent add/remove, spaced role names, partial Arabic name search (`سكان` → `سكان البرج`), `@`-prefixed search, starts-with outranking contains, an ambiguous word (`رون`) refused with every candidate listed and nothing changed, a word with no match, member targeting, slash toggle/add/remove, `all`/`bots` bulk add/remove/toggle with skip and failure counts, `@everyone`/managed/higher-role refusals, higher-member refusal, missing bot permission, unknown role, usage text, and no-ping payloads.
- Alias integration test on a temp DB (142 checks): store roundtrip, guild scoping, normalization (diacritics, alef variants, case, upsert in place), remove/clear, table creation; channel rules (allow/deny storage, mode switching clears the old list, removing the last channel resets, clear, category and thread inheritance, cache invalidation, cleanup on remove/clear); dispatch (`مسح 100` → `clear` with `["100"]`, quotes, no arguments, ordinary chat not hijacked, unknown word, missing permission stays silent, owner-only refused for others and allowed for the owner, broken target explained, slash-only target explained, a real command name outranks an alias and the alias returns when that command is removed, allow/deny silence incl. threads and the prefixed form); `messageCreate` for the bare and `:-`-prefixed forms with real commands unaffected; the command surface (add/update/remove/list, channel allow/deny/remove/clear/list, slash options and autocomplete, one-word/punctuation/emoji/length validation, command-name and built-in-alias refusal, unknown command, slash-only and `alias` targets, Manage Server guard on add/remove/channel but not list, prefixed and slashed command input cleaned, common-word warning, the 50-alias limit with updates still allowed, empty list, usage text, broken-row marker, footer count), `help <command>` merging custom aliases with built-ins (no aliases, merged field, resolving a custom alias, other commands excluded, built-in duplicate printed once), and the slash schema.
- `node src/boot.js` with a fake token logs the runtime version, loads 54 commands / 8 events, then fails login cleanly with `TokenInvalid`.
- TCC smoke test: the same boot with no TCC values loads normally (agent inert); with `TCC_URL=wss://…` and `TCC_AGENT_SECRET` set the agent starts without throwing, and a non-`wss://` URL disables it with a warning. The agent has no startup network dependency, so a backend outage cannot stop the bot.
- Welcome integration test on a temp DB (207 checks): style metadata (six keys, modal inputs ≤5, unique keys, label/default limits, known placeholders), settings/text/gif store roundtrips (JSON `enabled`, last style, per-style GIF, per-piece override, clear one/all), style selection (random never repeats, stays inside the enabled set, rotate cycles and wraps, single pins, disabled style falls back, empty list means all), all six payloads (ledger rows/date/count/timestamp, classic thumbnail/fields/shared labels/GIF, poster banner→splash→icon fallback and GIF precedence, story floor, whisper two lines without timestamp, concierge link buttons and the welcome-channel fallback), a GIF on every style, overrides and blank-override fallback, unknown style fallback, ping rules (`allowedMentions` = new member only, title mentions still ping from content), ordinal helper, `guildMemberAdd` (posts once, records the style, skips bots, skips without a channel, failed send keeps `last_style`), and the command surface (channel set/clear + admin guard, mode validation, toggle + last-style guard, list with GIF markers, ephemeral preview, per-style gif set/show/invalid/clear, modal open and prefill, prefix edit redirect, reset one/all, links, overview) including modal submit (save, default-detection, empty clears, unknown placeholder warning, title/footer mention warning, GIF saved per style from any card's modal, invalid GIF rejecting the whole submit, admin guard) and the slash schema. A separate migration script moves a legacy `welcome_settings.gif_url` into `welcome_gifs` on boot.
- Report integration test on a temp DB with a stubbed `fetch` (260 checks): windowed history reads (only the requested range, oldest-first, cap + truncation flag), transcript format and chunking, `normalizeSummary` against drifted model output (strings for objects, unknown keys, overlong text, item caps), single-call vs map-reduce paths (progress callback, merge call content, glossary and focus reaching the prompt), provider failures (retry on 5xx, non-JSON reply, 429 with the provider message and retry-after in `aiProblemHint`, fenced/prose JSON extraction), summary-channel store roundtrip and clear, saved-report roundtrip and guild scoping, glossary upsert/remove/clear and prompt formatting, keyword normalization (diacritics, alef variants, case), whole-word matching for Latin and Arabic, term CRUD and duplicates, channel alert payload (jump link, keywords, an @everyone ping in content outside the embed, quote), skips for bots/empty/unrelated text, quiet-window throttling, missing/deleted-channel handling, HTML export (RTL detection, action items, print stylesheet, safe filename, HTML escaping), and the command surfaces (missing key hint, targeted-without-focus, hours bounds, prefix run posting + storage + export button, management-channel routing, private run, slash run, channel config + Manage Server guard, export file, history list, watch add/list/remove/validation, glossary add/list/guard) plus the five new tables.
- Schedule integration test in the same suite (60 of those 260): `parseInterval` for `6h`/`90m`/`2d`/bare hours and rejection of 5m, 10d and nonsense, `parseClock` for `09:00`/`9:05` and rejection of `24:00`/`09:60`, `formatClock`/`formatInterval` round trips, schedule upsert (cadence stored, countdown starts at creation, one row per channel, second save updates in place and restarts the clock), `isScheduleDue` for interval/paused/daily including "not early" and "not twice in a day" across `Asia/Riyadh`, `nextRunAt` for intervals and daily rollover, a full `runScheduledReport` (delivered to the management channel, export button present, no pings, stored with the scheduler as author, whole window summarized), empty window skipped without sending and reporting no-messages, a model that answers with nothing skipped as empty-summary without posting or storing, missing management channel skipped, and the `/autoreport` surface (prefix interval + daily, in-place switch to daily, missing cadence, targeted without focus, list shows the cadence, pause/resume/remove, Manage Server guard, refusal without a summary channel) plus the slash schema.
- Readability checks in the same suite (35 of those 260): display-name resolution (inline member, guild cache, bounded REST fetch, global-name fallback, username last resort, fetch cap), the transcript printing the name and never the handle, the speaker roster pairing name with handle and skipping identical ones, the roster and transliteration rules reaching the prompt, and Arabic labels across the embed title/fields/footer, the markdown, and the HTML export (sections, message count, Arabic print hint), with English output unchanged. Depth checks in the same suite (16 more): exhaustive/2-3-sentences/length-target wording in the system prompt, merge-not-compress wording, 4096/2048/4096 token budgets, and message packing (a realistic report spans several embeds, each under Discord's 6,000 characters and 25 fields, continuation titles numbered, nothing dropped, one message per embed with the export button only on the last, an oversized report flagged at 8 embeds, every topic keeps its heading, the SummaryBot section names and `title — details` splitting, a Jump link on a topic, and the `Last 24 hours | N messages analyzed` footer). Empty-report and export-button checks in the same suite (14 more): an empty summary renders a placeholder embed instead of nothing, interactionCreate routes summary:export:* and ignores other buttons, a moderator or the scheduler's owner exports while a stranger is refused, a deleted report is explained, a report saved with an empty body is refused instead of exporting a blank file, a DM press is refused, the reply stays ephemeral, and /autoreport set explains a restarted window and a first run only minutes away.
- Watch integration test on a temp DB (142 checks): legacy-schema migration (case/diacritic duplicates merged, earliest spelling/author/timestamp kept, `user_id`/`broken` dropped, `watch_settings` created, `watch_ignored_channels` created), the shared store (guild scope, creator, normalized duplicate, case-insensitive removal, 50-term cap, ignore add/duplicate/list/remove scoping), matcher edges, channel delivery (one alert for several keywords, jump link, quote, an `@everyone` ping in `content` outside the embed with only the everyone mention allowed, ignored channel/category/thread silence with alerts still firing elsewhere, unignore restoring delivery, quiet-window throttle, cache invalidation, bots/empty skipped, missing/non-text/rejected channel swallowed), and the command surface (prefix and slash add/remove/list/clear/channel/test/ignore/unignore/ignored, ignored list with count/creators/deleted marker, category and by-name resolution, foreign-guild refusal, Manage Messages guard, deleted-channel cleanup via the event, empty and truncated list, Manage Messages vs Manage Server guards, unpostable channel, off switch).
- Color integration test with fake guild/member/role objects (224 checks): hex/name parsing (`#rgb`, `#rrggbb`, `0x`, bare, names, invalid, prototype keys), Arabic input (names, hamza/diacritic/tatweel variants, `ال` prefix, feminine forms, Arabic-Indic and Persian digits, unknown words), black being stored as `#000001` instead of clearing, no built-in Arabic command alias (so a guild `لون` alias keeps working), the `/colors` palette (every listed Arabic and English name parses to its listed hex, Arabic title, four groups, slash/prefix/`:-color list`/bare `/color` entry points, cooldown release), highest-exclusive-role selection (shared roles skipped, integration roles skipped, stale-cache counts, no personal role), hierarchy/Manage Roles refusals with the fallback to the highest *editable* personal role (and the skipped role reported), the cache fallback when member counts fail, slash and prefix success payloads, audit reason, `tertiaryColor: null`, unchanged-color short circuit, holographic conversion, API failure reporting, missing/invalid argument replies, partial updates (primary only, secondary only, prefix `-` placeholder, a lone second color refused), clear (`clear` and `مسح` in prefix, in the primary field and in the `clear:true` boolean, with diacritics ignored, no-op "Already clear", colors+clear conflict, too many prefix values), the 10-second cooldown, cooldown release (`ctx.failed`) on every failure path, and `runCommand` regression checks proving a failed or throwing run is retryable immediately while a successful run still answers "Slow down".
- Activity integration test on a temp DB (254 checks): message totals/daily buckets/channel totals, first/last timestamps, all-time and 7d/30d windows, member and channel rankings, per-channel voice seconds, server totals and tracking start, unknown-member/empty-guild zeroes, voice join/leave/move, AFK exclusion, bot exclusion, five-minute heartbeat, crash reconciliation (stale session closed at last heartbeat, still-in-voice session reopened, new voice members picked up, AFK/bots skipped), graceful `finishAllVoiceSessions`, message backfill (page aggregation into member/day/channel totals, first/last min-max, cursor, `done`, error rows, coverage dates), the backfill service end to end on fake pages (threads skipped, snowflake boundary, resume cursor, bot/system/newer filtering, idempotent rerun), the dry-run audit (cumulative per-channel counters, human/bot/system/live split, no activity writes, resume cursor, report embed and `Human · importable` comparison), `/backfill` status/start/audit/cancel/complete and owner-only metadata, formatting helpers (rank badges, footer dates), `/top` (slash/prefix, rank badges, LRM-pinned rows, formatted footer with no raw timestamp, limits, empty state, window-empty hint, invalid option), `/topchannels` (limit, rank badge, deleted-channel label, formatted footer, invalid option), `/compare` (slash/prefix, stacked member cards, display-name headers with no raw field-name mentions, English-led leader line, window, same-member/unknown/missing refusals, quiet window), `/serverstats` (totals, top member/channel, separate message and voice coverage dates, empty state), `/lastseen` (slash/prefix, default author, mention and unknown-member resolution, last activity/message, counts, voice time, first message, join date, empty state), no-ping payloads, command metadata, and the 46-command/8-event loader surface.
- Emoji integration test on a temp DB with fake guild/channel/message objects (110 checks): token parsing (name, id, animation, duplicates, no false tokens), standalone detection (`emoji only`, whitespace, text, plain text), live recording (inline/standalone split, day buckets, rename keeping the newest name, guild isolation, first-use tracking start), `1d`/`7d`/`30d` windows and the period labels, backfill page aggregation (message/emoji counts, oldest boundary, cursor and `done`, cumulative totals), the backfill service (older human messages only, bot/system/newer skipped, resume, failed channel reported without stopping), `/topemojis` (title, most/least order, rank badges, total plus split, zero-use least rows, deleted label, pager states and Next, prefix parsing, unknown option, empty state and the all-time hint, footer coverage), `/emojibackfill` (default status, complete/not-started states, start and completion, already-complete refusal, nothing running), the `messageCreate` live hook, metadata, and the 46-command loader/alias surface.
- Ticket integration test on a temp DB with fake guild/channel/role/message objects (484 checks): no predefined buttons, legacy default cleanup once (`legacy_cleared`), button CRUD (label, category, support/ping roles, max-open clamp, close-action fallback, emoji, button label/style/color, order, delete), per-button numbering (default start, start at a custom number, independent sequences, two buttons both handing out #1, per-type uniqueness, raising/lowering the start, clamps, fractional truncation, channel names and topics), panel CRUD (create, label, embed fields, order, move, delete, per-panel button counts), button-to-panel assignment and cross-panel moves, per-panel button filtering (`buildPanel` renders only its own buttons), one-time migration of the old single-panel settings and buttons into `main`, refresh of every posted panel after a button change, ticket numbering and lifecycle (open/claim/close/reopen/delete, counts, channel lookup, manually deleted channels), channel-name and welcome placeholders (including Arabic), button builders (default Primary, custom label/emoji/style), panel building (defaults, seven buttons on two rows, custom embed fields), panel reposting (edit in place, move removes the old message, two panels posted separately), channel creation (parent category, per-button numbering, permission overwrites, ping role, claim/close buttons, open log), max-open, missing-category and unknown-button refusals, HTML transcript escaping and filenames, close safety (logged delete, archive without a log, archive button with a log, opener View Channel/Send Messages/history revocation and restore, the opener hidden before the transcript and access restored when the transcript fails, the rename skipped when Discord rate-limits the channel edit, closed-category move on archive and back on reopen, a deleted closed category leaving the channel in place, reopen), button/modal routing (open, duplicate open, claim/unclaim, close refused to non-admins from both the button and the modal, admin close modal with reason, reopen, transcript fallback, delete), the full command surface (`/ticket` groups and subcommands, panel add/edit/post/list/remove, number set/show/list/errors on slash and prefix, prefix `key=value`, slash add and moves, legacy `panel title=...`, list, remove refresh, close, open for a member (the only button, an explicit key, refused with several buttons and no key, non-staff refusal, prefix mention, refused inside a ticket), reopen (prefix and slash, already-open refusal, non-staff refusal), force delete (confirm required, channel deletion, row status, staff-only, prefix DM confirmation)), slash payload validation (required-before-optional order at every nesting level, the guard's error text, all 46 payloads accepted), and the 46-command loader.
- Rank integration test on a temp DB with stubbed linked bots (49 checks): `rankedProfiles` ordering (level desc, then total points, then id), level/XP math, a level-50 member, linked-only members included and linked points added to stored points, zero-score rows and members who left excluded, links omitted falling back to local points; the slash command (title, level/Vex/Nightmare line, 3-per-page slice, footer page count, suppressed mentions, five-button pager with correct disabled states, Next/Last navigation), prefix page size (`:-levels 2`), bad and oversized page arguments, both empty states, and metadata (`levels`/`ranks` resolve to `/rank`, guild-only, Profile category).
- Leaderboard pagination test on a temp DB (61 checks): `topMembers` offset slices (ranks 11–20, a short last page, negative offset ignored) and `countTopMembers` (all-time, 7-day window, guild scoping, unknown guild); the default 10-row first page and its footer, the five-button pager (First/Previous/Page/Next/Last) with correct disabled states, Next/Previous/First/Last navigation including clamping at both ends, the expiry edit that removes the buttons, page-size numbers and `per_page` on both slash and prefix, clamping at 25, a single page omitting the pager, the empty state, and the slash schema (`per_page` 1–25, no `limit`).
- Typing indicator test with a fake channel (13 checks): `messageCreate` sends `sendTyping` before the command executes, an unknown command stays silent, a permission refusal and a cooldown refusal show no typing, a thrown `sendTyping` or a channel without the method still runs the command, a bare alias types too, a prefix `ctx.typing()` call reaches its channel, and a slash context is a no-op. `/botinfo`'s Build field is fed by `lib/build-info.js`, which asks the git checkout first, falls back to the packaged `build.json` (tolerating a BOM), and reports `unknown` when neither exists.
- Linked-points test with a fake Discord channel and a stubbed `fetch` (15 checks): the trusted message's attachment is read, the wrong author and a missing file are refused, negative/NaN amounts are dropped, a second read inside the minute is cached, another guild's `guildId` adds nothing, the nightmare source defaults to the Vex channel, `linkedPoints` returns both maps, network/channel/permission failures return `null` without throwing, and an unconfigured link never touches Discord.
- Background integration test on a temp DB (126 checks): the bundled ladder and its point costs, boundary levels 4/5/49/50, `findBackground` parsing (`15`, `level 10`, `05`, names, ids, Classic, nonsense), locked-selection fallback and custom-wallpaper persistence after a level drop, automatic equipping (free designs opt in, level 4/5/12/49/50 boundaries, upgrades replace lower picks, explicit Classic and custom wallpapers are kept, locked picks are preserved, `syncAutoBackground` persists or leaves the row empty, Celestial auto-equips at 50), a `data/backgrounds.json` override (entry count, `customLevel`, paid designs never auto-equip but still unlock, `artMode`, `autoEquip: false`, `BACKGROUND_CUSTOM_LEVEL` precedence), the `profiles.background` migration and roundtrip, `profileLevel` with linked points, PNG rendering for Classic/Ember/locked/custom (dimensions and pixels), custom upload validation (missing, oversized, wrong type, too small, undecodable, download failure), normalised JPEG dimensions under `data/profile-backgrounds/`, and the command surface (list auto-equips and shows the new pick, ladder markers, locked set refused without losing the automatic pick, unlocked set stored, `default` stored explicitly, custom without an upload refused, a bare prefix number, level-crossing auto-equips, level 50 equipping before an upload, Classic surviving the next unlock, prefix upload at level 50, re-selecting custom, a custom choice surviving a later view, reset storing Classic and deleting the file, and the Manage Server guard on resetting someone else).
- Moderation integration test with a temp DB and fake guild/member/role/channel objects (131 checks): duration parsing and formatting, mute-role creation (created once, stored, overwrite on every channel, reused, existing role adopted and configured once, new-channel rule), mute (timed, indefinite, prefix parsing, bad duration, self/Administrator/hierarchy refusals, already-muted timer replacement), unmute (role + timer removal, free member), timeout (explicit, default, over 28d, invalid), untimeout, kick (success, missing bot permission, higher target), ban (permanent, timed expiry, owner refusal, non-member by raw id), unban (ban + expiry removal, not banned, raw id), the expiry scheduler (expired mute, expired ban, member who left), permission grants (add/duplicate/list/match/remove, `run-command` bypass and revoke), `/perm grant|revoke|list` guards (self-grant, no-permission command), profile commands (server avatar preference, missing banner, other server by name, unknown server), and the three new tables.
- Exile integration test on a temp DB with fake guild/channel/member objects (227 checks): the five tables and the partial unique index, level normalization (`main`/`M`/`0`/`none`, 1–10, 11 and words refused), level↔role mapping with the one-role-per-level rule, exception replace/add/remove and deleted-channel cleanup, log-channel roundtrip, setup markers (including clearing), active exile create/update/release with re-exile after release; role guards (`@everyone`, managed, Administrator, above the bot, missing Manage Roles) and member guards (owner, bot, Administrator, higher role, self); `reconcileRole` (exception allowed, channels and categories denied, exception category neutralized, threads skipped, idempotent second run, failed channels reported), `applyCreationRules` (new channel hidden, new exception allowed, parent category cleared), `channelCreate`/`channelDelete` events, and the full command surface: setup (prefix and slash, exception replacement, unknown channel, admin-role refusal, Manage Server guard), role set/clear/list (one-level-per-role, unconfigured warning, invalid level, unknown role, slash), exile (prefix level+reason parsing, slash, same-level idempotence, level change removes the old role, level-valued punishment points, the fixed all-access role removed and re-removed, restored after a failed assignment, unmanageable access role refuses the exile, owner/admin/bot/higher refusals, invalid level, unmapped level, unconfigured role, failed role add, audit entries), release (role removal, all-access role restored, record release, stale-role cleanup with access restore, a non-exiled member is left alone, stuck role keeps the record active), list (empty, truncation, active-only, guard), log (set/off, unknown, unwritable, slash), automatic release on `guildMemberRemove`, and every slash schema.
- Arabic batch 6 test on a temp DB (95 checks): `formatArabicDate` (Arabic months, no-year form, Feb 29) and `formatArabicMonthDay` while `formatListDate` keeps its English-month column, and the birthday greeting uses the Arabic month; `formatArabicCount` (singular, dual, 3–10, 11+) and the unchanged `formatDurationArabic`; all 61 background names are Arabic, the classic name and `design:<id>`/level lookups still work, and the custom wallpaper label is Arabic; the profile card source has no old label, draws the new ones, forces the RTL mark on mixed Arabic/digit values, and renders a PNG at 1868×1200 for a full profile and for an empty/hidden-birthday profile; the store-address announcement is Arabic, keeps the address in a code block and drops the trailing slash; the automatic exile release writes the Arabic footer and reason and releases the row; the alias runner answers a broken alias and a slash-only alias with Arabic plain-text error replies.
- Store UI / Brass Vault test (`C:\Users\mino\AppData\Local\Temp\opencode\store-ui-test.mjs`, **30 checks**): per-guild default/classic, `store_ui` persistence on/off, other-guild and empty-guild isolation, `/store-ui` slash/prefix metadata (name, `state` option, Manage Server default, `ManageGuild` permission, guild-only) and on/off/status/invalid handler replies, the storefront `ui` flag in both states with existing fields intact, and the HTTP server serving `/` classic, `/brass/` shell, `/brass/styles.css` tokens, `/brass/app.js` (no redirect loop, `../vendor/` SDK import) and `/app.js` dispatch. `node --check` on all edited/new files and the fake-token load test (64 commands / 9 events, expected invalid-token failure). Browser check of `/brass/?demo`: four tabs in order with combined `عام` count, merged category filtering, first card row and price docks above the fold at 912×722, translucent green `مزايدتك محجوزة` pill and stat separators, gradient medallion glyphs with glow, RTL/no horizontal overflow, and the mobile tabs fade mask only when scrollable under 699px. No console errors beyond missing `favicon.ico` 404s.
- Store toggle test (`C:\Users\mino\AppData\Local\Temp\opencode\store-toggle-test.mjs`, **29 checks**): `store_enabled` migration/default enabled, per-guild on/off persistence, empty-guild isolation, Manage Server gating helper (`storeOpenFor`) for member/PermissionsBitField/null subjects, `/store-toggle` metadata and slash/prefix on/off/status/invalid replies, `/store` command coming-soon reply for non-managers in slash and prefix while managers still browse, and the `store:launch` button refusing non-managers while letting managers call `launchActivity`. Earlier economy-log-mentions (17), rent (13), store UI (30) suites stay green and `node --check` passes on all touched files.
- Arabic batch 7 (Store Activity UI) checked in the browser against `?demo` on a local static preview, pass by pass, by reading the live DOM instead of trusting a screenshot (the harness here cannot capture a hidden window): `dir=rtl`/`lang=ar`, no console errors and no horizontal overflow at 1280 px, the mirrored top bar/tabs/cards, every sheet title, summary, action button, field label, placeholder, badge and note, the delete-armed state (`اضغط مرة ثانية للحذف`), the demo-guard toast (`وضع العرض — افتح المتجر من ديسكورد…`), and the reservation list date rendering `23 نوفمبر 2026`. A string scan over `app.js`, `index.html`, `styles.css`, `store-api.js`, `server.js`, `background-admin.js`, `character-store.js`, `profile-backgrounds.js` and `character-reservations.js` leaves only logs, SQL, DOM selectors, MIME types, CSS custom properties and internal `Error` strings that the HTTP layer replaces before they reach the browser.
- Arabic batch 8 sweep: a scan of `src/**/*.js` for English sentences in string literals now returns only slash/prefix command examples (kept English by request), console logs, code comments, SQL, AI prompts, and font names — every English string that reaches Discord or the report export is gone. The mute-role rename is adoption-safe: `isMuteRoleName` accepts both `مكتوم` and the old `Muted`, so a server that already has the English role keeps using it instead of getting a second one.
- Role hierarchy test with fake guild/role/member objects (21 checks, `roleProblem`/`memberProblem` exported for it): a role below the invoker's top role is allowed while one at or above it is refused with the role named, a role above the bot is still refused first, the guild owner bypasses both checks but not the bot's ceiling, a member below the invoker is allowed while a peer or higher member is refused with their name, self is allowed, the bot itself follows the same rule (owner excepted), managed and `@everyone` roles stay refused, and the no-actor calls behave exactly as before.
- Pager harness (17 checks) over `src/lib/pager.js`: empty/short/exact/remainder chunking, the five button ids and Arabic labels, disabled first/last edges, the page-counter label, and `withPager` keeping extra rows (the store's launch button) below the pager. A second 12-check flow harness clicks `last`/`prev`/`first` through a fake collector and confirms the counter and disabled states follow the page (the bug that froze them on page 1), that the disabled counter click is ignored, and that the collector strips the buttons when it ends. `node --check` and the fake-token boot (54 commands / 8 events) pass with the seven commands wired in.
- Ledger removal test on a temp DB (29 checks): `adminTransactions` returns only `admin_add`/`admin_remove`/`adjust` rows newest-first, missing/non-admin/bad ids are refused, a guild's rows never touch another guild, deleting the two ±50,000 test adjustments drops the movement count by two and the in/out totals by 50,000 each while leaving the member's other history intact, deleting a lone adjustment re-bases the later `balance_after` values by its amount, and an 18-row member history pages 15 + 3 with no overlap, newest-first across pages, the oldest row reachable on the last page, and the member filter/count excluding everyone else.
- Confirmation flow harness (30 checks) over `src/lib/confirm.js`: the prompt carries the Arabic warning plus `confirm`/`تأكيد`/`إلغاء`, a pending entry is scoped to the guild, channel and member, a stranger or another channel cannot answer it, ordinary chat is left alone, `تأكيد` runs the action once and removes the prompt, a second confirm is ignored, `confirm.` with punctuation still works, `إلغاء` drops it without running and replies in Arabic, and a short timeout expires the entry, rewrites the prompt to `انتهى وقت التأكيد`, and refuses a late confirm.
- Coins transfer harness on a temp DB (8 checks) runs `coins.execute` with a 500-coin sender and a fake mention: the command posts one confirmation prompt naming the amount and member, the balances stay at 500/0 until the sender types `confirm`, then the transfer moves 50 coins (450/50) and reports the result.
- Quiz integration test on a temp DB with fake guild/member/channel/role objects (`C:\Users\mino\AppData\Local\Temp\opencode\quiz-test.mjs`, **128 checks**): quiz tables/index, default settings, settings/embed/button roundtrip, question creation ordering (positions increment correctly), choice kinds, update/move/delete, score normalisation to 10 for 1/3/7 questions, half-score units and unanswered counts, choice-shuffle permutation/no-mutation units, command failure paths (unconfigured, no questions, admin/bot targets, managed/admin role, non-text channel), full `quiz @member` flow (role strip + managed keep, channel hide/allow overwrites, configurable start embed/button, shuffled option menus with answer index mapped back to the half choice in the snapshot, original bank order preserved, outsider/second-start refusals, timeout path, stale answer refusal, answer path, closing embed placeholders, delayed restore timing, exact role restoration, report score `2.5 / 10` with answers/correct answers/counts and quiet mentions, no active session left), new-channel hiding through `channelCreate`, startup recovery of a pending session (restore + aborted + warning), and aborted start-button refusal. Plus `quiz-panel-test.mjs` **75 checks** (auth/session, GET defaults/lists incl. every assignable role beyond 60, settings validation incl. one-of-pair, bad role/channel, delay bounds, embed image/color/button validation, valid save + overwrite reconcile, question prompt/duration/choices/score-kind/count validation, create/update/move/delete/not-found, cleared role+channel, admin UI tab/render/endpoints labels). `loadtest` LOAD OK (62 commands / 58 slash), `node --check` on every new/edited file, and the existing graveyard (174), graveyard-panel (49) suites remain green.
- Graveyard integration test on a temp DB with fake guild/member/channel/role objects (`C:\Users\mino\AppData\Local\Temp\opencode\graveyard-test.mjs`, **174 checks**): the two tables and partial unique active index, settings save/update/remove-channel/configuredAt preservation, active/released records and re-burial, last-seen map from messages/voice/presence, `recordPresence` zero-message rows and non-rewinding timestamps, role/channel/member validation guards, setup overwrite reconciliation and idempotence, new-channel hiding and parent category neutralisation, `channelCreate`/`channelDelete`/`guildMemberRemove` hooks, `presenceUpdate` online/offline/bot handling, automatic burial (inactive, online, recent message, recent join, missing join floor, bot/owner/admin/higher-role skip, existing role adoption, access role removal/restore, failure rollback, unmanageable access role), manual-removal/leave release, revival (active, stale role, stuck/remove failure, access restore, reason/actor recording, fresh-week grace and re-burial), scheduler cache tick and missing guild tolerance, and the three commands (Manage Server guard, prefix mentions/ids, slash paths, empty/list embed, unknown member, not buried, slash schema). Plus `loadtest` LOAD OK (62 commands / 57 slash), `panel-test` 123 checks green, `node --check` on every new/edited file.

## Useful context

- User's Discord application ID: `1558788065873371138`.
- Correct invite URL:
  `https://discord.com/oauth2/authorize?client_id=1558788065873371138&scope=bot%20applications.commands&permissions=275146697792`
- Data lives in `data/bot.db` locally, `bot-data` volume in Docker, `data/bot.db` on the panel host. Back up by stopping the process and downloading/copying the DB.
- The user prefers concise, direct explanations and wants to be told when something is wrong rather than reassured.
