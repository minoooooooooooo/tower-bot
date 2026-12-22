import path from 'node:path';
import { AttachmentBuilder } from 'discord.js';
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
import { config, rootDir } from '../config.js';
import { formatNumber } from '../lib/activity-format.js';
import { zonedDate } from '../lib/dates.js';
import { COLORS as EMBED_COLORS, embed } from '../lib/embeds.js';
import { snapshotFields } from './economy.js';

/**
 * The monthly economy card: one PNG per report, never per member.
 *
 * Everything is drawn in English, left to right, with the same palette and
 * dimensions as before.
 */

const WIDTH = 1000;
const HEIGHT = 640;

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
const FONTS = ['Inter-Medium.otf', 'Inter-SemiBold.otf', 'Inter-ExtraBold.otf'];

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
function latinValue(ctx, value, x, baseline, { size = 34, color = COLORS.ink, maxWidth = 240, align = 'left' } = {}) {
  let px = size;

  ctx.save();
  ctx.textAlign = align;
  ctx.direction = 'ltr';
  ctx.fillStyle = color;

  for (;;) {
    ctx.font = `800 ${px}px Inter`;

    if (ctx.measureText(value).width <= maxWidth || px <= 16) break;

    px -= 2;
  }

  ctx.fillText(value, x, baseline);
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
 * Renders one card. `label` is the period label (for example "November 2026");
 * the footer date is the local day the window ended.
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
  latinText(ctx, 'THE TOWER · 11/10', 48, 52, { size: 16, weight: 600 });
  latinText(ctx, 'Economy Report', 48, 96, { size: 38, color: COLORS.ink, weight: 800 });
  if (label) latinText(ctx, label, 48, 126, { size: 20 });

  ctx.strokeStyle = COLORS.edge;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(48, 142);
  ctx.lineTo(952, 142);
  ctx.stroke();

  const columns = [48, 356, 664];
  const pad = 20;
  const row1 = 156;
  const row2 = 300;

  // Row 1 — the three headline numbers, left to right.
  tile(ctx, { x: columns[0], y: row1 });
  latinText(ctx, 'Circulating Supply', columns[0] + pad, row1 + 38, { size: 18 });
  latinValue(ctx, formatNumber(snapshot.circulating), columns[0] + pad, row1 + 98, { size: 40, maxWidth: 248 });

  tile(ctx, { x: columns[1], y: row1 });
  latinText(ctx, 'Minted', columns[1] + pad, row1 + 38, { size: 18 });
  latinValue(ctx, formatNumber(snapshot.minted), columns[1] + pad, row1 + 98, { size: 36, maxWidth: 248 });

  tile(ctx, { x: columns[2], y: row1 });
  latinText(ctx, 'Burned', columns[2] + pad, row1 + 38, { size: 18 });
  latinValue(ctx, formatNumber(snapshot.burned), columns[2] + pad, row1 + 98, { size: 36, maxWidth: 248 });

  // Row 2 — ratios and income.
  tile(ctx, { x: columns[0], y: row2 });
  latinText(ctx, 'Burn Ratio', columns[0] + pad, row2 + 38, { size: 18 });
  latinValue(ctx, percent(snapshot.burnRatio), columns[0] + pad, row2 + 92, {
    size: 34,
    color: burnColor(snapshot.burnRatio),
    maxWidth: 248,
  });

  const barWidth = 248;
  const barX = columns[0] + pad;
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

  tile(ctx, { x: columns[1], y: row2 });
  latinText(ctx, 'Top 10% Share', columns[1] + pad, row2 + 38, { size: 18 });
  latinValue(ctx, percent(snapshot.top10Share), columns[1] + pad, row2 + 96, { size: 34, maxWidth: 248 });

  tile(ctx, { x: columns[2], y: row2 });
  latinText(ctx, 'Median Weekly Income', columns[2] + pad, row2 + 38, { size: 18 });
  latinValue(ctx, decimal(snapshot.medianWeekly), columns[2] + pad, row2 + 96, { size: 34, maxWidth: 248 });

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
    { label: 'Median', value: formatNumber(snapshot.median) },
    { label: 'Members with Balance', value: formatNumber(snapshot.holders) },
    { label: 'Buyers', value: formatNumber(snapshot.buyers) },
    { label: 'Transfer Volume', value: formatNumber(snapshot.transferVolume) },
  ];

  cells.forEach((cell, index) => {
    const x = 68 + index * 226;

    latinText(ctx, cell.label, x, stripY + 44, { size: 16 });
    latinValue(ctx, cell.value, x, stripY + 94, { size: 30, maxWidth: 190 });
  });

  // Footer
  const ended = zonedDate(new Date(Number(snapshot.until) || Date.now()), timeZone ?? config.timezone);
  const stamp = `${ended.year}-${String(ended.month).padStart(2, '0')}-${String(ended.day).padStart(2, '0')}`;

  latinText(ctx, 'Monthly economy report · Public ledger', 952, 620, { size: 16, align: 'right' });
  latinText(ctx, stamp, 48, 620, { size: 16 });

  return canvas.toBuffer('image/png');
}

export const ECONOMY_CARD_NAME = 'economy.png';

/**
 * The message that carries the card. The embed repeats the same numbers with
 * the same one-line-per-metric layout, so the report is still readable while
 * the image loads (or if a client refuses to render it).
 */
export function economyReportPayload(snapshot, { label = '', timeZone = null } = {}) {
  const buffer = renderEconomyCard(snapshot, { label, timeZone });

  return {
    embeds: [
      embed({
        title: label ? `Economy Report · ${label}` : 'Tower Economy Report',
        fields: snapshotFields(snapshot),
        color: EMBED_COLORS.primary,
        image: `attachment://${ECONOMY_CARD_NAME}`,
        footer: '11/10 · Monthly economy report',
      }),
    ],
    files: [new AttachmentBuilder(buffer, { name: ECONOMY_CARD_NAME })],
  };
}
