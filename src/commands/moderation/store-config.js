import {
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { config } from '../../config.js';
import { formatNumber } from '../../lib/activity-format.js';
import { askConfirmation } from '../../lib/confirm.js';
import { COLORS, embed } from '../../lib/embeds.js';
import { PAGER_PAGE_SIZE, attachPager, pagerMessage, withPager } from '../../lib/pager.js';
import { errorReply, okReply, warnReply } from '../../lib/replies.js';
import { resolveUser } from '../../lib/resolve.js';
import {
  clearStoreOverride,
  findStoreItem,
  setStoreOverride,
  storeCatalog,
  storeSales,
  voidMemberPurchases,
} from '../../services/store.js';
import {
  clearRentalRole,
  rentDays,
  rentPrice,
  rentable,
  rentalRoleId,
  setRentalRole,
  syncGuildRentalRole,
} from '../../services/rentals.js';
import {
  MAX_DISCOUNT,
  MAX_SLOTS,
  ROTATION_TYPES,
  RotationError,
  activeShelf,
  clearRotationOverride,
  deleteRotation,
  getRotation,
  getRotationSettings,
  listRotationOverrides,
  listRotations,
  pickShelf,
  rotationPeriod,
  saveRotation,
  saveRotationSettings,
  setRotationItem,
  setRotationOverride,
  shelfDiscount,
} from '../../services/store-rotation.js';
import { rotationEligibleItems } from '../../services/store-shelf.js';
import { STORE_TYPE_LABELS } from '../../services/store-catalog.js';

const ROTATION_TYPE_LABELS = {
  background: 'الخلفيات',
  title: 'الألقاب',
  character: 'الشخصيات',
};

const SUBCOMMANDS = new Set([
  'list',
  'price',
  'rent',
  'rental-role',
  'enable',
  'disable',
  'reset',
  'reset-user',
  'rotation-list',
  'rotation-add',
  'rotation-item',
  'rotation-unitem',
  'rotation-delete',
  'rotation-pick',
  'rotation-mode',
  'rotation-toggle',
  'rotation-slots',
  'rotation-character-slots',
  'rotation-discounted',
  'rotation-discount-range',
  'rotation-categories',
  'rotation-hide',
  'rotation-force',
  'rotation-clear',
]);

const SUBCOMMAND_ALIASES = {
  show: 'list',
  items: 'list',
  status: 'list',
  set: 'price',
  cost: 'price',
  'rent-price': 'rent',
  role: 'rental-role',
  'renter-role': 'rental-role',
  on: 'enable',
  off: 'disable',
  clear: 'reset',
  default: 'reset',
  revoke: 'reset-user',
  void: 'reset-user',
  'reset-member': 'reset-user',
  rotations: 'rotation-list',
  rotation: 'rotation-list',
  'rotations-list': 'rotation-list',
  'rot-add': 'rotation-add',
  'rot-item': 'rotation-item',
  'rot-unitem': 'rotation-unitem',
  'rot-delete': 'rotation-delete',
  'rot-pick': 'rotation-pick',
  'rot-mode': 'rotation-mode',
  'rot-toggle': 'rotation-toggle',
  'rot-slots': 'rotation-slots',
  'rot-char-slots': 'rotation-character-slots',
  'rot-characters': 'rotation-character-slots',
  'rotation-chars': 'rotation-character-slots',
  'rot-discounted': 'rotation-discounted',
  'rot-discounts': 'rotation-discounted',
  'rot-range': 'rotation-discount-range',
  'rot-categories': 'rotation-categories',
  'rot-hide': 'rotation-hide',
  'rot-force': 'rotation-force',
  'rot-clear': 'rotation-clear',
  'rotation-unforce': 'rotation-clear',
  force: 'rotation-force',
  unforce: 'rotation-clear',
};

function ephemeral(payload) {
  return { ...payload, flags: MessageFlags.Ephemeral };
}

function periodLabel(days) {
  return days === 7 ? '7 أيام' : `${days} يومًا`;
}

function cmd(ctx, sub) {
  return ctx.isSlash ? `/store-config ${sub}` : `${config.prefix}store-config ${sub}`;
}

function subcommandOf(ctx) {
  if (ctx.isSlash) return ctx.getSubcommand() ?? 'list';

  const raw = String(ctx.args[0] ?? '').toLowerCase();
  const mapped = SUBCOMMAND_ALIASES[raw] ?? raw;

  return SUBCOMMANDS.has(mapped) ? mapped : 'list';
}

function prefixRest(ctx) {
  const raw = String(ctx.args[0] ?? '').toLowerCase();
  const mapped = SUBCOMMAND_ALIASES[raw] ?? raw;

  return SUBCOMMANDS.has(mapped) ? ctx.args.slice(1) : ctx.args;
}

function itemOf(ctx) {
  if (ctx.isSlash) return ctx.getString('item');
  return prefixRest(ctx)[0] ?? null;
}

function parseOnOff(value) {
  const text = String(value ?? '').trim().toLowerCase();

  if (['on', 'true', 'yes', '1', 'enable', 'enabled'].includes(text)) return true;
  if (['off', 'false', 'no', '0', 'disable', 'disabled'].includes(text)) return false;

  return null;
}

function parseInteger(value) {
  if (value === undefined || value === null || value === '') return null;

  const number = Number(value);

  return Number.isSafeInteger(number) ? number : null;
}

function truncateLines(lines, max = 18) {
  if (lines.length <= max) return lines.join('\n');

  return [...lines.slice(0, max), `… و **${lines.length - max}** غيرها`].join('\n');
}

/**
 * Resolves an item the rotation can hold: any priced catalogue item or a
 * priced character. Used by the per-week overrides, which may not touch an
 * item the shop hides for other reasons.
 */
function rotationItemOf(guildId, query) {
  const raw = String(query ?? '').trim().toLowerCase();
  if (!raw) return null;

  const eligible = rotationEligibleItems(guildId);

  return (
    eligible.find((item) => item.key.toLowerCase() === raw) ??
    eligible.find((item) => String(item.name ?? '').toLowerCase() === raw) ??
    eligible.find((item) => item.key.toLowerCase().includes(raw)) ??
    eligible.find((item) => String(item.name ?? '').toLowerCase().includes(raw)) ??
    null
  );
}

function rotationNames(guildId) {
  return new Map(
    rotationEligibleItems(guildId).map((item) => [item.key, item.name ?? item.key]),
  );
}

async function saveSettings(ctx, patch) {
  try {
    return saveRotationSettings(ctx.guildId, patch);
  } catch (error) {
    if (error instanceof RotationError) {
      await ctx.fail(ephemeral(errorReply('إعداد غير صالح', error.message)));
      return null;
    }

    throw error;
  }
}

function nextPickNote(ctx) {
  return `يطبّق على الرف الجاي. عشان تطبّقه الحين استخدم \`${cmd(ctx, 'rotation-pick')}\`.`;
}

function listPage(ctx, page, pages) {
  const items = storeCatalog(ctx.guildId);
  const sales = storeSales(ctx.guildId);
  const plain = items.filter((item) => item.type !== 'background');
  const designs = items.filter((item) => item.type === 'background');
  const ordered = [...plain, ...designs];
  const start = (page - 1) * PAGER_PAGE_SIZE;
  const slice = ordered.slice(start, start + PAGER_PAGE_SIZE);

  const priceText = (item) =>
    item.price === item.defaultPrice
      ? `**${formatNumber(item.price)}** كوينز`
      : `**${formatNumber(item.price)}** كوينز (الأساسي ${formatNumber(item.defaultPrice)})`;

  const rentText = (item) => {
    if (!rentable(item)) return '';

    const rent = rentPrice(item);
    const label =
      item.type === 'role'
        ? 'إيجار فقط'
        : item.type === 'room'
          ? `إيجار ${item.rentHours} ساعة`
          : `إيجار ${rentDays(item)} يوم`;

    return ` · ${label} ${formatNumber(rent)} كوينز`;
  };

  // The role and rooms have no permanent price, so showing a permanent number
  // next to their rent would only confuse the staff member reading the list.
  const priceLabel = (item) =>
    item.type === 'role' || item.type === 'room'
      ? rentText(item).replace(/^ · /, '')
      : `${priceText(item)}${rentText(item)}`;

  const plainField = (item) => {
    const sold = sales.get(item.key);

    return {
      name: `\`${item.key}\` · ${item.name}`,
      value:
        `${STORE_TYPE_LABELS[item.type] ?? item.type} · ${priceLabel(item)} · ${item.enabled ? 'مفعّل' : '**مقفّل**'}` +
        ` · ${sold ? `${sold.count} مبيعة (${formatNumber(sold.coins)} كوينز)` : 'ما انباع'}`,
      inline: false,
    };
  };

  const designLine = (item) => {
    const sold = sales.get(item.key);

    return (
      `\`${item.key}\` · ${formatNumber(item.price)}${rentText(item)}` +
      `${item.enabled ? '' : ' · **مقفّل**'}` +
      `${sold ? ` · ${sold.count} مبيعة` : ''}`
    );
  };

  const fields = [];

  // Plain items keep one field each; designs stay together in one compact
  // field per page, the way the unpaged list showed them.
  for (let index = 0; index < slice.length; ) {
    const type = slice[index].type;
    let end = index;

    while (end < slice.length && slice[end].type === type) end += 1;

    const group = slice.slice(index, end);

    if (type === 'background') {
      const continued = start + index > 0 && ordered[start + index - 1]?.type === 'background';

      fields.push({
        name: continued ? 'تصاميم المتجر (تابع)' : 'تصاميم المتجر',
        value: group.map(designLine).join('\n'),
        inline: false,
      });
    } else {
      fields.push(...group.map(plainField));
    }

    index = end;
  }

  if (designs.length === 0 && page === 1) {
    fields.push({
      name: 'تصاميم المتجر',
      value:
        'ما فيه. التصميم يصير صنف في المتجر لما ينضاف له `price` في قائمة الخلفيات.',
      inline: false,
    });
  }

  const renterRole = rentalRoleId(ctx.guildId);
  const renterName = renterRole
    ? ctx.guild?.roles?.cache?.get(renterRole)?.name ?? renterRole
    : null;

  const card = embed({
    title: 'إعدادات المتجر',
    description:
      'الأسعار والظهور محفوظة لكل سيرفر على حدة. الخلفيات تنضاف وتتعدّل وتنحذف من ' +
      '**إدارة السيرفر** داخل متجر النشاط ← الخلفيات.\n' +
      (renterName ? `رتبة المستأجرين: **${renterName}**` : 'رتبة المستأجرين: **ما تحددت**'),
    color: COLORS.primary,
    fields,
    footer: [
      pages > 1 ? `صفحة ${page} / ${pages}` : null,
      `تغيّره بـ ${ctx.isSlash ? '/store-config' : `${config.prefix}store-config`} price|rent|rental-role|rotation-list`,
    ]
      .filter(Boolean)
      .join(' · '),
  });

  return { embed: card, pages, page };
}

function unknownItem(ctx, query) {
  return errorReply(
    'صنف غير معروف',
    `ما لقيت \`${query}\`. شوف المفاتيح بـ \`${ctx.isSlash ? '/store-config list' : `${config.prefix}store-config list`}\`.`,
  );
}

function unknownRotationItem(ctx, query) {
  return errorReply(
    'صنف غير معروف',
    `ما لقيت \`${query}\` في المنتجات القابلة للدوران. شوفها بـ \`${cmd(ctx, 'rotation-list')}\`.`,
  );
}

async function handlePrice(ctx) {
  const query = itemOf(ctx);
  const raw = ctx.isSlash ? ctx.getInteger('price') : Number(prefixRest(ctx)[1]);

  const item = query ? findStoreItem(ctx.guildId, query) : null;

  if (!item) {
    await ctx.fail(ephemeral(unknownItem(ctx, query ?? '')));
    return;
  }

  if (!Number.isSafeInteger(raw) || raw < 0) {
    await ctx.fail(
      ephemeral(
        errorReply(
          'سعر غير صحيح',
          `حط عدد كوينز صحيح، مثل \`${ctx.isSlash ? '/store-config price item:xp-10 price:50' : `${config.prefix}store-config price xp-10 50`}\`.`,
        ),
      ),
    );
    return;
  }

  const updated = setStoreOverride(ctx.guildId, item.key, { price: raw });

  await ctx.reply(
    ephemeral(
      okReply(
        'تم تغيير السعر',
        `**${item.name}** الحين بـ **${formatNumber(updated.price)}** كوينز (الأساسي ${formatNumber(updated.defaultPrice)}).`,
      ),
    ),
  );
}

async function handleRent(ctx) {
  const query = itemOf(ctx);
  const raw = ctx.isSlash ? ctx.getInteger('price') : Number(prefixRest(ctx)[1]);

  const item = query ? findStoreItem(ctx.guildId, query) : null;

  if (!item) {
    await ctx.fail(ephemeral(unknownItem(ctx, query ?? '')));
    return;
  }

  if (!rentable(item)) {
    await ctx.fail(
      ephemeral(warnReply('ما ينفع إيجار', `**${item.name}** يُشترى شراء دائم بس.`)),
    );
    return;
  }

  if (!Number.isSafeInteger(raw) || raw < 0) {
    await ctx.fail(
      ephemeral(
        errorReply(
          'سعر غير صحيح',
          `حط عدد كوينز صحيح، مثل \`${ctx.isSlash ? '/store-config rent item:design:tier-20 price:20' : `${config.prefix}store-config rent design:tier-20 20`}\`. حط \`0\` يرجع للسعر الافتراضي.`,
        ),
      ),
    );
    return;
  }

  const updated = setStoreOverride(ctx.guildId, item.key, { rentPrice: raw === 0 ? null : raw });

  await ctx.reply(
    ephemeral(
      okReply(
        raw === 0 ? 'رجع سعر الإيجار الافتراضي' : 'تم تغيير سعر الإيجار',
        `**${item.name}** إيجاره ${periodLabel(rentDays(item))} صار **${formatNumber(rentPrice(updated))}** كوينز.`,
      ),
    ),
  );
}

async function handleRentalRole(ctx) {
  const role = ctx.isSlash ? ctx.getRole('role') : null;
  const token = ctx.isSlash ? null : prefixRest(ctx)[0];

  if (ctx.isSlash && !role) {
    await clearRentalRole(ctx.client, ctx.guildId);
    await ctx.reply(
      ephemeral(okReply('انلغت رتبة المستأجرين', 'ما عاد تنعطى لأي مستأجر جديد.')),
    );
    return;
  }

  if (!ctx.isSlash && !token) {
    const current = rentalRoleId(ctx.guildId);
    const currentName = current
      ? ctx.guild?.roles?.cache?.get(current)?.name ?? current
      : null;

    await ctx.reply(
      ephemeral(
        okReply(
          'رتبة المستأجرين',
          currentName
            ? `الحين **${currentName}**. تغيّرها بـ \`${config.prefix}store-config rental-role @الرتبة\`، وتلغيها بـ \`none\`.`
            : `ما تحددت. حددها بـ \`${config.prefix}store-config rental-role @الرتبة\`.`,
        ),
      ),
    );
    return;
  }

  if (!ctx.isSlash && /^(none|off|clear|0)$/i.test(token)) {
    await clearRentalRole(ctx.client, ctx.guildId);
    await ctx.reply(
      ephemeral(okReply('انلغت رتبة المستأجرين', 'ما عاد تنعطى لأي مستأجر جديد.')),
    );
    return;
  }

  const target =
    role ??
    ctx.guild?.roles?.cache?.get(String(token ?? '').match(/\d{17,20}/)?.[0] ?? '');

  if (!target) {
    await ctx.fail(
      ephemeral(
        errorReply(
          'ما لقيت الرتبة',
          `منشن الرتبة أو حط آيديها، مثل \`${ctx.isSlash ? '/store-config rental-role role:@مستأجر' : `${config.prefix}store-config rental-role @مستأجر`}\`.`,
        ),
      ),
    );
    return;
  }

  setRentalRole(ctx.guildId, target.id);
  await syncGuildRentalRole(ctx.client, ctx.guildId);

  await ctx.reply(
    ephemeral(
      okReply(
        'تم تحديد رتبة المستأجرين',
        `**${target.name}** تنعطى لكل من عنده إيجار شغّال، وتنشال أول ما ينتهي آخر إيجار.`,
      ),
    ),
  );
}

/* ── Rotation settings ───────────────────────────────────────────────────── */

async function handleRotationMode(ctx) {
  const raw = String(
    (ctx.isSlash ? ctx.getString('mode') : prefixRest(ctx)[0]) ?? '',
  ).trim().toLowerCase();
  const mode = raw === 'auto' || raw === 'automatic' ? 'auto' : raw === 'manual' ? 'manual' : null;

  if (!mode) {
    await ctx.fail(
      ephemeral(
        errorReply(
          'نمط غير معروف',
          `اختر \`auto\` أو \`manual\`، مثل \`${cmd(ctx, 'rotation-mode auto')}\`.`,
        ),
      ),
    );
    return;
  }

  const settings = await saveSettings(ctx, { mode });
  if (!settings) return;

  const note =
    settings.mode === 'manual' &&
    !listRotations(ctx.guildId).some((rotation) => rotation.enabled && rotation.items.length > 0)
      ? '\nما فيه دورة يدوية جاهزة، فرف هذا الأسبوع بيكون فاضي.'
      : '';

  await ctx.reply(
    ephemeral(
      okReply(
        settings.mode === 'manual' ? 'صار الرف يدوي' : 'صار الرف تلقائي',
        (settings.mode === 'manual'
          ? 'الرف يختار دورة جاهزة من دوراتك، وباقي المتجر يظل ظاهر.'
          : 'الرف يختار منتجات عشوائية وخصومات من الفئات المختارة.') +
          `\n${nextPickNote(ctx)}${note}`,
      ),
    ),
  );
}

async function handleRotationToggle(ctx) {
  const raw = ctx.isSlash ? ctx.getBoolean('enabled') : parseOnOff(prefixRest(ctx)[0]);

  if (raw === null || raw === undefined) {
    await ctx.fail(
      ephemeral(
        errorReply('حدّد الحالة', `استخدم \`${cmd(ctx, 'rotation-toggle on')}\` أو \`off\`.`),
      ),
    );
    return;
  }

  const settings = await saveSettings(ctx, { enabled: raw });
  if (!settings) return;

  await ctx.reply(
    ephemeral(
      okReply(
        settings.enabled ? 'شغّلنا الدوران' : 'قفلنا الدوران',
        settings.enabled
          ? `الرف ينزل مع أول فحص أو ${cmd(ctx, 'rotation-pick')}.`
          : 'المتجر رجع كامل، بدون رف وبدون خصومات، من الحين.',
      ),
    ),
  );
}

async function handleRotationSlots(ctx) {
  const raw = ctx.isSlash ? ctx.getInteger('slots') : parseInteger(prefixRest(ctx)[0]);

  if (!Number.isSafeInteger(raw) || raw < 1 || raw > MAX_SLOTS) {
    await ctx.fail(
      ephemeral(
        errorReply(
          'عدد غير صحيح',
          `عدد المنتجات المعروضة من **1** إلى **${MAX_SLOTS}**.`,
        ),
      ),
    );
    return;
  }

  const settings = await saveSettings(ctx, { slots: raw });
  if (!settings) return;

  await ctx.reply(
    ephemeral(
      okReply(
        'تم تحديد عدد المعروض',
        `الرف يعرض **${settings.slots}** من الخلفيات والألقاب، منها **${settings.discounted}** بخصم.\nو**${settings.characterSlots}** شخصية أسبوعيًا بدون خصم.\n${nextPickNote(ctx)}`,
      ),
    ),
  );
}

async function handleRotationCharacterSlots(ctx) {
  const raw = ctx.isSlash ? ctx.getInteger('slots') : parseInteger(prefixRest(ctx)[0]);

  if (!Number.isSafeInteger(raw) || raw < 0 || raw > MAX_SLOTS) {
    await ctx.fail(
      ephemeral(
        errorReply(
          'عدد غير صحيح',
          `عدد الشخصيات المعروضة من **0** إلى **${MAX_SLOTS}**.`,
        ),
      ),
    );
    return;
  }

  const settings = await saveSettings(ctx, { characterSlots: raw });
  if (!settings) return;

  await ctx.reply(
    ephemeral(
      okReply(
        'تم تحديد عدد الشخصيات',
        `الرف يعرض **${settings.characterSlots}** شخصية كل أسبوع، وبدون أي خصم عليها.\n${nextPickNote(ctx)}`,
      ),
    ),
  );
}

async function handleRotationDiscounted(ctx) {
  const raw = ctx.isSlash
    ? ctx.getInteger('discounted')
    : parseInteger(prefixRest(ctx)[0]);

  if (!Number.isSafeInteger(raw) || raw < 0 || raw > MAX_SLOTS) {
    await ctx.fail(
      ephemeral(
        errorReply(
          'عدد غير صحيح',
          `عدد المنتجات المخصومة من **0** إلى **${MAX_SLOTS}**، وما يقدر يتجاوز عدد المعروض.`,
        ),
      ),
    );
    return;
  }

  const settings = await saveSettings(ctx, { discounted: raw });
  if (!settings) return;

  await ctx.reply(
    ephemeral(
      okReply(
        'تم تحديد عدد الخصومات',
        `**${settings.discounted}** من **${settings.slots}** منتجات تنعرض بخصم.\n${nextPickNote(ctx)}`,
      ),
    ),
  );
}

async function handleRotationDiscountRange(ctx) {
  const rest = prefixRest(ctx);
  const min = ctx.isSlash ? ctx.getInteger('min') : parseInteger(rest[0]);
  const max = ctx.isSlash ? ctx.getInteger('max') : parseInteger(rest[1]);

  if (
    !Number.isSafeInteger(min) ||
    !Number.isSafeInteger(max) ||
    min < 0 ||
    max < 0 ||
    min > MAX_DISCOUNT ||
    max > MAX_DISCOUNT
  ) {
    await ctx.fail(
      ephemeral(
        errorReply(
          'نطاق غير صحيح',
          `أقل وأعلى خصم من **0** إلى **${MAX_DISCOUNT}**، مثل \`${cmd(ctx, 'rotation-discount-range 15 40')}\`.`,
        ),
      ),
    );
    return;
  }

  const settings = await saveSettings(ctx, { minDiscount: min, maxDiscount: max });
  if (!settings) return;

  await ctx.reply(
    ephemeral(
      okReply(
        'تم تحديد نطاق الخصم',
        `الخصم العشوائي صار من **${settings.minDiscount}%** إلى **${settings.maxDiscount}%**.\n${nextPickNote(ctx)}`,
      ),
    ),
  );
}

async function handleRotationCategories(ctx) {
  const raw = String(
    (ctx.isSlash ? ctx.getString('categories') : prefixRest(ctx).join(' ')) ?? '',
  ).trim();

  if (!raw) {
    await ctx.fail(
      ephemeral(
        errorReply(
          'حدّد الفئات',
          `المتاح: ${ROTATION_TYPES.join(' · ')}. مثال: \`${cmd(ctx, 'rotation-categories background title')}\`.`,
        ),
      ),
    );
    return;
  }

  const categories = raw
    .split(/[,\s]+/)
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
  const invalid = categories.filter((value) => !ROTATION_TYPES.includes(value));

  if (invalid.length > 0) {
    await ctx.fail(
      ephemeral(
        errorReply(
          'فئة غير متاحة',
          `ما تنفع: ${invalid.map((value) => `\`${value}\``).join('، ')}. المتاح: ${ROTATION_TYPES.join(' · ')}.`,
        ),
      ),
    );
    return;
  }

  const settings = await saveSettings(ctx, { categories });
  if (!settings) return;

  const labels = settings.categories.map(
    (value) => ROTATION_TYPE_LABELS[value] ?? value,
  );

  await ctx.reply(
    ephemeral(
      okReply(
        'تم تحديد فئات الدوران',
        `${labels.join(' · ')}.\n` +
          (settings.categories.includes('character')
            ? 'الأعضاء صاروا يشوفون تبويب الشخصيات بالمعروض والمملوك.\n'
            : 'الشخصيات رجعت للمشرفين بس.\n') +
          nextPickNote(ctx),
      ),
    ),
  );
}

async function handleRotationHide(ctx) {
  const raw = ctx.isSlash ? ctx.getBoolean('hide') : parseOnOff(prefixRest(ctx)[0]);

  if (raw === null || raw === undefined) {
    await ctx.fail(
      ephemeral(
        errorReply('حدّد الحالة', `استخدم \`${cmd(ctx, 'rotation-hide on')}\` أو \`off\`.`),
      ),
    );
    return;
  }

  const settings = await saveSettings(ctx, { hideRest: raw });
  if (!settings) return;

  await ctx.reply(
    ephemeral(
      okReply(
        raw ? 'بنخفي باقي المتجر' : 'بنخلي المتجر كامل',
        raw
          ? 'النمط التلقائي يعرض الرف بس، والمملوك والمدفوع يظل ظاهر.\n' + nextPickNote(ctx)
          : 'كل المتجر يظل ظاهر مع الرف.\n' + nextPickNote(ctx),
      ),
    ),
  );
}

