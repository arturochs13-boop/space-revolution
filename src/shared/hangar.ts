/**
 * Custom hangar ships — shared between the browser client and the Devvit
 * server so a blueprint is validated with the exact same rules on both ends.
 *
 * A blueprint is data only (no Three.js types here): the client turns it into a
 * hull, the server only stores and validates it against the player's account.
 */

export type HangarTemplateId = 'vanguard' | 'lancer' | 'bulwark';

export type PartKind =
  | 'wing'
  | 'cannon'
  | 'engine'
  | 'armor'
  | 'pod'
  | 'sensor'
  | 'rack'
  | 'railgun'
  | 'shield'
  | 'thruster'
  | 'jammer';

/** Hardpoints a blueprint can bolt parts onto. One part per slot. */
export type MountSlot = 'wingL' | 'wingR' | 'nose' | 'body' | 'engineL' | 'engineR';

export interface HangarPaint {
  hull: number;
  accent: number;
}

export interface HangarPart {
  kind: PartKind;
  slot: MountSlot;
}

export interface HangarBlueprint {
  version: 1;
  id: string;
  name: string;
  template: HangarTemplateId;
  parts: HangarPart[];
  paint: HangarPaint;
  updatedAt: number;
}

export interface HangarState {
  ships: HangarBlueprint[];
  activeId: string | null;
}

export interface PartSpec {
  label: string;
  blurb: string;
  /** Hull mass; the template lift budget must not be exceeded. */
  mass: number;
  shield: number;
  speed: number;
  damage: number;
  /** Seconds shaved off the stock fire interval (negative = slower). */
  fireRate: number;
  cooling: number;
  slots: MountSlot[];
  /** Hard cap of this kind on a single hull. */
  limit: number;
  accent: number;
}

export interface TemplateSpec {
  label: string;
  role: string;
  blurb: string;
  massBudget: number;
  hull: number;
  accent: number;
}

export const HANGAR_VERSION = 1 as const;
export const HANGAR_MAX_SHIPS = 6;
export const HANGAR_MAX_PARTS = 8;
export const HANGAR_NAME_MIN = 3;
export const HANGAR_NAME_MAX = 18;

/** Every legal hardpoint, in the order the builder lists them. */
export const MOUNT_SLOTS: MountSlot[] = ['nose', 'wingL', 'wingR', 'body', 'engineL', 'engineR'];

export const SLOT_LABELS: Record<MountSlot, string> = {
  nose: 'Nose',
  wingL: 'Left wing',
  wingR: 'Right wing',
  body: 'Fuselage',
  engineL: 'Left engine',
  engineR: 'Right engine',
};

