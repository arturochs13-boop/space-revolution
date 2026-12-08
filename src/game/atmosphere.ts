import type { LevelTheme } from './levels';

export interface AtmospherePreset {
  exposure: number;
  background: number;
  fogColor: number;
  fogDensity: number;
  sunColor: number;
  sunIntensity: number;
  sunPosition: readonly [number, number, number];
  ambientColor: number;
  ambientIntensity: number;
  /** Strength of the shared RoomEnvironment reflection probe. */
  environmentIntensity: number;
  hemiSky: number;
  hemiGround: number;
  hemiIntensity: number;
  rimColor: number;
  rimIntensity: number;
  rimPosition: readonly [number, number, number];
  accentColor: number;
  accentIntensity: number;
  accentDistance: number;
  /** Offset from the ship for the local colour bounce. */
  accentOffset: readonly [number, number, number];
  bloomThreshold: number;
  bloomStrength: number;
  bloomRadius: number;
}

/**
 * One compact lighting/fog recipe per sector. The palette still owns prop and
 * ring colours; this preset owns the mood, so the flight visuals and the menu
 * share exactly the same atmosphere.
 */
export const ATMOSPHERES: Record<LevelTheme, AtmospherePreset> = {
  asteroids: {
    exposure: 1.1,
    background: 0x03050c,
    fogColor: 0x050812,
    fogDensity: 0.0038,
    sunColor: 0xdfeaff,
    sunIntensity: 3.1,
    sunPosition: [-42, 64, -36],
    ambientColor: 0x3f557d,
    ambientIntensity: 0.95,
    environmentIntensity: 0.72,
    hemiSky: 0x9fd8ff,
    hemiGround: 0x080d18,
    hemiIntensity: 0.55,
    rimColor: 0x67e8f9,
    rimIntensity: 1.15,
    rimPosition: [38, 10, -28],
    accentColor: 0x8b5cf6,
    accentIntensity: 0.55,
    accentDistance: 48,
    accentOffset: [-8, -4, -10],
    bloomThreshold: 0.86,
    bloomStrength: 1,
    bloomRadius: 0.44,
  },
  city: {
    exposure: 1.04,
    background: 0x090416,
    fogColor: 0x180a2c,
    fogDensity: 0.0054,
    sunColor: 0x8fa8ff,
    sunIntensity: 1.8,
    sunPosition: [-26, 38, -18],
    ambientColor: 0x4a2f86,
    ambientIntensity: 1.5,
    environmentIntensity: 0.6,
    hemiSky: 0x8b5cf6,
    hemiGround: 0x170822,
    hemiIntensity: 0.92,
    rimColor: 0xff3fb4,
    rimIntensity: 2.2,
    rimPosition: [34, 12, 26],
    accentColor: 0x9b5cff,
    accentIntensity: 1.15,
    accentDistance: 54,
    accentOffset: [9, 2, -12],
    bloomThreshold: 0.8,
    bloomStrength: 1.06,
    bloomRadius: 0.5,
  },
  ice: {
    exposure: 0.92,
    background: 0x020b12,
    fogColor: 0x07202b,
    // Enough depth to read the tunnel, without the white-out haze.
    fogDensity: 0.0031,
    sunColor: 0xd7f3ff,
    sunIntensity: 2.05,
    sunPosition: [32, 72, -24],
    ambientColor: 0x456a86,
    ambientIntensity: 0.72,
    environmentIntensity: 0.58,
    hemiSky: 0x8bc9e0,
    hemiGround: 0x061722,
    hemiIntensity: 0.5,
    rimColor: 0x5bb6d8,
    rimIntensity: 1.15,
    rimPosition: [-34, 16, 20],
    accentColor: 0x2588b3,
    accentIntensity: 0.5,
    accentDistance: 50,
    accentOffset: [-7, 1, -9],
    // Ice should catch light, not bloom into a white sheet.
    bloomThreshold: 1.04,
    bloomStrength: 0.46,
    bloomRadius: 0.28,
  },
  ruins: {
    // Golden-hour haze: the haze hides the draw distance and keeps the ancient
    // stone warm instead of grey.
    exposure: 1.02,
    background: 0xc98f55,
    fogColor: 0xd2a068,
    fogDensity: 0.0066,
    sunColor: 0xffd8a8,
    sunIntensity: 3.6,
    sunPosition: [-56, 74, -40],
    ambientColor: 0x9c7048,
    ambientIntensity: 1.25,
    environmentIntensity: 0.5,
    hemiSky: 0xffd9a8,
    hemiGround: 0x6b4a2c,
    hemiIntensity: 0.9,
    rimColor: 0xffb066,
    rimIntensity: 1.5,
    rimPosition: [42, 14, 24],
    accentColor: 0x7fb356,
    accentIntensity: 0.7,
    accentDistance: 52,
    accentOffset: [-9, -6, -12],
    bloomThreshold: 1.02,
    bloomStrength: 0.42,
    bloomRadius: 0.34,
  },
  lava: {
    exposure: 1.08,
    background: 0x170502,
    fogColor: 0x2a0b03,
    fogDensity: 0.0068,
    sunColor: 0xff8a3d,
    sunIntensity: 3.9,
    sunPosition: [24, 54, -22],
    ambientColor: 0x8a2f10,
    ambientIntensity: 1.55,
    environmentIntensity: 0.42,
    hemiSky: 0xff7a1f,
    hemiGround: 0x260802,
    hemiIntensity: 0.78,
    rimColor: 0xff3b1f,
    rimIntensity: 2.4,
    rimPosition: [-30, 8, 24],
    accentColor: 0xff5a00,
    accentIntensity: 1.8,
    accentDistance: 46,
    accentOffset: [5, -12, -18],
    bloomThreshold: 0.74,
    bloomStrength: 1.12,
    bloomRadius: 0.54,
  },
  acid: {
    // Poison-green haze over black basalt: the acids own the light.
    exposure: 1.06,
    background: 0x02110a,
    fogColor: 0x07230f,
    fogDensity: 0.0062,
    sunColor: 0xc8ff9a,
    sunIntensity: 3.2,
    sunPosition: [-30, 58, -26],
    ambientColor: 0x3f7a3a,
    ambientIntensity: 1.6,
    environmentIntensity: 0.44,
    hemiSky: 0x8dff5a,
    hemiGround: 0x04160b,
    hemiIntensity: 0.82,
    rimColor: 0x39ff14,
    rimIntensity: 2.2,
    rimPosition: [-34, 10, 22],
    accentColor: 0x5cff2e,
    accentIntensity: 1.5,
    accentDistance: 48,
    accentOffset: [6, -10, -16],
    bloomThreshold: 0.78,
    bloomStrength: 1.08,
    bloomRadius: 0.5,
  },
};

export function atmosphereFor(theme: LevelTheme): AtmospherePreset {
  return ATMOSPHERES[theme];
}
