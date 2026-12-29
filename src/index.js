import { Client, GatewayIntentBits, Partials } from 'discord.js';
import { config } from './config.js';
import { closeDb } from './lib/db.js';
import { loadCommands, loadEvents } from './lib/loaders.js';
import { createLogger } from './lib/logger.js';
import { reportDiscordReachability } from './lib/net-check.js';
import { stopActivityTracking } from './services/activity.js';
import { stopActivityTunnel } from './activity/tunnel.js';
import { stopBackfill } from './services/activity-backfill.js';
import { stopEmojiBackfill } from './services/emoji-backfill.js';
import { startTowerAgent } from './tcc/adapter.js';

const logger = createLogger('bot');

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildPresences,
    GatewayIntentBits.MessageContent,
  ],
  partials: [Partials.Channel],
  rest: {
    // Renaming a channel is limited to a couple of edits per ten minutes.
    // By default discord.js waits for the bucket to reset, which can stall a
    // ticket close for minutes. Reject the edit immediately instead, so callers
    // can skip the rename and carry on.
    rejectOnRateLimit: (data) =>
      String(data.method).toUpperCase() === 'PATCH' && data.route === '/channels/:id',
  },
});

const { commands, aliases } = await loadCommands(config.commandsDir);
client.commands = commands;
client.aliases = aliases;

for (const event of await loadEvents(config.eventsDir)) {
  const handler = (...args) => event.execute(...args, client);

  if (event.once) client.once(event.name, handler);
  else client.on(event.name, handler);
}

// Tower Control Center agent. Does nothing unless TCC_URL and TCC_AGENT_SECRET are set.
try {
  startTowerAgent(client);
} catch (error) {
  logger.error('Tower Control Center agent failed to start (the bot continues without it)', error);
}

client.on('error', (error) => logger.error('Client error', error));
client.on('warn', (message) => logger.warn(message));

client.on('shardError', (error) => logger.error('Gateway error', error));
client.on('shardDisconnect', (event, shardId) =>
  logger.warn(`Shard ${shardId} disconnected (code ${event?.code ?? '?'}), reconnecting`),
);
client.on('shardReconnecting', (shardId) => logger.info(`Shard ${shardId} reconnecting`));
client.on('invalidated', () =>
  logger.error('Gateway session invalidated - another process may be using the same token'),
);

process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled promise rejection', reason instanceof Error ? reason : String(reason));
});

process.on('uncaughtException', (error) => {
  logger.error('Uncaught exception', error);
});

let shuttingDown = false;
let activityServer = null;

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;

  logger.info(`Received ${signal}, shutting down...`);

  try {
    stopActivityTunnel();
  } catch {
    // The tunnel is already gone.
  }

  try {
    activityServer?.close();
  } catch {
    // The activity server is already closed.
  }

  try {
    await client.destroy();
  } catch {
    // Already disconnected.
  }

  try {
    stopBackfill();
  } catch {
    // The import is already stopping.
  }

  try {
    stopEmojiBackfill();
  } catch {
    // The emoji import is already stopping.
  }

  try {
    stopActivityTracking();
  } catch {
    // Stats are already unwritable.
  }

  try {
    closeDb();
  } catch {
    // Database already closed.
  }

  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

/**
 * A gateway connection can fail in a way that produces no error at all: if the
 * host cannot reach gateway.discord.gg:443, `client.login()` simply never
 * resolves and the process sits there looking healthy. That happened on
 * 2026-10-31 (boot logged 5 commands, then silence, bot stayed offline), so
 * the connection is now bounded and loud.
 */
const WS_STATE = { 0: 'CONNECTING', 1: 'OPEN', 2: 'CLOSING', 3: 'CLOSED' };
const CONNECT_TIMEOUT_MS = 60_000;
const RETRY_CAP_MS = 60_000;

function wsState(client) {
  return WS_STATE[client?.ws?.status] ?? `unknown(${client?.ws?.status})`;
}

async function connectOnce() {
  let timer;

  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(
        new Error(
          `no gateway connection after ${CONNECT_TIMEOUT_MS / 1000}s ` +
            `(ws=${wsState(client)}, ping=${client.ws.ping}). ` +
            'The host may be blocking outbound access to gateway.discord.gg:443.',
        ),
      );
    }, CONNECT_TIMEOUT_MS);
    timer.unref?.();
  });

  try {
    await Promise.race([client.login(config.token), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Retries forever, capped at one attempt a minute. Giving up and exiting would
 * leave the bot dead until someone noticed and pressed Start — on a 24/7 host
 * a network blip should heal on its own. Credential problems are the exception:
 * those exit immediately, because no amount of retrying fixes a bad token.
 */
async function connect() {
  for (let attempt = 1; ; attempt += 1) {
    logger.info(
      attempt === 1
        ? 'Connecting to the Discord gateway...'
        : `Connecting to the Discord gateway (attempt ${attempt})...`,
    );

    try {
      await connectOnce();
      return;
    } catch (error) {
      const message = String(error?.message ?? '');
      logger.error(`Login attempt ${attempt} failed`, error);

      if (message.includes('disallowed intents')) {
        logger.error(
          'Enable "Message Content", "Server Members" AND "Presence" in the Discord Developer Portal -> Bot -> Privileged Gateway Intents, then restart.',
        );
        process.exit(1);
      }

      if (
        error?.name === 'TokenInvalid' ||
        error?.code === 'TokenInvalid' ||
        message.toLowerCase().includes('invalid token')
      ) {
        logger.error('DISCORD_TOKEN is missing or invalid. Fix .env on the host, then restart.');
        process.exit(1);
      }

      // One report is enough: repeating it every retry only floods the console.
      if (attempt === 1) {
        await reportDiscordReachability((line) => logger.warn(`[net] ${line}`));
      }

      try {
        await client.destroy();
      } catch {
        // Nothing to tear down.
      }

      const waitMs = Math.min(RETRY_CAP_MS, 5_000 * 2 ** (attempt - 1));
      logger.warn(`Retrying in ${Math.round(waitMs / 1000)}s (will keep trying)`);
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
}

await connect();

// Optional storefront Activity. Nothing happens unless ACTIVITY_ENABLED=1 and
// the OAuth secret is present; failures never stop the bot.
try {
  const { startActivityServer } = await import('./activity/server.js');
  activityServer = startActivityServer(client);
} catch (error) {
  logger.error('Store activity failed to start (the bot continues without it)', error);
}

// Optional public HTTPS address for that activity, started by the bot itself.
// Off unless TUNNEL_ENABLED=1 or TUNNEL_TOKEN is set (a token is a named tunnel
// with a fixed hostname); a failure only logs a warning. With
// ACTIVITY_URL_CHANNEL_ID set, a quick tunnel's fresh address is also posted to
// that channel.
if (activityServer) {
  try {
    const [{ startActivityTunnel }, { announceActivityUrl }] = await Promise.all([
      import('./activity/tunnel.js'),
      import('./activity/announce.js'),
    ]);

    await startActivityTunnel(config.activity.port, {
      onUrl: (url) => announceActivityUrl(client, url),
    });
  } catch (error) {
    logger.warn(`The store activity tunnel could not start: ${error.message}`);
  }
}
