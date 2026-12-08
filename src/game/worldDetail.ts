import * as THREE from 'three';
import { createNoise3D } from 'simplex-noise';
import { mulberry32 } from './rng';

/**
 * Shared procedural surface detail for the flight sectors.
 *
 * Everything here is generated once and reused across every level, asteroid
 * instance and ship run. The textures are deliberately small (256/512 px) so
 * PBR detail stays cheap enough for the 60 FPS budget, and they are disposed
 * centrally when the game unmounts.
 */
export interface WorldDetailMaps {
  asteroidMap: THREE.CanvasTexture;
  asteroidNormal: THREE.CanvasTexture;
  asteroidRoughness: THREE.CanvasTexture;
  iceMap: THREE.CanvasTexture;
  iceNormal: THREE.CanvasTexture;
  iceRoughness: THREE.CanvasTexture;
  lavaMap: THREE.CanvasTexture;
  lavaNormal: THREE.CanvasTexture;
  lavaRoughness: THREE.CanvasTexture;
  lavaFlow: THREE.CanvasTexture;
  lavaCracks: THREE.CanvasTexture;
  /** Poison-green albedo, river and glow fields for the Acid Rivers sector. */
  acidMap: THREE.CanvasTexture;
  acidFlow: THREE.CanvasTexture;
  acidCracks: THREE.CanvasTexture;
  sandstoneMap: THREE.CanvasTexture;
  sandstoneNormal: THREE.CanvasTexture;
  /** Travertine blocks and arena sand for the online Colosseum. */
  marbleMap: THREE.CanvasTexture;
  marbleNormal: THREE.CanvasTexture;
  arenaSandMap: THREE.CanvasTexture;
  arenaSandNormal: THREE.CanvasTexture;
}

const TEXTURE_SIZE = 256;
/** Ice, lava and their relief maps share this resolution. */
const LAVA_SIZE = 512;
const ICE_SIZE = 512;

let maps: WorldDetailMaps | null = null;
let asteroidGeometries: THREE.BufferGeometry[] | null = null;

function makeCanvas(size = TEXTURE_SIZE): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  return canvas;
}

