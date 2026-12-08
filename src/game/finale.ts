/**
 * Final boss of every level: a flying skull themed after the sector.
 * It is fought in three phases (dome -> open retro arena -> bigger dome with
 * healing rings), handled in `game.ts`.
 */

export type SkullTheme = 'asteroids' | 'city' | 'ice' | 'lava' | 'ruins' | 'acid';

export interface SkullBossDef {
  name: string;
  hp: number;
  scale: number;
  /** Emissive colour of the weak point and the arena lighting. */
  core: number;
  tagline: string;
}

export const SKULL_BOSSES: Record<SkullTheme, SkullBossDef> = {
  asteroids: {
    name: 'Debris Skull',
    hp: 3900,
    scale: 1.3,
    core: 0xff6a00,
    tagline: 'Phase 1 dome · Phase 2 retro siege · Phase 3 greater dome',
  },
  city: {
    name: 'Neon Skull',
    hp: 4400,
    scale: 1.38,
    core: 0xff2d78,
    tagline: 'Phase 1 dome · Phase 2 retro siege · Phase 3 greater dome',
  },
  ice: {
    name: 'Glacial Skull',
    hp: 5000,
    scale: 1.46,
    core: 0x9be7ff,
    tagline: 'Phase 1 dome · Phase 2 retro siege · Phase 3 greater dome',
  },
  ruins: {
    name: 'Sandstone Skull',
    hp: 4800,
    scale: 1.42,
    core: 0xffc46b,
    tagline: 'Phase 1 dome · Phase 2 retro siege · Phase 3 greater dome',
  },
  lava: {
    name: 'Cinder Skull',
    hp: 5200,
    scale: 1.5,
    core: 0xff4500,
    tagline: 'Phase 1 dome · Phase 2 retro siege · Phase 3 greater dome',
  },
  acid: {
    name: 'Toxic Skull',
    hp: 5100,
    scale: 1.48,
    core: 0x9dff4d,
    tagline: 'Phase 1 dome · Phase 2 retro siege · Phase 3 greater dome',
  },
};

export function skullBossFor(theme: SkullTheme): SkullBossDef {
  return SKULL_BOSSES[theme];
}
