import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';

/**
 * Renders the six explainer cards attached by /guide and /economy action:guides
 * into assets/guides/guide-*.png.
 *
 * Run from the project root:
 *   .tools\node\node.exe scripts\render-guides.mjs
 *
 * Keep the copy in this file in sync with the economy code: the numbers are
 * the shipped defaults (daily, activity, transfer limits, rental days, rooms,
 * rotation, auction anti-snipe, price models). Update the card text here and
 * re-run instead of editing the PNGs by hand.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const OUT_DIR = path.join(root, 'assets', 'guides');
const FONT_DIR = path.join(root, 'assets', 'profile', 'fonts');

GlobalFonts.registerFromPath(path.join(FONT_DIR, 'NotoSansArabic.ttf'), 'Noto');
GlobalFonts.registerFromPath(path.join(FONT_DIR, 'Inter-SemiBold.otf'), 'Inter');
GlobalFonts.registerFromPath(path.join(FONT_DIR, 'Inter-ExtraBold.otf'), 'InterBold');

const W = 1200;
const H = 800;
const MARGIN = 60;
const CARD_W = 258;
const CARD_H = 236;
const CARD_Y = 292;
const GAP = 16;
const STAT_Y = 550;
const STAT_H = 104;
const TIP_Y = 668;
const TIP_H = 88;

const RLM = '\u200F';
const FSI = '\u2066';
const PDI = '\u2069';
const ARABIC = /[\u0600-\u06ff\u0750-\u077f\u08a0-\u08ff]/;

const iso = (token) => `${FSI}${token}${PDI}`;

const palette = {
  ink: '#f7f4ff',
  body: '#ece4f7',
  muted: '#c8b9e4',
  gold: '#f6c96b',
  goldDeep: '#e2a23f',
  goldLight: '#ffe6b0',
  cardTop: 'rgba(58, 39, 108, 0.78)',
  cardBottom: 'rgba(32, 27, 68, 0.80)',
  edge: 'rgba(255, 255, 255, 0.22)',
  statFill: 'rgba(255, 255, 255, 0.075)',
  statEdge: 'rgba(255, 255, 255, 0.20)',
  tipFill: 'rgba(64, 58, 136, 0.62)',
  tipEdge: 'rgba(246, 201, 107, 0.55)',
};

const CARDS = [
  {
    key: 'earn',
    title: 'كيف تكسب العملة',
    subtitle: 'المستويات، اليومية، النشاط، وجوائز كل أسبوع',
    chips: ['/daily', '/missions'],
    steps: [
      {
        title: 'المستويات',
        body: 'كل مستوى 10 عملات، وكل 5 مستويات زيادة +25 عملة.',
      },
      {
        title: 'اليومية',
        body: 'من 1 إلى 3 عملات كل يوم، تزيد عملة مع كل يوم متتالي بحد 3.',
      },
      {
        title: 'النشاط',
        body: 'كل 20 رسالة = عملة، وكل 30 دقيقة صوت = عملة. حتى 6 عملات باليوم.',
      },
      {
        title: 'كل أسبوع',
        body: 'أنشط 3 يأخذون 30 ثم 20 ثم 10 عملات، والمهام الثلاث حتى 40 عملة.',
      },
    ],
    stats: [
      { value: '10', label: 'عملات لكل مستوى' },
      { value: '3', label: 'أعلى مكافأة يومية' },
      { value: '40', label: 'مهام الأسبوع كحد أقصى' },
      { value: '50', label: 'هدية عيد الميلاد' },
    ],
    tip:
      'الحسابات الأقل من 30 يوم ما تكسب من اليومية والنشاط. وفيه كذلك مكافأة سلوك حسن 15 عملة شهريًا وجوائز فعاليات من الإدارة.',
  },
  {
    key: 'transfer',
    title: 'تحويل العملات',
    subtitle: 'أرسل عملات لعضو آخر، مع رسوم صغيرة تُحرق لحماية قيمة العملة',
    chips: ['/coins'],
    steps: [
      {
        title: 'اكتب المبلغ والعضو',
        body: `استخدم أمر ${iso('/coins')} — البوت يعرض لك المبلغ والرسوم قبل أي خصم.`,
      },
      {
        title: 'أكّد التحويل',
        body: 'عندك دقيقتان للتأكيد. التحويل ما يتم إلا بعد ما تأكد بنفسك.',
      },
      {
        title: `${iso('5%')} رسوم تُحرق`,
        body: 'تُخصم منك فوق المبلغ وما توصل للمستلم. التحويل تحت 20 عملة بلا رسوم.',
      },
      {
        title: 'يوصل المبلغ كامل',
        body: 'المستلم ياخذ المبلغ كامل، والتحويل ينكتب في السجل العلني.',
      },
    ],
    stats: [
      { value: '5%', label: 'رسوم محروقة' },
      { value: '100', label: 'سقف الإرسال بالأسبوع' },
      { value: '300', label: 'سقف الاستلام بالأسبوع' },
      { value: '30', label: 'يوم أقل عمر للحسابين' },
    ],
    tip:
      'مثال: تحويل 100 يكلفك 105، ويوصل للمستلم 100 كاملة. التحويلات 200 فأكثر تبلغ للإدارة تلقائيًا.',
  },
  {
    key: 'rent',
    title: 'اشترِ أو استأجر',
    subtitle: 'الشراء والإيجار من تطبيق المتجر، وأمر store يعرض لك الكتالوج والرف',
    chips: ['/store'],
    steps: [
      {
        title: 'اختر المنتج',
        body: 'خلفية، لقب، إيموجي، رتبة، غرفة صوت، أو روم من رومات البرج. الشراء من تطبيق المتجر.',
      },
      {
        title: 'إيجار أسبوعي أو شهري',
        body: 'السعر ÷ 12 للأسبوع، والإيموجي ÷ 4 لكل 30 يوم. وتقدر تدفع 4 أسابيع بسعر 3.5 أسابيع.',
      },
      {
        title: 'جدّد بخصم 10%',
        body: 'التجديد قبل الانتهاء أرخص 10%، والبوت يذكّرك قبل يومين (وقبل ساعة للرومات).',
      },
      {
        title: 'اشترِ للابد',
        body: 'عند الشراء الدائم ينخصم لك 50% من آخر 4 إيجارات لنفس المنتج، بحد نصف السعر. الرتب والرومات إيجار فقط.',
      },
    ],
    stats: [
      { value: '50', label: 'شراء اللقب · إيجاره 5' },
      { value: '125', label: 'شراء خلفية نادرة · إيجارها 11' },
      { value: '325', label: 'شراء خلفية أسطورية · إيجارها 28' },
      { value: '15', label: 'إيجار رتبة خاصة أسبوعيًا' },
    ],
    tip:
      'جرب المنتج بالإيجار، وإذا اشتريته للابد ينخصم لك 50% من آخر 4 إيجارات. رومات البرج تُستأجر بالساعة من المتجر (2–24 ساعة).',
  },
  {
    key: 'rotation',
    title: 'رف الجمعة',
    subtitle: 'كل جمعة يتبدل رف الخصم في المتجر، ولمدة أسبوع واحد فقط',
    chips: ['/store'],
    steps: [
      {
        title: 'كل جمعة',
        body: 'كل جمعة يسحب البوت 8 خلفيات/ألقاب بخصم + 8 شخصيات بدون خصم، ويتجنب تكرار اللي ظهروا قبل.',
      },
      {
        title: 'خصم على 4 منتجات',
        body: 'من 15% إلى 40% على 4 من الخلفيات والألقاب. الشخصيات تظهر كل أسبوع لكن بدون أي خصم.',
      },
      {
        title: 'ينتهي مع الرف',
        body: 'الخصم ينتهي بنهاية الأسبوع ويرجع السعر الكامل. الشراء والإيجار من تطبيق المتجر حسب الرف.',
      },
      {
        title: 'إعلان في السجل',
        body: 'البوت ينشر الرف الجديد في قناة السجل الاقتصادي.',
      },
    ],
    stats: [
      { value: '8', label: 'خلفيات وألقاب أسبوعيًا' },
      { value: '8', label: 'شخصيات أسبوعيًا بدون خصم' },
      { value: '4', label: 'منتجات بخصم' },
      { value: '15–40%', label: 'نطاق الخصم' },
    ],
    tip:
      'الشخصيات تدخل القرعة الأسبوعية مثل الخلفيات لكن بدون خصم. خلفيات قوس السكر وليمون كهربائي ورماد البركان ما تنزل إلا بالمزاد.',
  },
  {
    key: 'auction',
    title: 'المزاد',
    subtitle: 'قطعة نادرة تنزلها الإدارة، وأعلى مزايدة تفوز',
    chips: ['/auction'],
    steps: [
      {
        title: 'زايد بالمبلغ',
        body: 'اكتب رقم المزايدة في قناة المزاد ثم أكّد. المبلغ ينحجز من رصيدك فورًا.',
      },
      {
        title: 'إذا انزاد عليك',
        body: 'يرجع لك المبلغ كامل تلقائيًا، وتقدر تزايد من جديد.',
      },
      {
        title: 'حماية آخر 10 دقائق',
        body: 'أي مزايدة في آخر 10 دقائق تمدد المزاد 10 دقائق، بحد أقصى 60 دقيقة.',
      },
      {
        title: 'الفائز يستلم',
        body: 'أعلى مزايدة تفوز إذا وصلت الحد الأدنى للبيع، وتُسلّم القطعة فورًا أو من الإدارة.',
      },
    ],
    stats: [
      { value: '100%', label: 'استرجاع عند المزايدة عليك' },
      { value: '10 دقائق', label: 'تمديد ضد القنص' },
      { value: '60 دقيقة', label: 'أقصى تمديد' },
      { value: 'قطعة وحدة', label: 'في كل مزاد' },
    ],
    tip: `شوف المزاد الشغّال بأمر ${iso('/auction view')}. المبلغ المحجوز ما ينصرف إلا إذا فزت، وإذا ما انباع المزاد يرجع لكل واحد ماله.`,
  },
  {
    key: 'models',
    title: 'نماذج الأسعار',
    subtitle: 'للإدارة: رفع أو خفض كل أسعار المتجر بخطوة واحدة حسب حالة العملة',
    chips: ['/economy'],
    steps: [
      {
        title: 'اقرأ التقرير الشهري',
        body: 'نسبة الحرق ودخل الأسبوع والوسيط تقول لك إذا العملة تنحرق أو تتضخم.',
      },
      {
        title: 'العملة تتراكم؟',
        body: 'إذا نسبة الحرق أقل من 60%، انتقل للنموذج اللي بعده (أسعار أعلى).',
      },
      {
        title: 'العملة تنحرق؟',
        body: 'إذا نسبة الحرق أعلى من 100%، ارجع للنموذج اللي قبله (أسعار أقل).',
      },
      {
        title: 'غيّر وأعلن',
        body: `غيّر النموذج من أمر ${iso('/economy')}، والإيجار والخصومات تتبع تلقائيًا. الأسعار اليدوية ما تتغير.`,
      },
    ],
    stats: [
      { value: '100%', label: 'الأساسي (1)' },
      { value: '125%', label: 'المعتدل (2)' },
      { value: '150%', label: 'المرتفع (3)' },
      { value: '200%', label: 'التضخم (4)' },
    ],
    tip: `للتبديل: ${iso('economy action:prices model:2')}، وللتعديل: ${iso('economy action:price-model model:2 percent:150')}. الأسعار اليدوية من ${iso('store-config')} ما تتأثر.`,
  },
];

function roundedRect(ctx, x, y, width, height, radius) {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + width, y, x + width, y + height, r);
  ctx.arcTo(x + width, y + height, x, y + height, r);
  ctx.arcTo(x, y + height, x, y, r);
  ctx.arcTo(x, y, x + width, y, r);
  ctx.closePath();
}

function hexPath(ctx, cx, cy, radius) {
  ctx.beginPath();
  for (let i = 0; i < 6; i += 1) {
    const angle = (Math.PI / 3) * i - Math.PI / 2;
    const x = cx + Math.cos(angle) * radius;
    const y = cy + Math.sin(angle) * radius;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

function diamond(ctx, cx, cy, size) {
  ctx.beginPath();
  ctx.moveTo(cx, cy - size);
  ctx.lineTo(cx + size, cy);
  ctx.lineTo(cx, cy + size);
  ctx.lineTo(cx - size, cy);
  ctx.closePath();
}

function drawBackground(ctx, seed) {
  const base = ctx.createLinearGradient(0, 0, 0, H);
  base.addColorStop(0, '#1a0f2e');
  base.addColorStop(0.48, '#241238');
  base.addColorStop(1, '#0d1730');
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, W, H);

  const warm = ctx.createRadialGradient(600, 170, 20, 600, 170, 480);
  warm.addColorStop(0, 'rgba(255, 186, 92, 0.42)');
  warm.addColorStop(0.35, 'rgba(224, 120, 78, 0.22)');
  warm.addColorStop(1, 'rgba(224, 120, 78, 0)');
  ctx.fillStyle = warm;
  ctx.fillRect(0, 0, W, H);

  const magenta = ctx.createRadialGradient(120, 220, 10, 120, 220, 420);
  magenta.addColorStop(0, 'rgba(178, 58, 170, 0.34)');
  magenta.addColorStop(1, 'rgba(178, 58, 170, 0)');
  ctx.fillStyle = magenta;
  ctx.fillRect(0, 0, W, H);

  const teal = ctx.createRadialGradient(1070, 660, 10, 1070, 660, 360);
  teal.addColorStop(0, 'rgba(54, 118, 170, 0.28)');
  teal.addColorStop(1, 'rgba(54, 118, 170, 0)');
  ctx.fillStyle = teal;
  ctx.fillRect(0, 0, W, H);

  // Concentric arch rings behind the header.
  ctx.save();
  ctx.translate(600, 170);
  for (let i = 0; i < 5; i += 1) {
    ctx.beginPath();
    ctx.ring ??= null;
    ctx.arc(0, 0, 92 + i * 52, Math.PI * 0.09, Math.PI * 0.91);
    ctx.strokeStyle = `rgba(246, 201, 107, ${0.11 - i * 0.018})`;
    ctx.lineWidth = 1.4;
    ctx.stroke();
  }
  ctx.restore();

  // Thin gold frame.
  roundedRect(ctx, 18, 18, W - 36, H - 36, 26);
  ctx.strokeStyle = 'rgba(246, 201, 107, 0.45)';
  ctx.lineWidth = 1.6;
  ctx.stroke();
  roundedRect(ctx, 26, 26, W - 52, H - 52, 20);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.07)';
  ctx.lineWidth = 1;
  ctx.stroke();

  // Deterministic sparkles.
  let state = seed * 9301 + 49297;
  const rand = () => {
    state = (state * 9301 + 49297) % 233280;
    return state / 233280;
  };
  for (let i = 0; i < 46; i += 1) {
    const x = 38 + rand() * (W - 76);
    const y = 38 + rand() * (H - 76);
    const r = 0.5 + rand() * 1.6;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(255, 226, 168, ${0.10 + rand() * 0.35})`;
    ctx.fill();
  }

  // Top and bottom gold diamonds.
  ctx.fillStyle = palette.gold;
  for (const [cx, cy, size] of [
    [600, 19, 9],
    [600, 781, 9],
  ]) {
    diamond(ctx, cx, cy, size);
    ctx.fill();
  }
}

function drawEmblem(ctx, cx, cy) {
  ctx.save();
  const outer = ctx.createLinearGradient(cx, cy - 42, cx, cy + 42);
  outer.addColorStop(0, '#ffe9a8');
  outer.addColorStop(0.5, '#f4bd58');
  outer.addColorStop(1, '#d7942f');
  hexPath(ctx, cx, cy, 43);
  ctx.fillStyle = outer;
  ctx.fill();
  hexPath(ctx, cx, cy, 33);
  ctx.fillStyle = '#1b1230';
  ctx.fill();
  ctx.strokeStyle = 'rgba(246, 201, 107, 0.7)';
  ctx.lineWidth = 2;
  ctx.stroke();

  // Simple tower mark inside the hex.
  ctx.fillStyle = '#f8d58d';
  ctx.fillRect(cx - 8, cy - 4, 16, 22);
  ctx.fillRect(cx - 12, cy - 14, 5, 10);
  ctx.fillRect(cx - 2.5, cy - 17, 5, 13);
  ctx.fillRect(cx + 7, cy - 14, 5, 10);
  ctx.fillRect(cx - 12, cy - 4, 24, 5);
  diamond(ctx, cx, cy + 24, 4);
  ctx.fill();
  ctx.restore();
}

function drawChips(ctx, chips) {
  ctx.save();
  ctx.font = '600 20px "Inter"';
  ctx.direction = 'ltr';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  let x = 58;
  for (const text of chips) {
    const width = Math.ceil(ctx.measureText(text).width) + 36;
    const y = 58;
    const fill = ctx.createLinearGradient(x, y, x + width, y + 40);
    fill.addColorStop(0, 'rgba(168, 52, 138, 0.85)');
    fill.addColorStop(1, 'rgba(120, 46, 120, 0.85)');
    roundedRect(ctx, x, y, width, 40, 20);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 214, 150, 0.55)';
    ctx.lineWidth = 1.3;
    ctx.stroke();
    ctx.fillStyle = '#fff0d2';
    ctx.fillText(text, x + 18, y + 21);
    x += width + 10;
  }
  ctx.restore();
}

function measure(ctx, text) {
  return ctx.measureText(RLM + text).width;
}

/** Wraps an Arabic line into at most maxLines rows by measuring rendered width. */
function wrapArabic(ctx, text, maxWidth, maxLines = 6) {
  const tokens = text.split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';

  for (const token of tokens) {
    const candidate = line ? `${line} ${token}` : token;
    if (measure(ctx, candidate) <= maxWidth || !line) {
      line = candidate;
    } else {
      lines.push(line);
      line = token;
    }
  }
  if (line) lines.push(line);

  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] += '…';
    return kept;
  }
  return lines;
}

