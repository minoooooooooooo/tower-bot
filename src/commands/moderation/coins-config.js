import {
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { config } from '../../config.js';
import { formatNumber } from '../../lib/activity-format.js';
import { errorReply, infoReply, okReply } from '../../lib/replies.js';
import {
  setTransferEnabled,
  setTransferLimit,
  transferEnabled,
  transferLimits,
} from '../../services/profile-store.js';

const OFF_WORDS = ['off', 'disable', 'disabled', 'false', 'no', 'stop'];
const ON_WORDS = ['on', 'enable', 'enabled', 'true', 'yes', 'start'];

/** Prefix/slash names for the four numbers of the transfer law. */
const LIMITS = {
  cap: { field: 'weeklyCap', label: 'سقف الإرسال الأسبوعي', unit: 'عملة' },
  send: { field: 'weeklyCap', label: 'سقف الإرسال الأسبوعي', unit: 'عملة' },
  receive: { field: 'receiveCap', label: 'سقف الاستلام الأسبوعي', unit: 'عملة' },
  recv: { field: 'receiveCap', label: 'سقف الاستلام الأسبوعي', unit: 'عملة' },
  age: { field: 'minAgeDays', label: 'أقل عمر حساب', unit: 'يوم' },
  alert: { field: 'alertThreshold', label: 'حد تنبيه التحويل الكبير', unit: 'عملة' },
};

function ephemeral(payload) {
  return { ...payload, flags: MessageFlags.Ephemeral };
}

async function requireManageServer(ctx) {
  if (ctx.member?.permissions?.has(PermissionFlagsBits.ManageGuild)) return true;

  await ctx.fail(
    ephemeral(errorReply('صلاحيات ناقصة', 'تحتاج **إدارة السيرفر** عشان تغيّر تحويل الكوينز.')),
  );

  return false;
}

function line(limits) {
  const part = (value, unit) => (value > 0 ? `${formatNumber(value)} ${unit}` : 'مفتوح');

  return (
    `الإرسال: **${part(limits.weeklyCap, 'عملة/أسبوع')}** · ` +
    `الاستلام: **${part(limits.receiveCap, 'عملة/أسبوع')}**\n` +
    `عمر الحساب: **${limits.minAgeDays > 0 ? `${formatNumber(limits.minAgeDays)} يوم` : 'مفتوح'}** · ` +
    `تنبيه: **${limits.alertThreshold > 0 ? `${formatNumber(limits.alertThreshold)} عملة` : 'مقفّل'}**`
  );
}

function statusPayload(guildId) {
  const enabled = transferEnabled(guildId);
  const body = enabled
    ? `الأعضاء يقدرون يحوّلون كوينز بـ \`${config.prefix}coins @member <amount>\`.`
    : 'الأعضاء ما يقدرون يحوّلون لبعض. تقدر تتأكد من الأرصدة عادي.';

  return ephemeral(
    infoReply(enabled ? 'تحويل الكوينز شغّال' : 'تحويل الكوينز مقفّل', [
      body,
      line(transferLimits(guildId)),
      `تغيّر السقوف بـ \`${config.prefix}coins-config cap 150\` (والصفر يفتحها).`,
    ].join('\n')),
  );
}

/** Applies one state token. Returns the payload to send back (or null to show status). */
function applyState(ctx, token) {
  const raw = String(token ?? '').trim().toLowerCase();

  if (!raw || raw === 'status' || raw === 'show') return null;

  if (ON_WORDS.includes(raw)) {
    setTransferEnabled(ctx.guildId, true);

    return ephemeral(
      okReply(
        'تحويل الكوينز شغّال',
        `الأعضاء الحين يقدرون يحوّلون بـ \`${config.prefix}coins @member <amount>\`.`,
      ),
    );
  }

  if (OFF_WORDS.includes(raw)) {
    setTransferEnabled(ctx.guildId, false);

    return ephemeral(
      okReply(
        'تحويل الكوينز مقفّل',
        `الحين تتأكد من الأرصدة بس. ترجّعه بـ \`${config.prefix}coins-config on\`.`,
      ),
    );
  }

  return undefined;
}

/** Sets one limit; `value` is required, and 0 turns that limit off. */
function applyLimit(ctx, name, value) {
  const key = String(name ?? '').trim().toLowerCase();
  const entry = LIMITS[key];

  if (!entry) return undefined;

  if (value === null || value === undefined || String(value).trim() === '') {
    const current = transferLimits(ctx.guildId)[entry.field];
    const shown = current > 0 ? `${formatNumber(current)} ${entry.unit}` : 'مفتوح';

    return ephemeral(infoReply(entry.label, `الحالي: **${shown}**`));
  }

  const parsed = Number(String(value).trim());

  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    return ephemeral(
      errorReply(
        'رقم غير صالح',
        `اكتب رقم صحيح أكبر أو يساوي صفر.\nمثال: \`${config.prefix}coins-config ${key} 150\`.`,
      ),
    );
  }

  setTransferLimit(ctx.guildId, entry.field, parsed);

  return ephemeral(
    okReply(
      entry.label,
      parsed === 0
        ? 'صار مفتوح (بدون حد).'
        : `صار **${formatNumber(parsed)} ${entry.unit}**.`,
    ),
  );
}

