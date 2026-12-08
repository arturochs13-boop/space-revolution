/**
 * Composición del trofeo dibujado por el jugador para el Daily Game.
 * El arte vive en un canvas aparte; aquí se le añade el marco, el nombre de
 * Reddit, la fecha, la semilla, la dificultad y el puntaje antes de exportar.
 */

export interface DailyTrophyMeta {
  username: string;
  dateKey: string;
  code: string;
  difficulty: string;
  score: number;
  accent: string;
  accent2: string;
  swatches: string[];
}

export interface ComposedTrophy {
  dataUrl: string;
  width: number;
  height: number;
}

const MONO = "'Consolas', 'Courier New', ui-monospace, monospace";
const SANS = "'Inter', 'Segoe UI', system-ui, sans-serif";

/** El lienzo solo cuenta si tiene tinta suficiente, no un píxel perdido. */
export function canvasHasInk(canvas: HTMLCanvasElement, minimum = 160): boolean {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return false;
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  let painted = 0;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] > 14) {
      painted += 1;
      if (painted >= minimum) return true;
    }
  }
  return false;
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

function fitFont(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  size: number,
  weight: number,
  family: string,
): number {
  let current = size;
  while (current > 12) {
    ctx.font = `${weight} ${current}px ${family}`;
    if (ctx.measureText(text).width <= maxWidth) break;
    current -= 1;
  }
  return current;
}

function spacedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  spacing: string,
): void {
  const withSpacing = ctx as CanvasRenderingContext2D & { letterSpacing?: string };
  const supported = 'letterSpacing' in withSpacing;
  if (supported) withSpacing.letterSpacing = spacing;
  ctx.fillText(text, x, y);
  if (supported) withSpacing.letterSpacing = '0px';
}