function drawHeader(ctx, card) {
  ctx.save();
  ctx.direction = 'rtl';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'alphabetic';

  ctx.font = '600 17px "Inter"';
  ctx.fillStyle = 'rgba(247, 226, 190, 0.82)';
  ctx.direction = 'ltr';
  ctx.textAlign = 'left';
  ctx.fillText('THE TOWER · 11/10 · GUIDE', 388, 60);

  ctx.direction = 'rtl';
  ctx.textAlign = 'right';

  // Title in the gold gradient.
  ctx.font = '700 62px "Noto"';
  const titleGradient = ctx.createLinearGradient(1044, 70, 1044, 128);
  titleGradient.addColorStop(0, palette.goldLight);
  titleGradient.addColorStop(1, palette.goldDeep);
  ctx.fillStyle = titleGradient;
  ctx.fillText(RLM + card.title, 1050, 124);

  ctx.font = '500 24px "Noto"';
  ctx.fillStyle = '#f5e7d3';
  ctx.fillText(RLM + card.subtitle, 1050, 166, 870);

  drawEmblem(ctx, 1110, 100);
  ctx.restore();
}

function drawStepCard(ctx, card, index) {
  const x = MARGIN + (3 - index) * (CARD_W + GAP);
  const cx = x + CARD_W / 2;
  const y = CARD_Y;

  ctx.save();
  const fill = ctx.createLinearGradient(x, y, x, y + CARD_H);
  fill.addColorStop(0, palette.cardTop);
  fill.addColorStop(1, palette.cardBottom);
  roundedRect(ctx, x, y, CARD_W, CARD_H, 22);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = palette.edge;
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Gold-trimmed hexagon at the top edge.
  hexPath(ctx, cx, y, 35);
  ctx.fillStyle = '#1c1236';
  ctx.fill();
  ctx.strokeStyle = palette.gold;
  ctx.lineWidth = 2.6;
  ctx.stroke();
  diamond(ctx, cx, y, 10);
  ctx.fillStyle = 'rgba(246, 201, 107, 0.92)';
  ctx.fill();
  diamond(ctx, cx, y, 4.5);
  ctx.fillStyle = '#2a1946';
  ctx.fill();

  // Step number badge.
  ctx.beginPath();
  ctx.arc(cx + 30, y + 18, 14, 0, Math.PI * 2);
  ctx.fillStyle = palette.goldLight;
  ctx.fill();
  ctx.direction = 'ltr';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '600 17px "Inter"';
  ctx.fillStyle = '#241536';
  ctx.fillText(String(index + 1), cx + 30, y + 19);

  // Title.
  ctx.direction = 'rtl';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.font = '700 24px "Noto"';
  ctx.fillStyle = palette.ink;
  ctx.fillText(RLM + card.steps[index].title, cx, y + 86, CARD_W - 26);

  // Body.
  ctx.font = '500 18px "Noto"';
  ctx.fillStyle = palette.body;
  ctx.textAlign = 'right';
  const lines = wrapArabic(ctx, card.steps[index].body, CARD_W - 38, 5);
  const lineHeight = 27;
  const startY = y + 120;
  lines.forEach((line, lineIndex) => {
    ctx.fillText(RLM + line, x + CARD_W - 19, startY + lineIndex * lineHeight);
  });
  ctx.restore();
}

