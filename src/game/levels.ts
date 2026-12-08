export type LevelKind = 'rail';
export type LevelTheme = 'asteroids' | 'city' | 'ice' | 'lava' | 'ruins' | 'acid';
export type BossKind = 'core' | 'warden' | 'sentinel' | 'skull';
export type BossPattern = 'retro';

export interface BossDef {
  name: string;
  kind: BossKind;
  hp: number;
  /** Visual scale of the boss model (final bosses are bigger). */
  scale: number;
  /** Emissive colour of the boss core. */
  core: number;
  /** The final skull uses its own retro movement/attack pattern. */
  pattern?: BossPattern;
  tagline?: string;
}

export interface LevelPalette {
  sky: number;
  fog: number;
  fogDensity: number;
  sun: number;
  sunIntensity: number;
  ambient: number;
  ambientIntensity: number;
  ring: number;
  ringGlow: number;
  rock: number;
  rockGlow: number;
  city: number;
  cityGlow: number;
}

export interface LevelDef {
  id: string;
  name: string;
  subtitle: string;
  description: string;
  kind: LevelKind;
  theme: LevelTheme;
  difficulty: 1 | 2 | 3 | 4;
  image: string;
  seedSalt: number;
  railLength: number;
  /** Five bosses per rail level, fought in order with rail interludes between them. */
  bosses: BossDef[];
  palette: LevelPalette;
  /** Training range: flat rail, curated targets and an in-game step-by-step guide. */
  tutorial?: boolean;
  /** Daily Game: modificadores sorteados por la semilla del día. */
  speedScale?: number;
  hazardScale?: number;
  densityScale?: number;
  scoreScale?: number;
  /** Metadatos del reto diario (mezcla de mundos y dificultad). */
  daily?: {
    dateKey: string;
    code: string;
    difficulty: string;
    difficultyId: string;
    mix: LevelTheme[];
    accent: string;
    accent2: string;
    scoreScale: number;
    hazardScale: number;
    speedScale: number;
    densityScale: number;
  };
}

const SPACE: LevelPalette = {
  sky: 0x05070f,
  fog: 0x05070f,
  fogDensity: 0.0045,
  sun: 0xbfd8ff,
  sunIntensity: 2.4,
  ambient: 0x4a5f88,
  ambientIntensity: 1.1,
  ring: 0x22d3ee,
  ringGlow: 0x0e7490,
  rock: 0x5a6478,
  rockGlow: 0x1b2233,
  city: 0x141a2a,
  cityGlow: 0x67e8f9,
};

const CITY_NIGHT: LevelPalette = {
  sky: 0x0a0716,
  fog: 0x120a22,
  fogDensity: 0.0042,
  sun: 0x9fb4ff,
  sunIntensity: 1.7,
  ambient: 0x46347a,
  ambientIntensity: 1.55,
  ring: 0x22d3ee,
  ringGlow: 0x0e7490,
  rock: 0x3a3550,
  rockGlow: 0x2a1b45,
  city: 0x1a1830,
  cityGlow: 0x67e8f9,
};

const ICE: LevelPalette = {
  sky: 0x071a28,
  fog: 0x0d3648,
  fogDensity: 0.0042,
  sun: 0xe6faff,
  sunIntensity: 3,
  ambient: 0x6f93b8,
  ambientIntensity: 1.3,
  ring: 0x9be7ff,
  ringGlow: 0x0e7490,
  rock: 0xbfe4f2,
  rockGlow: 0x1e3a5f,
  city: 0x22303f,
  cityGlow: 0x9be7ff,
};

const SANDSTONE: LevelPalette = {
  sky: 0xd9a468,
  fog: 0xc99a63,
  fogDensity: 0.0054,
  sun: 0xffd5a0,
  sunIntensity: 3.5,
  ambient: 0x9a7047,
  ambientIntensity: 1.35,
  ring: 0xffc46b,
  ringGlow: 0x8a4a12,
  rock: 0xb07b4a,
  rockGlow: 0x3a2412,
  city: 0xc99a63,
  cityGlow: 0xffc46b,
};