/* ── Per-week overrides ─────────────────────────────────────────────────── */

async function handleRotationForce(ctx) {
  const rest = prefixRest(ctx);
  const query = ctx.isSlash ? ctx.getString('item') : rest[0] ?? null;
  // Omitted (`undefined`) means "leave the discount alone"; a value that is
  // present but unusable is a real error, not a silent keep.
  const rawDiscount = ctx.isSlash ? ctx.getInteger('discount') : rest[1];
  const discountRaw =
    rawDiscount === undefined ? null : ctx.isSlash ? rawDiscount : Number(rawDiscount);

  if (!query) {
    await ctx.fail(
      ephemeral(
        errorReply(
          'حدّد الصنف',
          `مثال: \`${cmd(ctx, 'rotation-force profile-title 25')}\`.`,
        ),
      ),
    );
    return;
  }

  const item = rotationItemOf(ctx.guildId, query);

  if (!item) {
    await ctx.fail(ephemeral(unknownRotationItem(ctx, query)));
    return;
  }

  if (
    discountRaw !== null &&
    (!Number.isSafeInteger(discountRaw) ||
      discountRaw < 0 ||
      discountRaw > MAX_DISCOUNT)
  ) {
    await ctx.fail(
      ephemeral(
        errorReply('خصم غير صحيح', `الخصم من **0** إلى **${MAX_DISCOUNT}** بالمئة.`),
      ),
    );
    return;
  }

  setRotationOverride(ctx.guildId, item.key, { discount: discountRaw, forced: true });

  const settings = getRotationSettings(ctx.guildId);
  const shelf = activeShelf(ctx.guildId);
  const percent = shelfDiscount(shelf, item.key);
  const onShelf = Boolean(shelf?.keys?.has(item.key));

  await ctx.reply(
    ephemeral(
      okReply(
        onShelf ? 'تم تعديل الخصم' : 'ثبّتنا الصنف على الرف',
        `**${item.name ?? item.key}** ${onShelf ? 'موجود على الرف' : 'صار ظاهر هذا الأسبوع'}` +
          `${percent > 0 ? ` بخصم **${percent}%**` : ' بلا خصم'}.` +
          (settings.enabled
            ? `\nالتعديل ينشال مع \`${cmd(ctx, 'rotation-pick')}\`.`
            : '\nالدوران مقفّل، والتعديل ما ينطبق إلا لما تشغّله.'),
      ),
    ),
  );
}