function drawStats(ctx, card) {
  card.stats.forEach((stat, index) => {
    const x = MARGIN + (3 - index) * (CARD_W + GAP);
    const cx = x + CARD_W / 2;

    ctx.save();
    roundedRect(ctx, x, STAT_Y, CARD_W, STAT_H, 18);
    ctx.fillStyle = palette.statFill;
    ctx.fill();
    ctx.strokeStyle = palette.statEdge;
    ctx.lineWidth = 1.3;
    ctx.stroke();

    const hasArabic = ARABIC.test(stat.value);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.font = hasArabic ? '700 29px "Noto"' : '600 34px "InterBold"';
    ctx.direction = hasArabic ? 'rtl' : 'ltr';
    ctx.fillStyle = palette.goldLight;
    ctx.fillText(hasArabic ? RLM + stat.value : stat.value, cx, STAT_Y + 52, CARD_W - 26);

    ctx.font = '500 16px "Noto"';
    ctx.direction = 'rtl';
    ctx.fillStyle = '#efe5f8';
    ctx.fillText(RLM + stat.label, cx, STAT_Y + 83, CARD_W - 22);
    ctx.restore();
  });
}

function drawTip(ctx, text) {
  const x = MARGIN;
  const width = W - MARGIN * 2;

  ctx.save();
  roundedRect(ctx, x, TIP_Y, width, TIP_H, 18);
  ctx.fillStyle = palette.tipFill;
  ctx.fill();
  ctx.strokeStyle = palette.tipEdge;
  ctx.lineWidth = 1.4;
  ctx.stroke();

  ctx.direction = 'rtl';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'alphabetic';
  ctx.font = '700 19px "Noto"';
  const label = 'نصيحة:';
  const labelWidth = measure(ctx, label);
  ctx.fillStyle = palette.goldLight;

  ctx.font = '500 18px "Noto"';
  ctx.fillStyle = '#f0e9ff';
  const right = x + width - 26;
  const firstWidth = right - labelWidth - 12 - (x + 22);
  const restWidth = right - (x + 22);

  // Greedy wrap: the first line has less room because of the label.
  const tokens = text.split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  let maxWidth = firstWidth;

  for (const token of tokens) {
    const candidate = line ? `${line} ${token}` : token;
    if (measure(ctx, candidate) <= maxWidth || !line) {
      line = candidate;
    } else {
      lines.push(line);
      line = token;
      maxWidth = restWidth;
    }
  }
  if (line) lines.push(line);

  const limited = lines.slice(0, 3);
  if (lines.length > 3) limited[2] += '…';

  const lineHeight = 25;
  const firstBaseline = TIP_Y + (TIP_H - limited.length * lineHeight) / 2 + 17;

  ctx.font = '700 19px "Noto"';
  ctx.fillStyle = palette.goldLight;
  ctx.fillText(RLM + label, right, firstBaseline);

  ctx.font = '500 18px "Noto"';
  ctx.fillStyle = '#f0e9ff';
  limited.forEach((row, index) => {
    const rightEdge = index === 0 ? right - labelWidth - 12 : right;
    ctx.fillText(RLM + row, rightEdge, firstBaseline + index * lineHeight);
  });
  ctx.restore();
}

