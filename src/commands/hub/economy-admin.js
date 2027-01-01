import { InteractionContextType, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import { formatNumber } from '../../lib/activity-format.js';
import { matchAction, runDelegate } from '../../lib/command-hub.js';
import { embed } from '../../lib/embeds.js';
import { errorReply, okReply, warnReply } from '../../lib/replies.js';
import {
  EARN_FIELDS,
  EVENT_TIER_LABELS,
  earnSettings,
  eventBudget,
  grantEvent,
  setEarnSetting,
} from '../../services/earnings.js';
import { guideFiles } from '../../services/guides.js';
import { listRotations } from '../../services/store-rotation.js';
import { storeCatalog } from '../../services/store.js';
import coinLog from '../general/coin-log.js';
import coinsConfig from '../moderation/coins-config.js';
import economy from '../moderation/_economy.js';
import storeConfig from '../moderation/store-config.js';

/**
 * /economy — every staff economy tool in one command: the report, price
 * models, transfer limits, earning settings, event prizes and the store
 * (prices, rents, Friday shelves). The store and report actions run the
 * original handlers through command-hub.js, so their behaviour is unchanged.
 */

const STORE = (sub, options = {}) => ({ command: storeConfig, sub, options });

const ACTIONS = {
  show: { label: 'عرض الاقتصاد', words: ['عرض', 'show', 'status'], command: economy, sub: 'show', options: { period: 'period' } },
  post: { label: 'نشر التقرير', words: ['نشر', 'post', 'publish'], command: economy, sub: 'post', options: { period: 'period' } },
  auto: { label: 'النشر التلقائي', words: ['تلقائي', 'auto', 'auto-report'], command: economy, sub: 'auto', options: { state: 'state', channel: 'channel' } },
  log: { label: 'قناة السجل', words: ['سجل', 'log', 'channel'], command: economy, sub: 'log', options: { channel: 'channel' } },
  report: { label: 'قناة التقرير', words: ['تقرير', 'report', 'report-channel'], command: economy, sub: 'report', options: { channel: 'channel' } },
  prices: { label: 'نماذج الأسعار', words: ['أسعار', 'اسعار', 'نماذج', 'prices', 'price', 'model'], command: economy, sub: 'prices', options: { model: 'model' } },
  'price-model': { label: 'تعديل نموذج', words: ['نموذج', 'price-model', 'model-edit'], command: economy, sub: 'price-model', options: { model: 'model', percent: 'percent' } },
  ledger: { label: 'سجل السيرفر', words: ['حركات', 'ledger'], command: coinLog, sub: undefined, options: { global: { value: true }, page: 'page' } },
  transfers: { label: 'إعدادات التحويل', words: ['تحويل', 'transfers'], command: coinsConfig, sub: undefined, options: { state: 'state', limit: 'limit', value: 'value' } },
  earn: { label: 'إعدادات الكسب', words: ['كسب', 'earn'] },
  'earn-set': { label: 'تعديل الكسب', words: ['تعديل-كسب', 'earn-set'] },
  event: { label: 'جائزة فعالية', words: ['فعالية', 'جائزة', 'event'] },
  guides: { label: 'صور الشرح', words: ['شرح', 'guides'] },
  'store-list': { label: 'قائمة المتجر', words: ['متجر', 'list'], ...STORE('list') },
  'store-price': { label: 'سعر منتج', words: ['سعر', 'price'], ...STORE('price', { item: 'item', price: 'price' }) },
  'store-rent': { label: 'إيجار منتج', words: ['إيجار', 'ايجار', 'rent'], ...STORE('rent', { item: 'item', price: 'price' }) },
  'rental-role': { label: 'رتبة الإيجار', words: ['رتبة', 'rental-role'], ...STORE('rental-role', { role: 'role' }) },
  enable: { label: 'تفعيل منتج', words: ['تفعيل', 'enable'], ...STORE('enable', { item: 'item' }) },
  disable: { label: 'إيقاف منتج', words: ['إيقاف', 'ايقاف', 'disable'], ...STORE('disable', { item: 'item' }) },
  reset: { label: 'إرجاع السعر الأصلي', words: ['إرجاع', 'ارجاع', 'reset'], ...STORE('reset', { item: 'item' }) },
  'reset-user': { label: 'سحب منتج من عضو', words: ['سحب', 'reset-user'], ...STORE('reset-user', { user: 'member', item: 'item' }) },
  'rotation-list': { label: 'رفوف الجمعة', words: ['رفوف', 'rotation-list'], ...STORE('rotation-list') },
  'rotation-add': { label: 'إضافة رف', words: ['رف-جديد', 'rotation-add'], ...STORE('rotation-add', { key: 'shelf', discount: 'percent', name: 'name' }) },
  'rotation-item': { label: 'منتج إلى رف', words: ['رف-منتج', 'rotation-item'], ...STORE('rotation-item', { key: 'shelf', item: 'item' }) },
  'rotation-unitem': { label: 'منتج من رف', words: ['رف-إزالة', 'rotation-unitem'], ...STORE('rotation-unitem', { key: 'shelf', item: 'item' }) },
};

// Discord allows 25 choices; the 26th action (drawing a shelf now) is prefix
// only: `:-اقتصاد سحب-رف`. Deleting a shelf is prefix-only too so the new
// auto-report action keeps a slash choice.
const PREFIX_ONLY = {
  'rotation-pick': { label: 'سحب رف', words: ['سحب-رف', 'rotation-pick'], ...STORE('rotation-pick') },
  'rotation-delete': { label: 'حذف رف', words: ['حذف-رف', 'rotation-delete'], ...STORE('rotation-delete', { key: 'shelf' }) },
};

const ALL_ACTIONS = { ...ACTIONS, ...PREFIX_ONLY };

async function handleEarn(ctx) {
  const settings = earnSettings(ctx.guildId);
  const budget = eventBudget(ctx.guildId);
  const lines = [
    `الحالة: **${settings.enabled ? 'شغّال' : 'موقف'}**`,
    `اليومية: **${settings.dailyBase} → ${settings.dailyMax}** (تزيد ${settings.dailyStep} كل يوم سلسلة)`,
    `النشاط: عملة لكل **${settings.msgPerCoin}** رسالة (حد ${settings.msgDailyCap}/يوم) ولكل **${settings.voiceMinutesPerCoin}** دقيقة صوت (حد ${settings.voiceDailyCap}/يوم)`,
    `أنشط 3 بالأسبوع: **${settings.weeklyTop.join(' / ')}**`,
    `المهام: **${settings.missionReward}** لكل مهمة + **${settings.missionBonus}** للثلاث`,
    `عيد الميلاد: **${settings.birthday}** · شهر بلا عقوبات: **${settings.behavior}**`,
    `الفعاليات: **${settings.eventTiers.join(' / ')}** · الميزانية ${formatNumber(budget.used)} / ${formatNumber(budget.budget)} هذا الشهر`,
    `أقل عمر حساب للكسب: **${settings.minAccountDays}** يوم`,
  ];

  await ctx.reply({
    embeds: [
      embed({
        title: '⚙️ إعدادات الكسب',
        description: `${lines.join('\n')}\n\nللتعديل: \`/economy action:earn-set field:… value:…\``,
        timestamp: false,
      }),
    ],
  });
}

async function handleEarnSet(ctx, rest) {
  const field = ctx.isSlash ? ctx.getString('field') : rest[0];
  const raw = ctx.isSlash ? ctx.getInteger('value') : rest[1];

  if (!field || raw === undefined || raw === null || raw === '') {
    await ctx.fail(errorReply('ناقص', 'اختر `field` واكتب `value`. للتشغيل/الإيقاف: field الحالة، value 1 أو 0.'));
    return;
  }

  const result = setEarnSetting(ctx.guildId, field, field === 'enabled' ? Number(raw) === 1 : raw);

  if (!result.ok) {
    await ctx.fail(
      errorReply(
        'قيمة غير مقبولة',
        result.reason === 'range' ? `المسموح من ${result.min} إلى ${result.max}.` : 'البند غير معروف.',
      ),
    );
    return;
  }

  const label = field === 'enabled' ? 'الحالة' : EARN_FIELDS[field].label;
  const value = field === 'enabled' ? (result.settings.enabled ? 'شغّال' : 'موقف') : result.settings[field];

  await ctx.reply(okReply('انحفظ', `${label}: **${value}**`));
}

async function handleEvent(ctx, rest) {
  const user = ctx.isSlash ? ctx.getUser('member') : ctx.message?.mentions?.users?.first();
  const tierRaw = ctx.isSlash ? ctx.getInteger('reward') : Number(rest.find((token) => /^[0-2]$/.test(token)));
  const reason = ctx.isSlash ? ctx.getString('reason') : rest.filter((token) => !/^<@|^[0-2]$/.test(token)).join(' ');

  if (!user || !Number.isInteger(tierRaw)) {
    await ctx.fail(
      errorReply('ناقص', 'اختر `member` و`reward` (مشاركة / فوز / فوز كبير). مثال: `/economy action:event member:@فلان reward:فوز`'),
    );
    return;
  }

  if (user.bot) {
    await ctx.fail(errorReply('بوت', 'البوتات ما تاخذ جوائز.'));
    return;
  }

  const result = grantEvent(ctx.guildId, user.id, tierRaw, ctx.user.id, { reason });

  if (!result.ok) {
    await ctx.fail(
      result.reason === 'budget'
        ? warnReply(
            'الميزانية ما تكفي',
            `باقي **${result.left}** من ميزانية الشهر (${result.budget}). ارفعها من تعديل الكسب لو احتجت.`,
          )
        : errorReply('جائزة غير معروفة', 'اختر مشاركة أو فوز أو فوز كبير.'),
    );
    return;
  }

  await ctx.reply({
    content: okReply(
      `🎉 ${EVENT_TIER_LABELS[tierRaw]}: **${result.amount}** عملة لـ <@${user.id}>`,
      `${reason ? `${reason} · ` : ''}باقي من ميزانية الشهر **${result.budget.left}**.`,
    ),
    allowedMentions: { users: [user.id] },
  });
}

async function handleGuides(ctx) {
  await ctx.reply({
    content: 'صور الشرح — ثبّتها في قنوات الشرح أو أرسلها لمن يسأل:',
    files: guideFiles(['earn', 'transfer', 'rent', 'rotation', 'auction', 'models']),
  });
}

export default {
  data: new SlashCommandBuilder()
    .setName('economy')
    .setDescription('كل إعدادات العملة: التقرير، الأسعار، الكسب، التحويل، الفعاليات والمتجر')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild)
    .addStringOption((option) =>
      option
        .setName('action')
        .setDescription('وش تبي تسوي؟')
        .addChoices(...Object.entries(ACTIONS).map(([value, action]) => ({ name: action.label, value })))
        .setRequired(true),
    )
    .addStringOption((option) =>
      option.setName('item').setDescription('منتج المتجر').setAutocomplete(true).setRequired(false),
    )
    .addUserOption((option) => option.setName('member').setDescription('العضو').setRequired(false))
    .addIntegerOption((option) =>
      option.setName('price').setDescription('السعر بالعملات (0 = مجاني في الإيجار يعني بدون إيجار)').setMinValue(0).setRequired(false),
    )
    .addIntegerOption((option) =>
      option.setName('model').setDescription('رقم نموذج الأسعار').setMinValue(1).setMaxValue(4).setRequired(false),
    )
    .addIntegerOption((option) =>
      option.setName('percent').setDescription('نسبة مئوية (نموذج الأسعار أو خصم الرف)').setMinValue(1).setMaxValue(500).setRequired(false),
    )
    .addIntegerOption((option) =>
      option.setName('value').setDescription('القيمة الجديدة (إعدادات التحويل أو الكسب)').setMinValue(0).setRequired(false),
    )
    .addStringOption((option) =>
      option
        .setName('field')
        .setDescription('بند الكسب اللي تعدّله')
        .addChoices(
          { name: 'الحالة (1 تشغيل / 0 إيقاف)', value: 'enabled' },
          ...Object.entries(EARN_FIELDS).map(([value, field]) => ({ name: field.label, value })),
        )
        .setRequired(false),
    )
    .addIntegerOption((option) =>
      option
        .setName('reward')
        .setDescription('جائزة الفعالية')
        .addChoices(...EVENT_TIER_LABELS.map((name, value) => ({ name, value })))
        .setRequired(false),
    )
    .addChannelOption((option) => option.setName('channel').setDescription('القناة').setRequired(false))
    .addRoleOption((option) => option.setName('role').setDescription('رتبة الإيجار').setRequired(false))
    .addStringOption((option) =>
      option.setName('shelf').setDescription('رف الجمعة').setAutocomplete(true).setRequired(false),
    )
    .addStringOption((option) => option.setName('name').setDescription('اسم الرف الجديد').setRequired(false))
    .addStringOption((option) =>
      option
        .setName('period')
        .setDescription('فترة التقرير')
        .addChoices(
          { name: 'آخر يوم', value: 'day' },
          { name: 'آخر أسبوع', value: 'week' },
          { name: 'آخر 30 يومًا', value: '30d' },
          { name: 'الشهر الماضي', value: 'month' },
          { name: 'كل الفترات', value: 'all' },
        )
        .setRequired(false),
    )
    .addStringOption((option) =>
      option
        .setName('state')
        .setDescription('تشغيل أو إيقاف أو حالة (التحويل / النشر التلقائي)')
        .addChoices({ name: 'الحالة', value: 'status' }, { name: 'تشغيل', value: 'on' }, { name: 'إيقاف', value: 'off' })
        .setRequired(false),
    )
    .addStringOption((option) =>
      option
        .setName('limit')
        .setDescription('سقف التحويل اللي تغيّره')
        .addChoices(
          { name: 'سقف الإرسال الأسبوعي', value: 'cap' },
          { name: 'سقف الاستلام الأسبوعي', value: 'receive' },
          { name: 'أقل عمر حساب (أيام)', value: 'age' },
          { name: 'حد تنبيه التحويل الكبير', value: 'alert' },
        )
        .setRequired(false),
    )
    .addStringOption((option) => option.setName('reason').setDescription('سبب الجائزة').setMaxLength(80).setRequired(false))
    .addIntegerOption((option) => option.setName('page').setDescription('رقم الصفحة').setMinValue(1).setRequired(false)),

  name: 'economy',
  aliases: ['econ', 'اقتصاد', 'اقتصاديات', 'econ-admin'],
  description: 'كل إعدادات العملة: التقرير، الأسعار، الكسب، التحويل، الفعاليات والمتجر',
  category: 'Economy',
  usage: 'economy <action> [...]',
  cooldown: 3,
  guildOnly: true,
  permissions: ['ManageGuild'],

  async autocomplete(interaction) {
    const focused = interaction.options.getFocused(true);
    const query = String(focused.value ?? '').toLowerCase();

    if (focused.name === 'shelf') {
      await interaction.respond(
        listRotations(interaction.guildId)
          .filter((rotation) => !query || rotation.key.toLowerCase().includes(query) || rotation.name.toLowerCase().includes(query))
          .slice(0, 25)
          .map((rotation) => ({ name: `${rotation.name} · ${rotation.key}`.slice(0, 100), value: rotation.key })),
      );
      return;
    }

    await interaction.respond(
      storeCatalog(interaction.guildId)
        .filter((item) => !query || item.key.toLowerCase().includes(query) || item.name.toLowerCase().includes(query))
        .slice(0, 25)
        .map((item) => ({ name: `${item.name} · ${formatNumber(item.price)} · ${item.key}`.slice(0, 100), value: item.key })),
    );
  },

  async execute(ctx, client) {
    const key = ctx.isSlash
      ? ctx.getString('action')
      : ctx.args.length === 0
        ? 'show'
        : matchAction(ctx.args[0], ALL_ACTIONS);
    const rest = ctx.isSlash ? [] : ctx.args.slice(1);

    if (!key) {
      const names = Object.values(ALL_ACTIONS).map((action) => `\`${action.words[0]}\``).join('، ');
      await ctx.fail(errorReply('اختر إجراء', `الإجراءات: ${names}`));
      return;
    }

    if (key === 'earn') return handleEarn(ctx);
    if (key === 'earn-set') return handleEarnSet(ctx, rest);
    if (key === 'event') return handleEvent(ctx, rest);
    if (key === 'guides') return handleGuides(ctx);

    const action = ALL_ACTIONS[key];
    const sub = action.sub;
    const args =
      action.command === coinsConfig ? rest : action.command === coinLog ? ['server', ...rest] : [sub, ...rest];

    return runDelegate(action.command, ctx, { sub, options: action.options ?? {}, args }, client);
  },
};
