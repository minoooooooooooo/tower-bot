import { spawn } from 'node:child_process';
import { chmodSync, createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { config } from '../config.js';
import { createLogger } from '../lib/logger.js';

const logger = createLogger('tunnel');

/**
 * The bot runs cloudflared itself to get a public HTTPS address without an
 * account, a domain or a card - it only needs an outbound connection, which is
 * what a panel host has. Everything here is optional: TUNNEL_ENABLED unset and
 * no TUNNEL_TOKEN means no process, no download and no change to how the bot
 * runs.
 *
 * Two modes:
 *
 * - **Named tunnel** (`TUNNEL_TOKEN` set): a remotely managed Cloudflare
 *   tunnel whose public hostname is fixed in the tunnel's configuration. The
 *   address never changes across restarts, so the Developer Portal URL mapping
 *   is configured once and forgotten. `TUNNEL_PUBLIC_URL` tells the bot which
 *   hostname to log and announce; the process is restarted when it exits.
 * - **Quick tunnel** (default): a random `*.trycloudflare.com` hostname that
 *   changes on every start. Cloudflare sometimes registers a quick tunnel but
 *   never publishes its hostname in DNS (community reports since 2026-12-16:
 *   the name stays NXDOMAIN and the edge answers 530), and a name that did
 *   answer can stop answering later. The address is dead weight in that case,
 *   so after the hostname appears the supervisor probes
 *   `https://<name>/healthz` through the public edge; an address that still
 *   does not answer after the grace window is replaced with a fresh tunnel.
 */

const RELEASE_BASE = 'https://github.com/cloudflare/cloudflared/releases/latest/download';
const PUBLIC_URL = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;
const MIN_BINARY_BYTES = 5 * 1024 * 1024;
const URL_TIMEOUT_MS = 60_000;

function envMs(name, fallback) {
  const value = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(value) && value >= 100 ? value : fallback;
}

// How long a fresh quick hostname gets to answer through the public edge
// before the tunnel is replaced, and how often it is checked. Both are
// env-tunable so the supervisor can be exercised quickly.
const HEALTH_WAIT_MS = envMs('TUNNEL_DNS_WAIT_MS', 6 * 60 * 1000);
const HEALTH_POLL_MS = envMs('TUNNEL_DNS_POLL_MS', 10_000);
const RETRY_DELAY_MS = envMs('TUNNEL_RETRY_MS', 5_000);
const MAX_QUICK_ATTEMPTS = 12;

let child = null;
let publicUrl = null;
let stopping = false;
let onUrl = null;
let attempt = 0;
let retryTimer = null;
let healthTimer = null;

function now() {
  return Date.now();
}

function assetName() {
  const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';

  if (process.platform === 'linux') return `cloudflared-linux-${arch}`;
  if (process.platform === 'win32') return `cloudflared-windows-${arch}.exe`;

  return null;
}

function binaryPath() {
  const name = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';

  return path.resolve(config.dataDir, 'tunnel', name);
}

async function ensureBinary(file) {
  try {
    if (statSync(file).size >= MIN_BINARY_BYTES) return file;
  } catch {
    // Not downloaded yet.
  }

  const asset = assetName();

  if (!asset) {
    throw new Error(`cloudflared has no build for ${process.platform}/${process.arch}`);
  }

  const response = await fetch(`${RELEASE_BASE}/${asset}`, { redirect: 'follow' });

  if (!response.ok || !response.body) {
    throw new Error(`Download failed (HTTP ${response.status})`);
  }

  mkdirSync(path.dirname(file), { recursive: true });

  const partial = `${file}.part`;

  try {
    await pipeline(Readable.fromWeb(response.body), createWriteStream(partial));

    if (statSync(partial).size < MIN_BINARY_BYTES) {
      throw new Error('Downloaded file is too small');
    }

    chmodSync(partial, 0o755);
    renameSync(partial, file);
  } catch (error) {
    rmSync(partial, { force: true });
    throw error;
  }

  logger.info(`Downloaded the tunnel client to ${file}`);

  return file;
}

function rememberUrl(url, hint) {
  if (!url) return;

  const changed = publicUrl !== url;
  publicUrl = url;

  if (changed) {
    logger.info(`Store activity public URL: ${url}`);

    try {
      mkdirSync(path.resolve(config.dataDir), { recursive: true });
      writeFileSync(path.resolve(config.dataDir, 'tunnel-url.txt'), `${url}\n`, 'utf8');
    } catch (error) {
      logger.warn(`Could not save the tunnel URL to data/tunnel-url.txt: ${error.message}`);
    }
  }

  if (hint) logger.info(hint);

  if (!changed) return;

  // Optional listener (see ACTIVITY_URL_CHANNEL_ID). Never let a failure there
  // affect the tunnel itself.
  if (onUrl) {
    Promise.resolve()
      .then(() => onUrl(url))
      .catch((error) => logger.warn(`Could not report the new address: ${error.message}`));
  }
}

/** Reads a hostname printed by cloudflared and reports it through `onFound`. */
function watch(stream, onFound) {
  let buffer = '';

  stream.setEncoding('utf8');

  stream.on('data', (chunk) => {
    buffer += chunk;

    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';

    for (const line of lines) {
      const match = PUBLIC_URL.exec(line);

      if (match) onFound(match[0]);
    }
  });
}

function clearTimers() {
  if (retryTimer) clearTimeout(retryTimer);
  if (healthTimer) clearInterval(healthTimer);
  retryTimer = null;
  healthTimer = null;
}

/* ── Named tunnel ─────────────────────────────────────────────────────────── */

function startNamedTunnel(file) {
  logger.info('Starting the named Cloudflare tunnel (fixed public hostname).');

  if (!config.tunnel.publicUrl) {
    logger.warn(
      'TUNNEL_TOKEN is set but TUNNEL_PUBLIC_URL is empty, so the Activity URL is only in the Cloudflare dashboard.',
    );
  }

  rememberUrl(config.tunnel.publicUrl, 'This hostname is fixed; the Developer Portal URL mapping needs no update.');

  try {
    child = spawn(file, ['tunnel', '--no-autoupdate', 'run'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      // The token goes through the environment, not argv, so it does not show
      // up in `ps` listings on the host.
      env: { ...process.env, TUNNEL_TOKEN: config.tunnel.token },
    });
  } catch (error) {
    logger.warn(`The named tunnel could not start (${error.message}); the bot continues without it.`);
    return;
  }

  watch(child.stdout, () => {});
  watch(child.stderr, () => {});

  child.on('error', (error) => {
    logger.warn(`The tunnel reported an error: ${error.message}`);
  });

  child.on('exit', (code) => {
    if (stopping) return;

    logger.warn(`The named tunnel exited with code ${code}; restarting it in ${RETRY_DELAY_MS / 1000}s.`);
    child = null;

    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (!stopping) startNamedTunnel(binaryPath());
    }, RETRY_DELAY_MS);
    retryTimer.unref?.();
  });
}

