import { InteractionContextType, SlashCommandBuilder } from 'discord.js';
import { config } from '../../config.js';
import { formatNumber } from '../../lib/activity-format.js';
import { matchAction, runDelegate } from '../../lib/command-hub.js';
import { embed } from '../../lib/embeds.js';
import { errorReply, okReply, warnReply } from '../../lib/replies.js';
import {
  EARN_TYPE_LABELS,
  claimDaily,
  dailyStatus,
  earnSettings,
  earningsBreakdown,
  missionProgress,
} from '../../services/earnings.js';
import { guideFiles } from '../../services/guides.js';
import coins from '../general/coins.js';
import coinLog from '../general/coin-log.js';
import spending from '../general/spending.js';

/**
 * /محفظة — every member-side coin action in one command: balance, transfer,
 * daily reward, weekly missions, income summary, ledger and spending.
 */

const ACTIONS = {
  balance: { label: 'الرصيد', words: ['رصيد', 'balance'] },
  transfer: { label: 'تحويل', words: ['ارسال', 'إرسال', 'send', 'transfer'] },
  daily: { label: 'اليومية', words: ['يومية', 'يومي', 'daily'] },
  missions: { label: 'المهام', words: ['مهام', 'مهمات', 'missions'] },
  income: { label: 'الدخل', words: ['دخل', 'كسب', 'income'] },
  log: { label: 'السجل', words: ['سجل', 'log'] },
  spending: { label: 'المصروف', words: ['مصروف', 'صرف', 'spending'] },
  guide: { label: 'الشرح', words: ['شرح', 'كيف', 'guide', 'help'] },
};

function bar(done, goal) {
  const filled = Math.max(0, Math.min(10, Math.round((done / Math.max(1, goal)) * 10)));
  return '▰'.repeat(filled) + '▱'.repeat(10 - filled);
}

async function handleDaily(ctx) {
  const result = claimDaily(ctx.guildId, ctx.user.id, { accountCreatedAt: ctx.user.createdTimestamp });

  if (result.ok) {
    const next = Math.min(earnSettings(ctx.guildId).dailyMax, result.amount + earnSettings(ctx.guildId).dailyStep);

    await ctx.reply(
      okReply(
        `استلمت **${result.amount}** عملة`,
        `🔥 سلسلتك **${result.streak}** يوم · رصيدك **${formatNumber(result.balance)}**.\n` +
          `ارجع بكرة تاخذ **${next}** — لو فوّت يوم ترجع السلسلة من البداية.`,
      ),
    );
    return;
  }

  if (result.reason === 'claimed') {
    await ctx.fail(warnReply('استلمتها اليوم', `سلسلتك **${result.streak}** يوم. ارجع بكرة (اليوم يبدأ منتصف الليل).`));
    return;
  }

  if (result.reason === 'age') {
    await ctx.fail(errorReply('حسابك جديد', `المكافأة اليومية لحسابات عمرها ${result.minDays} يوم أو أكثر.`));
    return;
  }

  await ctx.fail(warnReply('المكافآت موقفة', 'الإدارة موقفة دخل العملات مؤقتًا.'));
}

async function handleMissions(ctx) {
  const settings = earnSettings(ctx.guildId);
  const missions = missionProgress(ctx.guildId, ctx.user.id);
  const complete = missions.filter((mission) => mission.complete).length;
  const reward = complete * settings.missionReward + (complete === missions.length ? settings.missionBonus : 0);
  const lines = missions.map(
    (mission) =>
      `${mission.complete ? '✅' : '⬜'} **${mission.label}**\n${bar(mission.done, mission.goal)} ${formatNumber(Math.min(mission.done, mission.goal))}/${formatNumber(mission.goal)}`,
  );

  await ctx.reply({
    embeds: [
      embed({
        title: '🎯 مهام الأسبوع',
        description:
          `${lines.join('\n\n')}\n\n` +
          `كل مهمة **${settings.missionReward}** عملة، والثلاث مع بعض **+${settings.missionBonus}** إضافية.\n` +
          `جائزتك لو انتهى الأسبوع الحين: **${reward}** عملة. تنصرف تلقائيًا يوم الجمعة.`,
        timestamp: false,
      }),
    ],
  });
}

