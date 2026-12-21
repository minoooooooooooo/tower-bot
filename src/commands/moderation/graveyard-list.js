import {
  InteractionContextType,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { COLORS, embed } from '../../lib/embeds.js';
import { PAGER_PAGE_SIZE, attachPager, pagerMessage, withPager } from '../../lib/pager.js';
import { infoReply } from '../../lib/replies.js';
import {
  getGraveyardSettings,
  listActiveGraveyard,
  memberLastSeenMap,
} from '../../services/graveyard-store.js';
import { ephemeral, fail } from './_shared.js';

async function requireManageServer(ctx) {
  if (ctx.member?.permissions?.has(PermissionFlagsBits.ManageGuild)) return true;

  await fail(ctx, 'صلاحيات ناقصة', 'تحتاج **إدارة السيرفر** عشان تشوف الأموات.');

  return false;
}

async function fetchMembers(guild) {
  if (typeof guild.members?.fetch === 'function') {
    try {
      const fetched = await guild.members.fetch();
      if (fetched?.values) return [...fetched.values()];
    } catch {
      // Fall back to the cache below.
    }
  }

  return [...(guild.members?.cache?.values?.() ?? [])];
}

function deadPage(ctx, dead, records, lastSeen, page, pages, settings) {
  const start = (page - 1) * PAGER_PAGE_SIZE;
  const lines = dead.slice(start, start + PAGER_PAGE_SIZE).map((member) => {
    const record = records.get(member.id);
    const buried = record
      ? `دفن <t:${Math.floor(record.buriedAt / 1000)}:R>`
      : 'في المقبرة';
    const seenAt = lastSeen.get(member.id);
    const seen = seenAt ? `آخر ظهور <t:${Math.floor(seenAt / 1000)}:R>` : 'ما فيه ظهور مسجّل';

    return `\u200E• <@${member.id}> — ${buried} — ${seen}`;
  });

  const card = embed({
    title: `الأموات (${dead.length})`,
    description: lines.join('\n'),
    color: COLORS.muted,
    footer: [
      pages > 1 ? `صفحة ${page} / ${pages}` : null,
      `الروم: <#${settings.channelId}>`,
      `الرتبة: <@&${settings.roleId}>`,
    ]
      .filter(Boolean)
      .join(' · '),
  });

  return { embed: card, pages, page };
}

export default {
  data: new SlashCommandBuilder()
    .setName('graveyard-list')
    .setDescription('اعرض الأعضاء اللي في المقبرة حاليًا')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild),

  name: 'graveyard-list',
  aliases: ['graveyard', 'dead', 'graves'],
  description: 'اعرض الأعضاء اللي في المقبرة حاليًا',
  category: 'Moderation',
  usage: 'graveyard-list',
  cooldown: 3,
  guildOnly: true,
  permissions: ['ManageGuild'],

  async execute(ctx) {
    if (!(await requireManageServer(ctx))) return;

    const settings = getGraveyardSettings(ctx.guildId);

    if (!settings?.roleId || !settings?.channelId) {
      await fail(
        ctx,
        'المقبرة مو مضبوطة',
        'شغّل `/graveyard-setup role:@role channel:#tickets` أول.',
      );
      return;
    }

    const members = await fetchMembers(ctx.guild);
    const records = new Map(
      listActiveGraveyard(ctx.guildId).map((record) => [record.userId, record]),
    );
    const dead = members
      .filter((member) => !member.user?.bot && member.roles?.cache?.has(settings.roleId))
      .sort((a, b) => (records.get(b.id)?.buriedAt ?? 0) - (records.get(a.id)?.buriedAt ?? 0));

    if (dead.length === 0) {
      await ctx.reply(
        ephemeral(
          infoReply(
            'ما فيه أموات',
            `المقبرة فاضية الحين. اللي ما ينشوف لمدة أسبوع ياخذ <@&${settings.roleId}> تلقائيًا.`,
          ),
        ),
      );
      return;
    }

    const lastSeen = memberLastSeenMap(ctx.guildId);
    const pages = Math.max(1, Math.ceil(dead.length / PAGER_PAGE_SIZE));
    const render = (page) => ({
      embeds: [deadPage(ctx, dead, records, lastSeen, page, pages, settings).embed],
    });

    const sent = await ctx.reply(
      ephemeral(withPager({ id: 'graveyard-list', page: 1, pages, payload: render(1) })),
    );

    await attachPager({
      ctx,
      message: await pagerMessage(ctx, sent),
      id: 'graveyard-list',
      pages,
      render,
    });
  },
};