/* ── Quick tunnel ─────────────────────────────────────────────────────────── */

/**
 * The real test of a quick tunnel is end to end: does the address in front of
 * our own activity server answer `/healthz`? A name can resolve and still fail
 * (edge 530, tunnel not connected), and it can resolve for a moment and then
 * disappear, so DNS alone is not proof either way.
 */
async function tunnelAnswers(url) {
  try {
    const response = await fetch(`${url}/healthz`, { signal: AbortSignal.timeout(8_000) });

    if (!response.ok) return false;

    const body = await response.text();

    return body.includes('"ok":true');
  } catch {
    return false;
  }
}

function scheduleQuickAttempt(port, file) {
  if (stopping) return;

  if (attempt >= MAX_QUICK_ATTEMPTS) {
    logger.warn(
      `The quick tunnel gave up after ${attempt} attempts. Restart the bot to try again, or set TUNNEL_TOKEN for a fixed hostname.`,
    );
    return;
  }

  attempt += 1;
  logger.info(`Starting a quick tunnel (attempt ${attempt} of ${MAX_QUICK_ATTEMPTS})...`);

  let started;

  try {
    started = spawn(
      file,
      [
        'tunnel',
        '--url',
        `http://127.0.0.1:${port}`,
        '--no-autoupdate',
        // Panels usually block UDP, which is cloudflared's default transport.
        '--protocol',
        'http2',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
    );
  } catch (error) {
    logger.warn(`The tunnel could not start (${error.message}); the bot continues without it.`);
    return;
  }

  child = started;

  let announced = false;
  let failing = false;
  let healthy = false;
  let misses = 0;
  let url = null;
  let announcedAt = 0;

  const replace = (reason) => {
    if (failing || stopping) return;
    failing = true;

    if (healthTimer) {
      clearInterval(healthTimer);
      healthTimer = null;
    }

    if (reason) logger.warn(`Quick tunnel attempt ${attempt} failed (${reason}); trying another address.`);

    // Forget the dead address so the next successful one is announced again.
    publicUrl = null;

    try {
      started.kill('SIGTERM');
    } catch {
      // Already gone.
    }

    if (child === started) child = null;

    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      scheduleQuickAttempt(port, file);
    }, RETRY_DELAY_MS);
    retryTimer.unref?.();
  };

  const onFound = (found) => {
    if (failing || stopping) return;
    // cloudflared can print the same address on more than one line; ignore
    // repeats so the health grace window is not restarted every time.
    if (announced && found === url) return;

    const changed = announced && found !== url;

    url = found;
    announced = true;
    announcedAt = now();
    misses = 0;

    rememberUrl(found, 'Paste that into the Developer Portal URL mapping.');

    // A new hostname from a live process gets a fresh grace window.
    if (changed && healthTimer) {
      clearInterval(healthTimer);
      healthTimer = null;
    }

    if (healthTimer) return;

    const stopChecking = () => {
      if (healthTimer) clearInterval(healthTimer);
      healthTimer = null;
    };

    healthTimer = setInterval(() => {
      void (async () => {
        if (failing || stopping || child !== started) {
          stopChecking();
          return;
        }

        if (now() - announcedAt < HEALTH_WAIT_MS) return;

        // A name that answered once keeps the tunnel even if a later probe
        // fails (a transient edge hiccup is not worth a new hostname); only an
        // address that never answered is replaced, and only after two failed
        // probes in a row so one slow request does not cost the tunnel.
        if (healthy || (await tunnelAnswers(url))) {
          healthy = true;
          stopChecking();
          return;
        }

        misses += 1;

        if (misses < 2) return;

        replace(
          `hostname ${url} did not answer /healthz after ${Math.max(1, Math.round(HEALTH_WAIT_MS / 60000))} minutes`,
        );
      })();
    }, HEALTH_POLL_MS);
    healthTimer.unref?.();
  };

  watch(started.stdout, onFound);
  watch(started.stderr, onFound);

  started.on('error', (error) => {
    logger.warn(`The tunnel reported an error: ${error.message}`);
  });

  started.on('exit', (code) => {
    if (stopping) return;
    if (failing) return;

    if (code === 0 && !announced) {
      replace('process exited with code 0 before printing an address');
      return;
    }

    replace(`process exited with code ${code}`);
  });

  // If cloudflared never prints an address at all, do not sit there forever.
  const silentTimer = setTimeout(() => {
    if (!announced && child === started) replace(`no address after ${URL_TIMEOUT_MS / 1000}s`);
  }, URL_TIMEOUT_MS);

  silentTimer.unref?.();
}

