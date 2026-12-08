import * as THREE from 'three';
import type { ShipDef } from './ships';

/**
 * Shared procedural PBR detail for every hull. A single set of maps is baked
 * once at startup and reused by all ships and materials:
 *
 * - albedo: worn, brushed metal plates with seams, rivets and chipping.
 * - packed: G = roughness, B = metalness (glTF-style ORM) so one texture
 *   drives both channels without an extra GPU upload.
 * - normal: tangent-space relief for seams, rivets and scratches.
 * - emissive: sparse accent strips.
 *
 * Everything is generated on a canvas, so the game ships no image files and
 * the texture memory stays fixed no matter how many ships are built.
 */
export interface ShipDetailMaps {
  albedo: THREE.CanvasTexture;
  packed: THREE.CanvasTexture;
  normal: THREE.CanvasTexture;
  emissive: THREE.CanvasTexture;
}

const TEXTURE_SIZE = 1024;
const EMISSIVE_SIZE = 512;
/** Pixel scale relative to the original 256 px maps. */
const PX = TEXTURE_SIZE / 256;
const REPEAT = 2.4;

let maps: ShipDetailMaps | null = null;

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function createCanvas(size: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  return canvas;
}

function canvasTexture(
  canvas: HTMLCanvasElement,
  colorSpace: THREE.ColorSpace = THREE.NoColorSpace,
): THREE.CanvasTexture {
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(REPEAT, REPEAT);
  texture.colorSpace = colorSpace;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.anisotropy = 8;
  return texture;
}