function drawFooter(ctx, card) {
  ctx.save();
  ctx.textBaseline = 'alphabetic';
  ctx.font = '500 16px "Noto"';
  ctx.direction = 'rtl';
  ctx.textAlign = 'right';
  ctx.fillStyle = 'rgba(246, 214, 160, 0.78)';
  ctx.fillText(RLM + `دليل البرج · ${card.title}`, W - 60, 776);

  ctx.direction = 'ltr';
  ctx.textAlign = 'left';
  ctx.font = '600 16px "Inter"';
  ctx.fillStyle = 'rgba(246, 214, 160, 0.7)';
  ctx.fillText('11/10', 60, 776);

  ctx.fillStyle = 'rgba(246, 201, 107, 0.8)';
  diamond(ctx, W / 2, 770, 5);
  ctx.fill();
  ctx.restore();
}

function renderCard(card, seed) {
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  drawBackground(ctx, seed);
  drawChips(ctx, card.chips);
  drawHeader(ctx, card);
  card.steps.forEach((_, index) => drawStepCard(ctx, card, index));
  drawStats(ctx, card);
  drawTip(ctx, card.tip);
  drawFooter(ctx, card);
  return canvas.toBuffer('image/png');
}

mkdirSync(OUT_DIR, { recursive: true });
CARDS.forEach((card, index) => {
  const file = path.join(OUT_DIR, `guide-${card.key}.png`);
  writeFileSync(file, renderCard(card, index + 1));
  console.log(`wrote ${path.relative(root, file)}`);
});