async function handleRotationClear(ctx) {
  // Join the prefix words so an item name with spaces still resolves.
  const query = ctx.isSlash ? ctx.getString('item') : prefixRest(ctx).join(' ') || null;

  if (!query) {
    await ctx.fail(
      ephemeral(
        errorReply(
          'حدّد الصنف',
          `مثال: \`${cmd(ctx, 'rotation-clear profile-title')}\`.`,
        ),
      ),
    );
    return;
  }

  const overrides = listRotationOverrides(
    ctx.guildId,
    rotationPeriod(ctx.guildId).start,
  );
  const raw = String(query).trim().toLowerCase();
  const matchedOverride =
    overrides.find((override) => override.itemKey.toLowerCase() === raw) ??
    overrides.find((override) => override.itemKey.toLowerCase().includes(raw));
  const item = rotationItemOf(ctx.guildId, query);
  const key = item?.key ?? matchedOverride?.itemKey ?? null;

  if (!key) {
    await ctx.fail(ephemeral(unknownRotationItem(ctx, query)));
    return;
  }

  const removed = clearRotationOverride(ctx.guildId, key);

  if (!removed) {
    await ctx.reply(
      ephemeral(
        warnReply('ما فيه تعديل', `**${key}** ما عليه تعديل لهذا الأسبوع.`),
      ),
    );
    return;
  }

  await ctx.reply(
    ephemeral(
      okReply('انشال التعديل', `**${item?.name ?? key}** رجع لقرار الرف العادي.`),
    ),
  );
}