export const PART_CATALOG: Record<PartKind, PartSpec> = {
  cannon: {
    label: 'Pulse cannon',
    blurb: '+damage, +mass. Nose hardpoint only.',
    mass: 1.4,
    shield: 0,
    speed: -0.02,
    damage: 2.2,
    fireRate: 0.008,
    cooling: -0.01,
    slots: ['nose'],
    limit: 2,
    accent: 0xffb057,
  },
  railgun: {
    label: 'Rail lance',
    blurb: 'Massive alpha strike, huge power draw. Nose hardpoint only.',
    mass: 2.2,
    shield: 0,
    speed: -0.05,
    damage: 4.8,
    fireRate: -0.012,
    cooling: -0.05,
    slots: ['nose'],
    limit: 1,
    accent: 0xff5d73,
  },
  wing: {
    label: 'Swept wing',
    blurb: 'Adds lift and agility. Wing hardpoints only.',
    mass: 1.1,
    shield: 4,
    speed: 0.05,
    damage: 0,
    fireRate: 0,
    cooling: 0.02,
    slots: ['wingL', 'wingR'],
    limit: 2,
    accent: 0x67e8f9,
  },
  engine: {
    label: 'Ion engine',
    blurb: 'Extra thrust. Engine hardpoints only.',
    mass: 1.3,
    shield: 0,
    speed: 0.09,
    damage: 0,
    fireRate: -0.002,
    cooling: 0.03,
    slots: ['engineL', 'engineR'],
    limit: 2,
    accent: 0x9be8ff,
  },
  thruster: {
    label: 'Vector nozzles',
    blurb: 'Thrust vectoring: quick turns at almost no weight. Wing or engine.',
    mass: 0.9,
    shield: 0,
    speed: 0.07,
    damage: 0,
    fireRate: -0.002,
    cooling: 0.03,
    slots: ['wingL', 'wingR', 'engineL', 'engineR'],
    limit: 2,
    accent: 0x7dd3fc,
  },
  armor: {
    label: 'Ablative plate',
    blurb: 'Heavy shielding, slower hull. Body or engine mount.',
    mass: 2,
    shield: 18,
    speed: -0.07,
    damage: 0,
    fireRate: -0.004,
    cooling: -0.02,
    slots: ['body', 'engineL', 'engineR'],
    limit: 3,
    accent: 0xc8b99f,
  },
  shield: {
    label: 'Deflector array',
    blurb: 'Emitter ring that hardens the hull. Heavy shell, big shields.',
    mass: 1.2,
    shield: 22,
    speed: -0.03,
    damage: 0,
    fireRate: 0,
    cooling: 0.02,
    slots: ['body', 'wingL', 'wingR'],
    limit: 2,
    accent: 0x60a5fa,
  },
  pod: {
    label: 'Sensor pod',
    blurb: 'Cooling and a little shield. Body or wing mount.',
    mass: 0.7,
    shield: 6,
    speed: 0,
    damage: 0,
    fireRate: 0.002,
    cooling: 0.05,
    slots: ['body', 'wingL', 'wingR'],
    limit: 2,
    accent: 0xa3e635,
  },
  sensor: {
    label: 'Targeting array',
    blurb: 'Tighter fire interval. Nose or body mount.',
    mass: 0.6,
    shield: 2,
    speed: -0.01,
    damage: 0.6,
    fireRate: 0.01,
    cooling: 0.01,
    slots: ['nose', 'body'],
    limit: 2,
    accent: 0xf472b6,
  },
  rack: {
    label: 'Missile rack',
    blurb: 'Heavy punch, heavy weight. Body mount only.',
    mass: 1.8,
    shield: 0,
    speed: -0.04,
    damage: 3.4,
    fireRate: -0.006,
    cooling: -0.03,
    slots: ['body'],
    limit: 1,
    accent: 0xff7a5c,
  },
  jammer: {
    label: 'ECM jammer',
    blurb: 'Cools the guns and spoils enemy locks. Body or wing mount.',
    mass: 1,
    shield: 6,
    speed: -0.01,
    damage: 0.4,
    fireRate: 0.006,
    cooling: 0.06,
    slots: ['body', 'wingL', 'wingR'],
    limit: 1,
    accent: 0xb388ff,
  },
};

export const TEMPLATES: Record<HangarTemplateId, TemplateSpec> = {
  vanguard: {
    label: 'Vanguard',
    role: 'Balanced',
    blurb: 'Fleet-standard hull. The safest frame for a first custom build.',
    massBudget: 8,
    hull: 0xb7c6da,
    accent: 0x67e8f9,
  },
  lancer: {
    label: 'Lancer',
    role: 'Interceptor',
    blurb: 'Light frame: fast but fragile, and it runs out of lift quickly.',
    massBudget: 6,
    hull: 0xd7e6f5,
    accent: 0xa3e635,
  },
  bulwark: {
    label: 'Bulwark',
    role: 'Heavy assault',
    blurb: 'Reinforced frame: the largest lift budget, the slowest turn.',
    massBudget: 10,
    hull: 0xc8b99f,
    accent: 0xffa94d,
  },
};

export const TEMPLATE_IDS: HangarTemplateId[] = ['vanguard', 'lancer', 'bulwark'];

export function templateSpec(template: HangarTemplateId): TemplateSpec {
  return TEMPLATES[template] ?? TEMPLATES.vanguard;
}

export function partSpec(kind: PartKind): PartSpec {
  return PART_CATALOG[kind] ?? PART_CATALOG.armor;
}

export function partMass(parts: HangarPart[]): number {
  return parts.reduce((sum, part) => sum + partSpec(part.kind).mass, 0);
}

export function countKind(parts: HangarPart[], kind: PartKind): number {
  return parts.filter((part) => part.kind === kind).length;
}

/** True when the slot is still free on this hull. */
export function slotFree(parts: HangarPart[], slot: MountSlot): boolean {
  return !parts.some((part) => part.slot === slot);
}

