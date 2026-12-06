import path from 'node:path';
import { AttachmentBuilder } from 'discord.js';
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
import { config, rootDir } from '../config.js';
import { formatNumber } from '../lib/activity-format.js';
import { zonedDate } from '../lib/dates.js';
import { COLORS as EMBED_COLORS, embed } from '../lib/embeds.js';

/**
 * The monthly economy card: one PNG per report, never per member.
 *
 * Arabic is shaped by Skia, so the only thing this file adds is the RLM anchor
 * and right alignment used by the profile card. Pure-Arabic labels and
 * pure-Latin numbers are drawn separately on purpose: a mixed string would
 * depend on bidi ordering, which looks different in every renderer.
 */

const WIDTH = 1000;
const HEIGHT = 640;

const RLM = '\u200F';
const ARABIC = /[\u0600-\u06ff\u0750-\u077f\u08a0-\u08ff]/;

const COLORS = {
  bg: '#0b0f16',
  bgTop: '#151d2e',
  panel: '#121a27',
  edge: '#1e293b',
  ink: '#f2f5fa',
  muted: '#8b97ad',
  accent: '#5865f2',
  gold: '#f0b232',
  good: '#57f287',
  bad: '#ed4245',
};

const FONT_DIR = path.join(rootDir, 'assets', 'profile', 'fonts');
const FONTS = ['Inter-Medium.otf', 'Inter-SemiBold.otf', 'Inter-ExtraBold.otf', 'NotoSansArabic.ttf'];

for (const file of FONTS) {
  try {
    GlobalFonts.registerFromPath(path.join(FONT_DIR, file));
  } catch {
    // A missing font must not stop the report: Skia falls back to its default.
  }
}

function roundedRect(ctx, x, y, width, height, radius) {
  const r = Math.min(radius, width / 2, height / 2);

  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function arabicLabel(ctx, value, right, baseline, { size = 20, color = COLORS.muted } = {}) {
  ctx.save();
  ctx.font = `600 ${size}px "Noto Sans Arabic"`;
  ctx.fillStyle = color;
  ctx.textAlign = 'right';
  ctx.direction = 'rtl';
  ctx.fillText(`${RLM}${value}`, right, baseline);
  ctx.restore();
}

function latinText(ctx, value, x, baseline, { size = 18, color = COLORS.muted, align = 'left', weight = 600 } = {}) {
  ctx.save();
  ctx.font = `${weight} ${size}px Inter`;
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.direction = 'ltr';
  ctx.fillText(value, x, baseline);
  ctx.restore();
}

/** Large numbers shrink until they fit their tile instead of overlapping. */
function latinValue(ctx, value, right, baseline, { size = 34, color = COLORS.ink, maxWidth = 240 } = {}) {
  let px = size;

  ctx.save();
  ctx.textAlign = 'right';
  ctx.direction = 'ltr';
  ctx.fillStyle = color;

  for (;;) {
    ctx.font = `800 ${px}px Inter`;

    if (ctx.measureText(value).width <= maxWidth || px <= 16) break;

    px -= 2;
  }

  ctx.fillText(value, right, baseline);
  ctx.restore();
}

function percent(value, digits = 0) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';

  return `${(Number(value) * 100).toFixed(digits)}%`;
}

