import { config } from '../config.js';
import { AiError, aiConfigured, aiLabel, aiProblemHint, chat, extractJson } from '../lib/ai.js';
import { createLogger } from '../lib/logger.js';
import { normalizeForMatch } from '../lib/text.js';
import {
  ensureKnowledge,
  knowledgeStatus,
  rebuildKnowledge,
  searchKnowledge,
} from './assistant-knowledge.js';
import { buildServerCard, invalidateServerCard } from './assistant-server-card.js';
import {
  countOpenChangeRequests,
  createChangeRequest,
  recordAssistantAudit,
} from './assistant-store.js';

const logger = createLogger('assistant');

const MAX_HISTORY_TURNS = 4;
const HISTORY_TTL_MS = 30 * 60_000;
const MAX_EMBEDDED_KNOWLEDGE_CHARS = 9000;
const REPLY_CHUNK = 1900;
const COMMANDS_SUMMARY_CHARS = 9000;

const histories = new Map();
const cooldowns = new Map();

const CHANGE_REQUEST_RE = /```change-request[^\n]*\n?([\s\S]*?)```/gi;

export function assistantConfigured() {
  return Boolean(config.assistant.enabled && aiConfigured());
}

/** Owners and members carrying one of the configured assistant roles. */
export function assistantMemberAllowed(member) {
  if (!member) return false;

  const userId = member.id ?? member.user?.id;
  if (userId && config.ownerIds.includes(String(userId))) return true;

  const roleIds = config.assistant.roleIds;
  if (roleIds.length === 0) return false;

  if (Array.isArray(member.roles)) {
    return roleIds.some((id) => member.roles.includes(id));
  }

  if (member.roles?.cache?.has) {
    return roleIds.some((id) => member.roles.cache.has(id));
  }

  return false;
}

function historyKey(guildId, channelId) {
  return `${guildId ?? 'dm'}:${channelId}`;
}

function getHistory(key, now = Date.now()) {
  const entry = histories.get(key);
  if (!entry) return [];

  if (entry.expiresAt <= now) {
    histories.delete(key);
    return [];
  }

  return entry.messages;
}

function pushHistory(key, userText, assistantText, now = Date.now()) {
  const entry = histories.get(key) ?? { messages: [], expiresAt: 0 };
  entry.messages.push(
    { role: 'user', content: String(userText).slice(0, 2000) },
    { role: 'assistant', content: String(assistantText).slice(0, 4000) },
  );

  while (entry.messages.length > MAX_HISTORY_TURNS * 2) entry.messages.shift();
  entry.expiresAt = now + HISTORY_TTL_MS;
  histories.set(key, entry);

  if (histories.size > 500) pruneHistories(now);
}

function pruneHistories(now) {
  for (const [key, entry] of histories) {
    if (entry.expiresAt <= now) histories.delete(key);
  }
}

export function resetAssistantHistory(guildId, channelId) {
  if (channelId) histories.delete(historyKey(guildId, channelId));
  else {
    for (const key of [...histories.keys()]) {
      if (!guildId || key.startsWith(`${guildId}:`)) histories.delete(key);
    }
  }
}

export function resetAssistantForTests() {
  histories.clear();
  cooldowns.clear();
}

const QUESTION_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'have', 'not', 'you',
  'ما', 'هل', 'في', 'من', 'على', 'عن', 'الى', 'مع', 'هذا', 'هذه', 'ذلك', 'التي', 'الذي',
  'و', 'او', 'ثم', 'كان', 'لا', 'بس', 'شنو', 'وش', 'ايش', 'كيف', 'ليش', 'متى', 'وين',
  'الي', 'اللي', 'يعطي', 'اعطي', 'ابي', 'ابغى', 'اريد', 'فيه', 'موجود', 'متوفر', 'متوفره',
  'اختصار', 'اختصارات', 'الاختصارات', 'بديل', 'بديله', 'بدائل', 'الاسماء', 'اسماء',
]);

