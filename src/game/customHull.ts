import * as THREE from 'three';
import type { ShipDef } from './ships';
import { buildShipModel, shipById } from './ships';
import type { HangarBlueprint, HangarPart, MountSlot, PartKind } from '../shared/hangar';
import { partSpec } from '../shared/hangar';

/**
 * A custom hull is the stock template mesh plus the parts the player bolted on.
 * Stats are derived from the same catalogue the server validates, so a saved
 * blueprint always flies with the numbers the builder displayed.
 */
export function blueprintShipDef(blueprint: HangarBlueprint): ShipDef {
  const base = shipById(blueprint.template);
  let speed = base.speed;
  let maxShields = base.maxShields;
  let laserDamage = base.laserDamage;
  let fireInterval = base.fireInterval;
  let cooling = base.cooling;
  let rollCooldown = base.rollCooldown;

  for (const part of blueprint.parts) {
    const spec = partSpec(part.kind);
    speed += spec.speed;
    maxShields += spec.shield;
    laserDamage += spec.damage;
    fireInterval -= spec.fireRate;
    cooling += spec.cooling;
    rollCooldown += spec.mass * 0.02;
  }

  return {
    ...base,
    name: blueprint.name,
    role: 'Custom build',
    blurb: describeBuild(blueprint),
    hull: blueprint.paint.hull,
    accent: blueprint.paint.accent,
    speed: clamp(speed, 0.66, 1.42),
    maxShields: Math.round(clamp(maxShields, 55, 240)),
    laserDamage: Math.round(clamp(laserDamage, 4.5, 26) * 10) / 10,
    fireInterval: Math.round(clamp(fireInterval, 0.055, 0.17) * 1000) / 1000,
    cooling: Math.round(clamp(cooling, 0.14, 0.42) * 1000) / 1000,
    rollCooldown: Math.round(clamp(rollCooldown, 0.95, 2) * 100) / 100,
  };
}

function describeBuild(blueprint: HangarBlueprint): string {
  if (blueprint.parts.length === 0) return 'Stock frame, no modules fitted.';
  const counts = new Map<PartKind, number>();
  for (const part of blueprint.parts) counts.set(part.kind, (counts.get(part.kind) ?? 0) + 1);
  return [...counts.entries()]
    .map(([kind, count]) => `${count}× ${partSpec(kind).label.toLowerCase()}`)
    .join(' · ');
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Hardpoint anchors in the stock hull's local space. */
const SLOT_ANCHORS: Record<MountSlot, { pos: [number, number, number]; rot: [number, number, number] }> = {
  nose: { pos: [0, 0.05, -3.15], rot: [0, 0, 0] },
  wingL: { pos: [-2.55, -0.02, 0.35], rot: [0, 0, 0] },
  wingR: { pos: [2.55, -0.02, 0.35], rot: [0, 0, 0] },
  body: { pos: [0, 0.62, 1.5], rot: [0, 0, 0] },
  engineL: { pos: [-1.05, -0.02, 2.5], rot: [0, 0, 0] },
  engineR: { pos: [1.05, -0.02, 2.5], rot: [0, 0, 0] },
};

function hullMaterial(color: number, metalness = 0.85, roughness = 0.32): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, metalness, roughness, flatShading: true });
}

function accentMaterial(color: number): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color,
    emissive: new THREE.Color(color).multiplyScalar(0.55),
    emissiveIntensity: 0.9,
    metalness: 0.4,
    roughness: 0.35,
    flatShading: true,
  });
}

/** Campana de tobera real (lathe) con un núcleo brillante visible desde atrás. */
function nozzleModule(mat: THREE.Material, glowMat: THREE.Material, radius: number, length: number): THREE.Group {
  const group = new THREE.Group();
  const profile: THREE.Vector2[] = [];
  for (let i = 0; i <= 7; i++) {
    const t = i / 7;
    profile.push(new THREE.Vector2(radius * (0.5 + 0.5 * Math.pow(t, 1.7)), length * t));
  }
  const bell = new THREE.Mesh(new THREE.LatheGeometry(profile, 20), mat);
  bell.rotation.x = Math.PI / 2; // el eje de la campana apunta hacia +Z
  group.add(bell);
  const core = new THREE.Mesh(new THREE.SphereGeometry(radius * 0.46, 14, 10), glowMat);
  core.position.z = length * 0.16;
  group.add(core);
  return group;
}

