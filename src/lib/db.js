import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { createLogger } from './logger.js';
import { normalizeForMatch } from './text.js';

const logger = createLogger('db');

let database = null;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS birthdays (
    guild_id   TEXT    NOT NULL,
    user_id    TEXT    NOT NULL,
    month      INTEGER NOT NULL CHECK (month BETWEEN 1 AND 12),
    day        INTEGER NOT NULL CHECK (day BETWEEN 1 AND 31),
    year       INTEGER,
    timezone   TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (guild_id, user_id)
  );

  CREATE INDEX IF NOT EXISTS idx_birthdays_month
    ON birthdays (guild_id, month);

  CREATE TABLE IF NOT EXISTS guild_settings (
    guild_id            TEXT PRIMARY KEY,
    birthday_role_id    TEXT,
    timezone            TEXT,
    birthday_channel_id TEXT,
    birthday_message    TEXT,
    birthday_gif_url    TEXT,
    updated_at          INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS birthday_assignments (
    guild_id TEXT NOT NULL,
    user_id  TEXT NOT NULL,
    role_id  TEXT NOT NULL,
    date_key TEXT NOT NULL,
    PRIMARY KEY (guild_id, user_id)
  );

  -- One row per member per day, so a restart never posts a second greeting.
  CREATE TABLE IF NOT EXISTS birthday_greetings (
    guild_id   TEXT    NOT NULL,
    user_id    TEXT    NOT NULL,
    date_key   TEXT    NOT NULL,
    channel_id TEXT    NOT NULL,
    sent_at    INTEGER NOT NULL,
    PRIMARY KEY (guild_id, user_id, date_key)
  );

  CREATE TABLE IF NOT EXISTS welcome_settings (
    guild_id           TEXT PRIMARY KEY,
    channel_id         TEXT,
    rules_channel_id   TEXT,
    general_channel_id TEXT,
    mode               TEXT,
    forced_style       TEXT,
    enabled            TEXT,
    last_style         TEXT,
    gif_url            TEXT,
    updated_at         INTEGER NOT NULL
  );

  -- Only edited pieces are stored; anything missing falls back to the style's
  -- default text in welcome-styles.js.
  CREATE TABLE IF NOT EXISTS welcome_texts (
    guild_id TEXT NOT NULL,
    style    TEXT NOT NULL,
    piece    TEXT NOT NULL,
    value    TEXT NOT NULL,
    PRIMARY KEY (guild_id, style, piece)
  );

  -- One optional GIF per card style.
  CREATE TABLE IF NOT EXISTS welcome_gifs (
    guild_id TEXT NOT NULL,
    style    TEXT NOT NULL,
    url      TEXT NOT NULL,
    PRIMARY KEY (guild_id, style)
  );

  -- The channel that receives summaries (the "management" room). The channel
  -- being summarized is a command option, never this one.
  CREATE TABLE IF NOT EXISTS summary_settings (
    guild_id   TEXT PRIMARY KEY,
    channel_id TEXT,
    updated_at INTEGER NOT NULL
  );

  -- Every generated report, with the exact range it covered, so a PDF/HTML
  -- export can be regenerated later without calling the model again.
  CREATE TABLE IF NOT EXISTS summaries (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id      TEXT    NOT NULL,
    channel_id    TEXT    NOT NULL,
    kind          TEXT    NOT NULL,
    prompt        TEXT,
    range_start   INTEGER NOT NULL,
    range_end     INTEGER NOT NULL,
    message_count INTEGER NOT NULL,
    body          TEXT    NOT NULL,
    created_by    TEXT    NOT NULL,
    created_at    INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_summaries_guild
    ON summaries (guild_id, created_at DESC);

  -- Server-wide keyword alerts. One shared list per guild; every alert is
  -- posted to the channel in watch_settings instead of being DMed to whoever
  -- added the term. created_by only records who added it.
  CREATE TABLE IF NOT EXISTS watch_terms (
    guild_id   TEXT    NOT NULL,
    term       TEXT    NOT NULL,
    created_by TEXT    NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (guild_id, term)
  );

  CREATE TABLE IF NOT EXISTS watch_settings (
    guild_id   TEXT PRIMARY KEY,
    channel_id TEXT,
    updated_at INTEGER NOT NULL
  );

  -- Channels and categories where keyword alerts must stay quiet. A category id
  -- also covers every channel underneath it.
  CREATE TABLE IF NOT EXISTS watch_ignored_channels (
    guild_id   TEXT    NOT NULL,
    channel_id TEXT    NOT NULL,
    created_by TEXT    NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (guild_id, channel_id)
  );

  -- Server jargon handed to the model so summaries use the right vocabulary.
  CREATE TABLE IF NOT EXISTS glossary (
    guild_id   TEXT NOT NULL,
    term       TEXT NOT NULL,
    meaning    TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (guild_id, term)
  );

  -- Recurring reports, one row per channel. mode is 'interval' or 'daily';
  -- interval_ms or minute_of_day carries the cadence. last_run_at is both the
  -- window start for the next report and the "already ran" marker.
  CREATE TABLE IF NOT EXISTS summary_schedules (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id      TEXT    NOT NULL,
    channel_id    TEXT    NOT NULL,
    kind          TEXT    NOT NULL,
    prompt        TEXT,
    mode          TEXT    NOT NULL,
    interval_ms   INTEGER,
    minute_of_day INTEGER,
    enabled       INTEGER NOT NULL DEFAULT 1,
    last_run_at   INTEGER,
    created_by    TEXT    NOT NULL,
    created_at    INTEGER NOT NULL,
    UNIQUE (guild_id, channel_id)
  );

  -- Per-server shortcuts: a message whose first word is the trigger runs the
  -- named command with the rest of the message as arguments, so typing
  -- مسح 100 behaves like the prefixed clear command. trigger is the
  -- normalized form; label keeps what the admin typed so the list reads
  -- naturally.
  CREATE TABLE IF NOT EXISTS command_aliases (
    guild_id   TEXT    NOT NULL,
    trigger    TEXT    NOT NULL,
    label      TEXT    NOT NULL,
    command    TEXT    NOT NULL,
    created_by TEXT    NOT NULL,
    created_at INTEGER NOT NULL,
    channel_mode TEXT,
    PRIMARY KEY (guild_id, trigger)
  );

  -- Channels where an alias is allowed (mode 'allow') or blocked (mode 'deny').
  -- An empty list with a NULL mode means "everywhere".
  CREATE TABLE IF NOT EXISTS command_alias_channels (
    guild_id   TEXT NOT NULL,
    trigger    TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    PRIMARY KEY (guild_id, trigger, channel_id)
  );

  -- Where exile actions are reported. Kept separate from the exile roles so the
  -- log survives re-running setup or remapping a level.
  CREATE TABLE IF NOT EXISTS exile_settings (
    guild_id       TEXT PRIMARY KEY,
    log_channel_id TEXT,
    updated_at     INTEGER NOT NULL
  );

  -- A role is "set up" once its channel rules have been applied. This is a
  -- separate table because a setup with no exceptions stores no channel rows,
  -- and "no rows" must not be read as "never configured".
  CREATE TABLE IF NOT EXISTS exile_setups (
    guild_id      TEXT    NOT NULL,
    role_id       TEXT    NOT NULL,
    configured_at INTEGER NOT NULL,
    PRIMARY KEY (guild_id, role_id)
  );

  -- One role per level: 'main', '1' … '10'.
  CREATE TABLE IF NOT EXISTS exile_roles (
    guild_id   TEXT    NOT NULL,
    level      TEXT    NOT NULL,
    role_id    TEXT    NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (guild_id, level)
  );

  CREATE UNIQUE INDEX IF NOT EXISTS idx_exile_roles_role
    ON exile_roles (guild_id, role_id);

  -- Channels that stay visible for one role. Per role, so every level can have
  -- its own exception list.
  CREATE TABLE IF NOT EXISTS exile_channels (
    guild_id   TEXT NOT NULL,
    role_id    TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    PRIMARY KEY (guild_id, role_id, channel_id)
  );

  -- Active exiles (released_at IS NULL) plus their release record for the
  -- audit trail. The partial unique index allows a member to be exiled again
  -- after being released, but never twice at once.
  CREATE TABLE IF NOT EXISTS exiles (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id       TEXT    NOT NULL,
    user_id        TEXT    NOT NULL,
    level          TEXT    NOT NULL,
    role_id        TEXT    NOT NULL,
    reason         TEXT,
    created_by     TEXT    NOT NULL,
    created_at     INTEGER NOT NULL,
    released_by    TEXT,
    released_at    INTEGER,
    release_reason TEXT,
    original_role_ids TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_exiles_guild
    ON exiles (guild_id, released_at, created_at DESC);

  CREATE UNIQUE INDEX IF NOT EXISTS idx_exiles_one_active
    ON exiles (guild_id, user_id) WHERE released_at IS NULL;

  -- The graveyard role and the one channel (with the ticket panel) that stays
  -- visible to its members. Auto-assignment pauses while either is unset.
  -- panel_message_id is the auto-posted revive button message in that channel.
  CREATE TABLE IF NOT EXISTS graveyard_settings (
    guild_id         TEXT PRIMARY KEY,
    role_id          TEXT,
    channel_id       TEXT,
    panel_message_id TEXT,
    configured_at    INTEGER,
    updated_at       INTEGER NOT NULL
  );

  -- Active burials (released_at IS NULL) and manual revivals for the history.
  -- Auto-assignment only ever inserts active rows; release happens from the
  -- revive command, a manual role removal, or the member leaving the server.
  CREATE TABLE IF NOT EXISTS graveyard_records (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id            TEXT    NOT NULL,
    user_id             TEXT    NOT NULL,
    role_id             TEXT    NOT NULL,
    buried_at           INTEGER NOT NULL,
    reason              TEXT,
    removed_access_role INTEGER NOT NULL DEFAULT 0,
    released_by         TEXT,
    released_at         INTEGER,
    release_reason      TEXT,
    original_role_ids   TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_graveyard_records_guild
    ON graveyard_records (guild_id, released_at, buried_at DESC);

  CREATE UNIQUE INDEX IF NOT EXISTS idx_graveyard_records_one_active
    ON graveyard_records (guild_id, user_id) WHERE released_at IS NULL;

  -- The quiz package. Settings hold the hiding role, the one channel the
  -- member can see, the optional report channel and the two editable embeds
  -- (stored as JSON). Questions carry their own duration; choices carry their
  -- score kind (full, half or wrong) and are ordered.
  CREATE TABLE IF NOT EXISTS quiz_settings (
    guild_id          TEXT PRIMARY KEY,
    role_id           TEXT,
    channel_id        TEXT,
    report_channel_id TEXT,
    start_embed       TEXT,
    end_embed         TEXT,
    end_delay_seconds INTEGER NOT NULL DEFAULT 5,
    updated_at        INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS quiz_questions (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id         TEXT    NOT NULL,
    position         INTEGER NOT NULL DEFAULT 0,
    prompt           TEXT    NOT NULL,
    duration_seconds INTEGER NOT NULL DEFAULT 30,
    created_at       INTEGER NOT NULL,
    updated_at       INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_quiz_questions_guild
    ON quiz_questions (guild_id, position, id);

  CREATE TABLE IF NOT EXISTS quiz_choices (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    question_id INTEGER NOT NULL,
    position    INTEGER NOT NULL DEFAULT 0,
    text        TEXT    NOT NULL,
    score_kind  TEXT    NOT NULL DEFAULT 'wrong'
  );

  CREATE INDEX IF NOT EXISTS idx_quiz_choices_question
    ON quiz_choices (question_id, position, id);

  -- One row per quiz attempt. A snapshot of the questions is stored when the
  -- quiz starts so editing the bank mid-quiz cannot change a running quiz.
  -- original_role_ids is what must be put back after the closing embed.
  CREATE TABLE IF NOT EXISTS quiz_sessions (
    id                TEXT PRIMARY KEY,
    guild_id          TEXT    NOT NULL,
    user_id           TEXT    NOT NULL,
    role_id           TEXT    NOT NULL,
    channel_id        TEXT    NOT NULL,
    report_channel_id TEXT,
    status            TEXT    NOT NULL DEFAULT 'preparing',
    original_role_ids TEXT    NOT NULL DEFAULT '[]',
    had_quiz_role     INTEGER NOT NULL DEFAULT 0,
    questions_json    TEXT    NOT NULL,
    answers_json      TEXT    NOT NULL DEFAULT '[]',
    current_index     INTEGER NOT NULL DEFAULT 0,
    start_message_id  TEXT,
    started_by        TEXT,
    started_at        INTEGER,
    ended_at          INTEGER,
    created_at        INTEGER NOT NULL,
    updated_at        INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_quiz_sessions_guild
    ON quiz_sessions (guild_id, status);

  -- Roles allowed to run one command despite missing the Discord permission the
  -- command normally requires. Grants never bypass hierarchy checks inside the
  -- command itself.
  CREATE TABLE IF NOT EXISTS command_permissions (
    guild_id   TEXT    NOT NULL,
    command    TEXT    NOT NULL,
    role_id    TEXT    NOT NULL,
    created_by TEXT    NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (guild_id, command, role_id)
  );

  -- The role used for /mute. Stored so renaming it does not break unmute.
  -- The "configured" flag records whether the channel overwrites have been
  -- written, so adopting a hand-made Muted role still gets muted once, without
  -- re-editing every channel on every mute.
  CREATE TABLE IF NOT EXISTS mute_settings (
    guild_id    TEXT PRIMARY KEY,
    role_id     TEXT,
    configured  INTEGER NOT NULL DEFAULT 0,
    updated_at  INTEGER NOT NULL
  );

  -- Temporary mutes and bans. The scheduler removes the role/ban when
  -- expires_at passes, so a restart cannot lose the expiry.
  CREATE TABLE IF NOT EXISTS moderation_expiries (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id   TEXT    NOT NULL,
    user_id    TEXT    NOT NULL,
    kind       TEXT    NOT NULL,
    role_id    TEXT,
    reason     TEXT,
    created_by TEXT    NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );

  CREATE UNIQUE INDEX IF NOT EXISTS idx_moderation_expiries_once
    ON moderation_expiries (guild_id, user_id, kind);

  CREATE INDEX IF NOT EXISTS idx_moderation_expiries_due
    ON moderation_expiries (expires_at);

  -- Activity totals per member. Live tracking starts when the bot first sees
  -- the server; older messages can be imported once with /backfill.
  CREATE TABLE IF NOT EXISTS activity_members (
    guild_id         TEXT    NOT NULL,
    user_id          TEXT    NOT NULL,
    messages         INTEGER NOT NULL DEFAULT 0,
    voice_seconds    INTEGER NOT NULL DEFAULT 0,
    first_message_at INTEGER,
    last_message_at  INTEGER,
    last_active_at   INTEGER,
    last_seen_at     INTEGER,
    PRIMARY KEY (guild_id, user_id)
  );

  CREATE INDEX IF NOT EXISTS idx_activity_members_messages
    ON activity_members (guild_id, messages DESC);

  CREATE INDEX IF NOT EXISTS idx_activity_members_voice
    ON activity_members (guild_id, voice_seconds DESC);

  -- Per-channel totals. Thread messages are counted under their parent
  -- channel, so "most active channels" stays readable.
  CREATE TABLE IF NOT EXISTS activity_channels (
    guild_id        TEXT    NOT NULL,
    channel_id      TEXT    NOT NULL,
    messages        INTEGER NOT NULL DEFAULT 0,
    voice_seconds   INTEGER NOT NULL DEFAULT 0,
    last_message_at INTEGER,
    PRIMARY KEY (guild_id, channel_id)
  );

  -- Daily buckets power the 7d/30d leaderboards without losing all-time
  -- totals. day is YYYY-MM-DD in the bot's TIMEZONE.
  CREATE TABLE IF NOT EXISTS activity_member_days (
    guild_id      TEXT    NOT NULL,
    user_id       TEXT    NOT NULL,
    day           TEXT    NOT NULL,
    messages      INTEGER NOT NULL DEFAULT 0,
    voice_seconds INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (guild_id, user_id, day)
  );

  CREATE INDEX IF NOT EXISTS idx_activity_member_days_lookup
    ON activity_member_days (guild_id, day);

  CREATE TABLE IF NOT EXISTS activity_channel_days (
    guild_id      TEXT    NOT NULL,
    channel_id    TEXT    NOT NULL,
    day           TEXT    NOT NULL,
    messages      INTEGER NOT NULL DEFAULT 0,
    voice_seconds INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (guild_id, channel_id, day)
  );

  CREATE INDEX IF NOT EXISTS idx_activity_channel_days_lookup
    ON activity_channel_days (guild_id, day);

  -- One open voice session per member. joined_at survives restarts; a
  -- last_seen_at heartbeat bounds how much time a crash can overcount.
  CREATE TABLE IF NOT EXISTS activity_voice_sessions (
    guild_id     TEXT    NOT NULL,
    user_id      TEXT    NOT NULL,
    channel_id   TEXT    NOT NULL,
    joined_at    INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    PRIMARY KEY (guild_id, user_id)
  );

  -- When tracking started, so the commands can say how complete the numbers
  -- are instead of implying they cover the server's whole history. messages_since
  -- moves back when older history is imported; voice_since stays at the live
  -- start because Discord cannot replay voice sessions.
  CREATE TABLE IF NOT EXISTS activity_meta (
    guild_id       TEXT PRIMARY KEY,
    tracking_since INTEGER NOT NULL,
    messages_since INTEGER,
    voice_since    INTEGER,
    updated_at     INTEGER NOT NULL
  );

  -- Resumable message backfill. One row per channel, with the oldest message id
  -- fetched so far. A restart resumes from the cursor instead of re-reading the
  -- whole channel, and the counters let /backfill status say how far it got.
  CREATE TABLE IF NOT EXISTS activity_backfill (
    guild_id   TEXT    NOT NULL,
    channel_id TEXT    NOT NULL,
    cursor_id  TEXT,
    oldest_at  INTEGER,
    done       INTEGER NOT NULL DEFAULT 0,
    fetched    INTEGER NOT NULL DEFAULT 0,
    error      TEXT,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (guild_id, channel_id)
  );

  -- The numbers on a member's profile card. nightmare and vex are entered by
  -- staff and add up to XP; punish_mini counts raw punishment points so the
  -- card can show floor(punish_mini / 7) without losing the remainder.
  CREATE TABLE IF NOT EXISTS profiles (
    guild_id     TEXT    NOT NULL,
    user_id      TEXT    NOT NULL,
    title        TEXT,
    nightmare    INTEGER NOT NULL DEFAULT 0,
    vex          INTEGER NOT NULL DEFAULT 0,
    punish_mini  INTEGER NOT NULL DEFAULT 0,
    good_behavior INTEGER NOT NULL DEFAULT 0,
    show_birthday INTEGER NOT NULL DEFAULT 1,
    background   TEXT,
    coins        INTEGER NOT NULL DEFAULT 0,
    level_coins_paid INTEGER NOT NULL DEFAULT 0,
    xp_penalty   INTEGER NOT NULL DEFAULT 0,
    xp_seen      INTEGER NOT NULL DEFAULT 0,
    xp_adjust    INTEGER NOT NULL DEFAULT 0,
    created_at   INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL,
    PRIMARY KEY (guild_id, user_id)
  );

  -- One row per guild, so one-time imports (the exile history, the coin
  -- backfill) never run twice.
  CREATE TABLE IF NOT EXISTS profile_meta (
    guild_id        TEXT PRIMARY KEY,
    exile_seeded_at INTEGER,
    coins_seeded_at INTEGER,
    updated_at      INTEGER NOT NULL
  );

  -- The shared coin wallet. One balance per member across every server: the
  -- wallets table is the source of truth and profiles.coins only mirrors it.
  CREATE TABLE IF NOT EXISTS wallets (
    user_id    TEXT    PRIMARY KEY,
    coins      INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  );

  -- One row once the per-guild balances have been merged into the wallets
  -- table, so the import never runs twice.
  CREATE TABLE IF NOT EXISTS wallet_meta (
    id         INTEGER PRIMARY KEY CHECK (id = 1),
    seeded_at  INTEGER NOT NULL
  );

  -- Coin transfers are on by default; a guild can turn them off.
  CREATE TABLE IF NOT EXISTS coin_settings (
    guild_id         TEXT PRIMARY KEY,
    transfer_enabled INTEGER NOT NULL DEFAULT 1,
    updated_at       INTEGER NOT NULL
  );

  -- One signed row for every coin movement. balance_after is written in the
  -- same transaction as the profile update, so the history can be audited
  -- without replaying it. type is earn, backfill, transfer_in, transfer_out,
  -- transfer_fee (burned), purchase, refund, admin_add, admin_remove or adjust.
  CREATE TABLE IF NOT EXISTS coin_transactions (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id      TEXT    NOT NULL,
    user_id       TEXT    NOT NULL,
    amount        INTEGER NOT NULL,
    balance_after INTEGER NOT NULL,
    type          TEXT    NOT NULL,
    actor_id      TEXT,
    detail        TEXT,
    created_at    INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS coin_transactions_member
    ON coin_transactions (guild_id, user_id, id);

  CREATE INDEX IF NOT EXISTS coin_transactions_guild
    ON coin_transactions (guild_id, created_at);

  -- Outstanding debts from charges a member could not fully cover (such as a
  -- graveyard revive). The next coins they receive repay this balance first.
  CREATE TABLE IF NOT EXISTS coin_debts (
    guild_id   TEXT    NOT NULL,
    user_id    TEXT    NOT NULL,
    amount     INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (guild_id, user_id)
  );

  -- Store overrides. The items themselves live in src/services/store-catalog.js;
  -- a row here only changes one guild's price or hides an item.
  CREATE TABLE IF NOT EXISTS store_items (
    guild_id   TEXT    NOT NULL,
    item_key   TEXT    NOT NULL,
    price      INTEGER,
    enabled    INTEGER,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (guild_id, item_key)
  );

  -- One row per purchase. status goes pending -> fulfilled, or
  -- pending -> refunded when the delivery fails after the coins were taken.
  CREATE TABLE IF NOT EXISTS store_purchases (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id   TEXT    NOT NULL,
    user_id    TEXT    NOT NULL,
    item_key   TEXT    NOT NULL,
    price      INTEGER NOT NULL,
    status     TEXT    NOT NULL,
    detail     TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS store_purchases_member
    ON store_purchases (guild_id, user_id, item_key);

  -- Instant character ownership. The same character may be owned by several
  -- members, but a member can own it only once.
  CREATE TABLE IF NOT EXISTS character_owners (
    guild_id     TEXT    NOT NULL,
    user_id      TEXT    NOT NULL,
    character_id TEXT    NOT NULL,
    owned_at     INTEGER NOT NULL,
    paid_price   INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (guild_id, user_id, character_id)
  );

  CREATE INDEX IF NOT EXISTS character_owners_character
    ON character_owners (guild_id, character_id);

  -- One live row per rented item per member. Renewal pushes expires_at forward
  -- in place, so "how long do I have left" is one row, not a chain. The money
  -- history stays in store_purchases; detail carries what to revoke at expiry.
  CREATE TABLE IF NOT EXISTS store_rentals (
    guild_id    TEXT    NOT NULL,
    user_id     TEXT    NOT NULL,
    item_key    TEXT    NOT NULL,
    purchase_id INTEGER,
    detail      TEXT,
    started_at  INTEGER NOT NULL,
    expires_at  INTEGER NOT NULL,
    reminders   TEXT,
    status      TEXT    NOT NULL DEFAULT 'active',
    updated_at  INTEGER NOT NULL,
    PRIMARY KEY (guild_id, user_id, item_key)
  );

  CREATE INDEX IF NOT EXISTS store_rentals_due
    ON store_rentals (status, expires_at);

  -- The role that marks members who currently rent something from the store.
  CREATE TABLE IF NOT EXISTS store_settings (
    guild_id       TEXT PRIMARY KEY,
    rental_role_id TEXT,
    updated_at     INTEGER NOT NULL
  );

  -- Per-guild overrides for the rentable rooms (hours, featured flag, channel
  -- and access-role mapping). Price and enabled reuse store_items.
  CREATE TABLE IF NOT EXISTS room_rental_settings (
    guild_id   TEXT    NOT NULL,
    room_key   TEXT    NOT NULL,
    hours      INTEGER,
    featured   INTEGER,
    channels   TEXT,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (guild_id, room_key)
  );

  -- Auto-created access roles for rental rooms, so a second rental reuses the
  -- same role instead of creating a new one.
  CREATE TABLE IF NOT EXISTS room_access_roles (
    guild_id   TEXT    NOT NULL,
    room_key   TEXT    NOT NULL,
    channel_id TEXT    NOT NULL,
    role_id    TEXT    NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (guild_id, room_key, channel_id)
  );

  -- Friday rotations: a staff-defined bundle of catalogue items sold at a
  -- discount for one week. Items live as JSON because a rotation is read and
  -- written as one unit; the state row records which bundle is live and until
  -- when, so a restart cannot re-pick mid-week.
  CREATE TABLE IF NOT EXISTS store_rotations (
    guild_id     TEXT    NOT NULL,
    rotation_key TEXT    NOT NULL,
    name         TEXT    NOT NULL,
    discount     INTEGER NOT NULL,
    items        TEXT,
    enabled      INTEGER NOT NULL DEFAULT 1,
    updated_at   INTEGER NOT NULL,
    PRIMARY KEY (guild_id, rotation_key)
  );

  CREATE TABLE IF NOT EXISTS store_rotation_state (
    guild_id     TEXT PRIMARY KEY,
    rotation_key TEXT,
    period_start INTEGER,
    period_end   INTEGER,
    updated_at   INTEGER NOT NULL
  );

  -- Rotation settings. An absent row means the defaults: on, auto, 8 shown,
  -- 4 discounted, 15–40% in 1% steps, backgrounds + titles, hide the rest.
  CREATE TABLE IF NOT EXISTS store_rotation_settings (
    guild_id     TEXT PRIMARY KEY,
    enabled      INTEGER NOT NULL DEFAULT 1,
    mode         TEXT    NOT NULL DEFAULT 'auto',
    slots        INTEGER NOT NULL DEFAULT 8,
    discounted   INTEGER NOT NULL DEFAULT 4,
    min_discount INTEGER NOT NULL DEFAULT 15,
    max_discount INTEGER NOT NULL DEFAULT 40,
    categories   TEXT    NOT NULL DEFAULT '["background","title"]',
    hide_rest    INTEGER NOT NULL DEFAULT 1,
    character_slots INTEGER NOT NULL DEFAULT 8,
    updated_at   INTEGER NOT NULL
  );

  -- One shelf per guild per local Friday week. The mode and hide flag are baked
  -- in at pick time, so changing a setting never rearranges the live shelf; it
  -- applies at the next pick. These rows double as the 2-week cooldown history.
  CREATE TABLE IF NOT EXISTS store_rotation_shelves (
    guild_id     TEXT    NOT NULL,
    period_start INTEGER NOT NULL,
    period_end   INTEGER NOT NULL,
    mode         TEXT    NOT NULL,
    rotation_key TEXT,
    name         TEXT    NOT NULL,
    items        TEXT    NOT NULL,
    hide_rest    INTEGER NOT NULL DEFAULT 1,
    relaxed      INTEGER NOT NULL DEFAULT 0,
    created_at   INTEGER NOT NULL,
    PRIMARY KEY (guild_id, period_start)
  );

  -- Staff overrides for the current week: show an item that was not picked
  -- and/or set its own discount. They are extra, never a replacement for an
  -- auto slot, and rotation-pick clears them with a confirmation.
  CREATE TABLE IF NOT EXISTS store_rotation_overrides (
    guild_id     TEXT    NOT NULL,
    period_start INTEGER NOT NULL,
    item_key     TEXT    NOT NULL,
    discount     INTEGER,
    forced       INTEGER NOT NULL DEFAULT 1,
    updated_at   INTEGER NOT NULL,
    PRIMARY KEY (guild_id, period_start, item_key)
  );

  -- A paid character-name reservation. A pending row can be renamed by its
  -- owner for free and is listed for managers in the store's Characters tab.
  -- status is pending, approved, rejected or cancelled.
  -- Auctions. One live lot per server, bids typed as numbers in a dedicated
  -- channel. A bid is escrowed immediately: the coins leave profiles.coins and
  -- a ledger row records the hold, so an outbid member is refunded in place and
  -- the winner is already paid when the lot settles.
  -- status: live -> settling -> sold | refunded | failed, or live -> unsold | cancelled.
  CREATE TABLE IF NOT EXISTS auction_lots (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id      TEXT    NOT NULL,
    channel_id    TEXT,
    message_id    TEXT,
    lot_type      TEXT    NOT NULL,  -- custom | catalog | character
    title         TEXT    NOT NULL,
    description   TEXT,
    image_url     TEXT,
    item_key      TEXT,
    character_id  TEXT,
    start_price   INTEGER NOT NULL,
    reserve_price INTEGER,
    status        TEXT    NOT NULL,
    winner_id     TEXT,
    winning_bid   INTEGER,
    purchase_id   INTEGER,
    reminders     TEXT,
    ends_at       INTEGER NOT NULL,
    -- ends_at + the anti-snipe cap, fixed at creation so extensions can never
    -- roll a lot forward indefinitely.
    end_cap       INTEGER NOT NULL,
    extended_ms   INTEGER NOT NULL DEFAULT 0,
    created_by    TEXT    NOT NULL,
    created_at    INTEGER NOT NULL,
    sold_at       INTEGER,
    delivered_at  INTEGER,
    close_reason  TEXT,
    updated_at    INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS auction_lots_live
    ON auction_lots (guild_id, status, ends_at);

  CREATE TABLE IF NOT EXISTS auction_bids (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    lot_id     INTEGER NOT NULL,
    guild_id   TEXT    NOT NULL,
    user_id    TEXT    NOT NULL,
    user_name  TEXT,
    amount     INTEGER NOT NULL,
    status     TEXT    NOT NULL DEFAULT 'held', -- held | outbid | won | refunded
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS auction_bids_lot
    ON auction_bids (lot_id, status, amount);

  CREATE INDEX IF NOT EXISTS auction_bids_member
    ON auction_bids (guild_id, user_id, id);

  -- The one channel where numbers are bids. A missing row means auctions are
  -- not usable yet: /auction channel sets it.
  CREATE TABLE IF NOT EXISTS auction_settings (
    guild_id   TEXT PRIMARY KEY,
    channel_id TEXT,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS character_reservations (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id    TEXT    NOT NULL,
    user_id     TEXT    NOT NULL,
    user_name   TEXT,
    name        TEXT    NOT NULL,
    status      TEXT    NOT NULL DEFAULT 'pending',
    price       INTEGER NOT NULL DEFAULT 0,
    purchase_id INTEGER,
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS character_reservations_member
    ON character_reservations (guild_id, user_id, status, id);

  CREATE INDEX IF NOT EXISTS character_reservations_pending
    ON character_reservations (guild_id, status, id);

  -- Channels the bot locked, with the @everyone bits that were in place before
  -- the lock. Saving the old allow/deny lets /unlock put a channel back exactly
  -- as it was instead of allowing everyone to talk again.
  CREATE TABLE IF NOT EXISTS channel_locks (
    guild_id   TEXT    NOT NULL,
    channel_id TEXT    NOT NULL,
    allow      TEXT    NOT NULL,
    deny       TEXT    NOT NULL,
    locked_by  TEXT,
    locked_at  INTEGER NOT NULL,
    PRIMARY KEY (guild_id, channel_id)
  );

  -- Dry-run counterpart to activity_backfill. It walks the same channels but
  -- only counts what it sees, so the totals can be checked without writing.
  CREATE TABLE IF NOT EXISTS activity_backfill_audit (
    guild_id   TEXT    NOT NULL,
    channel_id TEXT    NOT NULL,
    cursor_id  TEXT,
    oldest_at  INTEGER,
    done       INTEGER NOT NULL DEFAULT 0,
    seen       INTEGER NOT NULL DEFAULT 0,
    bots       INTEGER NOT NULL DEFAULT 0,
    system     INTEGER NOT NULL DEFAULT 0,
    newer      INTEGER NOT NULL DEFAULT 0,
    human      INTEGER NOT NULL DEFAULT 0,
    error      TEXT,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (guild_id, channel_id)
  );

  -- Custom emoji usage per guild/emoji/day. A message made only of emoji
  -- increments standalone_count; an emoji inside ordinary text increments
  -- inline_count. The leaderboard adds both, so the split stays visible.
  CREATE TABLE IF NOT EXISTS emoji_usage (
    guild_id         TEXT    NOT NULL,
    emoji_id         TEXT    NOT NULL,
    day              TEXT    NOT NULL,
    inline_count     INTEGER NOT NULL DEFAULT 0,
    standalone_count INTEGER NOT NULL DEFAULT 0,
    last_used_at     INTEGER NOT NULL,
    PRIMARY KEY (guild_id, emoji_id, day)
  );

  CREATE INDEX IF NOT EXISTS idx_emoji_usage_day
    ON emoji_usage (guild_id, day);

  -- Latest known name/animation for an emoji, kept apart from the daily rows so
  -- a rename does not rewrite history and a deleted emoji still has a label.
  CREATE TABLE IF NOT EXISTS emoji_catalog (
    guild_id      TEXT    NOT NULL,
    emoji_id      TEXT    NOT NULL,
    emoji_name    TEXT    NOT NULL,
    animated      INTEGER NOT NULL DEFAULT 0,
    first_seen_at INTEGER NOT NULL,
    last_used_at  INTEGER NOT NULL,
    PRIMARY KEY (guild_id, emoji_id)
  );

  -- Emoji counting may start long after activity tracking, so it keeps its own
  -- live boundary. Backfill only reads older messages, which keeps live and
  -- imported counts from overlapping.
  CREATE TABLE IF NOT EXISTS emoji_meta (
    guild_id         TEXT PRIMARY KEY,
    tracking_since   INTEGER NOT NULL,
    backfilled_since INTEGER,
    updated_at       INTEGER NOT NULL
  );

  -- Resumable emoji-history import, one row per channel, separate from
  -- activity_backfill because the cursors and boundaries are independent.
  CREATE TABLE IF NOT EXISTS emoji_backfill (
    guild_id   TEXT    NOT NULL,
    channel_id TEXT    NOT NULL,
    cursor_id  TEXT,
    oldest_at  INTEGER,
    done       INTEGER NOT NULL DEFAULT 0,
    fetched    INTEGER NOT NULL DEFAULT 0,
    emoji_uses INTEGER NOT NULL DEFAULT 0,
    error      TEXT,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (guild_id, channel_id)
  );

  -- Shared ticket settings: one customizable panel and the transcript log.
  CREATE TABLE IF NOT EXISTS ticket_settings (
    guild_id          TEXT PRIMARY KEY,
    log_channel_id    TEXT,
    panel_channel_id  TEXT,
    panel_message_id  TEXT,
    panel_title       TEXT,
    panel_description TEXT,
    panel_color       INTEGER,
    panel_footer      TEXT,
    panel_image       TEXT,
    panel_thumbnail   TEXT,
    legacy_cleared    INTEGER NOT NULL DEFAULT 0,
    panels_migrated   INTEGER NOT NULL DEFAULT 0,
    updated_at        INTEGER NOT NULL
  );

  -- Named ticket panels. Each panel is its own embed/message and owns the
  -- buttons assigned to it, so a server can post several separate panels.
  CREATE TABLE IF NOT EXISTS ticket_panels (
    guild_id    TEXT    NOT NULL,
    key         TEXT    NOT NULL,
    label       TEXT    NOT NULL,
    channel_id  TEXT,
    message_id  TEXT,
    title       TEXT,
    description TEXT,
    color       INTEGER,
    footer      TEXT,
    image       TEXT,
    thumbnail   TEXT,
    position    INTEGER NOT NULL DEFAULT 0,
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL,
    PRIMARY KEY (guild_id, key)
  );

  CREATE INDEX IF NOT EXISTS idx_ticket_panels_order
    ON ticket_panels (guild_id, position, key);

  -- One row per panel button. Each button chooses its panel, category, ping
  -- roles, welcome text, channel-name template and button appearance.
  CREATE TABLE IF NOT EXISTS ticket_types (
    guild_id         TEXT    NOT NULL,
    key              TEXT    NOT NULL,
    label            TEXT    NOT NULL,
    emoji            TEXT,
    panel_key        TEXT    NOT NULL DEFAULT 'main',
    category_id      TEXT,
    closed_category_id TEXT,
    support_role_ids TEXT,
    ping_role_ids    TEXT,
    log_channel_id   TEXT,
    welcome_message  TEXT,
    name_template    TEXT,
    max_open         INTEGER NOT NULL DEFAULT 1,
    number_start     INTEGER NOT NULL DEFAULT 0,
    color            INTEGER,
    close_action     TEXT    NOT NULL DEFAULT 'delete',
    position         INTEGER NOT NULL DEFAULT 0,
    button_label     TEXT,
    button_style     TEXT,
    created_at       INTEGER NOT NULL,
    updated_at       INTEGER NOT NULL,
    PRIMARY KEY (guild_id, key)
  );

  CREATE INDEX IF NOT EXISTS idx_ticket_types_order
    ON ticket_types (guild_id, position, key);

  -- One row per ticket. The channel id is how buttons and commands find the
  -- owning ticket after a restart; status is open, closed (archived) or deleted.
  -- Numbers are unique per button, not per guild: two buttons may both hand out
  -- #1 because each has its own counter (see ticket_types.number_start).
  CREATE TABLE IF NOT EXISTS tickets (
    id                    INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id              TEXT    NOT NULL,
    channel_id            TEXT,
    number                INTEGER NOT NULL,
    type_key              TEXT    NOT NULL,
    opener_id             TEXT    NOT NULL,
    opener_tag            TEXT,
    status                TEXT    NOT NULL DEFAULT 'open',
    claimed_by            TEXT,
    created_at            INTEGER NOT NULL,
    closed_by             TEXT,
    closed_at             INTEGER,
    close_reason          TEXT,
    transcript_message_id TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_tickets_channel
    ON tickets (guild_id, channel_id);

  CREATE INDEX IF NOT EXISTS idx_tickets_status
    ON tickets (guild_id, status, created_at DESC);

  CREATE UNIQUE INDEX IF NOT EXISTS idx_tickets_number
    ON tickets (guild_id, type_key, number);

  -- Web-viewable ticket transcripts. One row per ticket keeps the latest HTML;
  -- the random token is the path behind the log message's link button, so every
  -- old button keeps opening the same page when a transcript is regenerated.
  CREATE TABLE IF NOT EXISTS ticket_transcripts (
    ticket_id  INTEGER PRIMARY KEY,
    guild_id   TEXT    NOT NULL,
    token      TEXT    NOT NULL UNIQUE,
    html       TEXT    NOT NULL,
    updated_at INTEGER NOT NULL
  );

  -- Where the coin economy reports go. The public log receives every transfer
  -- and every purchase (a burn); the report channel receives the monthly card.
  -- last_report_month is the local 'YYYY-MM' already posted, so a restart can
  -- never publish the same month twice.
  CREATE TABLE IF NOT EXISTS economy_settings (
    guild_id             TEXT PRIMARY KEY,
    log_channel_id       TEXT,
    report_channel_id    TEXT,
    last_report_month    TEXT,
    auto_report_enabled  INTEGER NOT NULL DEFAULT 1,
    updated_at           INTEGER NOT NULL
  );

  -- Countdown timers from /timer. Rows are persisted so a restart (including
  -- the mandatory deploy restart) does not lose a running timer. status is
  -- running -> firing -> done, or cancelled from the message button.
  CREATE TABLE IF NOT EXISTS timers (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id   TEXT    NOT NULL,
    channel_id TEXT    NOT NULL,
    user_id    TEXT    NOT NULL,
    message_id TEXT,
    label      TEXT,
    ends_at    INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    status     TEXT    NOT NULL DEFAULT 'running',
    attempts   INTEGER NOT NULL DEFAULT 0,
    fired_at   INTEGER
  );

  CREATE INDEX IF NOT EXISTS idx_timers_due
    ON timers (status, ends_at);

  -- Admin AI assistant: change requests it files for the bot owner, plus a
  -- light audit trail of the questions it answered.
  CREATE TABLE IF NOT EXISTS assistant_change_requests (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id     TEXT    NOT NULL,
    channel_id   TEXT,
    requester_id TEXT    NOT NULL,
    title        TEXT    NOT NULL,
    details      TEXT    NOT NULL,
    status       TEXT    NOT NULL DEFAULT 'open',
    created_at   INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_assistant_requests_guild
    ON assistant_change_requests (guild_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS assistant_audit (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id   TEXT,
    channel_id TEXT,
    user_id    TEXT    NOT NULL,
    question   TEXT    NOT NULL,
    answer     TEXT,
    ok         INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
  );
`;

// Columns added after the first release. `CREATE TABLE IF NOT EXISTS` does not
// touch existing tables, so they are applied with ALTER TABLE on startup.
const COLUMN_MIGRATIONS = [
  ['graveyard_settings', 'panel_message_id', 'TEXT'],
  ['graveyard_records', 'original_role_ids', 'TEXT'],
  ['exiles', 'original_role_ids', 'TEXT'],
  ['guild_settings', 'birthday_channel_id', 'TEXT'],
  ['guild_settings', 'birthday_message', 'TEXT'],
  ['guild_settings', 'birthday_gif_url', 'TEXT'],
  ['birthdays', 'timezone', 'TEXT'],
  ['welcome_settings', 'gif_url', 'TEXT'],
  ['activity_meta', 'messages_since', 'INTEGER'],
  ['activity_meta', 'voice_since', 'INTEGER'],
  // Last real sighting in the server (message or voice join/leave), separate
  // from last_active_at which also counts simply being online.
  ['activity_members', 'last_seen_at', 'INTEGER'],
  ['ticket_settings', 'panel_channel_id', 'TEXT'],
  ['ticket_settings', 'panel_message_id', 'TEXT'],
  ['ticket_settings', 'panel_title', 'TEXT'],
  ['ticket_settings', 'panel_description', 'TEXT'],
  ['ticket_settings', 'panel_color', 'INTEGER'],
  ['ticket_settings', 'panel_footer', 'TEXT'],
  ['ticket_settings', 'panel_image', 'TEXT'],
  ['ticket_settings', 'panel_thumbnail', 'TEXT'],
  ['ticket_settings', 'legacy_cleared', 'INTEGER NOT NULL DEFAULT 0'],
  ['ticket_settings', 'panels_migrated', 'INTEGER NOT NULL DEFAULT 0'],
  ['ticket_types', 'button_label', 'TEXT'],
  ['ticket_types', 'button_style', 'TEXT'],
  ['ticket_types', 'panel_key', "TEXT NOT NULL DEFAULT 'main'"],
  ['ticket_types', 'number_start', 'INTEGER NOT NULL DEFAULT 0'],
  ['store_rotation_settings', 'character_slots', 'INTEGER NOT NULL DEFAULT 8'],
  ['ticket_types', 'closed_category_id', 'TEXT'],
  ['command_aliases', 'channel_mode', 'TEXT'],
  ['profiles', 'show_birthday', 'INTEGER NOT NULL DEFAULT 1'],
  ['profiles', 'background', 'TEXT'],
  ['profiles', 'coins', 'INTEGER NOT NULL DEFAULT 0'],
  ['profiles', 'level_coins_paid', 'INTEGER NOT NULL DEFAULT 0'],
  ['profiles', 'xp_penalty', 'INTEGER NOT NULL DEFAULT 0'],
  ['profiles', 'xp_seen', 'INTEGER NOT NULL DEFAULT 0'],
  ['profiles', 'xp_adjust', 'INTEGER NOT NULL DEFAULT 0'],
  // Rentals: existing purchases are permanent by definition, so the default
  // keeps every row bought before this feature grandfathered.
  ['store_purchases', 'mode', "TEXT NOT NULL DEFAULT 'permanent'"],
  ['store_items', 'rent_price', 'INTEGER'],
  // The transfer law. 0 turns a limit off; the defaults are deliberately
  // generous because the alternative (no limit at all) was the real hole.
  ['coin_settings', 'transfer_weekly_cap', 'INTEGER NOT NULL DEFAULT 100'],
  ['coin_settings', 'transfer_receive_cap', 'INTEGER NOT NULL DEFAULT 300'],
  ['coin_settings', 'transfer_min_age_days', 'INTEGER NOT NULL DEFAULT 30'],
  ['coin_settings', 'transfer_alert_threshold', 'INTEGER NOT NULL DEFAULT 200'],
  ['profile_meta', 'coins_seeded_at', 'INTEGER'],
  // An auction win writes the same purchase row a shop purchase would, and the
  // unique index below makes settlement retry-safe after a crash.
  ['store_purchases', 'auction_id', 'INTEGER'],
  // A discounted purchase keeps the list price and the percent, so the economy
  // report can show the discount that was granted without replaying details.
  ['store_purchases', 'list_price', 'INTEGER'],
  ['store_purchases', 'discount', 'INTEGER'],
  // Price models (src/services/price-models.js): the active model and the
  // staff-tuned percentage of each one. NULL means the shipped defaults.
  ['store_settings', 'price_model', 'INTEGER NOT NULL DEFAULT 1'],
  ['store_settings', 'price_models', 'TEXT'],
  // Set once the default Friday rotations are written, so a guild that deletes
  // them on purpose does not get them back on the next boot.
  ['store_settings', 'rotations_seeded_at', 'INTEGER'],
  // Per-guild storefront theme. 0/absent is the original Activity UI; 1 serves
  // the Brass Vault UI. Toggled with /store-ui.
  ['store_settings', 'store_ui', 'INTEGER NOT NULL DEFAULT 0'],
  // Per-guild storefront switch. 1/absent is open to everyone; 0 limits the
  // store to members with Manage Server and shows others "coming soon".
  // Toggled with /store-toggle.
  ['store_settings', 'store_enabled', 'INTEGER NOT NULL DEFAULT 1'],
  // Per-guild switch for the game shop (/game-store). 1/absent is open; 0
  // turns the whole section off, independently of the cosmetic store.
  // Toggled with /game-store-toggle.
  ['store_settings', 'game_store_enabled', 'INTEGER NOT NULL DEFAULT 1'],
  // One-time flag: legacy instant character purchases and paid name
  // reservations were refunded and rolled back when manual delivery landed.
  ['store_settings', 'character_orders_migrated', 'INTEGER NOT NULL DEFAULT 0'],
  // Automatic monthly economy report switch (/economy auto). 1/absent keeps
  // the original behaviour: publish the previous month on the first tick.
  ['economy_settings', 'auto_report_enabled', 'INTEGER NOT NULL DEFAULT 1'],
];

function applyMigrations(db) {
  for (const [table, column, type] of COLUMN_MIGRATIONS) {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all();

    if (columns.some((entry) => entry.name === column)) continue;

    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    logger.info(`Migrated SQLite: added ${table}.${column}`);

    // Seed the new server-sighting column from the last recorded message so
    // existing members keep an honest baseline.
    if (table === 'activity_members' && column === 'last_seen_at') {
      db.exec(
        `UPDATE activity_members
         SET last_seen_at = last_message_at
         WHERE last_seen_at IS NULL AND last_message_at IS NOT NULL`,
      );
    }
  }

  // One purchase row per auction win. The index is created after the ALTER so
  // an existing database has the column; INSERT OR IGNORE uses it to make a
  // settlement retry harmless.
  db.exec(
    `CREATE UNIQUE INDEX IF NOT EXISTS store_purchases_auction
       ON store_purchases (auction_id)
      WHERE auction_id IS NOT NULL`,
  );
}

/**
 * Keyword alerts moved from per-member DMs to one shared list posted in one
 * channel. The first table keyed every term by `user_id`, so it is rebuilt
 * once: duplicate words are merged (the earliest add wins) and nothing else is
 * carried over, because the old `broken` flag described a DM that no longer
 * exists.
 */
function migrateWatchTerms(db) {
  const columns = db.prepare('PRAGMA table_info(watch_terms)').all();

  if (columns.length === 0) return;
  if (!columns.some((entry) => entry.name === 'user_id')) return;

  const rows = db
    .prepare('SELECT guild_id, user_id, term, created_at FROM watch_terms ORDER BY created_at ASC, id ASC')
    .all();

  db.exec('BEGIN');

  try {
    db.exec(`
      CREATE TABLE watch_terms_v2 (
        guild_id   TEXT    NOT NULL,
        term       TEXT    NOT NULL,
        created_by TEXT    NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (guild_id, term)
      )
    `);

    const insert = db.prepare(
      'INSERT INTO watch_terms_v2 (guild_id, term, created_by, created_at) VALUES (?, ?, ?, ?)',
    );
    const seen = new Set();
    let merged = 0;

    // Deduplicate the way the matcher compares terms: `Leak`, `leak` and
    // `مُحَمّد`/`محمد` are one word. The earliest add wins, so the spelling and
    // author that started the watch are the ones kept.
    for (const row of rows) {
      const key = `${row.guild_id}\u0000${normalizeForMatch(row.term)}`;

      if (seen.has(key)) {
        merged += 1;
        continue;
      }

      seen.add(key);
      insert.run(row.guild_id, row.term, row.user_id, row.created_at);
    }

    db.exec('DROP TABLE watch_terms');
    db.exec('ALTER TABLE watch_terms_v2 RENAME TO watch_terms');
    db.exec('COMMIT');

    logger.info(
      `Migrated SQLite: watch_terms is now shared per guild (${rows.length} row(s), ${merged} merged)`,
    );
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/**
 * The first welcome GIF lived in `welcome_settings.gif_url` and only Classic
 * used it. Per-style GIFs moved to `welcome_gifs`, so the old value is carried
 * over once and the column blanked — otherwise "reset" would resurrect it.
 */
function migrateLegacyWelcomeGifs(db) {
  const columns = db.prepare('PRAGMA table_info(welcome_settings)').all();

  if (!columns.some((entry) => entry.name === 'gif_url')) return;

  const rows = db
    .prepare('SELECT guild_id, gif_url FROM welcome_settings WHERE gif_url IS NOT NULL')
    .all();

  if (rows.length === 0) return;

  const insert = db.prepare(
    `INSERT INTO welcome_gifs (guild_id, style, url) VALUES (?, 'classic', ?)
     ON CONFLICT (guild_id, style) DO NOTHING`,
  );
  const clear = db.prepare('UPDATE welcome_settings SET gif_url = NULL WHERE guild_id = ?');

  for (const row of rows) {
    insert.run(row.guild_id, row.gif_url);
    clear.run(row.guild_id);
  }

  logger.info(`Migrated SQLite: moved ${rows.length} welcome GIF(s) into welcome_gifs`);
}

/**
 * Ticket numbers used to be unique per guild (`UNIQUE (guild_id, number)`), from
 * when every button shared one counter. Buttons now count on their own, so two
 * buttons legitimately hand out the same number and the old constraint aborted
 * the insert *after* the channel was created. Rebuild the table once: SQLite
 * cannot drop a table-level constraint in place.
 */
function migrateTicketNumberScope(db) {
  const row = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'tickets'")
    .get();

  if (!row?.sql || !/UNIQUE\s*\(\s*guild_id\s*,\s*number\s*\)/i.test(row.sql)) return;

  db.exec('BEGIN');

  try {
    db.exec(`
      CREATE TABLE tickets_v2 (
        id                    INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id              TEXT    NOT NULL,
        channel_id            TEXT,
        number                INTEGER NOT NULL,
        type_key              TEXT    NOT NULL,
        opener_id             TEXT    NOT NULL,
        opener_tag            TEXT,
        status                TEXT    NOT NULL DEFAULT 'open',
        claimed_by            TEXT,
        created_at            INTEGER NOT NULL,
        closed_by             TEXT,
        closed_at             INTEGER,
        close_reason          TEXT,
        transcript_message_id TEXT
      );

      INSERT INTO tickets_v2
        (id, guild_id, channel_id, number, type_key, opener_id, opener_tag,
         status, claimed_by, created_at, closed_by, closed_at, close_reason,
         transcript_message_id)
      SELECT
         id, guild_id, channel_id, number, type_key, opener_id, opener_tag,
         status, claimed_by, created_at, closed_by, closed_at, close_reason,
         transcript_message_id
      FROM tickets;

      DROP TABLE tickets;
      ALTER TABLE tickets_v2 RENAME TO tickets;

      CREATE INDEX IF NOT EXISTS idx_tickets_channel
        ON tickets (guild_id, channel_id);
      CREATE INDEX IF NOT EXISTS idx_tickets_status
        ON tickets (guild_id, status, created_at DESC);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_tickets_number
        ON tickets (guild_id, type_key, number);
    `);

    db.exec('COMMIT');
    logger.info('Migrated SQLite: ticket numbers are now unique per button');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/**
 * Older builds only stored `tracking_since`. Seed the two coverage dates so
 * commands can read them unconditionally; a completed backfill moves
 * `messages_since` further back later.
 */
function migrateActivitySince(db) {
  const result = db
    .prepare(
      `UPDATE activity_meta
       SET messages_since = COALESCE(messages_since, tracking_since),
           voice_since = COALESCE(voice_since, tracking_since)
       WHERE messages_since IS NULL OR voice_since IS NULL`,
    )
    .run();

  if (result.changes > 0) {
    logger.info(`Migrated SQLite: seeded activity coverage dates (${result.changes} guild(s))`);
  }
}

function creditLegacyRefund(db, guildId, userId, amount, detail, now) {
  const refund = Math.max(0, Math.trunc(Number(amount) || 0));

  if (refund <= 0) return;

  const walletRow = db.prepare('SELECT coins FROM wallets WHERE user_id = ?').get(userId);
  let balance = Math.max(0, Math.trunc(Number(walletRow?.coins) || 0)) + refund;
  const setWallet = db.prepare(
    `INSERT INTO wallets (user_id, coins, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT (user_id) DO UPDATE SET coins = excluded.coins, updated_at = excluded.updated_at`,
  );
  const mirrorWallet = db.prepare(
    'UPDATE profiles SET coins = ?, updated_at = ? WHERE user_id = ?',
  );

  setWallet.run(userId, balance, now);
  mirrorWallet.run(balance, now, userId);

  db.prepare(
    `INSERT INTO coin_transactions
       (guild_id, user_id, amount, balance_after, type, actor_id, detail, created_at)
     VALUES (?, ?, ?, ?, 'refund', NULL, ?, ?)`,
  ).run(guildId, userId, refund, balance, JSON.stringify(detail), now);

  const debtRow = db
    .prepare('SELECT amount FROM coin_debts WHERE guild_id = ? AND user_id = ?')
    .get(guildId, userId);
  const debt = Math.max(0, Math.trunc(Number(debtRow?.amount) || 0));

  if (debt > 0 && balance > 0) {
    const repaid = Math.min(debt, balance);
    const after = balance - repaid;
    const remaining = debt - repaid;

    setWallet.run(userId, after, now);
    mirrorWallet.run(after, now, userId);

    if (remaining > 0) {
      db.prepare(
        'UPDATE coin_debts SET amount = ?, updated_at = ? WHERE guild_id = ? AND user_id = ?',
      ).run(remaining, now, guildId, userId);
    } else {
      db.prepare('DELETE FROM coin_debts WHERE guild_id = ? AND user_id = ?').run(guildId, userId);
    }

    db.prepare(
      `INSERT INTO coin_transactions
         (guild_id, user_id, amount, balance_after, type, actor_id, detail, created_at)
       VALUES (?, ?, ?, ?, 'debt_repay', NULL, ?, ?)`,
    ).run(
      guildId,
      userId,
      -repaid,
      after,
      JSON.stringify({ source: 'character_sales_rollback', remainingDebt: remaining }),
      now,
    );
  }
}

/**
 * Characters used to be bought instantly and names could be reserved for coins.
 * The manual-delivery flow replaces both, so every earlier paid row is undone
 * once per guild: the buyer gets the full amount back, ownership disappears and
 * the old reservation override is removed. A flag in `store_settings` keeps the
 * rollback from ever running twice.
 */
function migrateLegacyCharacterSales(db) {
  const guildIds = new Set();

  for (const row of db
    .prepare(
      `SELECT guild_id FROM store_purchases WHERE item_key LIKE 'character:%' OR item_key = 'character-reserve'
       UNION SELECT guild_id FROM character_reservations
       UNION SELECT guild_id FROM store_settings`,
    )
    .all()) {
    guildIds.add(row.guild_id);
  }

  const migrated = new Set(
    db
      .prepare('SELECT guild_id FROM store_settings WHERE character_orders_migrated = 1')
      .all()
      .map((row) => row.guild_id),
  );

  const pendingGuilds = [...guildIds].filter((guildId) => !migrated.has(guildId));

  if (pendingGuilds.length === 0) return;

  const now = Date.now();
  let refundedRows = 0;
  let refundedCoins = 0;

  db.exec('BEGIN');

  try {
    for (const guildId of pendingGuilds) {
      db.prepare(
        `INSERT INTO store_settings (guild_id, updated_at)
         VALUES (?, ?)
         ON CONFLICT (guild_id) DO NOTHING`,
      ).run(guildId, now);

      const seenPurchases = new Set();
      const refund = (userId, price, detail, purchaseId = null) => {
        if (purchaseId !== null) {
          if (seenPurchases.has(purchaseId)) return;
          seenPurchases.add(purchaseId);
        }

        const amount = Math.max(0, Math.trunc(Number(price) || 0));
        refundedRows += 1;
        refundedCoins += amount;
        creditLegacyRefund(db, guildId, userId, amount, detail, now);
      };

      const reservations = db
        .prepare(
          `SELECT * FROM character_reservations
            WHERE guild_id = ? AND status IN ('pending', 'approved')`,
        )
        .all(guildId);

      for (const reservation of reservations) {
        const purchaseId =
          reservation.purchase_id === null ? null : Number(reservation.purchase_id);

        refund(
          reservation.user_id,
          reservation.price,
          {
            source: 'character_sales_rollback',
            itemKey: 'character-reserve',
            itemName: 'Character reservation',
            reservationId: Number(reservation.id),
          },
          purchaseId,
        );

        if (purchaseId !== null) {
          db.prepare(
            "UPDATE store_purchases SET status = 'refunded', updated_at = ? WHERE id = ? AND guild_id = ?",
          ).run(now, purchaseId, guildId);
        }
      }

      db.prepare(
        `UPDATE character_reservations
            SET status = 'cancelled', updated_at = ?
          WHERE guild_id = ? AND status IN ('pending', 'approved')`,
      ).run(now, guildId);

      const characterPurchases = db
        .prepare(
          `SELECT * FROM store_purchases
            WHERE guild_id = ? AND status = 'fulfilled'
              AND (item_key LIKE 'character:%' OR item_key = 'character-reserve')`,
        )
        .all(guildId);

      for (const purchase of characterPurchases) {
        let detail = {};

        try {
          detail = purchase.detail ? JSON.parse(purchase.detail) : {};
        } catch {
          detail = {};
        }

        refund(
          purchase.user_id,
          purchase.price,
          {
            source: 'character_sales_rollback',
            purchaseId: Number(purchase.id),
            itemKey: purchase.item_key,
            itemName: detail.characterName ?? detail.itemName ?? 'Character',
            characterId: detail.characterId ?? null,
          },
          Number(purchase.id),
        );

        db.prepare(
          "UPDATE store_purchases SET status = 'refunded', updated_at = ? WHERE id = ? AND guild_id = ?",
        ).run(now, purchase.id, guildId);
      }

      db.prepare("DELETE FROM store_items WHERE guild_id = ? AND item_key = 'character-reserve'").run(
        guildId,
      );

      db.prepare(
        'UPDATE store_settings SET character_orders_migrated = 1, updated_at = ? WHERE guild_id = ?',
      ).run(now, guildId);
    }

    db.exec('COMMIT');

    if (refundedRows > 0) {
      logger.info(
        `Migrated SQLite: rolled back ${refundedRows} legacy character sale(s), refunded ${refundedCoins} coin(s)`,
      );
    }
  } catch (error) {
    db.exec('ROLLBACK');
    logger.error('Could not roll back legacy character sales', error);
  }
}

/**
 * Merges the old per-guild coin balances into the shared wallet table, once.
 * Each member's merged balance is the sum of what they held in every guild, so
 * coins earned in one server are not lost when the balance becomes global.
 * Every profiles.coins mirror row is rewritten to the merged total too.
 */
function migrateWallets(db) {
  const done = db.prepare('SELECT 1 AS done FROM wallet_meta WHERE id = 1').get();

  if (done) return;

  const rows = db.prepare('SELECT user_id, SUM(coins) AS coins FROM profiles GROUP BY user_id').all();
  const now = Date.now();

  db.exec('BEGIN');

  try {
    const upsert = db.prepare(
      `INSERT INTO wallets (user_id, coins, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT (user_id) DO UPDATE SET coins = excluded.coins, updated_at = excluded.updated_at`,
    );
    let total = 0;

    for (const row of rows) {
      const coins = Math.max(0, Math.trunc(Number(row.coins) || 0));
      total += coins;
      upsert.run(row.user_id, coins, now);
    }

    db.prepare(
      `UPDATE profiles
          SET coins = COALESCE((SELECT coins FROM wallets WHERE wallets.user_id = profiles.user_id), 0)`,
    ).run();
    db.prepare('INSERT INTO wallet_meta (id, seeded_at) VALUES (1, ?)').run(now);

    db.exec('COMMIT');

    if (rows.length > 0) {
      logger.info(
        `Migrated SQLite: unified ${rows.length} wallet(s), ${total} coin(s) merged across guilds`,
      );
    }
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/**
 * Lazily opens the SQLite database and applies the schema.
 * Uses Node's built-in SQLite so there is no native build step.
 */
export function getDb() {
  if (database) return database;

  mkdirSync(config.dataDir, { recursive: true });

  const file = path.join(config.dataDir, 'bot.db');
  database = new DatabaseSync(file);

  database.exec('PRAGMA journal_mode = WAL');
  database.exec('PRAGMA busy_timeout = 5000');
  database.exec(SCHEMA);
  applyMigrations(database);
  migrateWallets(database);
  migrateTicketNumberScope(database);
  migrateActivitySince(database);
  migrateWatchTerms(database);
  migrateLegacyWelcomeGifs(database);
  migrateLegacyCharacterSales(database);

  logger.info(`SQLite ready at ${file}`);
  return database;
}

export function closeDb() {
  if (!database) return;
  database.close();
  database = null;
}