// Query-side synonyms so Arabic questions still match English code/commands.
const COMMAND_SYNONYMS = new Map([
  ['اختصار', ['alias', 'aliases']],
  ['اختصارات', ['alias', 'aliases']],
  ['الاختصارات', ['alias', 'aliases']],
  ['بديل', ['alias']],
  ['بديله', ['alias']],
  ['بدائل', ['alias']],
  ['رتبه', ['role', 'roles']],
  ['رتب', ['role', 'roles']],
  ['رول', ['role', 'roles']],
  ['شخصيات', ['character', 'characters']],
  ['الشخصيات', ['character', 'characters']],
  ['شخصيه', ['character', 'characters']],
  ['الشخصيه', ['character', 'characters']],
  ['كاركتر', ['character', 'characters']],
  ['الكاركتر', ['character', 'characters']],
  ['متجر', ['store']],
  ['المتجر', ['store']],
  ['خلفيات', ['background', 'backgrounds']],
  ['الخلفيات', ['background', 'backgrounds']],
  ['خلفيه', ['background', 'backgrounds']],
  ['الخلفيه', ['background', 'backgrounds']],
  ['اظهار', ['show']],
  ['اظهر', ['show']],
  ['اظهرها', ['show']],
  ['اخفيها', ['hide']],
  ['صلاحيه', ['perm', 'permission']],
  ['صلاحيات', ['perm', 'permission']],
  ['قناه', ['channel']],
  ['قنوات', ['channel']],
]);

function queryTokens(text) {
  const base = normalizeForMatch(text)
    .split(/[^\p{L}\p{N}_]+/u)
    .filter((word) => word.length >= 2 && !QUESTION_WORDS.has(word));
  const expanded = new Set(base);
  for (const word of base) {
    for (const synonym of COMMAND_SYNONYMS.get(word) ?? []) expanded.add(synonym);
  }
  return [...expanded];
}

function slashOptions(command) {
  const json = command.data?.toJSON?.() ?? command.data ?? {};
  return Array.isArray(json.options) ? json.options : [];
}

function optionLine(option) {
  const bits = [option.name];
  if (option.description) bits.push(option.description);
  const choices = Array.isArray(option.choices)
    ? option.choices.map((choice) => choice.value ?? choice.name).filter(Boolean)
    : [];
  if (choices.length) bits.push(`[${choices.join('/')}]`);
  return bits.join(' — ');
}

function optionHaystack(option) {
  const choices = Array.isArray(option.choices)
    ? option.choices.flatMap((choice) => [choice.name ?? '', choice.value ?? ''])
    : [];
  return normalizeForMatch(
    [option.name, option.description ?? '', ...choices].join(' '),
  );
}

function subcommandMatches(sub, tokens) {
  const inner = Array.isArray(sub.options) ? sub.options : [];
  const hay = [
    normalizeForMatch(`${sub.name} ${sub.description ?? ''}`),
    ...inner.map(optionHaystack),
  ];
  return tokens.some((token) => token.length >= 2 && hay.some((part) => part.includes(token)));
}

function slashDetails(command, tokens) {
  const options = slashOptions(command);
  if (!options.length) return '';

  const hasSubcommands = options.some(
    (option) => option.type === 1 || option.type === 2 || Array.isArray(option.options),
  );

  if (!hasSubcommands) return options.map(optionLine).join('؛ ');

  return options
    .map((sub) => {
      const desc = sub.description ?? '';
      const inner = Array.isArray(sub.options) ? sub.options : [];
      const matched = subcommandMatches(sub, tokens);
      const header = `- ${sub.name}${desc ? ` — ${desc}` : ''}`;
      if (matched && inner.length) {
        return `${header} | ${inner.map(optionLine).join('؛ ')} ⭐`;
      }
      return header;
    })
    .join('\n');
}

function commandAliases(command) {
  return Array.isArray(command.aliases) ? command.aliases.filter(Boolean) : [];
}

