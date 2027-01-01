import { config } from '../config.js';
import { buildInfo } from '../lib/build-info.js';
import { getDb } from '../lib/db.js';
import { createLogger } from '../lib/logger.js';
import { listAliases } from './alias-store.js';
import { countBirthdays, getGuildSettings } from './birthday-store.js';
import { getEconomySettings } from './economy.js';
import { countActiveGraveyard } from './graveyard-store.js';
import { listGrants } from './permission-store.js';
import { getQuizSettings, listQuizQuestions } from './quiz-store.js';
import { getSummaryChannel, listSchedules } from './report-store.js';
import { baseStoreItems } from './store-catalog.js';
import { activeShelf, getRotationSettings } from './store-rotation.js';
import { getTicketSettings, listTicketTypes, openTicketCount } from './ticket-store.js';
import { listWatchTerms, getWatchChannelId } from './watch-store.js';
import { getWelcomeSettings } from './welcome-store.js';

const logger = createLogger('assistant-card');

const CACHE_TTL_MS = 60_000;
const MAX_CARD_CHARS = 8500;
const KEY_PERMISSIONS = [
  'Administrator', 'ManageGuild', 'ManageRoles', 'ManageChannels', 'ManageMessages',
  'KickMembers', 'BanMembers', 'ModerateMembers', 'MentionEveryone', 'ManageWebhooks',
];

const cache = new Map();

function safe(label, fn, fallback = null) {
  try {
    return fn();
  } catch (error) {
    logger.debug(`Server card: ${label} failed: ${error.message}`);
    return fallback;
  }
}

function idOrNone(value) {
  return value ? String(value) : 'غير محدد';
}

function channelLabel(guild, id) {
  if (!id) return 'غير محدد';
  const channel = guild.channels.cache.get(String(id));
  return channel ? `#${channel.name} (${id})` : `(${id})`;
}

function roleLabel(guild, id) {
  if (!id) return 'غير محدد';
  const role = guild.roles.cache.get(String(id));
  return role ? `${role.name} (${id})` : `(${id})`;
}