function fillNoise(ctx: CanvasRenderingContext2D, base: number, spread: number, rand: () => number): void {
  const image = ctx.createImageData(TEXTURE_SIZE, TEXTURE_SIZE);
  for (let i = 0; i < image.data.length; i += 4) {
    const value = Math.max(0, Math.min(255, base + (rand() * 2 - 1) * spread));
    image.data[i] = value;
    image.data[i + 1] = value;
    image.data[i + 2] = value;
    image.data[i + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
}

const COLUMNS = [0.03, 0.27, 0.55, 0.78, 0.98];
const ROWS = [0.05, 0.31, 0.6, 0.86, 1];

/**
 * Paints the plate layout shared by every map, so lighting, wear and colour
 * all describe the same physical surface. Colours stay neutral: hull tinting
 * is the material's job.
 */
function paintPlates(
  ctx: CanvasRenderingContext2D,
  rand: () => number,
  base: number,
  spread: number,
  seam: number,
  bevel: number,
): void {
  for (let row = 0; row < ROWS.length - 1; row++) {
    for (let col = 0; col < COLUMNS.length - 1; col++) {
      const x = COLUMNS[col] * TEXTURE_SIZE;
      const y = ROWS[row] * TEXTURE_SIZE;
      const w = (COLUMNS[col + 1] - COLUMNS[col]) * TEXTURE_SIZE;
      const h = (ROWS[row + 1] - ROWS[row]) * TEXTURE_SIZE;
      const shade = base + (rand() * 2 - 1) * spread;
      ctx.fillStyle = `rgb(${shade}, ${shade}, ${shade})`;
      ctx.fillRect(x, y, w, h);
    }
  }

  // Recessed seams plus a thin lit bevel on one edge of each plate.
  ctx.lineCap = 'butt';
  for (const fraction of COLUMNS.slice(1, -1)) {
    const x = Math.round(fraction * TEXTURE_SIZE) + 0.5;
    ctx.strokeStyle = `rgba(${seam}, ${seam}, ${seam}, 0.95)`;
    ctx.lineWidth = 2.2 * PX;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, TEXTURE_SIZE);
    ctx.stroke();
    ctx.strokeStyle = `rgba(${bevel}, ${bevel}, ${bevel}, 0.5)`;
    ctx.lineWidth = 0.9 * PX;
    ctx.beginPath();
    ctx.moveTo(x + 2 * PX, 0);
    ctx.lineTo(x + 2 * PX, TEXTURE_SIZE);
    ctx.stroke();
  }
  for (const fraction of ROWS.slice(1, -1)) {
    const y = Math.round(fraction * TEXTURE_SIZE) + 0.5;
    ctx.strokeStyle = `rgba(${seam}, ${seam}, ${seam}, 0.95)`;
    ctx.lineWidth = 2.2 * PX;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(TEXTURE_SIZE, y);
    ctx.stroke();
    ctx.strokeStyle = `rgba(${bevel}, ${bevel}, ${bevel}, 0.5)`;
    ctx.lineWidth = 0.9 * PX;
    ctx.beginPath();
    ctx.moveTo(0, y + 2 * PX);
    ctx.lineTo(TEXTURE_SIZE, y + 2 * PX);
    ctx.stroke();
  }
}

function rivetPositions(rand: () => number): Array<[number, number]> {
  const points: Array<[number, number]> = [];
  for (const fraction of COLUMNS.slice(1, -1)) {
    const x = fraction * TEXTURE_SIZE;
    let y = rand() * 30;
    while (y < TEXTURE_SIZE) {
      points.push([x + 4 * PX, y]);
      y += (34 + rand() * 22) * PX;
    }
  }
  for (const fraction of ROWS.slice(1, -1)) {
    const y = fraction * TEXTURE_SIZE;
    let x = rand() * 40;
    while (x < TEXTURE_SIZE) {
      points.push([x, y + 4 * PX]);
      x += (38 + rand() * 26) * PX;
    }
  }
  return points;
}

function buildAlbedo(rand: () => number, rivets: Array<[number, number]>): THREE.CanvasTexture {
  const canvas = createCanvas(TEXTURE_SIZE);
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvasTexture(canvas, THREE.SRGBColorSpace);
  fillNoise(ctx, 176, 7, rand);
  paintPlates(ctx, rand, 168, 18, 96, 204);

  // Brushed grain: long horizontal streaks, the signature of rolled alloy.
  for (let i = 0; i < 520; i++) {
    const y = rand() * TEXTURE_SIZE;
    const light = rand() < 0.5;
    ctx.strokeStyle = light ? `rgba(225, 230, 235, ${0.03 + rand() * 0.05})` : `rgba(70, 74, 78, ${0.025 + rand() * 0.04})`;
    ctx.lineWidth = 0.6 + rand() * 1.4;
    ctx.beginPath();
    ctx.moveTo(rand() * TEXTURE_SIZE * 0.4, y);
    ctx.lineTo(TEXTURE_SIZE * (0.5 + rand() * 0.5), y + (rand() * 2 - 1) * 2);
    ctx.stroke();
  }

  // Grime and heat staining gathering along the seams.
  for (const fraction of COLUMNS.slice(1, -1)) {
    const x = fraction * TEXTURE_SIZE;
    const gradient = ctx.createLinearGradient(x - 14 * PX, 0, x + 14 * PX, 0);
    gradient.addColorStop(0, 'rgba(52, 46, 40, 0)');
    gradient.addColorStop(0.5, 'rgba(52, 46, 40, 0.22)');
    gradient.addColorStop(1, 'rgba(52, 46, 40, 0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(x - 14 * PX, 0, 28 * PX, TEXTURE_SIZE);
  }

  // Rivets: dark seat, bright crown, tiny contact shadow.
  for (const [x, y] of rivets) {
    ctx.fillStyle = 'rgba(40, 38, 36, 0.55)';
    ctx.beginPath();
    ctx.arc(x + 1.2 * PX, y + 1.2 * PX, 2.6 * PX, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(228, 232, 236, 0.95)';
    ctx.beginPath();
    ctx.arc(x, y, 2.2 * PX, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.65)';
    ctx.beginPath();
    ctx.arc(x - 0.6 * PX, y - 0.6 * PX, 0.8 * PX, 0, Math.PI * 2);
    ctx.fill();
  }

  // Paint chips down to bright metal and hairline scratches.
  for (let i = 0; i < 60; i++) {
    const x = rand() * TEXTURE_SIZE;
    const y = rand() * TEXTURE_SIZE;
    ctx.fillStyle = `rgba(205, 210, 214, ${0.25 + rand() * 0.4})`;
    ctx.beginPath();
    ctx.ellipse(x, y, (1 + rand() * 4) * PX, (0.6 + rand() * 2.4) * PX, rand() * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.strokeStyle = 'rgba(216, 220, 222, 0.3)';
  for (let i = 0; i < 90; i++) {
    const x = rand() * TEXTURE_SIZE;
    const y = rand() * TEXTURE_SIZE;
    ctx.lineWidth = 0.5 * PX;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + (rand() * 2 - 1) * 20 * PX, y + rand() * 3 * PX);
    ctx.stroke();
  }
  return canvasTexture(canvas, THREE.SRGBColorSpace);
}

function buildPacked(rand: () => number, rivets: Array<[number, number]>): THREE.CanvasTexture {
  const canvas = createCanvas(TEXTURE_SIZE);
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvasTexture(canvas);
  const image = ctx.createImageData(TEXTURE_SIZE, TEXTURE_SIZE);
  for (let i = 0; i < image.data.length; i += 4) {
    // R unused, G roughness, B metalness.
    image.data[i] = 255;
    const rough = Math.max(0, Math.min(255, 138 + (rand() * 2 - 1) * 26));
    image.data[i + 1] = rough;
    image.data[i + 2] = 238;
    image.data[i + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);

  // Plate-to-plate finish differences: some panels are brushed matt, others
  // polished enough to mirror the corridor lights.
  for (let row = 0; row < ROWS.length - 1; row++) {
    for (let col = 0; col < COLUMNS.length - 1; col++) {
      const x = COLUMNS[col] * TEXTURE_SIZE;
      const y = ROWS[row] * TEXTURE_SIZE;
      const w = (COLUMNS[col + 1] - COLUMNS[col]) * TEXTURE_SIZE;
      const h = (ROWS[row + 1] - ROWS[row]) * TEXTURE_SIZE;
      const polish = rand();
      if (polish < 0.3) {
        ctx.fillStyle = `rgba(92, 92, 92, ${0.18 + rand() * 0.24})`;
        ctx.fillRect(x, y, w, h);
      } else if (polish > 0.78) {
        ctx.fillStyle = `rgba(205, 205, 205, ${0.1 + rand() * 0.14})`;
        ctx.fillRect(x, y, w, h);
      }
    }
  }

  // Seams stop being metal: primer and dirt underneath read rough.
  ctx.strokeStyle = 'rgba(236, 236, 236, 0.9)';
  ctx.lineWidth = 3 * PX;
  for (const fraction of COLUMNS.slice(1, -1)) {
    const x = fraction * TEXTURE_SIZE;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, TEXTURE_SIZE);
    ctx.stroke();
  }
  for (const fraction of ROWS.slice(1, -1)) {
    const y = fraction * TEXTURE_SIZE;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(TEXTURE_SIZE, y);
    ctx.stroke();
  }
  // Non-metallic primer inside the seams (low blue channel).
  ctx.strokeStyle = 'rgba(0, 0, 34, 0.92)';
  ctx.lineWidth = 1.6 * PX;
  for (const fraction of COLUMNS.slice(1, -1)) {
    const x = fraction * TEXTURE_SIZE;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, TEXTURE_SIZE);
    ctx.stroke();
  }
  for (const fraction of ROWS.slice(1, -1)) {
    const y = fraction * TEXTURE_SIZE;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(TEXTURE_SIZE, y);
    ctx.stroke();
  }

  // Rivet crowns are polished, their edges rougher.
  for (const [x, y] of rivets) {
    ctx.fillStyle = 'rgba(74, 74, 74, 0.95)';
    ctx.beginPath();
    ctx.arc(x, y, 2.4 * PX, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.95)';
    ctx.beginPath();
    ctx.arc(x, y, 1.5 * PX, 0, Math.PI * 2);
    ctx.fill();
  }

  // Scuffed walkways and hand-worn patches: smoother and slightly less metallic.
  for (let i = 0; i < 34; i++) {
    const x = rand() * TEXTURE_SIZE;
    const y = rand() * TEXTURE_SIZE;
    const gradient = ctx.createRadialGradient(x, y, 0, x, y, (5 + rand() * 18) * PX);
    gradient.addColorStop(0, 'rgba(86, 86, 90, 0.3)');
    gradient.addColorStop(1, 'rgba(86, 86, 90, 0)');
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(x, y, 24 * PX, 0, Math.PI * 2);
    ctx.fill();
  }
  return canvasTexture(canvas);
}

function buildHeight(rand: () => number, rivets: Array<[number, number]>): HTMLCanvasElement {
  const canvas = createCanvas(TEXTURE_SIZE);
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;
  fillNoise(ctx, 128, 5, rand);
  paintPlates(ctx, rand, 132, 10, 56, 182);
  for (const [x, y] of rivets) {
    ctx.fillStyle = 'rgba(205, 205, 205, 0.95)';
    ctx.beginPath();
    ctx.arc(x, y, 2.4 * PX, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.strokeStyle = 'rgba(78, 78, 78, 0.7)';
  ctx.lineWidth = 0.8 * PX;
  for (let i = 0; i < 90; i++) {
    const x = rand() * TEXTURE_SIZE;
    const y = rand() * TEXTURE_SIZE;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + (rand() * 2 - 1) * 18 * PX, y + rand() * 4 * PX);
    ctx.stroke();
  }
  return canvas;
}

function buildNormal(heightCanvas: HTMLCanvasElement): THREE.CanvasTexture {
  const source = heightCanvas.getContext('2d')?.getImageData(0, 0, TEXTURE_SIZE, TEXTURE_SIZE);
  const canvas = createCanvas(TEXTURE_SIZE);
  if (!source) return canvasTexture(canvas);
  const data = source.data;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvasTexture(canvas);
  const height = (x: number, y: number): number => {
    const wx = ((x % TEXTURE_SIZE) + TEXTURE_SIZE) % TEXTURE_SIZE;
    const wy = ((y % TEXTURE_SIZE) + TEXTURE_SIZE) % TEXTURE_SIZE;
    return data[(wy * TEXTURE_SIZE + wx) * 4] / 255;
  };
  const normal = ctx.createImageData(TEXTURE_SIZE, TEXTURE_SIZE);
  const strength = 3.1;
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
  return canvasTexture(canvas);
}

function buildEmissive(): THREE.CanvasTexture {
  const canvas = createCanvas(EMISSIVE_SIZE);
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvasTexture(canvas, THREE.SRGBColorSpace);
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, EMISSIVE_SIZE, EMISSIVE_SIZE);

  // Sparse hull strips: the material's emissive colour tints these.
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.8)';
  ctx.lineWidth = (1.2 * PX * EMISSIVE_SIZE) / TEXTURE_SIZE;
  const strips: [number, number, number, number][] = [
    [0.09, 0.19, 0.25, 0.19],
    [0.59, 0.19, 0.73, 0.19],
    [0.09, 0.59, 0.21, 0.59],
    [0.45, 0.85, 0.71, 0.85],
    [0.84, 0.35, 0.88, 0.35],
    [0.31, 0.4, 0.31, 0.46],
  ];
  for (const [x1, y1, x2, y2] of strips) {
    ctx.beginPath();
    ctx.moveTo(x1 * EMISSIVE_SIZE, y1 * EMISSIVE_SIZE);
    ctx.lineTo(x2 * EMISSIVE_SIZE, y2 * EMISSIVE_SIZE);
    ctx.stroke();
  }
  ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
  const rand = seededRandom(0xe115);
  for (let i = 0; i < 46; i++) {
    const size = 1.5;
    ctx.fillRect(rand() * (EMISSIVE_SIZE - size), rand() * (EMISSIVE_SIZE - size), size, size);
  }
  return canvasTexture(canvas, THREE.SRGBColorSpace);
}

export function getShipDetailMaps(): ShipDetailMaps {
  if (!maps) {
    const albedoRand = seededRandom(0x5eaf00d);
    const packedRand = seededRandom(0xb00b135);
    const heightRand = seededRandom(0xbadc0de);
    const rivets = rivetPositions(seededRandom(0x21b3e));
    const height = buildHeight(heightRand, rivets);
    maps = {
      albedo: buildAlbedo(albedoRand, rivets),
      packed: buildPacked(packedRand, rivets),
      normal: buildNormal(height),
      emissive: buildEmissive(),
    };
  }
  return maps;
}

export type ShipSurfaceRole = 'hull' | 'panel' | 'dark' | 'trim';

/**
 * Adds micro-surface detail to an existing standard material in place. Colour
 * and base metalness stay under each ship's control; the shared maps only add
 * seams, brushed alloy, rivets, wear and a restrained accent glow.
 */
export function dressShipMaterial(
  material: THREE.MeshStandardMaterial,
  def: ShipDef,
  role: ShipSurfaceRole = 'hull',
): void {
  const detail = getShipDetailMaps();
  material.map = detail.albedo;
  material.roughnessMap = detail.packed;
  material.metalnessMap = detail.packed;
  // Let the packed map drive the full range instead of scaling it down again.
  material.roughness = 1;
  material.metalness = 1;
  material.normalMap = detail.normal;
  material.normalScale.set(
    role === 'dark' ? 0.75 : role === 'trim' ? 0.9 : 1.05,
    role === 'dark' ? 0.75 : role === 'trim' ? 0.9 : 1.05,
  );
  material.envMapIntensity =
    role === 'hull' ? 2.2 : role === 'panel' || role === 'trim' ? 2 : 1.7;

  if (role === 'hull' || role === 'trim') {
    material.emissive = new THREE.Color(def.accent).multiplyScalar(role === 'hull' ? 0.14 : 0.1);
    material.emissiveMap = detail.emissive;
    material.emissiveIntensity = 1;
  }
  material.needsUpdate = true;
}

/** Physical canopy: clearcoat catches the procedural environment highlights. */
export function makeCanopyMaterial(def: ShipDef): THREE.MeshPhysicalMaterial {
  const material = new THREE.MeshPhysicalMaterial({
    color: 0x061622,
    metalness: 0.35,
    roughness: 0.16,
    clearcoat: 1,
    clearcoatRoughness: 0.08,
    flatShading: false,
  });
  material.emissive = new THREE.Color(def.accent).multiplyScalar(0.16);
  material.emissiveIntensity = 1.1;
  material.envMapIntensity = 1.6;
  return material;
}

/** Frees the shared maps. The next ship build regenerates them on demand. */
export function disposeShipDetailResources(): void {
  if (!maps) return;
  maps.albedo.dispose();
  maps.packed.dispose();
  maps.normal.dispose();
  maps.emissive.dispose();
  maps = null;
}
