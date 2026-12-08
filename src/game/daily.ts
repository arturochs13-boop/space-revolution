import * as THREE from 'three';
import { LEVELS, type BossDef, type LevelDef, type LevelPalette, type LevelTheme } from './levels';
import { dailySeed, mulberry32, utcDateKey } from './rng';

/**
 * Daily Game: un reto por día UTC. Todo el nivel (mundos mezclados, paleta,
 * dificultad, jefes) sale de `dailySeed(date)` con mulberry32, así que todos
 * los jugadores del mismo día juegan exactamente el mismo reto.
 */
export type DailyDifficultyId = 'rookie' | 'arcade' | 'veteran' | 'nightmare';

export interface DailyDifficulty {
  id: DailyDifficultyId;
  label: string;
  tagline: string;
  /** Barras de peligro dibujadas en la UI (1-4). */
  bars: 1 | 2 | 3 | 4;
  accent: string;
  speedScale: number;
  hazardScale: number;
  densityScale: number;
  scoreScale: number;
  bossHpScale: number;
}

export const DAILY_DIFFICULTIES: DailyDifficulty[] = [
  {
    id: 'rookie',
    label: 'Casual · Rookie',
    tagline: 'Slow lanes, loose hazards, generous score.',
    bars: 1,
    accent: '#67e8f9',
    speedScale: 0.9,
    hazardScale: 0.72,
    densityScale: 0.85,
    scoreScale: 1.15,
    bossHpScale: 0.85,
  },
  {
    id: 'arcade',
    label: 'Standard · Arcade',
    tagline: 'The everyday run: readable but never sleepy.',
    bars: 2,
    accent: '#a3e635',
    speedScale: 1,
    hazardScale: 1,
    densityScale: 1,
    scoreScale: 1,
    bossHpScale: 1,
  },
  {
    id: 'veteran',
    label: 'Hazardous · Veteran',
    tagline: 'Dense debris, fast lanes, hardened cores.',
    bars: 3,
    accent: '#ffa94d',
    speedScale: 1.1,
    hazardScale: 1.32,
    densityScale: 1.18,
    scoreScale: 1.35,
    bossHpScale: 1.18,
  },
  {
    id: 'nightmare',
    label: 'Nightmare · Overdrive',
    tagline: 'A hostile sky with no room for a second chance.',
    bars: 4,
    accent: '#ff4d6d',
    speedScale: 1.22,
    hazardScale: 1.65,
    densityScale: 1.38,
    scoreScale: 1.8,
    bossHpScale: 1.4,
  },
];

const HYBRID_SUFFIXES = [
  'Chimera',
  'Fracture',
  'Meltdown',
  'Static Bloom',
  'Halo Rift',
  'Ashglass',
  'Voltage Relic',
  'Neon Reliquary',
  'Echo Basin',
  'Paradox Gate',
];

const PALETTE_KEYS: (keyof LevelPalette)[] = [
  'sky',
  'fog',
  'sun',
  'ambient',
  'ring',
  'ringGlow',
  'rock',
  'rockGlow',
  'city',
  'cityGlow',
];

export interface DailyWorld {
  theme: LevelTheme;
  name: string;
  image: string;
}

export interface DailyChallenge {
  dateKey: string;
  seed: number;
  /** Código de semilla que se muestra en la UI, p. ej. 7A3FC91D. */
  code: string;
  difficulty: DailyDifficulty;
  worlds: DailyWorld[];
  title: string;
  subtitle: string;
  /** Colores temáticos del día para el editor de trofeo. */
  swatches: string[];
  accent: string;
  accent2: string;
  level: LevelDef;
}

