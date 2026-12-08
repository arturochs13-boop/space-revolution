import {
  TROPHY_TEMPLATES,
  TROPHY_VICTORY_COPY,
  isTrophyLevelId,
  type TrophyLevelId,
} from './shared/trophy';

export interface RenderedTrophy {
  dataUrl: string;
  width: number;
  height: number;
}

const MONO = "'Consolas', 'Courier New', ui-monospace, monospace";
const SANS = "'Inter', 'Segoe UI', system-ui, sans-serif";

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Trophy template could not be loaded.'));
    image.src = src;
  });
}

function roundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.min(radius, height / 2, width / 2);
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

function spaced(ctx: CanvasRenderingContext2D, value: string): void {
  const withSpacing = ctx as CanvasRenderingContext2D & { letterSpacing?: string };
  if ('letterSpacing' in withSpacing) withSpacing.letterSpacing = '2px';
  ctx.fillText(value, 0, 0);
  if ('letterSpacing' in withSpacing) withSpacing.letterSpacing = '0px';
}

function fitFont(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  size: number,
  weight: number,
  family: string,
): number {
  let current = size;
  while (current > 11) {
    ctx.font = `${weight} ${current}px ${family}`;
    if (ctx.measureText(text).width <= maxWidth) break;
    current -= 1;
  }
  return current;
}