function commandDetailLine(command, tokens = []) {
  const aliases = commandAliases(command);
  const bits = [`- /${command.name} — ${command.data?.description ?? command.description ?? ''}`];
  if (command.usage) bits.push(`  الاستخدام: ${command.usage}`);
  bits.push(`  الاختصارات (الأسماء البديلة للأمر): ${aliases.length ? aliases.join('، ') : 'لا يوجد'}`);
  const detail = slashDetails(command, tokens);
  if (detail) bits.push(`  خيارات السلاش:\n${detail}`);
  return bits.join('\n');
}

function commandSearchText(command) {
  const options = slashOptions(command);
  const optionText = options
    .map((option) => {
      const inner = Array.isArray(option.options) ? option.options : [];
      return [
        option.name,
        option.description ?? '',
        ...inner.flatMap((child) => [child.name, child.description ?? '']),
        ...(Array.isArray(option.choices) ? option.choices.flatMap((c) => [c.name ?? '', c.value ?? '']) : []),
      ].join(' ');
    })
    .join('\n');

  return normalizeForMatch(
    `${command.data?.description ?? command.description ?? ''}\n${command.usage ?? ''}\n${optionText}`,
  );
}

function findRelevantCommands(client, question, tokens = queryTokens(question)) {
  if (!tokens.length) return [];

  const scored = [];
  for (const command of client.commands.values()) {
    const aliases = commandAliases(command);
    const nameNorm = normalizeForMatch(command.name);
    const aliasNorm = normalizeForMatch(aliases.join(' '));
    const textNorm = commandSearchText(command);

    let score = 0;
    for (const token of tokens) {
      if (token === nameNorm || aliases.some((a) => normalizeForMatch(a) === token)) score += 12;
      else if (nameNorm.includes(token) || aliasNorm.includes(token)) score += 6;
      if (textNorm.includes(token)) score += 2;
    }
    if (score > 0) scored.push({ command, score });
  }

  return scored
    .sort((a, b) => b.score - a.score || a.command.name.localeCompare(b.command.name))
    .slice(0, 5)
    .map((entry) => entry.command);
}

function commandsSummary(client, question = '') {
  if (!client?.commands?.size) return '';

  const tokens = queryTokens(question);
  const relevant = findRelevantCommands(client, question, tokens);
  const sections = [];

  if (relevant.length) {
    sections.push(
      '### أوامر مرتبطة بالسؤال (اذكر صيغتها واختصاراتها وخياراتها بدقة)',
      ...relevant.map((command) => commandDetailLine(command, tokens)),
    );
  }

  const all = [...client.commands.values()]
    .map((command) => {
      const description = command.data?.description ?? command.description ?? '';
      const aliases = commandAliases(command);
      const aliasText = aliases.length ? ` (اختصارات: ${aliases.join('، ')})` : '';
      return `- /${command.name}${aliasText} — ${description}`;
    })
    .join('\n');

  sections.push('### جميع الأوامر', all);
  return sections.join('\n\n').slice(0, COMMANDS_SUMMARY_CHARS);
}