function cleanUsername(value: string): string {
  return value.trim().replace(/^u\//i, '').slice(0, 24) || 'pilot';
}

function withAlpha(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const r = parseInt(full.slice(0, 2), 16) || 0;
  const g = parseInt(full.slice(2, 4), 16) || 0;
  const b = parseInt(full.slice(4, 6), 16) || 0;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * Dibuja el marco del trofeo y el sello de identidad alrededor del arte del
 * jugador. El arte nunca se tapa: el marco queda en los márgenes.
 */
export function composeDailyTrophy(
  art: HTMLCanvasElement,
  meta: DailyTrophyMeta,
): ComposedTrophy {
  const width = 1200;
  const height = 820;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This browser cannot compose the trophy.');

  // Fondo: dos focos de color del día sobre tinta profunda.
  const background = ctx.createLinearGradient(0, 0, width, height);
  background.addColorStop(0, '#050a14');
  background.addColorStop(0.55, '#080f1d');
  background.addColorStop(1, '#04060d');
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, width, height);

  const halo = ctx.createRadialGradient(width * 0.22, 80, 20, width * 0.22, 80, 640);
  halo.addColorStop(0, withAlpha(meta.accent, 0.3));
  halo.addColorStop(1, withAlpha(meta.accent, 0));
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, width, height);

  const halo2 = ctx.createRadialGradient(width * 0.84, height * 0.88, 20, width * 0.84, height * 0.88, 560);
  halo2.addColorStop(0, withAlpha(meta.accent2, 0.22));
  halo2.addColorStop(1, withAlpha(meta.accent2, 0));
  ctx.fillStyle = halo2;
  ctx.fillRect(0, 0, width, height);

  // Cabecera.
  ctx.save();
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#f4fbff';
  ctx.font = `800 34px ${SANS}`;
  spacedText(ctx, 'SPACE REVOLUTION', 48, 62, '3px');
  ctx.fillStyle = meta.accent;
  ctx.font = `700 15px ${MONO}`;
  spacedText(ctx, 'DAILY TROPHY', 48, 90, '4px');
  ctx.restore();

  // Insignia de la fecha, arriba a la derecha.
  ctx.save();
  ctx.textAlign = 'right';
  ctx.fillStyle = '#f4fbff';
  ctx.font = `700 24px ${MONO}`;
  ctx.fillText(meta.dateKey, width - 48, 60);
  ctx.fillStyle = 'rgba(190, 214, 240, 0.78)';
  ctx.font = `700 15px ${MONO}`;
  spacedText(ctx, `SEED #${meta.code} · ${meta.difficulty.toUpperCase()}`, width - 48, 88, '2px');
  ctx.restore();

  // Marco del dibujo: el arte se escala manteniendo su proporción.
  const frameX = 48;
  const frameY = 122;
  const frameW = width - frameX * 2;
  const frameH = 556;
  ctx.save();
  ctx.shadowColor = withAlpha(meta.accent, 0.5);
  ctx.shadowBlur = 32;
  roundedRect(ctx, frameX, frameY, frameW, frameH, 18);
  ctx.fillStyle = '#020610';
  ctx.fill();
  ctx.restore();

  const artRatio = art.width / Math.max(1, art.height);
  let drawW = frameW - 16;
  let drawH = drawW / artRatio;
  if (drawH > frameH - 16) {
    drawH = frameH - 16;
    drawW = drawH * artRatio;
  }
  const drawX = frameX + (frameW - drawW) / 2;
  const drawY = frameY + (frameH - drawH) / 2;

  // Retícula tenue para que un dibujo oscuro siga leyéndose.
  ctx.save();
  ctx.beginPath();
  roundedRect(ctx, drawX, drawY, drawW, drawH, 10);
  ctx.clip();
  ctx.strokeStyle = 'rgba(120, 160, 210, 0.09)';
  ctx.lineWidth = 1;
  for (let gx = 0; gx < drawW; gx += 36) {
    ctx.beginPath();
    ctx.moveTo(drawX + gx, drawY);
    ctx.lineTo(drawX + gx, drawY + drawH);
    ctx.stroke();
  }
  for (let gy = 0; gy < drawH; gy += 36) {
    ctx.beginPath();
    ctx.moveTo(drawX, drawY + gy);
    ctx.lineTo(drawX + drawW, drawY + gy);
    ctx.stroke();
  }
  ctx.restore();

  ctx.drawImage(art, drawX, drawY, drawW, drawH);

  // Bordes y esquinas del marco.
  ctx.save();
  ctx.strokeStyle = withAlpha(meta.accent, 0.85);
  ctx.lineWidth = 2;
  roundedRect(ctx, frameX + 1, frameY + 1, frameW - 2, frameH - 2, 17);
  ctx.stroke();

  ctx.strokeStyle = meta.accent2;
  ctx.globalAlpha = 0.85;
  ctx.lineWidth = 4;
  const bracket = 26;
  for (const [bx, by, dx, dy] of [
    [frameX, frameY, 1, 1],
    [frameX + frameW, frameY, -1, 1],
    [frameX, frameY + frameH, 1, -1],
    [frameX + frameW, frameY + frameH, -1, -1],
  ] as const) {
    ctx.beginPath();
    ctx.moveTo(bx + dx * 2, by + dy * bracket);
    ctx.lineTo(bx + dx * 2, by + dy * 2);
    ctx.lineTo(bx + dx * bracket, by + dy * 2);
    ctx.stroke();
  }
  ctx.restore();

  // Pie con el sello de identidad.
  const footY = frameY + frameH + 26;
  const footH = 86;
  ctx.save();
  roundedRect(ctx, frameX, footY, frameW, footH, 14);
  ctx.fillStyle = 'rgba(3, 8, 16, 0.9)';
  ctx.fill();
  ctx.strokeStyle = withAlpha(meta.accent, 0.55);
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.restore();

  const name = `u/${cleanUsername(meta.username)}`;
  const nameSize = fitFont(ctx, name, frameW * 0.34, 30, 800, MONO);
  ctx.save();
  ctx.textBaseline = 'alphabetic';
  ctx.font = `800 ${nameSize}px ${MONO}`;
  ctx.fillStyle = meta.accent;
  ctx.shadowColor = meta.accent;
  ctx.shadowBlur = 14;
  ctx.fillText(name, frameX + 26, footY + footH * 0.62);
  ctx.restore();

  ctx.save();
  ctx.textAlign = 'right';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#f4fbff';
  ctx.font = `800 28px ${MONO}`;
  ctx.fillText(meta.score.toLocaleString('en-US'), frameX + frameW - 26, footY + footH * 0.58);
  ctx.fillStyle = 'rgba(190, 214, 240, 0.75)';
  ctx.font = `700 13px ${MONO}`;
  spacedText(
    ctx,
    `DAILY ${meta.dateKey} · ${meta.difficulty.toUpperCase()}`,
    frameX + frameW - 26,
    footY + footH * 0.82,
    '2px',
  );
  ctx.restore();

  ctx.save();
  ctx.textAlign = 'center';
  ctx.fillStyle = 'rgba(160, 190, 225, 0.6)';
  ctx.font = `700 12px ${MONO}`;
  spacedText(ctx, 'DRAWN BY THE PILOT · SPACE REVOLUTION', frameX + frameW / 2, footY + footH + 30, '3px');
  ctx.restore();

  return {
    dataUrl: canvas.toDataURL('image/png'),
    width,
    height,
  };
}