/* ── Manual bundles & the weekly pick ───────────────────────────────────── */

async function handleRotationAdd(ctx) {
  const key = String(
    (ctx.isSlash ? ctx.getString('key') : prefixRest(ctx)[0]) ?? '',
  ).trim().toLowerCase();
  const rest = prefixRest(ctx);
  const discount = ctx.isSlash ? ctx.getInteger('discount') : Number(rest[1]);
  const name = ctx.isSlash
    ? ctx.getString('name') ?? null
    : rest.slice(2).join(' ') || null;

  if (!key || !/^\S{1,32}$/.test(key)) {
    await ctx.fail(
      ephemeral(
        errorReply(
          'مفتاح غير صحيح',
          `حط مفتاح للدورة بدون مسافات، مثل \`${ctx.isSlash ? '/store-config rotation-add key:winter discount:20' : `${config.prefix}store-config rotation-add winter 20`}\`.`,
        ),
      ),
    );
    return;
  }

  if (!Number.isSafeInteger(discount) || discount < 1 || discount > MAX_DISCOUNT) {
    await ctx.fail(
      ephemeral(
        errorReply('نسبة غير صحيحة', `الخصم من **1** إلى **${MAX_DISCOUNT}** بالمئة.`),
      ),
    );
    return;
  }

  const existing = getRotation(ctx.guildId, key);
  const saved = saveRotation(ctx.guildId, {
    key,
    name: name ?? existing?.name ?? key,
    discount,
    items: existing?.items ?? [],
  });

  await ctx.reply(
    ephemeral(
      okReply(
        existing ? 'تحدّثت الدورة' : 'انضافت الدورة',
        `\`${saved.key}\` — **${saved.name}** · خصم **${saved.discount}%** · ${saved.items.length} منتجات. ` +
          `أضف لها منتجات بـ \`${ctx.isSlash ? '/store-config rotation-item' : `${config.prefix}store-config rotation-item`}\`.`,
      ),
    ),
  );
}