function decimal(value) {
  const number = Number(value) || 0;

  return number.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

function tile(ctx, { x, y, width = 288, height = 132 }) {
  ctx.save();
  roundedRect(ctx, x, y, width, height, 18);
  ctx.fillStyle = COLORS.panel;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = COLORS.edge;
  ctx.stroke();
  ctx.restore();
}

function burnColor(ratio) {
  if (ratio === null || ratio === undefined) return COLORS.muted;
  if (ratio >= 0.7) return COLORS.good;
  if (ratio >= 0.4) return COLORS.gold;
  return COLORS.bad;
}

/**
 * Renders one card. `label` is the Arabic period label ("نوفمبر 2026"); the
 * footer date is the local day the window ended.
 */
export function renderEconomyCard(snapshot, { label = '', timeZone = null } = {}) {
  const canvas = createCanvas(WIDTH, HEIGHT);
  const ctx = canvas.getContext('2d');

  // Background: a soft band at the top keeps the header readable.
  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);

  const gradient = ctx.createLinearGradient(0, 0, 0, 240);
  gradient.addColorStop(0, COLORS.bgTop);
  gradient.addColorStop(1, COLORS.bg);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, WIDTH, 240);

  ctx.fillStyle = COLORS.accent;
  ctx.fillRect(0, 0, WIDTH, 4);

  // Header
  latinText(ctx, 'THE TOWER · 11/10', 48, 74, { size: 18, weight: 600 });
  arabicLabel(ctx, 'نشرة البرج الاقتصادية', 952, 78, { size: 38, color: COLORS.ink });
  arabicLabel(ctx, label, 952, 118, { size: 22 });

  ctx.strokeStyle = COLORS.edge;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(48, 138);
  ctx.lineTo(952, 138);
  ctx.stroke();

  const right = 952;
  const mid = 664;
  const third = 356;
  const left = 48;
  const row1 = 156;
  const row2 = 300;

  // Row 1 — the three headline numbers, read right to left.
  tile(ctx, { x: mid, y: row1 });
  arabicLabel(ctx, 'العملة المتداولة', 932, row1 + 40);
  latinValue(ctx, formatNumber(snapshot.circulating), 932, row1 + 96, { size: 40, maxWidth: 250 });

  tile(ctx, { x: third, y: row1 });
  arabicLabel(ctx, 'المطبوع', 624, row1 + 40);
  latinValue(ctx, formatNumber(snapshot.minted), 624, row1 + 96, { size: 36, maxWidth: 250 });

  tile(ctx, { x: left, y: row1 });
  arabicLabel(ctx, 'المحروق', 316, row1 + 40);
  latinValue(ctx, formatNumber(snapshot.burned), 316, row1 + 96, { size: 36, maxWidth: 250 });

  // Row 2 — ratios and income.
  tile(ctx, { x: mid, y: row2 });
  arabicLabel(ctx, 'نسبة الحرق', 932, row2 + 40);
  latinValue(ctx, percent(snapshot.burnRatio), 932, row2 + 92, {
    size: 34,
    color: burnColor(snapshot.burnRatio),
    maxWidth: 250,
  });

  const barWidth = 248;
  const barX = 932 - barWidth;
  const barY = row2 + 104;
  const ratio = Math.max(0, Math.min(1, Number(snapshot.burnRatio) || 0));

  ctx.save();
  roundedRect(ctx, barX, barY, barWidth, 10, 5);
  ctx.fillStyle = '#1b2434';
  ctx.fill();

  if (ratio > 0) {
    roundedRect(ctx, barX, barY, Math.max(6, barWidth * ratio), 10, 5);
    ctx.fillStyle = burnColor(snapshot.burnRatio);
    ctx.fill();
  }
  ctx.restore();

  tile(ctx, { x: third, y: row2 });
  arabicLabel(ctx, 'أغنى 10%', 624, row2 + 40);
  latinValue(ctx, percent(snapshot.top10Share), 624, row2 + 96, { size: 34, maxWidth: 250 });

  tile(ctx, { x: left, y: row2 });
  arabicLabel(ctx, 'دخل الأسبوع الوسيط', 316, row2 + 40);
  latinValue(ctx, decimal(snapshot.medianWeekly), 316, row2 + 96, { size: 34, maxWidth: 250 });

  // Bottom strip — the supporting cast.
  const stripY = 452;
  const stripHeight = 132;

  ctx.save();
  roundedRect(ctx, 48, stripY, 904, stripHeight, 18);
  ctx.fillStyle = COLORS.panel;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = COLORS.edge;
  ctx.stroke();
  ctx.restore();

  const cells = [
    { right: 932, label: 'الوسيط', value: formatNumber(snapshot.median) },
    { right: 718, label: 'أعضاء برصيد', value: formatNumber(snapshot.holders) },
    { right: 504, label: 'مشترون', value: formatNumber(snapshot.buyers) },
    { right: 290, label: 'تحويلات', value: formatNumber(snapshot.transferVolume) },
  ];

  for (const cell of cells) {
    arabicLabel(ctx, cell.label, cell.right, stripY + 44, { size: 19 });
    latinValue(ctx, cell.value, cell.right, stripY + 94, { size: 30, maxWidth: 200 });
  }

  // Footer
  const ended = zonedDate(new Date(Number(snapshot.until) || Date.now()), timeZone ?? config.timezone);
  const stamp = `${ended.year}-${String(ended.month).padStart(2, '0')}-${String(ended.day).padStart(2, '0')}`;

  arabicLabel(ctx, 'نشرة اقتصادية شهرية · سجل علني', 952, 620, { size: 16 });
  latinText(ctx, stamp, 48, 620, { size: 16 });

  return canvas.toBuffer('image/png');
}

export const ECONOMY_CARD_NAME = 'economy.png';

/**
 * The message that carries the card. The embed repeats the three numbers a
 * reader checks first, so the report is still useful while the image loads (or
 * if a client refuses to render it).
 */
export function economyReportPayload(snapshot, { label = '', timeZone = null } = {}) {
  const buffer = renderEconomyCard(snapshot, { label, timeZone });
  const notes = snapshot.notes?.length
    ? snapshot.notes.map((note) => `• ${note}`).join('\n')
    : 'كل المؤشرات داخل النطاق المستهدف.';

  return {
    embeds: [
      embed({
        title: label ? `نشرة ${label}` : 'نشرة البرج الاقتصادية',
        description: notes,
        fields: [
          { name: 'المتداول', value: `**${formatNumber(snapshot.circulating)}**`, inline: true },
          { name: 'المطبوع', value: `**${formatNumber(snapshot.minted)}**`, inline: true },
          { name: 'المحروق', value: `**${formatNumber(snapshot.burned)}**`, inline: true },
        ],
        color: EMBED_COLORS.primary,
        image: `attachment://${ECONOMY_CARD_NAME}`,
        footer: '11/10 · التقرير الاقتصادي الشهري',
      }),
    ],
    files: [new AttachmentBuilder(buffer, { name: ECONOMY_CARD_NAME })],
  };
}