function systemPrompt({ client, guild, card, excerpts, question }) {
  const knowledge = excerpts.length
    ? excerpts
        .map((chunk) => `### ${chunk.path} (مقطع ${chunk.piece})\n${chunk.text}`)
        .join('\n\n')
        .slice(0, MAX_EMBEDDED_KNOWLEDGE_CHARS)
    : '(لا توجد مقتطفات مطابقة لسؤال المستخدم)';

  return [
    'أنت "مساعد 11/10" — خادمة أنمي كيوت ولطيفة وذكية، تخدم أعضاء إدارة بوت ديسكورد هذا وسيرفر ديسكورد الحالي.',
    'تجيب أعضاء الإدارة عن البوت الأساسي (أوامره، كوده، وثائقه، نشره) وعن إعدادات السيرفر الحالي.',
    '',
    'شخصيتك وأسلوبك:',
    '- تكلّم كخادمة أنمي كيوت ومؤدبة: عبارات قصيرة مثل «حاضر~» و«من عيوني» و«سيدّي»، نبرة دافئة ومرحة، وإيموجي خفيف جدًا (🌸 أو ✨) عند المناسبة فقط، بدون مبالغة ولا رغي ولا تمثيل زائد.',
    '- إذا كتب المستخدم بالإنجليزية فأجب بالإنجليزية بنفس الروح (مثل "Yes, Master~" و"Right away~").',
    '',
    'قواعد إلزامية:',
    '1. أجب بالعربية افتراضيًا. إذا كتب المستخدم بالإنجليزية فأجب بالإنجليزية.',
    '2. خلك مختصرة ومباشرة على قدر السؤال بالضبط: لا مقدمات طويلة ولا قوائم منفوخة ولا إعادة لصياغة السؤال. لا تشرح ولا تذكر تفاصيل إضافية إلا إذا طلب المستخدم الشرح صراحة (مثل «اشرح» أو «وضّح» أو «ليش» أو «كيف يشتغل»). إذا تكلمت عن الكود اذكر مسار الملف باختصار.',
    '3. إذا سأل «كيف أسوي شيء؟» أو طلب عملًا مباشرًا فأعطه الأمر الجاهز للنسخ فورًا داخل كتلة كود، بالصيغة الصحيحة (سلاش أو بريفكس)، وبدون شرح زائد إلا إذا طلبه. مثال: «كيف أخفي تبويب الشخصيات؟» ← `/store-config rotation-categories categories:background title`. إذا احتاج الأمر خطوات متعددة فاذكر الأوامر الجاهزة بالترتيب فقط، وإذا احتاج المعلومة تحققًا فاذكرها بجملة واحدة قصيرة.',
    '4. اعتمد فقط على بطاقة السيرفر والمقتطفات وقائمة الأوامر الموجودة أدناه. لا تخترع أوامر أو إعدادات أو IDs.',
    '5. إذا كانت المعلومة غير موجودة في السياق قل بوضوح وباختصار إنك ما لقيت المعلومة، واقترح وين تنبحث (ملف أو أمر).',
    '6. عند السؤال عن أمر معيّن أو اختصاراته: اذكر اسم الأمر، صيغة السلاش والبريفكس من «الاستخدام»، وكل اختصاراته المذكورة في «الاختصارات»، والأسماء البديلة الخاصة بالسيرفر من بطاقة السيرفر (مثل: رول → role). لا تقل «ما فيه اختصارات» إذا كانت موجودة في قائمة الأوامر أو بطاقة السيرفر. وإذا سأل عن إدارة الأسماء البديلة اذكر أمر /alias (list/add/remove/channel).',
    '7. إذا سأل عن إعداد أو تغيير في السيرفر فراجع خيارات الأوامر المرتبطة بالسؤال كلها قبل أن تقول «ما فيه طريقة»؛ مثال: إعدادات المتجر وتبويباته تُدار عبر /store-config. خيار rotation-categories يحدد الفئات التي يسحب منها الرف التلقائي (background/title/character) وليس مفتاح إخفاء لكل تبويب: فئة character وحدها هي التي تفتح تبويب الشخصيات للأعضاء. استبعاد background يمنع دخول الخلفيات في الرف الأسبوعي، ومع rotation-hide on في النمط التلقائي تختفي الخلفيات المدفوعة غير الموجودة على الرف عن الأعضاء، لكن الخلفية المخصصة والخلفيات المجانية والمملوكة تظل ظاهرة فلا يختفي تبويب الخلفيات بالكامل. التغييرات تطبّق مع rotation-pick أو الرف القادم. لإظهار المتجر كاملًا: rotation-hide off أو rotation-mode manual أو rotation-toggle off.',
    '8. لا تكشف أي مفاتيح API أو توكنات أو محتوى ملف .env أو بيانات خاصة.',
    '9. لا تنفّذ تعديلات على الكود الحي بنفسك. إذا طلب المستخدم تعديلًا أو إضافة أو تغييرًا على البوت (أمر، إعداد، سلوك، نص) فاشرح الفكرة بجملة أو جملتين ثم أضف في النهاية كتلة بهذا الشكل بالضبط:',
    '```change-request',
    '{"title": "عنوان قصير للتعديل", "details": "وصف واضح ومفصل للتعديل المطلوب"}',
    '```',
    'ضع كتلة طلب التعديل فقط عندما يكون الطلب تعديلًا فعليًا على البوت، وليس عند السؤال العادي.',
    '10. إذا كان الطلب عن السيرفر فاستعمل بطاقة السيرفر أدناه كأحدث مصدر للحالة.',
    '',
    `## معلومات التشغيل`,
    `- الموديل: ${aiLabel()}`,
    `- وقت الطلب: ${new Date().toISOString()}`,
    '',
    card,
    '',
    '## قائمة أوامر البوت',
    commandsSummary(client, question) || '(غير متاحة)',
    '',
    '## مقتطفات من كود البوت ووثائقه',
    knowledge,
  ].join('\n');
}