function cleanUsername(value: string): string {
  const name = value.trim().replace(/^u\//i, '');
  return name.slice(0, 24) || 'pilot';
}

function formatSeed(seed: number): string {
  return `#${(seed >>> 0).toString(16).toUpperCase().padStart(8, '0')}`;
}

/** Dark stat pill with an accent edge, used for the seed and score corners. */
function statChip(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  label: string,
  value: string,
  accent: string,
  align: 'left' | 'right',
): void {
  ctx.save();
  ctx.shadowColor = 'rgba(2, 6, 14, 0.72)';
  ctx.shadowBlur = 22;
  ctx.shadowOffsetY = 6;
  roundedRect(ctx, x, y, width, height, 10);
  const panel = ctx.createLinearGradient(x, y, x, y + height);
  panel.addColorStop(0, 'rgba(4, 10, 20, 0.86)');
  panel.addColorStop(1, 'rgba(2, 5, 12, 0.94)');
  ctx.fillStyle = panel;
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.strokeStyle = accent;
  ctx.globalAlpha = 0.7;
  ctx.lineWidth = 2;
  roundedRect(ctx, x + 1, y + 1, width - 2, height - 2, 9);
  ctx.stroke();
  ctx.restore();

  const pad = Math.round(height * 0.22);
  ctx.save();
  ctx.textAlign = align;
  ctx.textBaseline = 'alphabetic';
  const anchorX = align === 'left' ? x + pad : x + width - pad;
  const withSpacing = ctx as CanvasRenderingContext2D & { letterSpacing?: string };
  const labelSize = Math.max(10, Math.round(height * 0.17));
  ctx.font = `700 ${labelSize}px ${MONO}`;
  ctx.fillStyle = 'rgba(190, 214, 240, 0.82)';
  if ('letterSpacing' in withSpacing) withSpacing.letterSpacing = '2px';
  ctx.fillText(label, anchorX, y + pad + labelSize);
  if ('letterSpacing' in withSpacing) withSpacing.letterSpacing = '0px';

  const valueSize = fitFont(
    ctx,
    value,
    width - pad * 2,
    Math.round(height * 0.4),
    700,
    MONO,
  );
  ctx.font = `700 ${valueSize}px ${MONO}`;
  ctx.fillStyle = accent;
  ctx.shadowColor = accent;
  ctx.shadowBlur = 12;
  ctx.fillText(value, anchorX, y + height - pad);
  ctx.restore();
}

/**
 * Composites the authenticated Reddit name, the seed, the final score and the
 * victory line over the matching sector trophy. The plaque art is left
 * untouched; the personalised strip sits on the base below it so nothing is
 * clipped at any level.
 */
export async function renderTrophy(
  levelId: string,
  username: string,
  seed: number,
  score: number,
): Promise<RenderedTrophy> {
  const id: TrophyLevelId = isTrophyLevelId(levelId) ? levelId : 'kepler';
  const template = TROPHY_TEMPLATES[id];
  const image = await loadImage(template.src);
  const width = image.naturalWidth || 1408;
  const height = image.naturalHeight || 768;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This browser cannot render the trophy.');

  ctx.drawImage(image, 0, 0, width, height);

  const margin = Math.round(width * 0.04);
  const bannerW = width - margin * 2;
  const bannerH = Math.round(height * 0.115);
  const bannerX = margin;
  const bannerY = height - bannerH - Math.round(height * 0.014);
  const pad = Math.round(bannerH * 0.3);

  ctx.save();
  ctx.shadowColor = 'rgba(2, 6, 14, 0.72)';
  ctx.shadowBlur = 32;
  ctx.shadowOffsetY = 8;
  roundedRect(ctx, bannerX, bannerY, bannerW, bannerH, 14);
  const panel = ctx.createLinearGradient(bannerX, bannerY, bannerX, bannerY + bannerH);
  panel.addColorStop(0, 'rgba(4, 10, 20, 0.86)');
  panel.addColorStop(1, 'rgba(2, 5, 12, 0.94)');
  ctx.fillStyle = panel;
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.strokeStyle = template.accent;
  ctx.globalAlpha = 0.72;
  ctx.lineWidth = 2;
  roundedRect(ctx, bannerX + 1, bannerY + 1, bannerW - 2, bannerH - 2, 13);
  ctx.stroke();
  ctx.globalAlpha = 1;
  ctx.fillStyle = template.accent;
  ctx.fillRect(bannerX + 24, bannerY, bannerW - 48, 3);
  ctx.restore();

  // Small corner brackets give the strip the same arcade-panel feel as the plaques.
  ctx.save();
  ctx.strokeStyle = template.accent2;
  ctx.globalAlpha = 0.8;
  ctx.lineWidth = 3;
  const bracket = Math.round(bannerH * 0.2);
  for (const [bx, by, dx, dy] of [
    [bannerX, bannerY, 1, 1],
    [bannerX + bannerW, bannerY, -1, 1],
    [bannerX, bannerY + bannerH, 1, -1],
    [bannerX + bannerW, bannerY + bannerH, -1, -1],
  ] as const) {
    ctx.beginPath();
    ctx.moveTo(bx + dx * 2, by + dy * bracket);
    ctx.lineTo(bx + dx * 2, by + dy * 2);
    ctx.lineTo(bx + dx * bracket, by + dy * 2);
    ctx.stroke();
  }
  ctx.restore();

  const name = cleanUsername(username);
  const nameText = `u/${name}`;
  const labelY = bannerY + bannerH * 0.3;
  const nameY = bannerY + bannerH * 0.76;

  ctx.save();
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = 'rgba(190, 214, 240, 0.82)';
  ctx.font = `700 12px ${MONO}`;
  ctx.translate(bannerX + pad, labelY);
  spaced(ctx, 'REDDIT PILOT');
  ctx.restore();

  const nameSize = fitFont(
    ctx,
    nameText,
    bannerW * 0.4,
    Math.round(bannerH * 0.42),
    700,
    MONO,
  );
  ctx.save();
  ctx.textBaseline = 'alphabetic';
  ctx.font = `700 ${nameSize}px ${MONO}`;
  ctx.fillStyle = template.accent;
  ctx.shadowColor = template.accent;
  ctx.shadowBlur = 16;
  ctx.fillText(nameText, bannerX + pad, nameY);
  ctx.restore();

  const copySize = fitFont(
    ctx,
    TROPHY_VICTORY_COPY.toUpperCase(),
    bannerW * 0.54,
    Math.round(bannerH * 0.24),
    700,
    SANS,
  );
  ctx.save();
  ctx.textAlign = 'right';
  ctx.textBaseline = 'alphabetic';
  ctx.font = `700 ${copySize}px ${SANS}`;
  ctx.fillStyle = '#f3fbff';
  ctx.shadowColor = 'rgba(255, 255, 255, 0.3)';
  ctx.shadowBlur = 10;
  ctx.fillText(
    TROPHY_VICTORY_COPY.toUpperCase(),
    bannerX + bannerW - pad,
    bannerY + bannerH * 0.43,
  );
  ctx.shadowBlur = 0;
  ctx.fillStyle = template.accent2;
  ctx.font = `700 12px ${MONO}`;
  ctx.translate(bannerX + bannerW - pad, bannerY + bannerH * 0.77);
  spaced(ctx, `SECTOR-X // ${template.label.toUpperCase()}`);
  ctx.restore();

  // Seed top-left and final score top-right, matching the HUD chips in game.
  const chipMargin = margin;
  const chipH = Math.round(height * 0.095);
  const chipW = Math.round(width * 0.21);
  const chipY = chipMargin;
  statChip(
    ctx,
    chipMargin,
    chipY,
    chipW,
    chipH,
    'DAILY SEED',
    formatSeed(seed),
    template.accent2,
    'left',
  );
  statChip(
    ctx,
    width - chipMargin - chipW,
    chipY,
    chipW,
    chipH,
    'SCORE',
    score.toLocaleString('en-US'),
    template.accent,
    'right',
  );

  // JPEG keeps the 1408×768 upload small enough for a single serverless request
  // while remaining crisp at Reddit preview sizes.
  return {
    dataUrl: canvas.toDataURL('image/jpeg', 0.92),
    width,
    height,
  };
}