async function handleIncome(ctx) {
  const settings = earnSettings(ctx.guildId);
  const breakdown = earningsBreakdown(ctx.guildId, ctx.user.id);
  const daily = dailyStatus(ctx.guildId, ctx.user.id);
  const sources = [['earn', 'مكافآت المستويات'], ...Object.entries(EARN_TYPE_LABELS)];
  const lines = sources
    .filter(([type]) => breakdown[type])
    .map(([type, label]) => `• ${label}: **${formatNumber(breakdown[type])}**`);
  const total = sources.reduce((sum, [type]) => sum + (breakdown[type] ?? 0), 0);

  await ctx.reply({
    embeds: [
      embed({
        title: '💰 دخلك آخر 30 يوم',
        description:
          (lines.length ? lines.join('\n') : 'ما كسبت شي بعد — ابدأ باليومية.') +
          `\n\nالمجموع: **${formatNumber(total)}** عملة.`,
        fields: [
          {
            name: 'اليومية',
            value: daily.claimed ? `✅ استلمتها · سلسلة ${daily.streak}` : `متاحة: **${daily.amount}** عملة`,
            inline: true,
          },
          {
            name: 'النشاط اليومي',
            value: `حتى **${settings.msgDailyCap}** من الرسائل و**${settings.voiceDailyCap}** من الصوت`,
            inline: true,
          },
          {
            name: 'كل أسبوع',
            value: `أنشط 3: ${settings.weeklyTop.join(' / ')} · المهام حتى ${settings.missionReward * 3 + settings.missionBonus}`,
            inline: true,
          },
        ],
        timestamp: false,
      }),
    ],
  });
}

async function handleGuide(ctx) {
  await ctx.reply({
    content: 'هذي طرق كسب العملات وكيف تحوّل:',
    files: guideFiles(['earn', 'transfer']),
  });
}

export default {
  data: new SlashCommandBuilder()
    .setName('محفظة')
    .setDescription('رصيدك، التحويل، اليومية، المهام، الدخل، السجل والمصروف')
    .setContexts(InteractionContextType.Guild)
    .addStringOption((option) =>
      option
        .setName('إجراء')
        .setDescription('وش تبي تسوي؟ (الافتراضي: الرصيد)')
        .addChoices(...Object.entries(ACTIONS).map(([value, action]) => ({ name: action.label, value })))
        .setRequired(false),
    )
    .addUserOption((option) =>
      option.setName('عضو').setDescription('العضو (للرصيد أو التحويل أو السجل)').setRequired(false),
    )
    .addIntegerOption((option) =>
      option.setName('مبلغ').setDescription('عدد العملات للتحويل').setMinValue(1).setRequired(false),
    )
    .addStringOption((option) =>
      option
        .setName('فترة')
        .setDescription('فترة المصروف')
        .addChoices(
          { name: 'كل الوقت', value: 'all' },
          { name: 'آخر 7 أيام', value: '7d' },
          { name: 'آخر 30 يوم', value: '30d' },
        )
        .setRequired(false),
    )
    .addIntegerOption((option) =>
      option.setName('صفحة').setDescription('رقم الصفحة في السجل').setMinValue(1).setRequired(false),
    ),

  name: 'محفظة',
  aliases: ['محفظه', 'فلوس', 'عملات', 'wallet-hub'],
  description: 'رصيدك، التحويل، اليومية، المهام، الدخل، السجل والمصروف',
  category: 'Economy',
  usage: 'محفظة [الرصيد|تحويل|اليومية|المهام|الدخل|السجل|المصروف|الشرح] [@عضو] [مبلغ]',
  cooldown: 3,
  guildOnly: true,

  async execute(ctx, client) {
    let action;
    let rest = [];

    if (ctx.isSlash) {
      action = ctx.getString('إجراء') ?? (ctx.getInteger('مبلغ') ? 'transfer' : 'balance');
    } else {
      action = matchAction(ctx.args[0], ACTIONS);
      rest = action ? ctx.args.slice(1) : ctx.args;
      action ??= 'balance';
    }

    switch (action) {
      case 'daily':
        return handleDaily(ctx);
      case 'missions':
        return handleMissions(ctx);
      case 'income':
        return handleIncome(ctx);
      case 'guide':
        return handleGuide(ctx);
      case 'log':
        return runDelegate(coinLog, ctx, { options: { user: 'عضو', page: 'صفحة' }, args: rest }, client);
      case 'spending':
        return runDelegate(
          spending,
          ctx,
          { options: { user: 'عضو', period: 'فترة', page: 'صفحة' }, args: rest },
          client,
        );
      case 'transfer':
        if (ctx.isSlash && (!ctx.getUser('عضو') || !ctx.getInteger('مبلغ'))) {
          await ctx.fail(
            errorReply('ناقص', 'اختر `عضو` واكتب `مبلغ`. مثال: `/محفظة إجراء:تحويل عضو:@فلان مبلغ:50`'),
          );
          return;
        }

        return runDelegate(coins, ctx, { options: { user: 'عضو', amount: 'مبلغ' }, args: rest }, client);
      default:
        return runDelegate(coins, ctx, { options: { user: 'عضو' }, args: rest.slice(0, 1) }, client);
    }
  },
};

export const WALLET_PREFIX_HINT = `${config.prefix}محفظة`;