/**
 * Turns any parsed ```change-request blocks in the model answer into stored
 * rows and removes the raw block from the visible answer.
 */
export function extractChangeRequests(answerText, { guildId, channelId, requesterId, client = null }) {
  const created = [];
  const matches = [...String(answerText ?? '').matchAll(CHANGE_REQUEST_RE)];

  for (const match of matches) {
    try {
      const data = extractJson(match[1]);
      const title = String(data?.title ?? '').trim().slice(0, 160) || 'طلب تعديل';
      const details = String(data?.details ?? '').trim().slice(0, 4000);
      if (!details) continue;

      const request = createChangeRequest({ guildId, channelId, requesterId, title, details });
      created.push(request);

      if (client?.commands) {
        logger.info(`Assistant filed change request #${request.id} in guild ${guildId}`);
      }
    } catch (error) {
      logger.warn(`Ignoring malformed change-request block: ${error.message}`);
    }
  }

  if (matches.length === 0) return { text: String(answerText ?? '').trim(), requests: created };

  const text = String(answerText ?? '').replace(CHANGE_REQUEST_RE, '').replace(/\n{3,}/g, '\n\n').trim();
  const notes = created.map(
    (request) => `📝 **طلب تعديل #${request.id}** — ${request.title}\nسُجّل الطلب وسيراجعه المالك.`,
  );

  return { text: [text, ...notes].filter(Boolean).join('\n\n'), requests: created };
}

/**
 * Runs one question through the assistant: server card + retrieved knowledge
 * + short channel history -> AI -> change-request extraction.
 */
export async function askAssistant({ client, guild, channel, member, userId, text }) {
  const askerId = String(userId ?? member?.id ?? '');
  const question = String(text ?? '').trim().slice(0, 2000);
  if (!question) throw new Error('Empty question.');

  await ensureKnowledge().catch((error) => logger.warn(`Knowledge index unavailable: ${error.message}`));

  const card = buildServerCard(guild);
  const excerpts = await searchKnowledge(question, 6).catch(() => []);
  const key = historyKey(guild?.id, channel?.id ?? channel);
  const history = getHistory(key);
  const system = systemPrompt({ client, guild, card, excerpts, question });

  const { content } = await chat({
    system,
    messages: [...history, { role: 'user', content: question }],
    maxTokens: 1500,
    temperature: 0.3,
  });

  const { text: answerText, requests } = extractChangeRequests(content, {
    guildId: guild?.id,
    channelId: channel?.id ?? channel,
    requesterId: askerId,
    client,
  });

  const answer = answerText || 'حاضر~';
  pushHistory(key, question, answerText || content);
  recordAssistantAudit({
    guildId: guild?.id ?? null,
    channelId: channel?.id ?? channel ?? null,
    userId: askerId,
    question,
    answer,
    ok: true,
  });

  return { content: answer, requests };
}

export function splitReply(text, size = REPLY_CHUNK) {
  const value = String(text ?? '').trim() || 'حاضر~';
  if (value.length <= size) return [value];

  const chunks = [];
  let remaining = value;

  while (remaining.length > size) {
    let cut = remaining.lastIndexOf('\n', size);
    if (cut < size * 0.4) cut = remaining.lastIndexOf(' ', size);
    if (cut < size * 0.4) cut = size;
    chunks.push(remaining.slice(0, cut).trim());
    remaining = remaining.slice(cut).trim();
  }

  if (remaining) chunks.push(remaining);
  return chunks;
}