async function handleRotationItem(ctx, present) {
  const key = String(
    (ctx.isSlash ? ctx.getString('key') : prefixRest(ctx)[0]) ?? '',
  ).trim().toLowerCase();
  const query = ctx.isSlash ? ctx.getString('item') : prefixRest(ctx)[1] ?? null;

  const rotation = key ? getRotation(ctx.guildId, key) : null;

  if (!rotation) {
    await ctx.fail(
      ephemeral(
        errorReply(
          'دورة غير معروفة',
          `ما لقيت دورة \`${key || '—'}\`. شوفها بـ \`${ctx.isSlash ? '/store-config rotation-list' : `${config.prefix}store-config rotation-list`}\`.`,
        ),
      ),
    );
    return;
  }

  const item = query ? findStoreItem(ctx.guildId, query) : null;

  if (!item) {
    await ctx.fail(ephemeral(unknownItem(ctx, query ?? '')));
    return;
  }

  const updated = setRotationItem(ctx.guildId, rotation.key, item.key, present);

  await ctx.reply(
    ephemeral(
      okReply(
        present ? 'انضاف للدورة' : 'انشال من الدورة',
        `**${item.name}** ${present ? 'صار' : 'ما عاد'} في \`${updated.key}\` ` +
          `(${updated.items.length} منتجات).`,
      ),
    ),
  );
}

async function handleRotationDelete(ctx) {
  const key = String(
    (ctx.isSlash ? ctx.getString('key') : prefixRest(ctx)[0]) ?? '',
  ).trim().toLowerCase();
  const rotation = key ? getRotation(ctx.guildId, key) : null;

  if (!rotation) {
    await ctx.fail(
      ephemeral(
        errorReply(
          'دورة غير معروفة',
          `ما لقيت دورة \`${key || '—'}\`. شوفها بـ \`${ctx.isSlash ? '/store-config rotation-list' : `${config.prefix}store-config rotation-list`}\`.`,
        ),
      ),
    );
    return;
  }

  deleteRotation(ctx.guildId, rotation.key);

  await ctx.reply(
    ephemeral(okReply('انحذفت الدورة', `\`${rotation.key}\` — **${rotation.name}** ما عادت تدخل القرعة.`)),
  );
}

function pickPayload(ctx, result) {
  const { shelf } = result;

  if (!shelf) {
    return warnReply(
      'الدوران مقفّل',
      `شغّله بـ \`${cmd(ctx, 'rotation-toggle on')}\` أول.`,
    );
  }

  if (shelf.items.length === 0) {
    return warnReply(
      'الرف فاضي',
      shelf.mode === 'manual'
        ? 'ما فيه دورة يدوية فيها منتجات. أضف دورة وبعدها أعد السحب.'
        : 'ما فيه منتجات قابلة للدوران بالفئات المختارة. عدّل الفئات أو الأسعار.',
    );
  }

  const discounted = shelf.items.filter((item) => item.discount > 0);
  const percents = discounted.map((item) => item.discount);
  const low = percents.length ? Math.min(...percents) : 0;
  const high = percents.length ? Math.max(...percents) : 0;
  const range = discounted.length
    ? low === high
      ? `خصم **${low}%** على **${discounted.length}** منها`
      : `خصومات **${low}–${high}%** على **${discounted.length}** منها`
    : 'بلا خصومات هذا الأسبوع';

  return okReply(
    shelf.mode === 'manual' ? `رف الجمعة · ${shelf.name}` : 'رف الأسبوع',
    `**${shelf.items.length}** منتجات معروضة، ${range}.\n` +
      (shelf.hideRest && shelf.mode !== 'manual'
        ? 'باقي المتجر مخفي لين الجمعة. '
        : 'باقي المتجر ظاهر. ') +
      (shelf.relaxed ? 'استخدمنا منتجات من الحظر لأن الجديد ما كفى. ' : '') +
      `ينتهي <t:${Math.floor(shelf.end / 1000)}:R>.`,
  );
}

function performPick(ctx) {
  return pickShelf(ctx.guildId, {
    eligible: rotationEligibleItems(ctx.guildId),
    force: true,
  });
}