function makeTexture(
  canvas: HTMLCanvasElement,
  repeat: number,
  colorSpace: THREE.ColorSpace = THREE.NoColorSpace,
): THREE.CanvasTexture {
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(repeat, repeat);
  texture.colorSpace = colorSpace;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

/** Periodic value noise, cheap enough to bake a handful of tileable maps. */
function makeValueNoise(seed: number, cells: number): (x: number, y: number) => number {
  const rand = mulberry32(seed);
  const grid = new Float32Array(cells * cells);
  for (let i = 0; i < grid.length; i++) grid[i] = rand();
  const smooth = (t: number): number => t * t * (3 - 2 * t);
  return (x: number, y: number): number => {
    const gx = x * cells;
    const gy = y * cells;
    const x0 = Math.floor(gx) % cells;
    const y0 = Math.floor(gy) % cells;
    const x1 = (x0 + 1) % cells;
    const y1 = (y0 + 1) % cells;
    const tx = smooth(gx - Math.floor(gx));
    const ty = smooth(gy - Math.floor(gy));
    const a = grid[y0 * cells + x0];
    const b = grid[y0 * cells + x1];
    const c = grid[y1 * cells + x0];
    const d = grid[y1 * cells + x1];
    return (a + (b - a) * tx) * (1 - ty) + (c + (d - c) * tx) * ty;
  };
}

function fractalNoise(
  fns: Array<(x: number, y: number) => number>,
  x: number,
  y: number,
): number {
  let value = 0;
  let amplitude = 0.58;
  let total = 0;
  for (const fn of fns) {
    value += fn(x, y) * amplitude;
    total += amplitude;
    amplitude *= 0.5;
  }
  return total > 0 ? value / total : 0;
}

function buildAsteroidMap(): THREE.CanvasTexture {
  const canvas = makeCanvas();
  const ctx = canvas.getContext('2d');
  if (!ctx) return makeTexture(canvas, 1.8);
  const rand = mulberry32(0xa57e01d);
  const image = ctx.createImageData(TEXTURE_SIZE, TEXTURE_SIZE);
  const fns = [
    makeValueNoise(0x2211, 7),
    makeValueNoise(0x3322, 19),
    makeValueNoise(0x4433, 47),
    makeValueNoise(0x5544, 97),
  ];
  const gritFn = makeValueNoise(0x6655, 149);
  for (let y = 0; y < TEXTURE_SIZE; y++) {
    for (let x = 0; x < TEXTURE_SIZE; x++) {
      const n = fractalNoise(fns, x / TEXTURE_SIZE, y / TEXTURE_SIZE);
      const grit = gritFn(x / TEXTURE_SIZE, y / TEXTURE_SIZE);
      // Narrow ridged valleys read as fractures in cooled basalt.
      const fracture = Math.pow(1 - Math.abs(n * 2 - 1), 9);
      const value = THREE.MathUtils.clamp(
        78 + (n - 0.5) * 92 + (grit - 0.5) * 42 - fracture * 34 + (rand() * 2 - 1) * 9,
        22,
        194,
      );
      const i = (y * TEXTURE_SIZE + x) * 4;
      // Neutral stone: no red, blue or cyan mineral tint baked in.
      image.data[i] = value * 0.985;
      image.data[i + 1] = value;
      image.data[i + 2] = value * 1.015;
      image.data[i + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);

  // Impact pits: dark bowl, compressed rim, then a faint dusty ejecta ring.
  for (let i = 0; i < 44; i++) {
    const x = rand() * TEXTURE_SIZE;
    const y = rand() * TEXTURE_SIZE;
    const radius = 3 + rand() * 18;
    const gradient = ctx.createRadialGradient(x, y, radius * 0.08, x, y, radius);
    gradient.addColorStop(0, 'rgba(8, 9, 10, 0.78)');
    gradient.addColorStop(0.58, 'rgba(28, 29, 30, 0.45)');
    gradient.addColorStop(0.84, 'rgba(96, 96, 94, 0.22)');
    gradient.addColorStop(1, 'rgba(155, 154, 150, 0.09)');
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
  }

  // Hairline fractures wander across the surface between the craters.
  ctx.lineCap = 'round';
  for (let i = 0; i < 26; i++) {
    let x = rand() * TEXTURE_SIZE;
    let y = rand() * TEXTURE_SIZE;
    ctx.strokeStyle = `rgba(9, 10, 11, ${0.18 + rand() * 0.3})`;
    ctx.lineWidth = 0.5 + rand() * 1.3;
    ctx.beginPath();
    ctx.moveTo(x, y);
    for (let step = 0; step < 4; step++) {
      x += (rand() * 2 - 1) * 18;
      y += (rand() * 2 - 1) * 26;
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  // Neutral mineral flecks and vesicles, never coloured gems.
  for (let i = 0; i < 90; i++) {
    const x = rand() * TEXTURE_SIZE;
    const y = rand() * TEXTURE_SIZE;
    const r = 0.4 + rand() * 1.7;
    const light = rand() < 0.42;
    ctx.fillStyle = light
      ? `rgba(185, 184, 178, ${0.12 + rand() * 0.2})`
      : `rgba(12, 13, 14, ${0.14 + rand() * 0.26})`;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  return makeTexture(canvas, 1.8, THREE.SRGBColorSpace);
}

function buildAsteroidHeightCanvas(): HTMLCanvasElement {
  const canvas = makeCanvas();
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;
  const image = ctx.createImageData(TEXTURE_SIZE, TEXTURE_SIZE);
  const rand = mulberry32(0xb00c0de);
  const fns = [
    makeValueNoise(0x5511, 11),
    makeValueNoise(0x6622, 29),
    makeValueNoise(0x7733, 71),
    makeValueNoise(0x8844, 131),
  ];
  for (let y = 0; y < TEXTURE_SIZE; y++) {
    for (let x = 0; x < TEXTURE_SIZE; x++) {
      const n = fractalNoise(fns, x / TEXTURE_SIZE, y / TEXTURE_SIZE);
      const ridged = 1 - Math.abs(n * 2 - 1);
      const value = THREE.MathUtils.clamp(
        126 + (n - 0.5) * 186 + ridged * 24 + (rand() * 2 - 1) * 26,
        0,
        255,
      );
      const i = (y * TEXTURE_SIZE + x) * 4;
      image.data[i] = value;
      image.data[i + 1] = value;
      image.data[i + 2] = value;
      image.data[i + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);

  // The same pit-and-rim language as the albedo, for light-catching relief.
  for (let i = 0; i < 44; i++) {
    const x = rand() * TEXTURE_SIZE;
    const y = rand() * TEXTURE_SIZE;
    const radius = 3 + rand() * 18;
    const gradient = ctx.createRadialGradient(x, y, radius * 0.08, x, y, radius);
    gradient.addColorStop(0, 'rgba(8, 8, 8, 0.8)');
    gradient.addColorStop(0.56, 'rgba(50, 50, 50, 0.45)');
    gradient.addColorStop(0.83, 'rgba(230, 230, 230, 0.32)');
    gradient.addColorStop(1, 'rgba(145, 145, 145, 0)');
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.lineCap = 'round';
  for (let i = 0; i < 28; i++) {
    let x = rand() * TEXTURE_SIZE;
    let y = rand() * TEXTURE_SIZE;
    ctx.strokeStyle = `rgba(18, 18, 18, ${0.28 + rand() * 0.34})`;
    ctx.lineWidth = 0.6 + rand() * 1.5;
    ctx.beginPath();
    ctx.moveTo(x, y);
    for (let step = 0; step < 4; step++) {
      x += (rand() * 2 - 1) * 18;
      y += (rand() * 2 - 1) * 26;
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  return canvas;
}

let asteroidHeightCanvas: HTMLCanvasElement | null = null;

function buildAsteroidNormal(): THREE.CanvasTexture {
  asteroidHeightCanvas ??= buildAsteroidHeightCanvas();
  const source = asteroidHeightCanvas.getContext('2d')?.getImageData(0, 0, TEXTURE_SIZE, TEXTURE_SIZE);
  if (!source) return makeTexture(makeCanvas(), 1.8);
  const data = source.data;
  const height = (x: number, y: number): number => {
    const wx = ((x % TEXTURE_SIZE) + TEXTURE_SIZE) % TEXTURE_SIZE;
    const wy = ((y % TEXTURE_SIZE) + TEXTURE_SIZE) % TEXTURE_SIZE;
    return data[(wy * TEXTURE_SIZE + wx) * 4] / 255;
  };
  const canvas = makeCanvas();
  const ctx = canvas.getContext('2d');
  if (!ctx) return makeTexture(canvas, 1.8);
  const normal = ctx.createImageData(TEXTURE_SIZE, TEXTURE_SIZE);
  const strength = 2.6;
  for (let y = 0; y < TEXTURE_SIZE; y++) {
    for (let x = 0; x < TEXTURE_SIZE; x++) {
      const dx = (height(x + 1, y) - height(x - 1, y)) * strength;
      const dy = (height(x, y + 1) - height(x, y - 1)) * strength;
      const inv = 1 / Math.sqrt(dx * dx + dy * dy + 1);
      const i = (y * TEXTURE_SIZE + x) * 4;
      normal.data[i] = (-dx * inv * 0.5 + 0.5) * 255;
      normal.data[i + 1] = (-dy * inv * 0.5 + 0.5) * 255;
      normal.data[i + 2] = (inv * 0.5 + 0.5) * 255;
      normal.data[i + 3] = 255;
    }
  }
  ctx.putImageData(normal, 0, 0);
  return makeTexture(canvas, 1.8);
}

function buildAsteroidRoughness(): THREE.CanvasTexture {
  const canvas = makeCanvas();
  const ctx = canvas.getContext('2d');
  if (!ctx) return makeTexture(canvas, 1.8);
  const image = ctx.createImageData(TEXTURE_SIZE, TEXTURE_SIZE);
  const rand = mulberry32(0x0a57e01);
  const fns = [
    makeValueNoise(0x9911, 9),
    makeValueNoise(0xaa22, 31),
    makeValueNoise(0xbb33, 83),
  ];
  for (let y = 0; y < TEXTURE_SIZE; y++) {
    for (let x = 0; x < TEXTURE_SIZE; x++) {
      const n = fractalNoise(fns, x / TEXTURE_SIZE, y / TEXTURE_SIZE);
      const value = THREE.MathUtils.clamp(198 + (n - 0.5) * 78 + (rand() * 2 - 1) * 22, 112, 255);
      const i = (y * TEXTURE_SIZE + x) * 4;
      image.data[i] = value;
      image.data[i + 1] = value;
      image.data[i + 2] = value;
      image.data[i + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  // A few dust-polished facets catch the light a little more cleanly.
  for (let i = 0; i < 22; i++) {
    const x = rand() * TEXTURE_SIZE;
    const y = rand() * TEXTURE_SIZE;
    const radius = 4 + rand() * 18;
    const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
    gradient.addColorStop(0, 'rgba(118, 118, 118, 0.34)');
    gradient.addColorStop(1, 'rgba(118, 118, 118, 0)');
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
  }
  return makeTexture(canvas, 1.8);
}

/** Tangent-space normals from a grayscale height canvas. */
function normalFromHeight(
  canvas: HTMLCanvasElement,
  size: number,
  strength: number,
  repeat: number,
): THREE.CanvasTexture {
  const source = canvas.getContext('2d')?.getImageData(0, 0, size, size);
  const normalCanvas = makeCanvas(size);
  const ctx = normalCanvas.getContext('2d');
  if (!source || !ctx) return makeTexture(normalCanvas, repeat);
  const data = source.data;
  const height = (x: number, y: number): number => {
    const wx = ((x % size) + size) % size;
    const wy = ((y % size) + size) % size;
    return data[(wy * size + wx) * 4] / 255;
  };
  const normal = ctx.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (height(x + 1, y) - height(x - 1, y)) * strength;
      const dy = (height(x, y + 1) - height(x, y - 1)) * strength;
      const inv = 1 / Math.sqrt(dx * dx + dy * dy + 1);
      const i = (y * size + x) * 4;
      normal.data[i] = (-dx * inv * 0.5 + 0.5) * 255;
      normal.data[i + 1] = (-dy * inv * 0.5 + 0.5) * 255;
      normal.data[i + 2] = (inv * 0.5 + 0.5) * 255;
      normal.data[i + 3] = 255;
    }
  }
  ctx.putImageData(normal, 0, 0);
  return makeTexture(normalCanvas, repeat);
}

/**
 * Glacier ice albedo: milky blue-white body, darker frozen veins, bright frost
 * dust on the ridges and tiny trapped air bubbles.
 */
function buildIceMap(rand: () => number, fns: Array<(x: number, y: number) => number>): THREE.CanvasTexture {
  const canvas = makeCanvas(ICE_SIZE);
  const ctx = canvas.getContext('2d');
  if (!ctx) return makeTexture(canvas, 2.6);
  const image = ctx.createImageData(ICE_SIZE, ICE_SIZE);
  for (let y = 0; y < ICE_SIZE; y++) {
    for (let x = 0; x < ICE_SIZE; x++) {
      const u = x / ICE_SIZE;
      const v = y / ICE_SIZE;
      const n = fractalNoise(fns, u, v);
      const vein = Math.pow(1 - Math.abs(n * 2 - 1), 8);
      const milk = 150 + n * 84;
      const i = (y * ICE_SIZE + x) * 4;
      image.data[i] = THREE.MathUtils.clamp(milk * 1.02 - vein * 60 + (rand() * 2 - 1) * 5, 0, 255);
      image.data[i + 1] = THREE.MathUtils.clamp(milk * 1.05 - vein * 34 + (rand() * 2 - 1) * 5, 0, 255);
      image.data[i + 2] = THREE.MathUtils.clamp(milk * 1.12 - vein * 14 + (rand() * 2 - 1) * 5, 0, 255);
      image.data[i + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);

  // Crack networks: cold blue cores with a thin bright rim.
  ctx.lineCap = 'round';
  for (let i = 0; i < 46; i++) {
    let x = rand() * ICE_SIZE;
    let y = rand() * ICE_SIZE;
    ctx.strokeStyle = i % 4 === 0 ? 'rgba(236, 252, 255, 0.6)' : 'rgba(38, 92, 118, 0.5)';
    ctx.lineWidth = 0.6 + rand() * 1.4;
    ctx.beginPath();
    ctx.moveTo(x, y);
    for (let step = 0; step < 6; step++) {
      x += (rand() * 2 - 1) * 38;
      y += (rand() * 2 - 1) * 52;
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  // Air bubbles and sediment pockets frozen in the body of the ice.
  for (let i = 0; i < 90; i++) {
    const x = rand() * ICE_SIZE;
    const y = rand() * ICE_SIZE;
    const r = 1 + rand() * 5;
    const gradient = ctx.createRadialGradient(x - r * 0.3, y - r * 0.3, 0, x, y, r);
    gradient.addColorStop(0, 'rgba(255, 255, 255, 0.55)');
    gradient.addColorStop(0.6, 'rgba(176, 226, 240, 0.25)');
    gradient.addColorStop(1, 'rgba(90, 150, 172, 0)');
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  return makeTexture(canvas, 2.6, THREE.SRGBColorSpace);
}

function buildIceHeight(rand: () => number, fns: Array<(x: number, y: number) => number>): HTMLCanvasElement {
  const canvas = makeCanvas(ICE_SIZE);
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;
  const image = ctx.createImageData(ICE_SIZE, ICE_SIZE);
  for (let y = 0; y < ICE_SIZE; y++) {
    for (let x = 0; x < ICE_SIZE; x++) {
      const n = fractalNoise(fns, x / ICE_SIZE, y / ICE_SIZE);
      const ridge = 1 - Math.abs(n * 2 - 1);
      const value = THREE.MathUtils.clamp(112 + (n - 0.5) * 84 + ridge * 46 + (rand() * 2 - 1) * 8, 0, 255);
      const i = (y * ICE_SIZE + x) * 4;
      image.data[i] = value;
      image.data[i + 1] = value;
      image.data[i + 2] = value;
      image.data[i + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);

  // Ridged fracture lines carved into the height field.
  ctx.lineCap = 'round';
  for (let i = 0; i < 54; i++) {
    let x = rand() * ICE_SIZE;
    let y = rand() * ICE_SIZE;
    ctx.strokeStyle = 'rgba(40, 40, 40, 0.55)';
    ctx.lineWidth = 0.8 + rand() * 2.2;
    ctx.beginPath();
    ctx.moveTo(x, y);
    for (let step = 0; step < 6; step++) {
      x += (rand() * 2 - 1) * 36;
      y += (rand() * 2 - 1) * 50;
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  return canvas;
}

function buildIceRoughness(rand: () => number, fns: Array<(x: number, y: number) => number>): THREE.CanvasTexture {
  const canvas = makeCanvas(ICE_SIZE);
  const ctx = canvas.getContext('2d');
  if (!ctx) return makeTexture(canvas, 2.6);
  const image = ctx.createImageData(ICE_SIZE, ICE_SIZE);
  for (let y = 0; y < ICE_SIZE; y++) {
    for (let x = 0; x < ICE_SIZE; x++) {
      const n = fractalNoise(fns, x / ICE_SIZE, y / ICE_SIZE);
      // Melt-polished lows stay glassy; wind-scoured highs turn frosty.
      const value = THREE.MathUtils.clamp(46 + n * 146 + (rand() * 2 - 1) * 18, 18, 226);
      const i = (y * ICE_SIZE + x) * 4;
      image.data[i] = value;
      image.data[i + 1] = value;
      image.data[i + 2] = value;
      image.data[i + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  return makeTexture(canvas, 2.6);
}

const LAVA_REPEAT = 5.5;

/**
 * Thick, partly cooled lava: raised basalt plates, wide incandescent seams and
 * gas bubbles breaking through the crust. The same crack field drives albedo,
 * emissive, roughness and height so every channel describes one surface.
 *
 * The `acid` palette bakes the exact same relief with poison-green rock and
 * acid seams, so the toxic basin never inherits warm lava colours.
 */
function buildLavaMap(palette: 'lava' | 'acid' = 'lava'): THREE.CanvasTexture {
  const acid = palette === 'acid';
  const canvas = makeCanvas(LAVA_SIZE);
  const ctx = canvas.getContext('2d');
  if (!ctx) return makeTexture(canvas, LAVA_REPEAT);
  const rand = mulberry32(0x1a7a);
  const fns = [
    makeValueNoise(0xe011, 6),
    makeValueNoise(0xe022, 18),
    makeValueNoise(0xe033, 51),
  ];
  const plateFns = [makeValueNoise(0xe044, 4), makeValueNoise(0xe055, 13)];
  const image = ctx.createImageData(LAVA_SIZE, LAVA_SIZE);
  for (let y = 0; y < LAVA_SIZE; y++) {
    for (let x = 0; x < LAVA_SIZE; x++) {
      const u = x / LAVA_SIZE;
      const v = y / LAVA_SIZE;
      const n = fractalNoise(fns, u, v);
      const crack = Math.pow(1 - Math.abs(n * 2 - 1), 6.5);
      const plate = fractalNoise(plateFns, u, v);
      const rock = 22 + plate * 44 + (n - 0.5) * 22;
      const molten = Math.max(0, crack - 0.08) / 0.92;
      const i = (y * LAVA_SIZE + x) * 4;
      image.data[i] = THREE.MathUtils.clamp(
        acid ? rock * 0.58 + molten * 56 : rock * 1.16 + molten * 212,
        0,
        255,
      );
      image.data[i + 1] = THREE.MathUtils.clamp(
        acid ? rock * 1.12 + molten * 226 : rock * 0.74 + molten * 74,
        0,
        255,
      );
      image.data[i + 2] = THREE.MathUtils.clamp(
        acid ? rock * 0.52 + molten * 34 : rock * 0.5 + molten * 12,
        0,
        255,
      );
      image.data[i + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);

  // Ash and sulphur dust settled on the high, cool plates.
  for (let i = 0; i < 70; i++) {
    const x = rand() * LAVA_SIZE;
    const y = rand() * LAVA_SIZE;
    const r = 4 + rand() * 20;
    const gradient = ctx.createRadialGradient(x, y, 0, x, y, r);
    const dust = acid ? '68, 96, 60' : '96, 78, 66';
    gradient.addColorStop(0, `rgba(${dust}, ${0.1 + rand() * 0.16})`);
    gradient.addColorStop(1, `rgba(${dust}, 0)`);
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // Burst bubbles: dark pit, bright molten rim.
  for (let i = 0; i < 48; i++) {
    const x = rand() * LAVA_SIZE;
    const y = rand() * LAVA_SIZE;
    const r = 2 + rand() * 9;
    const gradient = ctx.createRadialGradient(x, y, 0, x, y, r);
    gradient.addColorStop(0, acid ? 'rgba(4, 16, 6, 0.75)' : 'rgba(12, 6, 4, 0.75)');
    gradient.addColorStop(0.62, acid ? 'rgba(16, 62, 20, 0.35)' : 'rgba(60, 22, 8, 0.35)');
    gradient.addColorStop(
      0.86,
      acid
        ? `rgba(130, 255, 70, ${0.35 + rand() * 0.35})`
        : `rgba(255, 150, 40, ${0.35 + rand() * 0.35})`,
    );
    gradient.addColorStop(1, acid ? 'rgba(60, 190, 20, 0)' : 'rgba(255, 90, 10, 0)');
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  return makeTexture(canvas, LAVA_REPEAT, THREE.SRGBColorSpace);
}

function buildLavaHeight(): HTMLCanvasElement {
  const canvas = makeCanvas(LAVA_SIZE);
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;
  const rand = mulberry32(0x1a7ab00);
  // Same field as the albedo and emissive maps, so relief matches the glow.
  const fns = [
    makeValueNoise(0xe011, 6),
    makeValueNoise(0xe022, 18),
    makeValueNoise(0xe033, 51),
  ];
  const plateFns = [makeValueNoise(0xe044, 4), makeValueNoise(0xe055, 13)];
  const image = ctx.createImageData(LAVA_SIZE, LAVA_SIZE);
  for (let y = 0; y < LAVA_SIZE; y++) {
    for (let x = 0; x < LAVA_SIZE; x++) {
      const u = x / LAVA_SIZE;
      const v = y / LAVA_SIZE;
      const n = fractalNoise(fns, u, v);
      const crack = Math.pow(1 - Math.abs(n * 2 - 1), 6.5);
      const plate = fractalNoise(plateFns, u, v);
      const value = THREE.MathUtils.clamp(
        136 + plate * 54 - crack * 122 + (rand() * 2 - 1) * 10,
        0,
        255,
      );
      const i = (y * LAVA_SIZE + x) * 4;
      image.data[i] = value;
      image.data[i + 1] = value;
      image.data[i + 2] = value;
      image.data[i + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

function buildLavaRoughness(): THREE.CanvasTexture {
  const canvas = makeCanvas(LAVA_SIZE);
  const ctx = canvas.getContext('2d');
  if (!ctx) return makeTexture(canvas, LAVA_REPEAT);
  const rand = mulberry32(0x1a7a0ff);
  const fns = [
    makeValueNoise(0x1234, 11),
    makeValueNoise(0x5678, 37),
    makeValueNoise(0x9abc, 71),
  ];
  const image = ctx.createImageData(LAVA_SIZE, LAVA_SIZE);
  for (let y = 0; y < LAVA_SIZE; y++) {
    for (let x = 0; x < LAVA_SIZE; x++) {
      const u = x / LAVA_SIZE;
      const v = y / LAVA_SIZE;
      const n = fractalNoise(fns, u, v);
      const crack = Math.pow(1 - Math.abs(n * 2 - 1), 6.5);
      // Rough crust, glassy molten seams.
      const value = THREE.MathUtils.clamp(
        234 + (n - 0.5) * 26 - crack * 138 + (rand() * 2 - 1) * 9,
        68,
        255,
      );
      const i = (y * LAVA_SIZE + x) * 4;
      image.data[i] = value;
      image.data[i + 1] = value;
      image.data[i + 2] = value;
      image.data[i + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  return makeTexture(canvas, LAVA_REPEAT);
}

function buildLavaFlow(palette: 'lava' | 'acid' = 'lava'): THREE.CanvasTexture {
  const acid = palette === 'acid';
  const canvas = makeCanvas(LAVA_SIZE);
  const ctx = canvas.getContext('2d');
  if (!ctx) return makeTexture(canvas, 1);
  const rand = mulberry32(acid ? 0xf10b : 0xf10a);
  ctx.fillStyle = acid ? '#010501' : '#050101';
  ctx.fillRect(0, 0, LAVA_SIZE, LAVA_SIZE);

  // Viscous ribbons: a dark cooled bank, a broad glowing body and a hot core.
  // Wide strokes and slow wobble read as a thick river rather than thin sparks.
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (let i = 0; i < 26; i++) {
    let x = rand() * LAVA_SIZE;
    let y = LAVA_SIZE + 40;
    const width = 12 + rand() * 34;
    const points: Array<[number, number]> = [[x, y]];
    for (let step = 0; step < 14; step++) {
      x += (rand() * 2 - 1) * 46;
      y -= 26 + rand() * 34;
      points.push([x, y]);
    }
    const stroke = (color: string, w: number, blur: number): void => {
      ctx.strokeStyle = color;
      ctx.lineWidth = w;
      ctx.shadowColor = color;
      ctx.shadowBlur = blur;
      ctx.beginPath();
      ctx.moveTo(points[0][0], points[0][1]);
      for (const [px, py] of points.slice(1)) ctx.lineTo(px, py);
      ctx.stroke();
    };
    stroke(acid ? 'rgba(8, 44, 10, 0.9)' : 'rgba(70, 10, 2, 0.9)', width, 6);
    stroke(acid ? 'rgba(30, 150, 26, 0.8)' : 'rgba(214, 62, 4, 0.8)', width * 0.66, 10);
    stroke(acid ? 'rgba(110, 245, 60, 0.85)' : 'rgba(255, 138, 22, 0.85)', width * 0.34, 10);
    if (i % 3 === 0) {
      stroke(acid ? 'rgba(226, 255, 190, 0.9)' : 'rgba(255, 236, 170, 0.9)', width * 0.12, 8);
    }
  }
  ctx.shadowBlur = 0;

  // Floating crust islands and bright spatter.
  for (let i = 0; i < 26; i++) {
    const x = rand() * LAVA_SIZE;
    const y = rand() * LAVA_SIZE;
    const r = 4 + rand() * 13;
    ctx.fillStyle = acid
      ? `rgba(10, 34, 12, ${0.55 + rand() * 0.35})`
      : `rgba(34, 12, 8, ${0.55 + rand() * 0.35})`;
    ctx.beginPath();
    ctx.ellipse(x, y, r, r * (0.4 + rand() * 0.5), rand() * Math.PI, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = acid ? 'rgba(120, 255, 60, 0.5)' : 'rgba(255, 120, 20, 0.5)';
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }
  for (let i = 0; i < 160; i++) {
    ctx.fillStyle = acid
      ? `rgba(${70 + Math.floor(rand() * 120)}, 255, ${60 + Math.floor(rand() * 60)}, ${0.14 + rand() * 0.45})`
      : `rgba(255, ${120 + Math.floor(rand() * 120)}, 30, ${0.14 + rand() * 0.45})`;
    ctx.beginPath();
    ctx.arc(rand() * LAVA_SIZE, rand() * LAVA_SIZE, 0.7 + rand() * 3.2, 0, Math.PI * 2);
    ctx.fill();
  }
  const texture = makeTexture(canvas, 1, THREE.SRGBColorSpace);
  // The river is long and narrow: repeat the ribbon field along its length.
  texture.repeat.set(1.4, 10);
  return texture;
}

function buildLavaCracks(palette: 'lava' | 'acid' = 'lava'): THREE.CanvasTexture {
  const acid = palette === 'acid';
  const canvas = makeCanvas(LAVA_SIZE);
  const ctx = canvas.getContext('2d');
  if (!ctx) return makeTexture(canvas, LAVA_REPEAT);
  const fns = [
    makeValueNoise(0xe011, 6),
    makeValueNoise(0xe022, 18),
    makeValueNoise(0xe033, 51),
  ];
  const image = ctx.createImageData(LAVA_SIZE, LAVA_SIZE);
  for (let y = 0; y < LAVA_SIZE; y++) {
    for (let x = 0; x < LAVA_SIZE; x++) {
      const n = fractalNoise(fns, x / LAVA_SIZE, y / LAVA_SIZE);
      const crack = Math.pow(1 - Math.abs(n * 2 - 1), 6.5);
      const core = THREE.MathUtils.smoothstep(crack, 0.22, 0.92);
      const i = (y * LAVA_SIZE + x) * 4;
      // Hot cores tinted by each material's own emissive colour.
      image.data[i] = (acid ? 130 : 255) * core;
      image.data[i + 1] = (acid ? 255 : 226) * core;
      image.data[i + 2] = (acid ? 96 : 168) * core;
      image.data[i + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  return makeTexture(canvas, LAVA_REPEAT, THREE.SRGBColorSpace);
}

const SAND_SIZE = 512;
/**
 * Weathered sandstone for the Oasis ruins: warm ochre beds, darker iron bands
 * and shallow pitting. Colour and height share the same strata field so the
 * relief follows the visible layers instead of looking like generic noise.
 */
function buildSandstoneMap(
  rand: () => number,
  fns: Array<(x: number, y: number) => number>,
): THREE.CanvasTexture {
  const canvas = makeCanvas(SAND_SIZE);
  const ctx = canvas.getContext('2d');
  if (!ctx) return makeTexture(canvas, 1, THREE.SRGBColorSpace);
  const image = ctx.createImageData(SAND_SIZE, SAND_SIZE);
  for (let y = 0; y < SAND_SIZE; y++) {
    for (let x = 0; x < SAND_SIZE; x++) {
      const u = x / SAND_SIZE;
      const v = y / SAND_SIZE;
      const n = fractalNoise(fns, u, v);
      // Periodic bands keep the tile seamless when the texture repeats.
      const strata = 0.5 + 0.5 * Math.sin(v * Math.PI * 2 * 6 + n * 3.4);
      const dark = Math.pow(strata, 3) * 0.16;
      const grain = (rand() * 2 - 1) * 0.05;
      const shade = 0.78 + (n - 0.5) * 0.26 - dark + grain;
      const i = (y * SAND_SIZE + x) * 4;
      image.data[i] = THREE.MathUtils.clamp(214 * shade, 30, 255);
      image.data[i + 1] = THREE.MathUtils.clamp(168 * shade, 24, 240);
      image.data[i + 2] = THREE.MathUtils.clamp(118 * shade, 16, 210);
      image.data[i + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  return makeTexture(canvas, 1, THREE.SRGBColorSpace);
}

function buildSandstoneHeight(
  rand: () => number,
  fns: Array<(x: number, y: number) => number>,
): HTMLCanvasElement {
  const canvas = makeCanvas(SAND_SIZE);
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;
  const image = ctx.createImageData(SAND_SIZE, SAND_SIZE);
  for (let y = 0; y < SAND_SIZE; y++) {
    for (let x = 0; x < SAND_SIZE; x++) {
      const u = x / SAND_SIZE;
      const v = y / SAND_SIZE;
      const n = fractalNoise(fns, u, v);
      const strata = Math.pow(0.5 + 0.5 * Math.sin(v * Math.PI * 2 * 6 + n * 3.4), 2);
      const value = THREE.MathUtils.clamp(140 + (n - 0.5) * 64 - strata * 46 + (rand() * 2 - 1) * 10, 0, 255);
      const i = (y * SAND_SIZE + x) * 4;
      image.data[i] = value;
      image.data[i + 1] = value;
      image.data[i + 2] = value;
      image.data[i + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

const ARENA_SIZE = 512;

/**
 * Roman travertine: two courses of ashler blocks per tile, recessed mortar
 * joints, warm mottling and rain stains. Colour and relief share the joint
 * layout, so the wall reads as stacked stone up close and as a solid ring from
 * across the arena.
 */
function buildMarbleMap(
  rand: () => number,
  fns: Array<(x: number, y: number) => number>,
): THREE.CanvasTexture {
  const canvas = makeCanvas(ARENA_SIZE);
  const ctx = canvas.getContext('2d');
  if (!ctx) return makeTexture(canvas, 1, THREE.SRGBColorSpace);
  const image = ctx.createImageData(ARENA_SIZE, ARENA_SIZE);
  const block = ARENA_SIZE / 2;
  for (let y = 0; y < ARENA_SIZE; y++) {
    for (let x = 0; x < ARENA_SIZE; x++) {
      const n = fractalNoise(fns, x / ARENA_SIZE, y / ARENA_SIZE);
      // Staggered courses: the lower row's joint sits mid-block of the upper one.
      const course = Math.floor(y / block);
      const shifted = (x + (course % 2) * (block / 2)) % ARENA_SIZE;
      const jointX = Math.min(shifted % block, block - (shifted % block));
      const jointY = Math.min(y % block, block - (y % block));
      const joint = Math.max(0, 1 - Math.min(jointX, jointY) / 5);
      // Every block is cut from a slightly different slab: tonal variation is
      // what makes a stone wall stop looking like wallpaper.
      const blockIndex = Math.floor(shifted / block);
      const tone = (((blockIndex * 73856093) ^ (course * 19349663)) >>> 0) % 1000 / 1000;
      const grain = (rand() * 2 - 1) * 6;
      const shade =
        (1 - joint * 0.46 + (n - 0.5) * 0.16 + grain / 255) * (0.9 + tone * 0.18);
      const i = (y * ARENA_SIZE + x) * 4;
      image.data[i] = THREE.MathUtils.clamp(228 * shade, 40, 255);
      image.data[i + 1] = THREE.MathUtils.clamp(204 * shade, 34, 250);
      image.data[i + 2] = THREE.MathUtils.clamp(166 * shade, 26, 240);
      image.data[i + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);

  // Rain streaks and age spots, drawn with the tile wrapped so seams stay hidden.
  for (let i = 0; i < 46; i++) {
    const x = rand() * ARENA_SIZE;
    const y = rand() * ARENA_SIZE;
    const r = 8 + rand() * 40;
    const gradient = ctx.createRadialGradient(x, y, 0, x, y, r);
    gradient.addColorStop(0, `rgba(96, 78, 52, ${0.05 + rand() * 0.09})`);
    gradient.addColorStop(1, 'rgba(96, 78, 52, 0)');
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  for (let i = 0; i < 24; i++) {
    const x = rand() * ARENA_SIZE;
    const y = rand() * ARENA_SIZE;
    ctx.fillStyle = `rgba(58, 46, 30, ${0.2 + rand() * 0.3})`;
    ctx.beginPath();
    ctx.arc(x, y, 0.8 + rand() * 2.6, 0, Math.PI * 2);
    ctx.fill();
  }
  return makeTexture(canvas, 1, THREE.SRGBColorSpace);
}

function buildMarbleHeight(
  rand: () => number,
  fns: Array<(x: number, y: number) => number>,
): HTMLCanvasElement {
  const canvas = makeCanvas(ARENA_SIZE);
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;
  const image = ctx.createImageData(ARENA_SIZE, ARENA_SIZE);
  const block = ARENA_SIZE / 2;
  for (let y = 0; y < ARENA_SIZE; y++) {
    for (let x = 0; x < ARENA_SIZE; x++) {
      const n = fractalNoise(fns, x / ARENA_SIZE, y / ARENA_SIZE);
      const course = Math.floor(y / block);
      const shifted = (x + (course % 2) * (block / 2)) % ARENA_SIZE;
      const jointX = Math.min(shifted % block, block - (shifted % block));
      const jointY = Math.min(y % block, block - (y % block));
      const joint = Math.max(0, 1 - Math.min(jointX, jointY) / 5);
      const value = THREE.MathUtils.clamp(
        158 + (n - 0.5) * 62 - joint * 116 + (rand() * 2 - 1) * 9,
        0,
        255,
      );
      const i = (y * ARENA_SIZE + x) * 4;
      image.data[i] = value;
      image.data[i + 1] = value;
      image.data[i + 2] = value;
      image.data[i + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

/**
 * Arena sand: warm quartz grains, raked wind ripples and scattered pebbles. One
 * 512 px tile stretched over the floor keeps the draw cost at a single texture.
 */
function buildArenaSandMap(
  rand: () => number,
  fns: Array<(x: number, y: number) => number>,
): THREE.CanvasTexture {
  const canvas = makeCanvas(ARENA_SIZE);
  const ctx = canvas.getContext('2d');
  if (!ctx) return makeTexture(canvas, 1, THREE.SRGBColorSpace);
  const image = ctx.createImageData(ARENA_SIZE, ARENA_SIZE);
  for (let y = 0; y < ARENA_SIZE; y++) {
    for (let x = 0; x < ARENA_SIZE; x++) {
      const u = x / ARENA_SIZE;
      const v = y / ARENA_SIZE;
      const n = fractalNoise(fns, u, v);
      // Periodic ripples so the floor tiles without a visible seam.
      const ripple = Math.sin((v * 7 + n * 1.6) * Math.PI * 2) * 0.5 + 0.5;
      const grain = (rand() * 2 - 1) * 9;
      const shade = 0.9 + (n - 0.5) * 0.18 + ripple * 0.05 + grain / 255;
      const i = (y * ARENA_SIZE + x) * 4;
      image.data[i] = THREE.MathUtils.clamp(216 * shade, 60, 255);
      image.data[i + 1] = THREE.MathUtils.clamp(180 * shade, 52, 240);
      image.data[i + 2] = THREE.MathUtils.clamp(132 * shade, 36, 220);
      image.data[i + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);

  // Pebbles, darker drag marks from decades of games.
  for (let i = 0; i < 130; i++) {
    const x = rand() * ARENA_SIZE;
    const y = rand() * ARENA_SIZE;
    const r = 0.6 + rand() * 2.4;
    const light = rand() < 0.5;
    ctx.fillStyle = light
      ? `rgba(240, 218, 178, ${0.16 + rand() * 0.26})`
      : `rgba(96, 70, 44, ${0.16 + rand() * 0.3})`;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.lineCap = 'round';
  for (let i = 0; i < 18; i++) {
    let x = rand() * ARENA_SIZE;
    let y = rand() * ARENA_SIZE;
    ctx.strokeStyle = `rgba(104, 78, 50, ${0.06 + rand() * 0.1})`;
    ctx.lineWidth = 2 + rand() * 7;
    ctx.beginPath();
    ctx.moveTo(x, y);
    for (let step = 0; step < 3; step++) {
      x += (rand() * 2 - 1) * 90;
      y += (rand() * 2 - 1) * 60;
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  return makeTexture(canvas, 1, THREE.SRGBColorSpace);
}

function buildArenaSandHeight(
  rand: () => number,
  fns: Array<(x: number, y: number) => number>,
): HTMLCanvasElement {
  const canvas = makeCanvas(ARENA_SIZE);
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;
  const image = ctx.createImageData(ARENA_SIZE, ARENA_SIZE);
  for (let y = 0; y < ARENA_SIZE; y++) {
    for (let x = 0; x < ARENA_SIZE; x++) {
      const u = x / ARENA_SIZE;
      const v = y / ARENA_SIZE;
      const n = fractalNoise(fns, u, v);
      const ripple = Math.sin((v * 7 + n * 1.6) * Math.PI * 2) * 0.5 + 0.5;
      const value = THREE.MathUtils.clamp(
        132 + (n - 0.5) * 46 + ripple * 26 + (rand() * 2 - 1) * 14,
        0,
        255,
      );
      const i = (y * ARENA_SIZE + x) * 4;
      image.data[i] = value;
      image.data[i + 1] = value;
      image.data[i + 2] = value;
      image.data[i + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

export function getWorldDetailMaps(): WorldDetailMaps {
  if (!maps) {
    // One noise field drives colour, relief and roughness for each terrain.
    const iceFns = [
      makeValueNoise(0xc011, 5),
      makeValueNoise(0xc022, 17),
      makeValueNoise(0xc033, 43),
    ];
    const sandFns = [
      makeValueNoise(0x5a11, 4),
      makeValueNoise(0x5a22, 13),
      makeValueNoise(0x5a33, 39),
    ];
    maps = {
      asteroidMap: buildAsteroidMap(),
      asteroidNormal: buildAsteroidNormal(),
      asteroidRoughness: buildAsteroidRoughness(),
      iceMap: buildIceMap(mulberry32(0x1ceb01), iceFns),
      iceNormal: normalFromHeight(buildIceHeight(mulberry32(0x1ceb02), iceFns), ICE_SIZE, 3.4, 2.6),
      iceRoughness: buildIceRoughness(mulberry32(0x1ceb03), iceFns),
      lavaMap: buildLavaMap(),
      lavaNormal: normalFromHeight(buildLavaHeight(), LAVA_SIZE, 2.8, LAVA_REPEAT),
      lavaRoughness: buildLavaRoughness(),
      lavaFlow: buildLavaFlow(),
      lavaCracks: buildLavaCracks(),
      acidMap: buildLavaMap('acid'),
      acidFlow: buildLavaFlow('acid'),
      acidCracks: buildLavaCracks('acid'),
      sandstoneMap: buildSandstoneMap(mulberry32(0x5a4d01), sandFns),
      sandstoneNormal: normalFromHeight(
        buildSandstoneHeight(mulberry32(0x5a4d02), sandFns),
        SAND_SIZE,
        2.4,
        1,
      ),
      marbleMap: buildMarbleMap(mulberry32(0x9a1b01), [
        makeValueNoise(0x9a11, 5),
        makeValueNoise(0x9a22, 17),
        makeValueNoise(0x9a33, 41),
      ]),
      marbleNormal: normalFromHeight(
        buildMarbleHeight(mulberry32(0x9a1b02), [
          makeValueNoise(0x9a11, 5),
          makeValueNoise(0x9a22, 17),
          makeValueNoise(0x9a33, 41),
        ]),
        ARENA_SIZE,
        3.2,
        1,
      ),
      arenaSandMap: buildArenaSandMap(mulberry32(0x5a4d03), [
        makeValueNoise(0x5b11, 7),
        makeValueNoise(0x5b22, 23),
        makeValueNoise(0x5b33, 61),
      ]),
      arenaSandNormal: normalFromHeight(
        buildArenaSandHeight(mulberry32(0x5a4d04), [
          makeValueNoise(0x5b11, 7),
          makeValueNoise(0x5b22, 23),
          makeValueNoise(0x5b33, 61),
        ]),
        ARENA_SIZE,
        1.5,
        1,
      ),
    };
  }
  return maps;
}

/**
 * Four irregular, low-to-mid poly asteroid silhouettes. Displacement combines
 * three octaves of simplex noise with carved craters, then recomputes normals
 * for faceted PBR shading. Geometry is shared by every instance.
 */
export function getAsteroidGeometries(): THREE.BufferGeometry[] {
  if (asteroidGeometries) return asteroidGeometries;
  const variants: THREE.BufferGeometry[] = [];
  for (let variant = 0; variant < 4; variant++) {
    const geo = new THREE.IcosahedronGeometry(1, 2);
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    const noise = createNoise3D(mulberry32(0xa57e0 + variant * 101));
    const rand = mulberry32(0x57a0 + variant * 7919);
    const craters: { x: number; y: number; z: number; angle: number; depth: number }[] = [];
    for (let c = 0; c < 5; c++) {
      const theta = rand() * Math.PI * 2;
      const y = rand() * 2 - 1;
      const radial = Math.sqrt(Math.max(0, 1 - y * y));
      craters.push({
        x: Math.cos(theta) * radial,
        y,
        z: Math.sin(theta) * radial,
        angle: 0.18 + rand() * 0.3,
        depth: 0.1 + rand() * 0.22,
      });
    }
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const base = 1;
      const broad = noise(x * 1.35 + variant * 11, y * 1.35, z * 1.35 + 3.7);
      const ridged = 1 - Math.abs(noise(x * 3.9, y * 3.9 + variant * 5, z * 3.9));
      const fine = noise(x * 9.5 + 8, y * 9.5, z * 9.5 + variant * 3);
      let crater = 0;
      for (const c of craters) {
        const dot = THREE.MathUtils.clamp(x * c.x + y * c.y + z * c.z, -1, 1);
        const angle = Math.acos(dot);
        if (angle < c.angle) {
          const t = 1 - angle / c.angle;
          crater += c.depth * t * t * (3 - 2 * t);
        }
      }
      const radius = Math.max(
        0.52,
        base + broad * 0.23 + ridged * 0.055 + fine * 0.018 - crater,
      );
      pos.setXYZ(i, x * radius, y * radius, z * radius);
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    variants.push(geo);
  }
  asteroidGeometries = variants;
  return variants;
}

/** Must only run on final unmount, never on level switches. */
export function disposeWorldDetailResources(): void {
  if (maps) {
    for (const texture of Object.values(maps)) texture.dispose();
    maps = null;
  }
  if (asteroidGeometries) {
    for (const geo of asteroidGeometries) geo.dispose();
    asteroidGeometries = null;
  }
  asteroidHeightCanvas = null;
}