/** Tornillos pequeños que venden la escala de las placas. */
function bolt(mat: THREE.Material, x: number, y: number, z: number, r = 0.028): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(r, r, 0.03, 6), mat);
  mesh.rotation.x = Math.PI / 2;
  mesh.position.set(x, y, z);
  return mesh;
}

/**
 * Módulo de acople con detalle mecánico: paneles, remaches, toberas y emisores.
 * Cada pieza se construye a escala del casco (1 unidad ≈ 1 m) y se ancla luego
 * en su hardpoint, así que todas comparten el mismo lenguaje visual.
 */
function buildPart(part: HangarPart, hull: number, accent: number): THREE.Object3D {
  const group = new THREE.Group();
  const spec = partSpec(part.kind);
  const paint = hullMaterial(hull, 0.9, 0.3);
  const trim = hullMaterial(hull, 0.72, 0.5);
  const darkMetal = new THREE.MeshStandardMaterial({ color: 0x27303f, metalness: 0.95, roughness: 0.28 });
  const steel = new THREE.MeshStandardMaterial({ color: 0x97a5b8, metalness: 0.99, roughness: 0.16 });
  const glow = accentMaterial(accent);
  const side = part.slot === 'wingL' || part.slot === 'engineL' ? -1 : 1;

  switch (part.kind) {
    case 'wing': {
      // Ala de barrido real: perfil extruido con diedro, winglet y línea de panel.
      const shape = new THREE.Shape();
      shape.moveTo(0, -0.6);
      shape.lineTo(side * 1.58, -0.12);
      shape.lineTo(side * 1.5, 0.52);
      shape.lineTo(0, 0.76);
      shape.closePath();
      const geo = new THREE.ExtrudeGeometry(shape, {
        depth: 0.085,
        bevelEnabled: true,
        bevelSize: 0.022,
        bevelThickness: 0.022,
        bevelSegments: 2,
      });
      geo.rotateX(-Math.PI / 2);
      const wing = new THREE.Mesh(geo, paint);
      wing.rotation.z = side * 0.045;
      group.add(wing);

      // Larguero oscuro bajo el ala y franja de energía en el borde de ataque.
      const spar = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.035, 0.14), darkMetal);
      spar.position.set(side * 0.78, 0.07, -0.22);
      spar.rotation.y = side * 0.29;
      group.add(spar);
      const strip = new THREE.Mesh(new THREE.BoxGeometry(1.42, 0.03, 0.05), glow);
      strip.position.set(side * 0.74, 0.06, -0.34);
      strip.rotation.y = side * 0.29;
      group.add(strip);

      // Winglet con baliza y remaches en el encastre.
      const winglet = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.26, 0.62), darkMetal);
      winglet.position.set(side * 1.58, 0.14, 0.12);
      winglet.rotation.z = side * -0.22;
      group.add(winglet);
      const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 6), glow);
      beacon.position.set(side * 1.58, 0.26, 0.12);
      group.add(beacon);
      for (let i = 0; i < 3; i++) group.add(bolt(steel, side * (0.2 + i * 0.16), 0.07, 0.16));
      break;
    }
    case 'cannon': {
      // Puntales, cañones gemelos con anillos de refrigeración y freno de boca.
      for (const x of [-0.48, 0.48]) {
        const pylon = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.2, 0.52), darkMetal);
        pylon.position.set(x, 0.01, 0.04);
        group.add(pylon);
        const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.13, 2, 14), steel);
        barrel.rotation.x = Math.PI / 2;
        barrel.position.set(x, 0, -1.02);
        group.add(barrel);
        for (let i = 0; i < 4; i++) {
          const ring = new THREE.Mesh(new THREE.TorusGeometry(0.137, 0.026, 6, 16), darkMetal);
          ring.position.set(x, 0, -0.42 - i * 0.32);
          group.add(ring);
        }
        const brake = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.135, 0.28, 12), darkMetal);
        brake.rotation.x = Math.PI / 2;
        brake.position.set(x, 0, -2.04);
        group.add(brake);
        const muzzle = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.05, 12), glow);
        muzzle.rotation.x = Math.PI / 2;
        muzzle.position.set(x, 0, -2.18);
        group.add(muzzle);
      }
      const drum = new THREE.Mesh(new THREE.CylinderGeometry(0.21, 0.21, 0.46, 14), darkMetal);
      drum.rotation.z = Math.PI / 2;
      drum.position.set(0, 0.18, 0.14);
      group.add(drum);
      const feed = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.1, 0.3), trim);
      feed.position.set(0, 0.1, -0.1);
      group.add(feed);
      break;
    }
    case 'engine': {
      const nacelle = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.44, 1.25, 16), paint);
      nacelle.rotation.x = Math.PI / 2;
      nacelle.position.z = 0.45;
      group.add(nacelle);
      const intake = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.05, 8, 20), darkMetal);
      intake.position.z = -0.2;
      group.add(intake);
      const fan = new THREE.Mesh(new THREE.CircleGeometry(0.36, 18), darkMetal);
      fan.rotation.y = Math.PI;
      fan.position.z = -0.19;
      group.add(fan);
      const nozzle = nozzleModule(steel, glow, 0.34, 0.46);
      nozzle.position.z = 1.06;
      group.add(nozzle);
      for (let i = 0; i < 6; i++) {
        const gill = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.22, 0.34), darkMetal);
        const angle = (i / 6) * Math.PI * 2;
        gill.position.set(Math.cos(angle) * 0.41, Math.sin(angle) * 0.41, 0.6);
        gill.rotation.z = angle;
        group.add(gill);
      }
      const feed = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 1.1, 8), steel);
      feed.rotation.x = Math.PI / 2;
      feed.position.set(0, 0.4, 0.32);
      group.add(feed);
      break;
    }
    case 'armor': {
      // Placas escalonadas con bisel, rigidizador dorsal y remaches.
      const base = new THREE.Mesh(new THREE.BoxGeometry(1.46, 0.14, 2.16), hullMaterial(hull, 0.7, 0.52));
      base.rotation.x = -0.04;
      group.add(base);
      const upper = new THREE.Mesh(new THREE.BoxGeometry(1.16, 0.12, 1.72), paint);
      upper.position.set(0, 0.11, -0.04);
      upper.rotation.x = -0.04;
      group.add(upper);
      const spine = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.16, 1.5), darkMetal);
      spine.position.set(0, 0.18, 0);
      group.add(spine);
      for (const z of [-0.72, -0.24, 0.24, 0.72]) {
        const rib = new THREE.Mesh(new THREE.BoxGeometry(1.02, 0.05, 0.08), trim);
        rib.position.set(0, 0.15, z);
        group.add(rib);
      }
      for (const sx of [-1, 1]) {
        for (const z of [-0.82, 0, 0.82]) group.add(bolt(steel, sx * 0.62, 0.06, z));
        const skirt = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.2, 2.05), darkMetal);
        skirt.position.set(sx * 0.72, -0.05, 0);
        group.add(skirt);
      }
      break;
    }
    case 'pod': {
      // Pod sensor con cardán, triple lente y antena.
      const shell = new THREE.Mesh(new THREE.SphereGeometry(0.4, 16, 12), paint);
      shell.scale.set(1, 0.82, 1.45);
      group.add(shell);
      const collar = new THREE.Mesh(new THREE.TorusGeometry(0.38, 0.04, 8, 20), darkMetal);
      collar.rotation.x = Math.PI / 2;
      collar.position.z = 0.1;
      group.add(collar);
      for (const [dx, dy] of [
        [0, 0],
        [-0.16, 0.1],
        [0.16, 0.1],
      ]) {
        const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.11, 0.08, 14), dx === 0 ? glow : steel);
        lens.rotation.x = Math.PI / 2;
        lens.position.set(dx, dy, -0.54);
        group.add(lens);
      }
      const antenna = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.5, 5), steel);
      antenna.position.set(0.2, 0.32, 0.18);
      antenna.rotation.z = -0.2;
      group.add(antenna);
      break;
    }
    case 'sensor': {
      // Base de mástil, parabólica abierta y panel de antenas en fase.
      const base = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.34, 0.12, 14), trim);
      group.add(base);
      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.075, 0.62, 10), darkMetal);
      mast.position.y = 0.34;
      group.add(mast);
      const dish = new THREE.Mesh(new THREE.ConeGeometry(0.36, 0.26, 20, 1, true), steel);
      dish.rotation.x = Math.PI;
      dish.position.y = 0.72;
      group.add(dish);
      const feed = new THREE.Mesh(new THREE.SphereGeometry(0.055, 10, 8), glow);
      feed.position.y = 0.72;
      group.add(feed);
      for (let i = 0; i < 5; i++) {
        const tile = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.05, 0.09), i % 2 ? darkMetal : glow);
        tile.position.set(-0.2 + i * 0.1, 0.09, 0.24);
        group.add(tile);
      }
      break;
    }
    case 'rack': {
      // Lanzador de cuatro tubos con deflector de gases y franja de aviso.
      const body = new THREE.Mesh(new THREE.BoxGeometry(1.08, 0.28, 1.24), paint);
      group.add(body);
      const roof = new THREE.Mesh(new THREE.BoxGeometry(0.94, 0.1, 0.96), trim);
      roof.position.y = 0.17;
      group.add(roof);
      for (const x of [-0.26, 0.26]) {
        for (const y of [0.02, 0.16]) {
          const tube = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 1.1, 12), darkMetal);
          tube.rotation.x = Math.PI / 2;
          tube.position.set(x, y, 0);
          group.add(tube);
          const cap = new THREE.Mesh(new THREE.ConeGeometry(0.115, 0.22, 12), accentMaterial(spec.accent));
          cap.rotation.x = -Math.PI / 2;
          cap.position.set(x, y, -0.66);
          group.add(cap);
        }
      }
      const deflector = new THREE.Mesh(new THREE.BoxGeometry(1.12, 0.3, 0.06), darkMetal);
      deflector.position.z = 0.64;
      group.add(deflector);
      const hazard = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.04, 0.05), glow);
      hazard.position.set(0, 0.24, -0.55);
      group.add(hazard);
      break;
    }
    case 'railgun': {
      // Bloque de recámara, doble rail, bobinas de aceleración y condensadores.
      const block = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.4, 0.9), trim);
      block.position.z = 0.2;
      group.add(block);
      for (const x of [-0.16, 0.16]) {
        const rail = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.1, 2.5), steel);
        rail.position.set(x, 0.02, -1.05);
        group.add(rail);
      }
      for (let i = 0; i < 5; i++) {
        const coil = new THREE.Mesh(new THREE.TorusGeometry(0.21, 0.045, 8, 18), i % 2 ? darkMetal : glow);
        coil.position.z = -0.24 - i * 0.4;
        group.add(coil);
      }
      const fork = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.16, 0.12), darkMetal);
      fork.position.z = -1.98;
      group.add(fork);
      for (const x of [-0.18, 0.18]) {
        const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.62, 12), darkMetal);
        cap.rotation.z = Math.PI / 2;
        cap.position.set(x * 1.6, 0.24, 0.42);
        group.add(cap);
      }
      const bus = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.7, 8), glow);
      bus.rotation.z = Math.PI / 2;
      bus.position.set(0, 0.24, 0.42);
      group.add(bus);
      break;
    }
    case 'shield': {
      // Anillo deflector con radios, disipadores y burbuja translúcida.
      const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.3, 0.2, 16), trim);
      group.add(hub);
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.62, 0.055, 10, 28), darkMetal);
      ring.rotation.x = Math.PI / 2;
      group.add(ring);
      for (let i = 0; i < 4; i++) {
        const angle = (i / 4) * Math.PI * 2 + Math.PI / 4;
        const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.07, 0.09), steel);
        spoke.position.set(Math.cos(angle) * 0.33, Math.sin(angle) * 0.33, 0);
        spoke.rotation.z = angle;
        group.add(spoke);
        const emitter = new THREE.Mesh(new THREE.SphereGeometry(0.07, 10, 8), glow);
        emitter.position.set(Math.cos(angle) * 0.62, Math.sin(angle) * 0.62, 0);
        group.add(emitter);
      }
      const bubbleMat = new THREE.MeshPhysicalMaterial({
        color: accent,
        metalness: 0,
        roughness: 0.08,
        transparent: true,
        opacity: 0.16,
        emissive: new THREE.Color(accent).multiplyScalar(0.4),
        emissiveIntensity: 0.6,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const bubble = new THREE.Mesh(new THREE.SphereGeometry(0.86, 20, 14), bubbleMat);
      bubble.scale.set(1, 0.72, 1.1);
      group.add(bubble);
      break;
    }
    case 'thruster': {
      // Tobera vectorial con cardán, aletas de control y penacho.
      const gimbal = new THREE.Mesh(new THREE.SphereGeometry(0.2, 14, 10), darkMetal);
      group.add(gimbal);
      const housing = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.28, 0.5, 14), paint);
      housing.rotation.x = Math.PI / 2;
      housing.position.z = -0.28;
      group.add(housing);
      const nozzle = nozzleModule(steel, glow, 0.26, 0.38);
      nozzle.position.z = 0.12;
      group.add(nozzle);
      for (const sx of [-1, 1]) {
        const fin = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.3, 0.24), darkMetal);
        fin.position.set(sx * 0.26, 0.02, -0.02);
        fin.rotation.z = sx * 0.18;
        group.add(fin);
      }
      const flame = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.5, 12, 1, true), glow);
      flame.rotation.x = Math.PI / 2;
      flame.position.z = 0.66;
      flame.scale.set(1, 1, 0.4);
      group.add(flame);
      break;
    }
    case 'jammer': {
      // Tambor ECM con parabólicas, emisores y látigos de antena.
      const drum = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.44, 0.34, 16), trim);
      group.add(drum);
      const lid = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.36, 0.1, 16), darkMetal);
      lid.position.y = 0.2;
      group.add(lid);
      for (let i = 0; i < 3; i++) {
        const angle = (i / 3) * Math.PI * 2;
        const dish = new THREE.Mesh(new THREE.ConeGeometry(0.15, 0.16, 14, 1, true), steel);
        dish.position.set(Math.cos(angle) * 0.3, 0.24, Math.sin(angle) * 0.3);
        dish.rotation.set(Math.PI / 2 - 0.5, 0, -angle);
        group.add(dish);
      }
      for (let i = 0; i < 6; i++) {
        const angle = (i / 6) * Math.PI * 2;
        const pod = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.1, 0.14), glow);
        pod.position.set(Math.cos(angle) * 0.42, 0.02, Math.sin(angle) * 0.42);
        pod.rotation.y = -angle;
        group.add(pod);
      }
      for (const sx of [-1, 1]) {
        const whip = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 0.01, 0.42, 5), steel);
        whip.position.set(sx * 0.14, 0.44, 0.1);
        whip.rotation.z = sx * 0.25;
        group.add(whip);
      }
      break;
    }
  }

  return group;
}

/** Modelo suelto de una pieza, usado por las miniaturas del hangar. */
export function buildPartModel(
  kind: PartKind,
  hull: number,
  accent: number,
  slot: MountSlot = 'nose',
): THREE.Group {
  return buildPart({ kind, slot }, hull, accent) as THREE.Group;
}

/**
 * Full flyable hull: stock template mesh plus every fitted module, scaled by the
 * template so a Bulwark build still reads as the heavy frame.
 */
export function buildCustomShipModel(blueprint: HangarBlueprint, def: ShipDef): THREE.Group {
  // buildShipModel already applies the template scale, so modules share the
  // same local space and inherit that transform.
  const group = buildShipModel(def);
  for (const part of blueprint.parts) {
    const anchor = SLOT_ANCHORS[part.slot];
    if (!anchor) continue;
    const module = buildPart(part, blueprint.paint.hull, blueprint.paint.accent);
    module.position.set(...anchor.pos);
    module.rotation.set(...anchor.rot);
    group.add(module);
  }
  return group;
}
