/**
 * Trophy templates supplied for each sector. `sourcePath` keeps the exact
 * local asset the art was delivered as; `src` is the copy served by the app.
 */
export type TrophyLevelId = 'kepler' | 'neon' | 'ice' | 'laval' | 'oasis' | 'acid';

export interface TrophyTemplate {
  sourcePath: string;
  src: string;
  label: string;
  accent: string;
  accent2: string;
}

export const TROPHY_TEMPLATES: Record<TrophyLevelId, TrophyTemplate> = {
  oasis: {
    sourcePath: 'C:\\Users\\Hp\\Downloads\\Air_Break\\Oasis_Trophy.jpg',
    src: '/trophies/Oasis_Trophy.jpg',
    label: 'Oasis',
    accent: '#f4c76a',
    accent2: '#67e8f9',
  },
  laval: {
    sourcePath: 'C:\\Users\\Hp\\Downloads\\Air_Break\\Lava_Falls_Trophy.jpg',
    src: '/trophies/Lava_Falls_Trophy.jpg',
    label: 'Lava Falls',
    accent: '#ff8a3d',
    accent2: '#ffd166',
  },
  neon: {
    sourcePath: 'C:\\Users\\Hp\\Downloads\\Air_Break\\Neon_Prime_Trophy.jpg',
    src: '/trophies/Neon_Prime_Trophy.jpg',
    label: 'Neon Prime',
    accent: '#67e8f9',
    accent2: '#ff3fb4',
  },
  ice: {
    sourcePath: 'C:\\Users\\Hp\\Downloads\\Air_Break\\Ice_Rings_Trophy.jpg',
    src: '/trophies/Ice_Rings_Trophy.jpg',
    label: 'Ice Rings',
    accent: '#9be7ff',
    accent2: '#e0f7ff',
  },
  acid: {
    sourcePath: 'C:\\Users\\Hp\\Downloads\\Acid_Rivers_trophy.jpg',
    src: '/trophies/Acid_Rivers_Trophy.jpg',
    label: 'Acid Rivers',
    accent: '#9dff4d',
    accent2: '#39ff14',
  },
  kepler: {
    sourcePath: 'C:\\Users\\Hp\\Downloads\\Air_Break\\Kepler_Belt_Trophy.jpg',
    src: '/trophies/Kepler_Belt_Trophy.jpg',
    label: 'Kepler Belt',
    accent: '#c4b5fd',
    accent2: '#67e8f9',
  },
};

export const TROPHY_VICTORY_COPY = 'Victory claimed: you broke the sky';

export function isTrophyLevelId(value: string): value is TrophyLevelId {
  return Object.prototype.hasOwnProperty.call(TROPHY_TEMPLATES, value);
}
