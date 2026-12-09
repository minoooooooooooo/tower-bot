/**
 * Runs an existing command from a hub command (/اقتصاد, /محفظة). The hub has
 * one "action" choice plus a shared set of Arabic options; the delegate sees a
 * context whose subcommand and option getters answer with the names the
 * original command expects, so its handlers run unchanged.
 *
 * - `sub`     the subcommand the original command should see.
 * - `options` original option name → hub option name, or `{ value }` for a
 *             fixed answer (e.g. `global: { value: true }`).
 * - `args`    prefix arguments for the original command's own parser.
 */
const GETTERS = [
  'getString',
  'getInteger',
  'getNumber',
  'getBoolean',
  'getUser',
  'getMember',
  'getChannel',
  'getRole',
  'getMentionable',
  'getAttachment',
];

export function delegateContext(ctx, { sub = undefined, options = {}, args = undefined } = {}) {
  const proxy = Object.create(ctx);

  proxy.getSubcommand = () => sub;
  proxy.getSubcommandGroup = () => undefined;

  for (const getter of GETTERS) {
    proxy[getter] = (name) => {
      const mapped = options[name];

      if (mapped && typeof mapped === 'object' && 'value' in mapped) return mapped.value ?? undefined;
      if (!mapped) return undefined;

      return ctx[getter](mapped);
    };
  }

  if (args !== undefined) proxy.args = args;

  return proxy;
}

/** Runs a delegate and carries its "failed" mark back for the cooldown. */
export async function runDelegate(command, ctx, spec, client) {
  const proxy = delegateContext(ctx, spec);

  try {
    return await command.execute(proxy, client);
  } finally {
    if (proxy.failed) ctx.failed = true;
    if (proxy.lastReply) ctx.lastReply = proxy.lastReply;
  }
}

/** Matches a typed prefix word to an action key: exact key, Arabic label or alias. */
export function matchAction(word, actions) {
  const text = String(word ?? '').trim().toLowerCase();

  if (!text) return null;

  for (const [key, action] of Object.entries(actions)) {
    if (key === text) return key;
    if (action.label.toLowerCase() === text) return key;
    if ((action.words ?? []).includes(text)) return key;
  }

  return null;
}