export default {
  // The slash version lives in the /اقتصاد hub (src/commands/hub); this file
  // keeps the prefix command and the handlers the hub runs.
  hub: 'اقتصاد',
  slashData: new SlashCommandBuilder()
    .setName('coins-config')
    .setDescription('إعدادات تحويل الكوينز: تشغيل/إيقاف وسقوف التحويل')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild)
    .addStringOption((option) =>
      option
        .setName('state')
        .setDescription('on أو off أو status (الافتراضي status)')
        .addChoices(
          { name: 'الحالة', value: 'status' },
          { name: 'تشغيل', value: 'on' },
          { name: 'إيقاف', value: 'off' },
        )
        .setRequired(false),
    )
    .addStringOption((option) =>
      option
        .setName('limit')
        .setDescription('سقف تغيّره (اتركه فاضي للحالة)')
        .addChoices(
          { name: 'سقف الإرسال الأسبوعي', value: 'cap' },
          { name: 'سقف الاستلام الأسبوعي', value: 'receive' },
          { name: 'أقل عمر حساب (أيام)', value: 'age' },
          { name: 'حد تنبيه التحويل الكبير', value: 'alert' },
        )
        .setRequired(false),
    )
    .addIntegerOption((option) =>
      option
        .setName('value')
        .setDescription('القيمة (0 = بدون حد)')
        .setMinValue(0)
        .setRequired(false),
    ),

  name: 'coins-config',
  aliases: ['coin-config', 'coinsconfig'],
  description: 'إعدادات تحويل الكوينز: تشغيل/إيقاف وسقوف التحويل',
  category: 'Moderation',
  usage: 'coins-config [on|off|status] | coins-config cap|receive|age|alert <value>',
  cooldown: 3,
  guildOnly: true,
  permissions: ['ManageGuild'],

  async execute(ctx) {
    if (!(await requireManageServer(ctx))) return;

    if (ctx.isSlash) {
      const limit = ctx.getString('limit');
      const value = ctx.getInteger('value');

      if (limit) {
        await ctx.reply(applyLimit(ctx, limit, value));
        return;
      }

      const payload = applyState(ctx, ctx.getString('state') ?? 'status');

      if (payload === undefined) {
        await ctx.fail(
          ephemeral(
            errorReply(
              'قيمة غير معروفة',
              `استخدم \`${config.prefix}coins-config on\`، \`${config.prefix}coins-config off\`، ` +
                `أو \`${config.prefix}coins-config cap 150\`.`,
            ),
          ),
        );
        return;
      }

      await ctx.reply(payload ?? statusPayload(ctx.guildId));
      return;
    }

    const first = String(ctx.args[0] ?? '').trim().toLowerCase();

    if (LIMITS[first]) {
      await ctx.reply(applyLimit(ctx, first, ctx.args[1] ?? null));
      return;
    }

    const payload = applyState(ctx, ctx.args[0] ?? 'status');

    if (payload === undefined) {
      await ctx.fail(
        ephemeral(
          errorReply(
            'قيمة غير معروفة',
            `استخدم \`${config.prefix}coins-config on\`، \`${config.prefix}coins-config off\`، ` +
              `أو \`${config.prefix}coins-config cap 150\`.`,
          ),
        ),
      );
      return;
    }

    await ctx.reply(payload ?? statusPayload(ctx.guildId));
  },
};