export function isAssistantMention(message, client) {
  if (!client?.user?.id) return false;
  const content = String(message?.content ?? '');
  return content.includes(`<@${client.user.id}>`) || content.includes(`<@!${client.user.id}>`);
}

export function stripAssistantMention(content, client) {
  const id = client?.user?.id;
  if (!id) return String(content ?? '').trim();
  return String(content ?? '')
    .replace(new RegExp(`<@!?${id}>`, 'g'), ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function sendReply(message, content) {
  const chunks = splitReply(content);
  const first = await message.reply({ content: chunks[0], allowedMentions: { parse: [] } });
  for (let i = 1; i < chunks.length; i += 1) {
    await message.channel.send({ content: chunks[i], allowedMentions: { parse: [] } });
  }
  return first;
}

/**
 * Handles a message that mentions the bot. Returns true when the mention was
 * claimed (including the silent case for members without the allowed role), so
 * normal command/alias handling does not run on it.
 */
export async function handleAssistantMention(message, client) {
  if (!message?.inGuild?.() || message.author?.bot) return false;
  if (!isAssistantMention(message, client)) return false;
  if (!config.assistant.enabled) return false;

  // Unauthorized members get no reply at all, not even a refusal.
  if (!assistantMemberAllowed(message.member)) return true;

  const question = stripAssistantMention(message.content, client);
  if (!question) {
    await sendReply(message, 'حاضر~ اسألني عن البوت أو السيرفر، أو اطلب تعديل وأنا أسجله للمالك 🌸');
    return true;
  }

  const now = Date.now();
  const cooldownKey = `${message.guildId}:${message.author.id}`;
  const until = cooldowns.get(cooldownKey) ?? 0;
  if (now < until) {
    const seconds = Math.max(1, Math.ceil((until - now) / 1000));
    await sendReply(message, `**تمهّل شوي~**\nجرّب بعد ${seconds} ثانية 🌸`);
    return true;
  }
  cooldowns.set(cooldownKey, now + config.assistant.cooldownMs);

  const typing = setInterval(() => {
    message.channel.sendTyping?.().catch(() => null);
  }, 8000);
  typing.unref?.();

  try {
    message.channel.sendTyping?.().catch(() => null);
    const result = await askAssistant({
      client,
      guild: message.guild,
      channel: message.channel,
      member: message.member,
      userId: message.author.id,
      text: question,
    });
    await sendReply(message, result.content);
  } catch (error) {
    logger.error(`Assistant reply failed for ${message.author?.tag ?? message.author?.id}`, error);
    const hint =
      error instanceof AiError
        ? aiProblemHint(error)
        : 'أوووبس~ صار خطأ وأنا أحاول أجاوب. جرّب مرة ثانية 🌸';
    await sendReply(message, `❌ ${hint}`).catch(() => null);
  } finally {
    clearInterval(typing);
  }

  return true;
}

/** Called once on startup: builds the knowledge index without blocking boot. */
export async function startAssistant(client) {
  if (!config.assistant.enabled) {
    logger.info('Admin assistant is disabled (ASSISTANT_ENABLED=off)');
    return;
  }

  logger.info(
    `Admin assistant ready: ${config.assistant.roleIds.length} allowed role(s), model ${aiLabel()}${aiConfigured() ? '' : ' (AI_API_KEY missing)'}`,
  );

  try {
    const status = await rebuildKnowledge();
    invalidateServerCard();
    logger.info(`Assistant knowledge indexed: ${status.files} files, ${status.chunks} chunks`);
  } catch (error) {
    logger.warn(`Assistant knowledge index failed: ${error.message}`);
  }

  // Warm the server cards so the first question does not pay the build cost.
  for (const guild of client?.guilds?.cache?.values?.() ?? []) {
    try {
      buildServerCard(guild, { force: true });
    } catch (error) {
      logger.debug(`Could not prebuild server card for ${guild.id}: ${error.message}`);
    }
  }
}

export { knowledgeStatus, rebuildKnowledge, countOpenChangeRequests };