/* ── Public API ───────────────────────────────────────────────────────────── */

/**
 * Starts the tunnel in front of the activity server. Returns the child process,
 * or null when it is off, unsupported or failed - never throws at the caller.
 *
 * `onUrl` is called with the public address as soon as it is known (and again
 * if a quick tunnel is replaced); the bot uses it to post the address to a
 * channel.
 */
export async function startActivityTunnel(port, { onUrl: listener } = {}) {
  if (!config.tunnel.enabled && !config.tunnel.token) return null;

  stopping = false;
  onUrl = typeof listener === 'function' ? listener : null;
  publicUrl = null;
  attempt = 0;

  if (!Number.isFinite(port) || port <= 0) {
    logger.warn('The activity port is not valid; the tunnel stays off.');
    return null;
  }

  if (!assetName()) {
    logger.warn(`The tunnel has no cloudflared build for ${process.platform}/${process.arch}; it stays off.`);
    return null;
  }

  const file = binaryPath();

  try {
    if (!existsSync(file)) logger.info('Downloading the tunnel client (about 35 MB, once)...');
    await ensureBinary(file);
  } catch (error) {
    logger.warn(`The tunnel client could not be prepared (${error.message}); the bot continues without it.`);
    return null;
  }

  if (config.tunnel.token) {
    startNamedTunnel(file);
    return child;
  }

  scheduleQuickAttempt(port, file);

  return child;
}

export function stopActivityTunnel() {
  clearTimers();

  const running = child;

  child = null;
  stopping = true;

  if (!running) return;

  try {
    running.kill('SIGTERM');
  } catch {
    // Process already gone.
  }
}

export function activityTunnelUrl() {
  return publicUrl;
}
