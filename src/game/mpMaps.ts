/**
 * Arenas built for online play only. Every one of them is deliberately huge —
 * the smallest is over a kilometre across — so four pilots can dogfight without
 * running out of room. The lobby, the renderer and the flight model all read
 * their physical limits from here, so the visible wall is exactly the wall the
 * ship hits: there are no invisible fences in the middle of the sky.
 */
export type MpMapId = 'colosseum' | 'orbital' | 'cryo';

/**
 * Real limits of an arena. `cylinder` is the Colosseum (stone wall, sand floor,
 * cloth roof); `sphere` is the open belts, closed by a visible energy dome.
 * Either way the surface a hull stops against is drawn by the world.
 */
export interface MpBounds {
  shape: 'cylinder' | 'sphere';
  /** Wall distance for a cylinder, dome radius for a sphere. */
  radius: number;
  /** Lowest altitude a hull can reach (cylinder arenas only). */
  floor: number;
  /** Highest altitude a hull can reach (cylinder arenas only). */
  ceiling: number;
}

export interface MpMapDef {
  id: MpMapId;
  name: string;
  subtitle: string;
  description: string;
  /** Single-player level whose palette, fog and sky dress the arena. */
  levelId: string;
  /** Cover art shown on the lobby map card. */
  image?: string;
  accent: string;
  glow: string;
  /** Diameter shown in the lobby. */
  size: string;
  /** Fog is far thinner than on the rails so the far walls stay readable. */
  fogDensity: number;
  bounds: MpBounds;
  /** Where hulls spawn, as a fraction of the wall radius. */
  spawnRadius: number;
}

const KM = 1000;

export const MP_MAPS: MpMapDef[] = [
  {
    id: 'colosseum',
    name: 'Grand Colloseum',
    subtitle: 'Roman amphitheatre',
    description:
      'A colossal stone amphitheatre: sand floor, four tiers of seating, arches and banners on every ring. The travertine wall is the edge of the world — clip it and your shields pay for it.',
    levelId: 'oasis',
    image: '/maps/colosseum.jpg',
    accent: '#f0b26b',
    glow: '#ffd9a0',
    size: `${(1.12 * KM / 1000).toFixed(2)} km wide`,
    fogDensity: 0.0007,
    bounds: { shape: 'cylinder', radius: 560, floor: -170, ceiling: 300 },
    spawnRadius: 0.28,
  },
  {
    id: 'orbital',
    name: 'Orbital Belt',
    subtitle: 'Open asteroid field',
    description:
      'The original free-for-all graveyard: tumbling basalt at every altitude inside a belt of far rocks. The outer ring is solid — ram it and you will feel it.',
    levelId: 'kepler',
    image: '/maps/orbital.jpg',
    accent: '#67e8f9',
    glow: '#a5f3fc',
    size: `${(1.28 * KM / 1000).toFixed(2)} km wide`,
    fogDensity: 0.0009,
    bounds: { shape: 'sphere', radius: 640, floor: -640, ceiling: 640 },
    spawnRadius: 0.24,
  },
  {
    id: 'cryo',
    name: 'Cryo Ring',
    subtitle: 'Glacier shards',
    description:
      'A frozen ring of floating ice shards inside a pale aurora. Long sight lines, sharp crystal cover and a glacier wall that closes the arena at the halo.',
    levelId: 'ice',
    image: '/maps/cryo.jpg',
    accent: '#9be7ff',
    glow: '#e6faff',
    size: `${(1.2 * KM / 1000).toFixed(2)} km wide`,
    fogDensity: 0.001,
    bounds: { shape: 'sphere', radius: 600, floor: -600, ceiling: 600 },
    spawnRadius: 0.26,
  },
];

export function mpMapById(id: string): MpMapDef {
  return MP_MAPS.find((map) => map.id === id) ?? MP_MAPS[0];
}

/** Kind of solid scenery a hull can ram inside the dome. */
export type MpObstacleKind = 'obelisk' | 'boulder' | 'asteroid' | 'shard';

/**
 * One solid piece of scenery. The renderer builds its mesh from this record and
 * the flight model collides against it, so the rock you see is exactly the rock
 * that dents your shields.
 */
