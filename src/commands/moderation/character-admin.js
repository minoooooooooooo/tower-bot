import {
  InteractionContextType,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { formatNumber } from '../../lib/activity-format.js';
import { errorReply, okReply, respond, warnReply } from '../../lib/replies.js';
import { resolveUser } from '../../lib/resolve.js';
import { WallpaperError } from '../../services/profile-backgrounds.js';
import {
  autocompleteCharacters,
  resolveAdminCharacter,
} from '../../services/character-display.js';
import {
  characterPrice,
  characterRarity,
  grantCharacter,
  revokeCharacter,
  updateCharacter,
} from '../../services/character-store.js';
import { logCharacterOrder } from '../../services/economy-log.js';

const REFUND_WORDS = new Set(['refund', 'استرجاع', 'استرداد', 'نعم', 'true', '1']);
const CLEAR_SERIES_WORDS = new Set(['', '-', 'none', 'clear', 'مسح', 'بدون']);
const RARITY_LABELS = {
  common: 'عادي',
  rare: 'نادر',
  epic: 'ملحمي',
  legendary: 'أسطوري',
};
const RARITY_WORDS = {
  auto: null,
  تلقائي: null,
  common: 'common',
  عادي: 'common',
  rare: 'rare',
  نادر: 'rare',
  epic: 'epic',
  ملحمي: 'epic',
  legendary: 'legendary',
  أسطوري: 'legendary',
  اسطوري: 'legendary',
};

function isClearSeries(value) {
  return CLEAR_SERIES_WORDS.has(String(value ?? '').trim().toLowerCase());
}

/** undefined = not provided, null = automatic (follow price), string = rarity key. */
function parseRarityWord(value) {
  const key = String(value ?? '').trim().toLowerCase();

  if (!key || key === '-') return null;
  if (Object.prototype.hasOwnProperty.call(RARITY_WORDS, key)) return RARITY_WORDS[key];

  return undefined;
}

function submissionOf(ctx) {
  if (ctx.isSlash) return { sub: ctx.getSubcommand(), args: [] };

  const args = [...ctx.args];
  const sub = String(args.shift() ?? '').toLowerCase();
  return { sub, args };
}

export default {
  data: new SlashCommandBuilder()
    .setName('character-admin')
    .setDescription('إدارة شخصيات المتجر: منح، سحب، وتعديل')
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((sub) =>
      sub
        .setName('grant')
        .setDescription('امنح عضو شخصية مجانًا')
        .addUserOption((option) =>
          option.setName('user').setDescription('العضو اللي تمنحه الشخصية').setRequired(true),
        )
        .addStringOption((option) =>
          option
            .setName('character')
            .setDescription('الشخصية')
            .setRequired(true)
            .setAutocomplete(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('revoke')
        .setDescription('اسحب شخصية من عضو')
        .addUserOption((option) =>
          option.setName('user').setDescription('العضو اللي تسحب منه').setRequired(true),
        )
        .addStringOption((option) =>
          option
            .setName('character')
            .setDescription('الشخصية')
            .setRequired(true)
            .setAutocomplete(true),
        )
        .addBooleanOption((option) =>
          option
            .setName('refund')
            .setDescription('أرجع له المبلغ المدفوع (أو السعر الحالي إذا ما انسجل)')
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('edit')
        .setDescription('عدّل شخصية (الاسم، السلسلة، التصنيف، أو السعر الأساسي)')
        .addStringOption((option) =>
          option
            .setName('character')
            .setDescription('الشخصية (تشمل المؤرشفة)')
            .setRequired(true)
            .setAutocomplete(true),
        )
        .addStringOption((option) =>
          option
            .setName('name')
            .setDescription('الاسم الجديد')
            .setMaxLength(40)
            .setRequired(false),
        )
        .addStringOption((option) =>
          option
            .setName('series')
            .setDescription('اسم العمل (اكتب - لمسح السلسلة)')
            .setMaxLength(80)
            .setRequired(false),
        )
        .addIntegerOption((option) =>
          option
            .setName('price')
            .setDescription('السعر الأساسي قبل مضاعف نموذج الأسعار')
            .setMinValue(0)
            .setMaxValue(100000)
            .setRequired(false),
        )
        .addStringOption((option) =>
          option
            .setName('rarity')
            .setDescription('التصنيف (تلقائي يتبعه للسعر)')
            .setRequired(false)
            .addChoices(
              { name: 'تلقائي (حسب السعر)', value: 'auto' },
              { name: 'عادي', value: 'common' },
              { name: 'نادر', value: 'rare' },
              { name: 'ملحمي', value: 'epic' },
              { name: 'أسطوري', value: 'legendary' },
            ),
        ),
    ),

  name: 'character-admin',
  aliases: ['ادارة-الشخصيات', 'شخصيات-ادارة'],
  description: 'إدارة شخصيات المتجر: منح، سحب، وتعديل',
  category: 'Moderation',
  usage:
    'character-admin grant <@member> <character> | revoke <@member> <character> [refund] | ' +
    'edit <character> [name=...] [series=...] [rarity=...] [price=...]',
  cooldown: 2,
  guildOnly: true,
  permissions: ['ManageGuild'],

  async autocomplete(interaction) {
    const focused = interaction.options.getFocused(true);

    if (focused.name !== 'character') {
      await interaction.respond([]);
      return;
    }

    // Admin autocomplete searches every character, including archived ones,
    // so staff can still edit, revoke, or restore them.
    const choices = autocompleteCharacters(focused.value, { includeArchived: true }).map(
      (character) => ({
        name:
          `${character.name}${character.series ? ` — ${character.series}` : ''}` +
          `${character.archived ? ' (مؤرشفة)' : ''}`.slice(0, 100),
        value: character.id,
      }),
    );

    await interaction.respond(choices.map((choice) => ({
      ...choice,
      name: choice.name.slice(0, 100),
    })));
  },

  async execute(ctx, client) {
    if (!ctx.guildId) {
      return respond(ctx, errorReply('ما فيه سيرفر', 'هذا الأمر يشتغل داخل السيرفر بس.'));
    }

    const { sub, args } = submissionOf(ctx);

    if (!['grant', 'revoke', 'edit'].includes(sub)) {
      return respond(
        ctx,
        errorReply(
          'اختر إجراء',
          'استخدم `grant` أو `revoke` أو `edit`.',
        ),
      );
    }

    if (sub === 'edit') {
      return handleEdit();
    }

    let targetUser;
    let characterQuery;

    if (ctx.isSlash) {
      targetUser = ctx.getUser('user') ?? ctx.getMember('user')?.user ?? null;
      characterQuery = ctx.getString('character');
    } else {
      targetUser = await resolveUser(client, args[0], ctx.message);
      const rest = args.slice(1);

      if (sub === 'revoke' && rest.length > 1) {
        const last = String(rest[rest.length - 1] ?? '').toLowerCase();
        if (REFUND_WORDS.has(last)) rest.pop();
      }

      characterQuery = rest.join(' ');
    }

    if (!targetUser) {
      return respond(ctx, errorReply('عضو غير معروف', 'منشن العضو أو حدده من الخيارات.'));
    }

    const character = resolveAdminCharacter(characterQuery);

    if (!character) {
      return respond(ctx, errorReply('شخصية غير معروفة', 'اختر شخصية من قائمة الاقتراحات.'));
    }

    if (sub === 'grant') {
      const result = grantCharacter({
        guildId: ctx.guildId,
        userId: targetUser.id,
        characterId: character.id,
        actorId: ctx.user.id,
      });

      if (!result.ok) {
        const message =
          result.reason === 'owned'
            ? `<@${targetUser.id}> يملك **${character.name}** من قبل.`
            : 'ما انمنحت الشخصية. جرّب مرة ثانية.';

        return respond(ctx, errorReply('ما انمنحت الشخصية', message));
      }

      void logCharacterOrder({
        guildId: ctx.guildId,
        kind: 'granted',
        userId: targetUser.id,
        actorId: ctx.user.id,
        characterName: character.name,
      });

      return respond(
        ctx,
        okReply(
          'تم منح الشخصية',
          `<@${targetUser.id}> صار يملك **${character.name}**${character.series ? ` — ${character.series}` : ''}.`,
        ),
      );
    }

    let refund = false;

    if (ctx.isSlash) {
      refund = Boolean(ctx.getBoolean('refund'));
    } else {
      const raw = args[args.length - 1];
      // The refund word was already peeled off above when it was the last arg.
      refund = args.slice(1).some((token) => REFUND_WORDS.has(String(token).toLowerCase())) &&
        args.length > 2;
    }

    const result = revokeCharacter({
      guildId: ctx.guildId,
      userId: targetUser.id,
      characterId: character.id,
      refund,
      actorId: ctx.user.id,
    });

    if (!result.ok) {
      const message =
        result.reason === 'not_owned'
          ? `<@${targetUser.id}> ما يملك **${character.name}**.`
          : 'ما انسحبت الشخصية. جرّب مرة ثانية.';

      return respond(ctx, errorReply('ما انسحبت الشخصية', message));
    }

    void logCharacterOrder({
      guildId: ctx.guildId,
      kind: 'revoked',
      userId: targetUser.id,
      actorId: ctx.user.id,
      characterName: result.characterName ?? character.name,
      price: result.refund,
    });

    const refundLine =
      result.refund > 0
        ? `وانرجع له **${formatNumber(result.refund)}** عملة.`
        : refund
          ? 'ما فيه مبلغ مسجّل عشان يرجع.'
          : 'بدون استرجاع عملات.';

    return respond(
      ctx,
      okReply(
        'تم سحب الشخصية',
        `انسحبت **${result.characterName ?? character.name}** من <@${targetUser.id}>. ${refundLine}`,
      ),
    );

    async function handleEdit() {
      let characterQuery;
      let name;
      let price;
      let series;
      let rarity;

      if (ctx.isSlash) {
        characterQuery = ctx.getString('character');
        name = ctx.getString('name');
        price = ctx.getInteger('price');
        const rawSeries = ctx.getString('series');
        const rawRarity = ctx.getString('rarity');

        if (rawSeries !== undefined) {
          series = isClearSeries(rawSeries) ? null : rawSeries;
        }

        if (rawRarity !== undefined) {
          const parsedRarity = parseRarityWord(rawRarity);

          if (parsedRarity === undefined) {
            return respond(
              ctx,
              errorReply('تصنيف غير معروف', 'التصنيف لازم يكون عادي أو نادر أو ملحمي أو أسطوري.'),
            );
          }

          rarity = parsedRarity;
        }
      } else {
        characterQuery = args[0];

        for (const token of args.slice(1)) {
          const index = token.indexOf('=');
          if (index < 0) continue;

          const key = token.slice(0, index).toLowerCase();
          const value = token.slice(index + 1);

          if (key === 'name') name = value;
          else if (key === 'price') {
            const number = Math.trunc(Number(value));
            if (Number.isFinite(number) && number >= 0 && number <= 100000) price = number;
          } else if (key === 'series') {
            series = isClearSeries(value) ? null : value;
          } else if (key === 'rarity') {
            const parsedRarity = parseRarityWord(value);

            if (parsedRarity === undefined) {
              return respond(
                ctx,
                errorReply('تصنيف غير معروف', 'التصنيف لازم يكون عادي أو نادر أو ملحمي أو أسطوري أو تلقائي.'),
              );
            }

            rarity = parsedRarity;
          }
        }
      }

      const character = resolveAdminCharacter(characterQuery);

      if (!character) {
        return respond(ctx, errorReply('شخصية غير معروفة', 'اختر شخصية من قائمة الاقتراحات.'));
      }

      if (name === undefined && price === undefined && series === undefined && rarity === undefined) {
        return respond(
          ctx,
          warnReply(
            'ما فيه تعديل',
            'حدد `name` أو `series` أو `rarity` أو `price` على الأقل. لمسح السلسلة اكتب `-`، وللتصنيف التلقائي اكتب `rarity=auto`.',
          ),
        );
      }

      try {
        const updated = await updateCharacter(character.id, { name, price, series, rarity });
        const lines = [];

        if (name !== undefined) lines.push(`**الاسم:** ${updated.name}`);
        if (price !== undefined) lines.push(`**السعر الأساسي:** ${formatNumber(updated.price)}`);
        if (series !== undefined) lines.push(`**السلسلة:** ${updated.series ?? 'بدون'}`);
        if (rarity !== undefined) {
          const effective = characterRarity(updated);
          lines.push(
            `**التصنيف:** ${RARITY_LABELS[effective] ?? effective}${updated.rarity ? '' : ' (تلقائي حسب السعر)'}`,
          );
        }
        lines.push(`**السعر الفعلي:** ${formatNumber(characterPrice(ctx.guildId, updated))} عملة`);

        void logCharacterOrder({
          guildId: ctx.guildId,
          kind: 'edited',
          actorId: ctx.user.id,
          characterName: updated.name,
          detail: lines.map((line) => line.replace(/\*\*/g, '')).join(' · '),
        });

        return respond(ctx, okReply('تم تعديل الشخصية', lines.join('\n')));
      } catch (error) {
        if (error instanceof WallpaperError) {
          return respond(ctx, errorReply('ما انعدلت الشخصية', error.message));
        }

        throw error;
      }
    }
  },
};