interface DailyMeta {
  dateKey: string;
  code: string;
  difficulty: string;
  difficultyId: DailyDifficultyId;
  mix: LevelTheme[];
  accent: string;
  accent2: string;
  scoreScale: number;
  hazardScale: number;
  speedScale: number;
  densityScale: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function hex(value: number): string {
  return `#${(value >>> 0).toString(16).padStart(6, '0')}`;
}

/** Desplaza tono/saturación/luz de un color del juego. */
function shift(hexColor: number, hue: number, sat: number, light: number): number {
  const color = new THREE.Color(hexColor);
  const hsl = { h: 0, s: 0, l: 0 };
  color.getHSL(hsl);
  color.setHSL(
    (hsl.h + hue + 1) % 1,
    clamp(hsl.s * sat, 0, 1),
    clamp(hsl.l * light, 0.015, 0.97),
  );
  return color.getHex();
}

function worldFor(id: string): DailyWorld {
  const level = LEVELS.find((item) => item.id === id) ?? LEVELS[0];
  return { theme: level.theme, name: level.name, image: level.image };
}

/** Mezclador híbrido: paleta base + mutación cromática de la semilla. */
function hybridPalette(
  primary: LevelPalette,
  secondary: LevelPalette,
  rng: () => number,
): { palette: LevelPalette; accent: string; accent2: string; swatches: string[] } {
  const huePrimary = (rng() * 2 - 1) * 0.2;
  const hueSecondary = (rng() * 2 - 1) * 0.3;
  const saturation = 0.72 + rng() * 0.85;
  const lightness = 0.82 + rng() * 0.5;
  // Uno de cada seis días invierte la luminosidad: cielos claros con roca oscura.
  const inverted = rng() < 0.17;
  const flip = inverted ? 1 / clamp(lightness, 0.6, 1.5) : lightness;
  const fogDensity = clamp(primary.fogDensity * (0.82 + rng() * 0.55), 0.0025, 0.0098);

  const palette: LevelPalette = {
    sky: shift(primary.sky, huePrimary, saturation, flip),
    fog: shift(primary.fog, huePrimary * 0.8, saturation, flip),
    fogDensity,
    sun: shift(primary.sun, hueSecondary, saturation * 1.1, 0.9 + rng() * 0.35),
    sunIntensity: clamp(primary.sunIntensity * (0.78 + rng() * 0.5), 1.2, 4.6),
    ambient: shift(secondary.ambient, hueSecondary, saturation, 0.9 + rng() * 0.45),
    ambientIntensity: clamp(primary.ambientIntensity * (0.85 + rng() * 0.4), 0.6, 2.1),
    // El anillo toma el color del mundo invitado: el contraste raro del día.
    ring: shift(secondary.ring, hueSecondary, saturation * 1.18, 0.95 + rng() * 0.2),
    ringGlow: shift(secondary.ringGlow, hueSecondary, saturation, 0.95),
    rock: shift(secondary.rock, huePrimary, saturation * 0.85, inverted ? 0.55 : 0.78 + rng() * 0.4),
    rockGlow: shift(primary.rockGlow, huePrimary, saturation, 1),
    city: shift(primary.city, hueSecondary, saturation, flip),
    cityGlow: shift(secondary.cityGlow, hueSecondary, saturation * 1.2, 1.05),
  };

  if (rng() < 0.28) {
    // Día "glitch": el anillo y la roca intercambian familias cromáticas.
    const ring = palette.ring;
    palette.ring = palette.rockGlow;
    palette.rockGlow = ring;
  }

  const accent = hex(palette.ring);
  const accent2 = hex(palette.cityGlow);
  const swatches = [
    accent,
    accent2,
    hex(palette.sun),
    hex(palette.rock),
    hex(palette.fog),
    '#f8fbff',
    '#0a0f1c',
    '#ff4d6d',
  ];
  return { palette, accent, accent2, swatches };
}

/** Los jefes del día mezclan los guardianes de ambos mundos. */
function hybridBosses(
  primary: LevelDef,
  secondary: LevelDef,
  rng: () => number,
  hpScale: number,
): BossDef[] {
  const pool = [...primary.bosses, ...secondary.bosses];
  const bosses: BossDef[] = [];
  for (let i = 0; i < 5; i++) {
    const source = pool[Math.floor(rng() * pool.length) % pool.length];
    bosses.push({
      ...source,
      name: i === 4 ? `${primary.name} Overlord` : `${source.name} ${i + 1}`,
      hp: Math.round(source.hp * hpScale * (0.94 + rng() * 0.16)),
    });
  }
  bosses[4].scale = 1.32;
  bosses[4].tagline = `Daily final · ${primary.name} × ${secondary.name}`;
  return bosses;
}

/**
 * Construye el reto del día. La fecha se toma en UTC y el PRNG es mulberry32,
 * así que no hay ninguna llamada a Math.random() en todo el nivel.
 */
export function buildDailyChallenge(date: Date = new Date()): DailyChallenge {
  const dateKey = utcDateKey(date);
  const seed = dailySeed(date);
  const rng = mulberry32(seed);

  // Dos mundos distintos, en orden aleatorio.
  const pool = LEVELS.filter((level) => level.id !== 'tutorial');
  const firstIndex = Math.floor(rng() * pool.length) % pool.length;
  let secondIndex = Math.floor(rng() * (pool.length - 1)) % (pool.length - 1);
  if (secondIndex >= firstIndex) secondIndex += 1;
  const primary = pool[firstIndex];
  const secondary = pool[secondIndex];
  const worlds = [worldFor(primary.id), worldFor(secondary.id)];

  const difficulty =
    DAILY_DIFFICULTIES[Math.floor(rng() * DAILY_DIFFICULTIES.length) % DAILY_DIFFICULTIES.length];

  const { palette, accent, accent2, swatches } = hybridPalette(
    primary.palette,
    secondary.palette,
    rng,
  );

  const suffix = HYBRID_SUFFIXES[Math.floor(rng() * HYBRID_SUFFIXES.length) % HYBRID_SUFFIXES.length];
  const title = `${primary.name} × ${secondary.name}`;
  const subtitle = `Hybrid ${suffix} · ${difficulty.label}`;

  const speedScale = difficulty.speedScale * (0.95 + rng() * 0.1);
  const hazardScale = difficulty.hazardScale * (0.9 + rng() * 0.2);
  const densityScale = difficulty.densityScale * (0.92 + rng() * 0.16);
  const scoreScale = difficulty.scoreScale * (0.96 + rng() * 0.08);

  const meta: DailyMeta = {
    dateKey,
    code: seed.toString(16).toUpperCase().padStart(8, '0'),
    difficulty: difficulty.label,
    difficultyId: difficulty.id,
    mix: [primary.theme, secondary.theme],
    accent,
    accent2,
    scoreScale,
    hazardScale,
    speedScale,
    densityScale,
  };

  const level: LevelDef = {
    id: 'daily',
    name: `Daily · ${title}`,
    subtitle,
    description: `A one-off hybrid of ${primary.name} and ${secondary.name}. Seed ${meta.code} · ${difficulty.label}. The sky, hazards and guardians are reshuffled every 24 h (UTC).`,
    kind: 'rail',
    theme: primary.theme,
    difficulty: difficulty.bars,
    image: primary.image,
    // seedSalt 0 mantiene el seed de la partida igual al dailySeed mostrado.
    seedSalt: 0,
    railLength: 2600 + Math.floor(rng() * 900),
    bosses: hybridBosses(primary, secondary, rng, difficulty.bossHpScale),
    palette,
    speedScale,
    hazardScale,
    densityScale,
    scoreScale,
    daily: meta,
  };

  return {
    dateKey,
    seed,
    code: meta.code,
    difficulty,
    worlds,
    title,
    subtitle,
    swatches,
    accent,
    accent2,
    level,
  };
}

/** Colores válidos del reto para el editor de trofeo (hex CSS). */
export function dailySwatches(challenge: DailyChallenge): string[] {
  return Array.from(new Set(challenge.swatches)).slice(0, 10);
}