async function handleRotationPick(ctx) {
  // A disabled rotation has nothing to draw; say so before the override
  // confirmation, which would otherwise offer to wipe edits for no reason.
  const settings = getRotationSettings(ctx.guildId);

  if (!settings.enabled) {
    await ctx.reply(
      ephemeral(
        warnReply(
          'الدوران مقفّل',
          `شغّله بـ \`${cmd(ctx, 'rotation-toggle on')}\` أول.`,
        ),
      ),
    );
    return;
  }

  const overrides = listRotationOverrides(
    ctx.guildId,
    rotationPeriod(ctx.guildId).start,
  );

  if (overrides.length === 0) {
    const payload = pickPayload(ctx, performPick(ctx));
    await ctx.reply(ephemeral(payload));
    return;
  }

  // A forced item or a manually pinned discount belongs to this week's shelf;
  // re-drawing throws them away, so the staff member has to say yes first.
  await askConfirmation({
    ctx,
    prompt:
      `فيه **${overrides.length}** تعديل يدوي على رف هذا الأسبوع. ` +
      'إعادة السحب تمسحها كلها.',
    command: 'store-config rotation-pick',
    run: async () => {
      const payload = pickPayload(ctx, performPick(ctx));
      await ctx.send(payload);
    },
  });
}

async function handleRotationList(ctx) {
  const settings = getRotationSettings(ctx.guildId);
  const shelf = activeShelf(ctx.guildId);
  const rotations = listRotations(ctx.guildId);
  const overrides = listRotationOverrides(
    ctx.guildId,
    rotationPeriod(ctx.guildId).start,
  );
  const names = rotationNames(ctx.guildId);
  const fields = [];

  fields.push({
    name: 'الإعدادات',
    value: [
      `الحالة: ${settings.enabled ? 'مفعّل' : '**مقفّل**'}`,
      `النمط: ${settings.mode === 'manual' ? 'يدوي' : 'تلقائي'}`,
      `المعروض: **${settings.slots}** · الشخصيات: **${settings.characterSlots}** · بخصم: **${settings.discounted}**`,
      `الخصم: **${settings.minDiscount}–${settings.maxDiscount}%**`,
      `الفئات: ${settings.categories.map((value) => ROTATION_TYPE_LABELS[value] ?? value).join(' · ')}`,
      `إخفاء الباقي: ${settings.hideRest ? 'نعم' : 'لا'}`,
    ].join('\n'),
    inline: false,
  });

  if (shelf) {
    const lines = [
      ...shelf.items.map((item) => {
        const percent = shelfDiscount(shelf, item.key);

        return (
          `• \`${item.key}\` · **${names.get(item.key) ?? item.key}**` +
          `${percent > 0 ? ` · خصم ${percent}%` : ''}`
        );
      }),
      ...[...shelf.forced]
        .filter((key) => !shelf.keys.has(key))
        .map((key) => {
          const percent = shelfDiscount(shelf, key);

          return (
            `• \`${key}\` · **${names.get(key) ?? key}** · مُثبّت` +
            `${percent > 0 ? ` · خصم ${percent}%` : ''}`
          );
        }),
    ];

    fields.push({
      name: shelf.mode === 'manual' ? `الرف الحالي · ${shelf.name}` : 'الرف الحالي · تلقائي',
      value:
        (lines.length ? truncateLines(lines) : 'ما فيه منتجات على الرف.') +
        `\nينتهي <t:${Math.floor(shelf.end / 1000)}:f>.` +
        `${shelf.relaxed ? '\nاستخدمنا منتجات من الحظر (cooldown) لأن الجديد ما كفى.' : ''}`,
      inline: false,
    });
  } else {
    fields.push({
      name: 'الرف الحالي',
      value: settings.enabled
        ? 'ما انسحب بعد. ينسحب تلقائيًا كل جمعة، أو الحين بـ `rotation-pick`.'
        : 'الدوران مقفّل، والمتجر كامل بدون خصومات.',
      inline: false,
    });
  }

  if (overrides.length > 0) {
    fields.push({
      name: 'تعديلات هذا الأسبوع',
      value: truncateLines(
        overrides.map((override) => {
          const percent = shelfDiscount(shelf, override.itemKey);

          return (
            `• \`${override.itemKey}\` · **${names.get(override.itemKey) ?? override.itemKey}**` +
            `${override.forced ? ' · مُثبّت' : ''}` +
            `${percent > 0 ? ` · خصم ${percent}%` : ''}`
          );
        }),
      ),
      inline: false,
    });
  }

  if (rotations.length > 0) {
    fields.push({
      name: 'الدورات اليدوية',
      value: truncateLines(
        rotations.map(
          (rotation) =>
            `\`${rotation.key}\` · **${rotation.name}** · خصم ${rotation.discount}% · ${rotation.items.length} منتجات` +
            `${rotation.enabled ? '' : ' · **مقفّلة**'}`,
        ),
        10,
      ),
      inline: false,
    });
  }

  await ctx.reply(
    ephemeral({
      embeds: [
        embed({
          title: 'دوران رف الجمعة',
          description: settings.enabled
            ? 'الرف يتجدد كل جمعة نص الليل بتوقيت السيرفر. الإعدادات تنطبق على الرف الجاي، و`rotation-pick` يطبّقها الحين.'
            : 'الدوران مقفّل. المتجر يعرض كل شي بدون خصومات.',
          color: COLORS.primary,
          fields,
          footer: `تعديل سريع: ${cmd(ctx, 'rotation-mode')} · ${cmd(ctx, 'rotation-slots')} · ${cmd(ctx, 'rotation-character-slots')} · ${cmd(ctx, 'rotation-discounted')} · ${cmd(ctx, 'rotation-force')}`,
        }),
      ],
    }),
  );
}

async function handleToggle(ctx, enabled) {
  const query = itemOf(ctx);
  const item = query ? findStoreItem(ctx.guildId, query) : null;

  if (!item) {
    await ctx.fail(ephemeral(unknownItem(ctx, query ?? '')));
    return;
  }

  setStoreOverride(ctx.guildId, item.key, { enabled });

  await ctx.reply(
    ephemeral(
      okReply(
        enabled ? 'الصنف رجع للمتجر' : 'تم إخفاء الصنف',
        enabled
          ? `**${item.name}** رجع يظهر في المتجر.`
          : `**${item.name}** ما عاد يظهر في المتجر. الأرصدة ما تتغيّر.`,
      ),
    ),
  );
}

async function handleReset(ctx) {
  const query = itemOf(ctx);
  const item = query ? findStoreItem(ctx.guildId, query) : null;

  if (!item) {
    await ctx.fail(ephemeral(unknownItem(ctx, query ?? '')));
    return;
  }

  const updated = clearStoreOverride(ctx.guildId, item.key);

  await ctx.reply(
    ephemeral(
      okReply(
        'تمت إعادة الصنف',
        `**${item.name}** رجع للأساسي: ${formatNumber(updated.defaultPrice)} كوينز و${updated.enabled ? 'معروض' : 'مخفي'}.`,
      ),
    ),
  );
}

async function resolveTarget(ctx, client) {
  if (ctx.isSlash) return ctx.getUser('user') ?? null;

  const token = prefixRest(ctx)[0];
  if (!token) return null;

  return resolveUser(client, token, ctx.message);
}