export interface MpObstacle {
  kind: MpObstacleKind;
  x: number;
  y: number;
  z: number;
  /** Mesh scale, applied by the arena builders to their unit geometry. */
  sx: number;
  sy: number;
  sz: number;
  /** Mesh rotation, in radians. */
  rx: number;
  ry: number;
  rz: number;
  /** Sphere for rocks and shards, pillar for a standing obelisk. */
  shape: 'sphere' | 'pillar';
  /** Sphere radius, or the horizontal radius of a pillar. */
  radius: number;
  /** Pillar extent; unused by spheres. */
  yMin: number;
  yMax: number;
}

const OBSTACLE_SEEDS: Record<MpMapId, number> = {
  colosseum: 0xc01a5e,
  orbital: 0x5eed,
  cryo: 0x1ce5,
};

const OBSTACLE_CACHE = new Map<MpMapId, MpObstacle[]>();

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Solid scenery of an arena. Deterministic, so host, guest and renderer agree
 * down to the last boulder; positions stay outside the spawn bubble.
 */
export function mpObstacles(mapId: MpMapId): MpObstacle[] {
  const cached = OBSTACLE_CACHE.get(mapId);
  if (cached) return cached;
  const map = mpMapById(mapId);
  const radius = map.bounds.radius;
  const rng = seededRandom(OBSTACLE_SEEDS[mapId]);
  const obstacles: MpObstacle[] = [];

  if (mapId === 'colosseum') {
    const floorY = map.bounds.floor;
    for (let i = 0; i < 4; i += 1) {
      const angle = (i / 4) * Math.PI * 2 + Math.PI / 4;
      obstacles.push({
        kind: 'obelisk',
        x: Math.cos(angle) * radius * 0.55,
        y: floorY + 114,
        z: Math.sin(angle) * radius * 0.55,
        sx: 1,
        sy: 1,
        sz: 1,
        rx: 0,
        ry: -angle,
        rz: 0,
        shape: 'pillar',
        radius: 17,
        yMin: floorY,
        yMax: floorY + 228,
      });
    }
    for (let i = 0; i < 28; i += 1) {
      const angle = rng() * Math.PI * 2;
      const dist = radius * (0.5 + rng() * 0.44);
      const sx = 6 + rng() * 12;
      const sy = 4 + rng() * 8;
      const sz = 6 + rng() * 12;
      obstacles.push({
        kind: 'boulder',
        x: Math.cos(angle) * dist,
        y: floorY + 5 + rng() * 7,
        z: Math.sin(angle) * dist,
        sx,
        sy,
        sz,
        rx: rng() * Math.PI,
        ry: rng() * Math.PI,
        rz: rng() * Math.PI,
        shape: 'sphere',
        radius: Math.max(sx, sz) * 0.72,
        yMin: 0,
        yMax: 0,
      });
    }
  } else if (mapId === 'orbital') {
    for (let i = 0; i < 64; i += 1) {
      const angle = rng() * Math.PI * 2;
      const dist = radius * (0.5 + rng() * 0.44);
      const scale = 7 + rng() * 20;
      obstacles.push({
        kind: 'asteroid',
        x: Math.cos(angle) * dist,
        y: (rng() - 0.5) * radius * 0.8,
        z: Math.sin(angle) * dist,
        sx: scale,
        sy: scale,
        sz: scale,
        rx: rng() * Math.PI,
        ry: rng() * Math.PI,
        rz: rng() * Math.PI,
        shape: 'sphere',
        radius: scale * 0.8,
        yMin: 0,
        yMax: 0,
      });
    }
  } else {
    for (let i = 0; i < 120; i += 1) {
      const angle = rng() * Math.PI * 2;
      const dist = radius * (0.55 + rng() * 0.35);
      const scale = 9 + rng() * 44;
      obstacles.push({
        kind: 'shard',
        x: Math.cos(angle) * dist,
        y: (rng() - 0.5) * radius * 0.8,
        z: Math.sin(angle) * dist,
        sx: scale,
        sy: scale * (0.6 + rng() * 1.5),
        sz: scale,
        rx: rng() * Math.PI,
        ry: rng() * Math.PI,
        rz: rng() * Math.PI,
        shape: 'sphere',
        radius: scale * 0.72,
        yMin: 0,
        yMax: 0,
      });
    }
  }

  OBSTACLE_CACHE.set(mapId, obstacles);
  return obstacles;
}