function truncate(text, max = MAX_CARD_CHARS) {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 20)}\n… (البطاقة مختصرة)`;
}

/**
 * A compact, always-fresh description of one Discord server plus the bot's
 * settings in it. This is injected into the assistant's system prompt so it
 * answers with the server in mind without dumping the whole database.
 */
export function buildServerCard(guild, { now = Date.now(), force = false } = {}) {
  if (!guild?.id) return 'لا توجد بيانات سيرفر متاحة.';

  const cached = cache.get(guild.id);
  if (!force && cached && cached.expiresAt > now) return cached.text;

  const lines = [];
  lines.push(`# بطاقة السيرفر (آخر تحديث: ${new Date(now).toISOString()})`);
  lines.push(`- الاسم: ${guild.name} — ID: ${guild.id}`);
  lines.push(`- المالك: ${guild.ownerId ?? 'غير معروف'} — عدد الأعضاء: ${guild.memberCount ?? '؟'}`);
  lines.push(`- المنطقة الزمنية للبوت: ${config.timezone}`);
  const build = buildInfo();
  lines.push(`- البناء الحالي: ${build.commit ? `Build ${build.commit}` : 'غير معروف'}${build.date ? ` (${build.date})` : ''}`);

  // Channels
  const channels = [...guild.channels.cache.values()].filter((c) => !c.isThread?.());
  const categories = channels.filter((c) => c.type === 4);
  const textChannels = channels.filter((c) => c.isTextBased?.() && c.type !== 4 && !c.isThread?.());
  const voiceChannels = channels.filter((c) => c.isVoiceBased?.());
  lines.push('');
  lines.push('## القنوات');
  lines.push(
    `- الأقسام (${categories.length}): ${categories.slice(0, 20).map((c) => `${c.name} (${c.id})`).join('، ') || 'لا شيء'}`,
  );
  lines.push(
    `- الكتابية (${textChannels.length}): ${textChannels
      .slice(0, 40)
      .map((c) => `#${c.name} (${c.id})`)
      .join('، ') || 'لا شيء'}`,
  );
  lines.push(
    `- الصوتية (${voiceChannels.length}): ${voiceChannels.slice(0, 15).map((c) => `${c.name} (${c.id})`).join('، ') || 'لا شيء'}`,
  );

  // Roles
  const roles = [...guild.roles.cache.values()]
    .filter((role) => role.id !== guild.id)
    .sort((a, b) => b.position - a.position);
  lines.push('');
  lines.push(`## الرتب (${roles.length})`);
  for (const role of roles.slice(0, 35)) {
    const perms = role.permissions.toArray().filter((p) => KEY_PERMISSIONS.includes(p));
    const bits = [`${role.name} (${role.id})`];
    if (role.members?.size) bits.push(`أعضاء: ${role.members.size}`);
    if (perms.length) bits.push(`صلاحيات: ${perms.join('/')}`);
    lines.push(`- ${bits.join(' — ')}`);
  }
  if (roles.length > 35) lines.push(`- … و${roles.length - 35} رتبة أخرى`);

  // Aliases and permission grants are the most asked-about server settings, so
  // they sit before the long settings list to survive truncation.
  const aliases = safe('aliases', () => listAliases(guild.id));
  if (aliases) {
    lines.push('');
    lines.push(`## اختصارات السيرفر (الأسماء البديلة) (${aliases.length})`);
    lines.push(
      aliases.length
        ? aliases
            .slice(0, 50)
            .map((a) => {
              const rule =
                a.channelMode && a.channels?.length
                  ? ` — القنوات: ${a.channels.map((id) => channelLabel(guild, id)).join('، ')}`
                  : '';
              return `- ${a.label ?? a.trigger} → ${a.command}${rule}`;
            })
            .join('\n')
        : '- لا شيء (تُدار عبر /alias add <كلمة> <أمر>)',
    );
  }

  const grants = safe('grants', () => listGrants(guild.id));
  if (grants) {
    lines.push(
      `- صلاحيات الأوامر الممنوحة (/perm): ${grants.length === 0 ? 'لا شيء' : grants.slice(0, 40).map((g) => `${g.command}→${roleLabel(guild, g.roleId)}`).join('، ')}`,
    );
  }

  // Bot settings per guild
  lines.push('');
  lines.push('## إعدادات البوت في هذا السيرفر');

  const welcome = safe('welcome', () => getWelcomeSettings(guild.id));
  if (welcome) {
    lines.push(
      `- الترحيب: ${Array.isArray(welcome.enabled) && welcome.enabled.length ? 'مفعل' : 'غير مفعل'} — القناة: ${channelLabel(guild, welcome.channelId)} — النمط: ${welcome.mode ?? 'افتراضي'} — قناة القوانين: ${channelLabel(guild, welcome.rulesChannelId)}`,
    );
  }

  const birthday = safe('birthday', () => ({
    settings: getGuildSettings(guild.id),
    count: countBirthdays(guild.id),
  }));
  if (birthday) {
    lines.push(
      `- الأعياد: ${birthday.count} عضو مسجل — رتبة العيد: ${roleLabel(guild, birthday.settings.birthdayRoleId)} — القناة: ${channelLabel(guild, birthday.settings.birthdayChannelId)} — المنطقة: ${birthday.settings.timezone ?? config.timezone}`,
    );
  }

  const economy = safe('economy', () => getEconomySettings(guild.id));
  if (economy) {
    lines.push(
      `- الاقتصاد: قناة السجل ${channelLabel(guild, economy.logChannelId)} — قناة التقرير الشهري: ${channelLabel(guild, economy.reportChannelId)}`,
    );
  }

  const tickets = safe('tickets', () => ({
    settings: getTicketSettings(guild.id),
    types: listTicketTypes(guild.id),
    open: openTicketCount(guild.id),
  }));
  if (tickets) {
    lines.push(
      `- التذاكر: ${tickets.types.length} نوع — ${tickets.open} تذكرة مفتوحة — قناة السجل: ${channelLabel(guild, tickets.settings.logChannelId)} — لوحة في: ${channelLabel(guild, tickets.settings.panelChannelId)} — الأنواع: ${tickets.types.map((t) => `${t.label ?? t.key} (${t.key})`).join('، ') || 'لا شيء'}`,
    );
  }

  const quiz = safe('quiz', () => ({
    settings: getQuizSettings(guild.id),
    questions: listQuizQuestions(guild.id).length,
  }));
  if (quiz) {
    lines.push(
      `- الاختبارات: ${quiz.questions} سؤال — رتبة الاختبار: ${roleLabel(guild, quiz.settings.roleId)} — قناة الأسئلة: ${channelLabel(guild, quiz.settings.channelId)} — قناة التقرير: ${channelLabel(guild, quiz.settings.reportChannelId)}`,
    );
  }

  const rotation = safe('rotation', () => ({
    settings: getRotationSettings(guild.id),
    shelf: activeShelf(guild.id, now),
  }));
  if (rotation) {
    const shelf = rotation.shelf;
    const shelfInfo = shelf
      ? `${shelf.name ?? 'رف أسبوعي'} (${Array.isArray(shelf.items) ? shelf.items.length : shelf.itemCount ?? '؟'} عنصر)`
      : 'لا يوجد رف نشط';
    const categories = Array.isArray(rotation.settings.categories)
      ? rotation.settings.categories.join('، ') || 'لا شيء'
      : 'غير محدد';
    lines.push(
      `- المتجر والرف الأسبوعي: الرف ${rotation.settings.enabled ? 'مفعل' : 'غير مفعل'} — النمط: ${rotation.settings.mode} — الفئات: ${categories} (تبويب الشخصيات للأعضاء ${categories.includes('character') ? 'ظاهر' : 'مخفي'}) — ${shelfInfo} — عدد منتجات المتجر الأساسية: ${safe('catalog', () => baseStoreItems().length, '؟')}`,
    );
  }

  const watch = safe('watch', () => ({
    channelId: getWatchChannelId(guild.id),
    terms: listWatchTerms(guild.id),
  }));
  if (watch) {
    lines.push(
      `- مراقبة الكلمات: القناة ${channelLabel(guild, watch.channelId)} — ${watch.terms.length} كلمة (${watch.terms.slice(0, 20).map((t) => t.term ?? t).join('، ')})`,
    );
  }

  const summaries = safe('summaries', () => ({
    channelId: getSummaryChannel(guild.id),
    schedules: listSchedules(guild.id),
  }));
  if (summaries) {
    lines.push(
      `- الملخصات: قناة الإدارة ${channelLabel(guild, summaries.channelId)} — ${summaries.schedules.length} جدولة`,
    );
  }

  const counters = safe('counters', () => ({
    graveyard: countActiveGraveyard(guild.id),
    timers: Number(
      getDb()
        .prepare("SELECT COUNT(*) AS total FROM timers WHERE guild_id = ? AND status = 'running'")
        .get(guild.id)?.total ?? 0,
    ),
    openChanges: Number(
      getDb()
        .prepare(
          "SELECT COUNT(*) AS total FROM assistant_change_requests WHERE guild_id = ? AND status IN ('open', 'accepted')",
        )
        .get(guild.id)?.total ?? 0,
    ),
  }));
  if (counters) {
    lines.push(
      `- مؤقتات شغالة: ${counters.timers} — سجلات المقبرة النشطة: ${counters.graveyard} — طلبات تعديل مفتوحة للمساعد: ${counters.openChanges}`,
    );
  }

  const text = truncate(lines.join('\n'));
  cache.set(guild.id, { text, expiresAt: now + CACHE_TTL_MS });
  return text;
}

export function invalidateServerCard(guildId = null) {
  if (guildId) cache.delete(String(guildId));
  else cache.clear();
}