async function handleResetUser(ctx, client) {
  const target = await resolveTarget(ctx, client);

  if (!target) {
    await ctx.fail(
      ephemeral(
        errorReply(
          'حدّد العضو',
          `استخدم \`${ctx.isSlash ? '/store-config reset-user user:@member' : `${config.prefix}store-config reset-user @member`}\`.`,
        ),
      ),
    );
    return;
  }

  const keyToken = ctx.isSlash ? ctx.getString('item') : prefixRest(ctx)[1] ?? null;
  let key = null;

  if (keyToken) {
    const item = findStoreItem(ctx.guildId, keyToken);

    if (!item) {
      await ctx.fail(ephemeral(unknownItem(ctx, keyToken)));
      return;
    }

    key = item.key;
  }

  const cleared = voidMemberPurchases(ctx.guildId, target.id, key);

  if (cleared === 0) {
    await ctx.reply(
      ephemeral(
        warnReply(
          'ما فيه شي لمسحه',
          key
            ? `<@${target.id}> ما عنده شراء مكتمل لـ **${key}**.`
            : `<@${target.id}> ما عنده مشتريات مكتملة.`,
        ),
      ),
    );
    return;
  }

  await ctx.reply(
    ephemeral(
      okReply(
        'تم مسح المشتريات',
        `مسحت **${cleared}** من مشتريات <@${target.id}> (${key ? `**${key}**` : 'كل شي'}). يقدر يشتري مرة ثانية. الرتب والإيموجيات اللي انشأت ما تنحذف.`,
      ),
    ),
  );
}

async function handleList(ctx) {
  const total = storeCatalog(ctx.guildId).length;
  const pages = Math.max(1, Math.ceil(total / PAGER_PAGE_SIZE));
  const render = (page) => ({ embeds: [listPage(ctx, page, pages).embed] });

  const sent = await ctx.reply(
    ephemeral(withPager({ id: 'store-config', page: 1, pages, payload: render(1) })),
  );

  await attachPager({
    ctx,
    message: await pagerMessage(ctx, sent),
    id: 'store-config',
    pages,
    render,
  });
}