export interface RuleViolation {
  code: 'mass' | 'limit' | 'slot' | 'slot-free' | 'parts' | 'name';
  message: string;
}

/**
 * The builder asks `canAddPart` before enabling a part button, so a hull can
 * never hold something the server would reject later.
 */
export function canAddPart(
  blueprint: Pick<HangarBlueprint, 'template' | 'parts'>,
  kind: PartKind,
  slot: MountSlot,
): RuleViolation | null {
  const spec = partSpec(kind);
  const template = templateSpec(blueprint.template);
  if (!spec.slots.includes(slot)) {
    return { code: 'slot', message: `${spec.label} cannot mount on the ${SLOT_LABELS[slot].toLowerCase()}.` };
  }
  if (!slotFree(blueprint.parts, slot)) {
    return { code: 'slot-free', message: `${SLOT_LABELS[slot]} is already occupied.` };
  }
  if (blueprint.parts.length >= HANGAR_MAX_PARTS) {
    return { code: 'parts', message: `A hull carries at most ${HANGAR_MAX_PARTS} parts.` };
  }
  if (countKind(blueprint.parts, kind) >= spec.limit) {
    return { code: 'limit', message: `Only ${spec.limit} × ${spec.label.toLowerCase()} per hull.` };
  }
  const nextMass = partMass(blueprint.parts) + spec.mass;
  if (nextMass > template.massBudget) {
    return {
      code: 'mass',
      message: `${template.label} lift budget is ${template.massBudget}. Adding this needs ${nextMass.toFixed(1)}.`,
    };
  }
  return null;
}

/** Full blueprint validation, used before saving on the client and the server. */
export function validateBlueprint(value: unknown): { ok: true; blueprint: HangarBlueprint } | { ok: false; error: string } {
  if (!value || typeof value !== 'object') return { ok: false, error: 'Blueprint must be an object.' };
  const raw = value as Partial<HangarBlueprint>;
  if (raw.version !== HANGAR_VERSION) return { ok: false, error: 'Unsupported blueprint version.' };
  if (typeof raw.id !== 'string' || raw.id.length < 6 || raw.id.length > 48) {
    return { ok: false, error: 'Blueprint id is missing or malformed.' };
  }
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (name.length < HANGAR_NAME_MIN || name.length > HANGAR_NAME_MAX) {
    return { ok: false, error: `Ship name must be ${HANGAR_NAME_MIN}-${HANGAR_NAME_MAX} characters.` };
  }
  const template = raw.template as HangarTemplateId;
  if (!TEMPLATE_IDS.includes(template)) return { ok: false, error: 'Unknown hull template.' };
  if (!Array.isArray(raw.parts) || raw.parts.length > HANGAR_MAX_PARTS) {
    return { ok: false, error: 'Too many parts.' };
  }

  const parts: HangarPart[] = [];
  for (const entry of raw.parts) {
    const kind = entry?.kind as PartKind;
    const slot = entry?.slot as MountSlot;
    if (!(kind in PART_CATALOG) || !MOUNT_SLOTS.includes(slot)) {
      return { ok: false, error: 'A part uses an unknown type or hardpoint.' };
    }
    const violation = canAddPart({ template, parts }, kind, slot);
    if (violation) return { ok: false, error: violation.message };
    parts.push({ kind, slot });
  }

  const paint: HangarPaint = {
    hull: normaliseHex(raw.paint?.hull, templateSpec(template).hull),
    accent: normaliseHex(raw.paint?.accent, templateSpec(template).accent),
  };

  return {
    ok: true,
    blueprint: {
      version: HANGAR_VERSION,
      id: raw.id,
      name,
      template,
      parts,
      paint,
      updatedAt: Number.isFinite(raw.updatedAt) ? Number(raw.updatedAt) : Date.now(),
    },
  };
}

function normaliseHex(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(0xffffff, Math.round(value)));
}

export function isHangarState(value: unknown): value is HangarState {
  if (!value || typeof value !== 'object') return false;
  const state = value as Partial<HangarState>;
  if (!Array.isArray(state.ships) || state.ships.length > HANGAR_MAX_SHIPS) return false;
  if (state.activeId !== null && typeof state.activeId !== 'string') return false;
  return state.ships.every((ship) => validateBlueprint(ship).ok);
}