const LAVA: LevelPalette = {
  sky: 0x1a0702,
  fog: 0x2a0a03,
  fogDensity: 0.0062,
  sun: 0xff8a3d,
  sunIntensity: 3.6,
  ambient: 0x6b2410,
  ambientIntensity: 1.6,
  ring: 0xffa53d,
  ringGlow: 0xff5a00,
  rock: 0x2b1712,
  rockGlow: 0x7a1f05,
  city: 0x1f0b06,
  cityGlow: 0xff7a1f,
};

const ACID: LevelPalette = {
  sky: 0x03120a,
  fog: 0x07200f,
  fogDensity: 0.0064,
  sun: 0xc8ff9a,
  sunIntensity: 3.2,
  ambient: 0x3f7a3a,
  ambientIntensity: 1.65,
  ring: 0x9dff4d,
  ringGlow: 0x2f7a12,
  rock: 0x24331f,
  rockGlow: 0x2f7a12,
  city: 0x0d2416,
  cityGlow: 0x9dff4d,
};

export const LEVELS: LevelDef[] = [
  {
    id: 'tutorial',
    name: 'Tutorial',
    subtitle: 'Flight school · Test range',
    description:
      'Flat test range. Learn to aim, fire, chain rings, boost, roll, launch missiles and bring down your first boss, one step at a time.',
    kind: 'rail',
    theme: 'asteroids',
    difficulty: 1,
    image: '/maps/tutorial.svg',
    seedSalt: 0x7e57,
    railLength: 1500,
    tutorial: true,
    bosses: [
      {
        name: 'Training Core',
        kind: 'sentinel',
        hp: 900,
        scale: 0.92,
        core: 0x38e1ff,
        tagline: 'Practice target · avoid the bursts, hit the core',
      },
    ],
    palette: SPACE,
  },
  {
    id: 'kepler',
    name: 'Kepler Belt',
    subtitle: 'Sector-X · Rail phase',
    description:
      'Cross the asteroid belt, chain energy rings and bring down all five guardians on the way to the Overlord Core dome.',
    kind: 'rail',
    theme: 'asteroids',
    difficulty: 1,
    image: '/maps/space.jpg',
    seedSalt: 0,
    railLength: 3000,
    bosses: [
      { name: 'Wandering Core', kind: 'sentinel', hp: 520, scale: 0.85, core: 0x38e1ff },
      { name: 'Debris Warden', kind: 'core', hp: 680, scale: 0.95, core: 0xff6a00 },
      { name: 'Lane Devourer', kind: 'sentinel', hp: 840, scale: 1.05, core: 0xa3e635 },
      { name: 'Belt Scourge', kind: 'warden', hp: 1020, scale: 1.12, core: 0xff2d78 },
      { name: 'The Overlord Core', kind: 'core', hp: 1700, scale: 1.3, core: 0xff6a00 },
    ],
    palette: SPACE,
  },
  {
    id: 'neon',
    name: 'Neon Prime',
    subtitle: 'Orbital city · Rail phase',
    description:
      'Fly between skyscrapers and neon signs, clear the five districts and finish the Skyline Warden in the central district.',
    kind: 'rail',
    theme: 'city',
    difficulty: 2,
    image: '/maps/city.jpg',
    seedSalt: 0x51e5,
    railLength: 2600,
    bosses: [
      { name: 'PRIME-1 Patrol', kind: 'sentinel', hp: 560, scale: 0.85, core: 0x38e1ff },
      { name: 'PRIME-2 Siege Tower', kind: 'warden', hp: 730, scale: 0.95, core: 0xff2d78 },
      { name: 'District Queen', kind: 'core', hp: 900, scale: 1.05, core: 0xff6a00 },
      { name: 'Neon Hammer', kind: 'warden', hp: 1100, scale: 1.15, core: 0xa3e635 },
      { name: 'Skyline Warden', kind: 'warden', hp: 1820, scale: 1.28, core: 0xff2d78 },
    ],
    palette: CITY_NIGHT,
  },
  {
    id: 'ice',
    name: 'Ice Rings',
    subtitle: 'Glacial tunnel · Rail phase',
    description:
      'Descend through a glacier tunnel under the aurora, weave through ice ribs and defeat the five guardians on the way to the Cryo Core.',
    kind: 'rail',
    theme: 'ice',
    difficulty: 3,
    image: '/maps/ice.jpg',
    seedSalt: 0x1ce,
    railLength: 3200,
    bosses: [
      { name: 'Permafrost Heart', kind: 'sentinel', hp: 580, scale: 0.85, core: 0x7dd3fc },
      { name: 'Rift Guardian', kind: 'core', hp: 760, scale: 0.95, core: 0x38e1ff },
      { name: 'Aurora Queen', kind: 'sentinel', hp: 940, scale: 1.05, core: 0xa3e635 },
      { name: 'Cryogenic Colossus', kind: 'warden', hp: 1140, scale: 1.15, core: 0xff2d78 },
      { name: 'Cryo Core', kind: 'core', hp: 1900, scale: 1.3, core: 0x7dd3fc },
    ],
    palette: ICE,
  },
  {
    id: 'laval',
    name: 'Lava Falls',
    subtitle: 'Infernal corridor · Rail phase',
    description:
      'Descend through rivers of molten rock, avoid lava falls and defeat the five fire guardians on the way to the Blazing Core.',
    kind: 'rail',
    theme: 'lava',
    difficulty: 3,
    image: '/maps/lava.jpg',
    seedSalt: 0xdead,
    railLength: 3000,
    bosses: [
      { name: 'Cinder Spitter', kind: 'sentinel', hp: 580, scale: 0.85, core: 0xff4500 },
      { name: 'Magma Golem', kind: 'core', hp: 760, scale: 0.95, core: 0xff6600 },
      { name: 'Ash Wyrm', kind: 'sentinel', hp: 940, scale: 1.05, core: 0xffa500 },
      { name: 'Cinder King', kind: 'warden', hp: 1140, scale: 1.15, core: 0xffd700 },
      { name: 'Blazing Core', kind: 'core', hp: 1900, scale: 1.3, core: 0xff4500 },
    ],
    palette: LAVA,
  },
  {
    id: 'acid',
    name: 'Acid Rivers',
    subtitle: 'Toxic basin · Rail phase',
    description:
      'Skim rivers of glowing acid between black volcanic spires, burn through the toxic guardians and crack the Acid Heart at the bottom of the basin.',
    kind: 'rail',
    theme: 'acid',
    difficulty: 3,
    image: '/maps/acid.jpg',
    seedSalt: 0xac1d,
    railLength: 3100,
    bosses: [
      { name: 'Toxic Spitter', kind: 'sentinel', hp: 600, scale: 0.85, core: 0x9dff4d },
      { name: 'Sludge Golem', kind: 'core', hp: 780, scale: 0.95, core: 0x5cff2e },
      { name: 'Bog Wyrm', kind: 'sentinel', hp: 960, scale: 1.05, core: 0xa3ff00 },
      { name: 'Corrosion King', kind: 'warden', hp: 1160, scale: 1.15, core: 0x7dff5f },
      { name: 'The Acid Heart', kind: 'core', hp: 1950, scale: 1.32, core: 0x39ff14 },
    ],
    palette: ACID,
  },
  {
    id: 'oasis',
    name: 'Oasis',
    subtitle: 'Sandstone ruins · Rail phase',
    description:
      'Thread the broken colonnades of a sunken city, wake its stone guardians and face the five keepers of the last spring.',
    kind: 'rail',
    theme: 'ruins',
    difficulty: 2,
    image: '/maps/oasis.jpg',
    seedSalt: 0x0a51,
    railLength: 2900,
    bosses: [
      { name: 'Dune Sentinel', kind: 'sentinel', hp: 600, scale: 0.85, core: 0xffb347 },
      { name: 'Colonnade Warden', kind: 'warden', hp: 790, scale: 0.95, core: 0x8fdc6a },
      { name: 'Sunken Queen', kind: 'core', hp: 960, scale: 1.05, core: 0xffd166 },
      { name: 'Obelisk Colossus', kind: 'warden', hp: 1180, scale: 1.15, core: 0xff8a3d },
      { name: 'The Last Spring', kind: 'core', hp: 1950, scale: 1.32, core: 0x9be7a0 },
    ],
    palette: SANDSTONE,
  },
];

export function levelById(id: string): LevelDef {
  return LEVELS.find((l) => l.id === id) ?? LEVELS[0];
}