export default {
  // Also reached through /اقتصاد, but it keeps its own slash command because
  // the rotation settings are richer than the hub's shared option set.
  data: new SlashCommandBuilder()
    .setName('store-config')
    .setDescription('أسعار المتجر والإيجارات ودوران رف الجمعة')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((sub) =>
      sub.setName('list').setDescription('كل صنف وسعره ومبيعاته'),
    )
    .addSubcommand((sub) =>
      sub
        .setName('price')
        .setDescription('حدّد سعر صنف')
        .addStringOption((option) =>
          option
            .setName('item')
            .setDescription('مفتاح الصنف')
            .setRequired(true)
            .setAutocomplete(true),
        )
        .addIntegerOption((option) =>
          option
            .setName('price')
            .setDescription('عدد الكوينز (0 يخليه مجاني)')
            .setMinValue(0)
            .setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('rent')
        .setDescription('حدّد سعر إيجار صنف')
        .addStringOption((option) =>
          option
            .setName('item')
            .setDescription('مفتاح الصنف')
            .setRequired(true)
            .setAutocomplete(true),
        )
        .addIntegerOption((option) =>
          option
            .setName('price')
            .setDescription('كوينز لكل فترة (0 يرجع للسعر الافتراضي)')
            .setMinValue(0)
            .setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('rental-role')
        .setDescription('الرتبة اللي تظهر على اللي عندهم إيجار شغّال')
        .addRoleOption((option) =>
          option
            .setName('role')
            .setDescription('الرتبة (اتركها فاضية عشان تلغيها)')
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub.setName('rotation-list').setDescription('اعرض إعدادات الدوران والرف الحالي'),
    )
    .addSubcommand((sub) =>
      sub
        .setName('rotation-mode')
        .setDescription('تلقائي (البوت يختار) أو يدوي (دورة جاهزة)')
        .addStringOption((option) =>
          option
            .setName('mode')
            .setDescription('نمط الرف')
            .setRequired(true)
            .addChoices(
              { name: 'تلقائي', value: 'auto' },
              { name: 'يدوي', value: 'manual' },
            ),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('rotation-toggle')
        .setDescription('شغّل أو قفل دوران رف الجمعة')
        .addBooleanOption((option) =>
          option.setName('enabled').setDescription('مفعّل؟').setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('rotation-slots')
        .setDescription('عدد الخلفيات والألقاب المعروضة في الرف')
        .addIntegerOption((option) =>
          option
            .setName('slots')
            .setDescription('من 1 إلى 40')
            .setRequired(true)
            .setMinValue(1)
            .setMaxValue(MAX_SLOTS),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('rotation-character-slots')
        .setDescription('عدد الشخصيات الظاهرة كل أسبوع (بدون خصم)')
        .addIntegerOption((option) =>
          option
            .setName('slots')
            .setDescription('من 0 إلى 40 (الافتراضي 8)')
            .setRequired(true)
            .setMinValue(0)
            .setMaxValue(MAX_SLOTS),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('rotation-discounted')
        .setDescription('كم منتج من الرف يكون عليه خصم')
        .addIntegerOption((option) =>
          option
            .setName('discounted')
            .setDescription('من 0 إلى 40، وما يتجاوز عدد المعروض')
            .setRequired(true)
            .setMinValue(0)
            .setMaxValue(MAX_SLOTS),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('rotation-discount-range')
        .setDescription('نطاق نسبة الخصم العشوائي')
        .addIntegerOption((option) =>
          option
            .setName('min')
            .setDescription('أقل خصم %')
            .setRequired(true)
            .setMinValue(0)
            .setMaxValue(MAX_DISCOUNT),
        )
        .addIntegerOption((option) =>
          option
            .setName('max')
            .setDescription('أعلى خصم %')
            .setRequired(true)
            .setMinValue(0)
            .setMaxValue(MAX_DISCOUNT),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('rotation-categories')
        .setDescription('الفئات اللي يسحب منها الرف التلقائي')
        .addStringOption((option) =>
          option
            .setName('categories')
            .setDescription('background title character (بمسافات أو فواصل)')
            .setRequired(true)
            .setMaxLength(120),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('rotation-hide')
        .setDescription('هل نخفي باقي المتجر في النمط التلقائي؟')
        .addBooleanOption((option) =>
          option.setName('hide').setDescription('نخفي؟').setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('rotation-force')
        .setDescription('ثبّت صنف على رف هذا الأسبوع، وحدّد خصمه اختياريًا')
        .addStringOption((option) =>
          option
            .setName('item')
            .setDescription('مفتاح الصنف أو اسمه')
            .setRequired(true)
            .setAutocomplete(true),
        )
        .addIntegerOption((option) =>
          option
            .setName('discount')
            .setDescription('خصم % (اتركه فاضي عشان تحتفظ بخصم الرف)')
            .setRequired(false)
            .setMinValue(0)
            .setMaxValue(MAX_DISCOUNT),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('rotation-clear')
        .setDescription('شِل تعديل صنف من رف هذا الأسبوع')
        .addStringOption((option) =>
          option
            .setName('item')
            .setDescription('مفتاح الصنف')
            .setRequired(true)
            .setAutocomplete(true),
        ),
    )
    .addSubcommand((sub) =>
      sub.setName('rotation-pick').setDescription('اسحب الرف الحين (يطبّق الإعدادات فورًا)'),
    )
    .addSubcommand((sub) =>
      sub
        .setName('rotation-add')
        .setDescription('أنشئ أو عدّل دورة يدوية لرف الجمعة')
        .addStringOption((option) =>
          option
            .setName('key')
            .setDescription('مفتاح الدورة بدون مسافات، مثل winter')
            .setRequired(true)
            .setMaxLength(32),
        )
        .addIntegerOption((option) =>
          option
            .setName('discount')
            .setDescription('نسبة الخصم بالمئة')
            .setRequired(true)
            .setMinValue(1)
            .setMaxValue(MAX_DISCOUNT),
        )
        .addStringOption((option) =>
          option
            .setName('name')
            .setDescription('اسم يظهر للأعضاء (الافتراضي: المفتاح)')
            .setRequired(false)
            .setMaxLength(60),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('rotation-item')
        .setDescription('أضف منتج لدورة يدوية')
        .addStringOption((option) =>
          option
            .setName('key')
            .setDescription('مفتاح الدورة')
            .setRequired(true)
            .setAutocomplete(true),
        )
        .addStringOption((option) =>
          option
            .setName('item')
            .setDescription('مفتاح المنتج')
            .setRequired(true)
            .setAutocomplete(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('rotation-unitem')
        .setDescription('شِل منتج من دورة يدوية')
        .addStringOption((option) =>
          option
            .setName('key')
            .setDescription('مفتاح الدورة')
            .setRequired(true)
            .setAutocomplete(true),
        )
        .addStringOption((option) =>
          option
            .setName('item')
            .setDescription('مفتاح المنتج')
            .setRequired(true)
            .setAutocomplete(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('rotation-delete')
        .setDescription('احذف دورة يدوية')
        .addStringOption((option) =>
          option
            .setName('key')
            .setDescription('مفتاح الدورة')
            .setRequired(true)
            .setAutocomplete(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('enable')
        .setDescription('رجّع صنف مخفي للمتجر')
        .addStringOption((option) =>
          option
            .setName('item')
            .setDescription('مفتاح الصنف')
            .setRequired(true)
            .setAutocomplete(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('disable')
        .setDescription('اخفِ صنف بدون ما تحذفه')
        .addStringOption((option) =>
          option
            .setName('item')
            .setDescription('مفتاح الصنف')
            .setRequired(true)
            .setAutocomplete(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('reset')
        .setDescription('رجّع الصنف لسعره وظهوره الأساسي')
        .addStringOption((option) =>
          option
            .setName('item')
            .setDescription('مفتاح الصنف')
            .setRequired(true)
            .setAutocomplete(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('reset-user')
        .setDescription('امسح مشتريات عضو عشان يقدر يشتري مرة ثانية')
        .addUserOption((option) =>
          option.setName('user').setDescription('العضو').setRequired(true),
        )
        .addStringOption((option) =>
          option
            .setName('item')
            .setDescription('هذا الصنف فقط (الافتراضي: كل شي)')
            .setRequired(false)
            .setAutocomplete(true),
        ),
    ),

  name: 'store-config',
  aliases: ['store-admin', 'shop-config'],
  description: 'أسعار المتجر والإيجارات ودوران رف الجمعة',
  category: 'Moderation',
  usage:
    'store-config [list | price <key> <coins> | rent <key> <coins> | rental-role [@role] | ' +
    'rotation-list | rotation-mode auto|manual | rotation-toggle on|off | rotation-slots <n> | ' +
    'rotation-character-slots <n> | rotation-discounted <n> | rotation-discount-range <min> <max> | rotation-categories <list> | ' +
    'rotation-hide on|off | rotation-force <item> [discount] | rotation-clear <item> | ' +
    'rotation-pick | rotation-add <key> <discount> [name] | rotation-item|rotation-unitem <key> <item> | ' +
    'rotation-delete <key> | enable|disable|reset <key> | reset-user <@member> [key]]',
  cooldown: 3,
  guildOnly: true,
  permissions: ['ManageGuild'],

  async autocomplete(interaction) {
    const focused = interaction.options.getFocused(true);
    const query = String(focused.value ?? '').toLowerCase();
    const subcommand = String(interaction.options.getSubcommand(false) ?? '');

    if (focused.name === 'key' && subcommand.startsWith('rotation-')) {
      const rotations = listRotations(interaction.guildId).filter(
        (rotation) =>
          !query ||
          rotation.key.toLowerCase().includes(query) ||
          rotation.name.toLowerCase().includes(query),
      );

      await interaction.respond(
        rotations.slice(0, 25).map((rotation) => ({
          name: `${rotation.key} · ${rotation.name}`.slice(0, 100),
          value: rotation.key,
        })),
      );
      return;
    }

    const forceOrClear = subcommand === 'rotation-force' || subcommand === 'rotation-clear';
    const items = forceOrClear
      ? rotationEligibleItems(interaction.guildId)
      : storeCatalog(interaction.guildId);
    const filtered = items.filter(
      (item) =>
        !query ||
        item.key.toLowerCase().includes(query) ||
        String(item.name ?? '').toLowerCase().includes(query),
    );

    await interaction.respond(
      filtered.slice(0, 25).map((item) => ({
        name: `${item.key} · ${item.name ?? item.key}`.slice(0, 100),
        value: item.key,
      })),
    );
  },

  async execute(ctx, client) {
    switch (subcommandOf(ctx)) {
      case 'price':
        return handlePrice(ctx);
      case 'rent':
        return handleRent(ctx);
      case 'rental-role':
        return handleRentalRole(ctx);
      case 'rotation-list':
        return handleRotationList(ctx);
      case 'rotation-mode':
        return handleRotationMode(ctx);
      case 'rotation-toggle':
        return handleRotationToggle(ctx);
      case 'rotation-slots':
        return handleRotationSlots(ctx);
      case 'rotation-character-slots':
        return handleRotationCharacterSlots(ctx);
      case 'rotation-discounted':
        return handleRotationDiscounted(ctx);
      case 'rotation-discount-range':
        return handleRotationDiscountRange(ctx);
      case 'rotation-categories':
        return handleRotationCategories(ctx);
      case 'rotation-hide':
        return handleRotationHide(ctx);
      case 'rotation-force':
        return handleRotationForce(ctx);
      case 'rotation-clear':
        return handleRotationClear(ctx);
      case 'rotation-add':
        return handleRotationAdd(ctx);
      case 'rotation-item':
        return handleRotationItem(ctx, true);
      case 'rotation-unitem':
        return handleRotationItem(ctx, false);
      case 'rotation-delete':
        return handleRotationDelete(ctx);
      case 'rotation-pick':
        return handleRotationPick(ctx);
      case 'enable':
        return handleToggle(ctx, true);
      case 'disable':
        return handleToggle(ctx, false);
      case 'reset':
        return handleReset(ctx);
      case 'reset-user':
        return handleResetUser(ctx, client);
      default:
        return handleList(ctx);
    }
  },
};
