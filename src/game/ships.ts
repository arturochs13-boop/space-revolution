import * as THREE from 'three';
import { dressShipMaterial, makeCanopyMaterial } from './shipDetail';

export interface ShipDef {
  id: 'vanguard' | 'lancer' | 'bulwark';
  name: string;
  role: string;
  blurb: string;
  maxShields: number;
  laserDamage: number;
  fireInterval: number;
  heatPerShot: number;
  cooling: number;
  speed: number;
  railSpeed: number;
  rollCooldown: number;
  hull: number;
  accent: number;
  scale: number;
}

export const SHIPS: ShipDef[] = [
  {
    id: 'vanguard',
    name: 'Vanguard',
    role: 'Balanced',
    blurb: 'Fleet-standard hull. Solid damage, medium durability and reliable cooling.',
    maxShields: 100,
    laserDamage: 9,
    fireInterval: 0.085,
    heatPerShot: 0.05,
    cooling: 0.26,
    speed: 1,
    railSpeed: 1,
    rollCooldown: 1.35,
    hull: 0xb7c6da,
    accent: 0x67e8f9,
    scale: 1,
  },
  {
    id: 'lancer',
    name: 'Lancer',
    role: 'Interceptor',
    blurb: 'Light wing and cool engines: flies faster and fires in short bursts.',
    maxShields: 78,
    laserDamage: 7.5,
    fireInterval: 0.07,
    heatPerShot: 0.041,
    cooling: 0.31,
    speed: 1.22,
    railSpeed: 1.12,
    rollCooldown: 1.05,
    hull: 0xd7e6f5,
    accent: 0xa3e635,
    scale: 0.94,
  },
  {
    id: 'bulwark',
    name: 'Bulwark',
    role: 'Heavy assault',
    blurb: 'Reinforced armour and big cannons at the cost of manoeuvrability.',
    maxShields: 142,
    laserDamage: 12,
    fireInterval: 0.115,
    heatPerShot: 0.062,
    cooling: 0.22,
    speed: 0.84,
    railSpeed: 0.94,
    rollCooldown: 1.6,
    hull: 0xc8b99f,
    accent: 0xffa94d,
    scale: 1.12,
  },
];

export function shipById(id: string): ShipDef {
  return SHIPS.find((s) => s.id === id) ?? SHIPS[0];
}

function hullMaterial(def: ShipDef): THREE.MeshPhysicalMaterial {
  const material = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(def.hull),
    metalness: 0.94,
    roughness: 0.24,
    ior: 1.5,
    clearcoat: 0.38,
    clearcoatRoughness: 0.2,
    flatShading: false,
    envMapIntensity: 1.8,
  });
  dressShipMaterial(material, def, 'hull');
  return material;
}

function darkMaterial(def: ShipDef): THREE.MeshPhysicalMaterial {
  const material = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(0x18212f),
    metalness: 0.92,
    roughness: 0.3,
    ior: 1.5,
    clearcoat: 0.3,
    clearcoatRoughness: 0.24,
    flatShading: false,
    envMapIntensity: 1.5,
  });
  dressShipMaterial(material, def, 'dark');
  return material;
}

function panelMaterial(def: ShipDef): THREE.MeshPhysicalMaterial {
  const material = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(def.hull).multiplyScalar(0.5),
    metalness: 0.9,
    roughness: 0.3,
    ior: 1.48,
    clearcoat: 0.32,
    clearcoatRoughness: 0.25,
    flatShading: false,
    envMapIntensity: 1.6,
  });
  dressShipMaterial(material, def, 'panel');
  return material;
}

function cockpitMaterial(def: ShipDef): THREE.MeshPhysicalMaterial {
  return makeCanopyMaterial(def);
}

function glowMaterial(def: ShipDef): THREE.MeshPhysicalMaterial {
  return new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(0x05121c),
    metalness: 0.1,
    roughness: 0.5,
    ior: 1.35,
    clearcoat: 0.3,
    clearcoatRoughness: 0.2,
    emissive: def.accent,
    emissiveIntensity: 2.4,
    flatShading: false,
    envMapIntensity: 1.1,
  });
}

function accentMaterial(def: ShipDef): THREE.MeshPhysicalMaterial {
  return new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(def.accent).multiplyScalar(0.5),
    metalness: 0.72,
    roughness: 0.34,
    ior: 1.45,
    clearcoat: 0.85,
    clearcoatRoughness: 0.08,
    emissive: def.accent,
    emissiveIntensity: 0.38,
    flatShading: false,
    envMapIntensity: 1.6,
  });
}

function addDetailBox(
  group: THREE.Group,
  material: THREE.Material,
  size: [number, number, number],
  pos: [number, number, number],
  rot: [number, number, number] = [0, 0, 0],
): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), material);
  mesh.position.set(...pos);
  mesh.rotation.set(...rot);
  group.add(mesh);
  return mesh;
}

function addDetailCylinder(
  group: THREE.Group,
  material: THREE.Material,
  radius: number,
  height: number,
  pos: [number, number, number],
  rot: [number, number, number] = [0, 0, 0],
  segments = 6,
  radiusTop = radius,
): THREE.Mesh {
  const mesh = new THREE.Mesh(
    new THREE.CylinderGeometry(radiusTop, radius, height, Math.max(10, segments)),
    material,
  );
  mesh.position.set(...pos);
  mesh.rotation.set(...rot);
  group.add(mesh);
  return mesh;
}

function addDetailSphere(
  group: THREE.Group,
  material: THREE.Material,
  radius: number,
  pos: [number, number, number],
  scale: [number, number, number] = [1, 1, 1],
  segments = 8,
): THREE.Mesh {
  const sides = Math.max(14, segments);
  const mesh = new THREE.Mesh(
    new THREE.SphereGeometry(radius, sides, Math.max(9, sides - 4)),
    material,
  );
  mesh.position.set(...pos);
  mesh.scale.set(...scale);
  group.add(mesh);
  return mesh;
}

export interface EngineAnchor {
  x: number;
  y: number;
  z: number;
  radius: number;
}

/** Local-space positions of every exhaust bell, used to line up the engine FX. */
export function engineAnchors(def: ShipDef): EngineAnchor[] {
  if (def.id === 'lancer') {
    return [-1, 1].map((side) => ({ x: side * 0.62, y: 0.02, z: 2.41, radius: 0.2 }));
  }
  if (def.id === 'bulwark') {
    return [-1, 1].flatMap((side) =>
      [0, 0.66].map((inner) => ({
        x: side * (1.55 + inner),
        y: 0.02,
        z: 2.32,
        radius: 0.22,
      })),
    );
  }
  return [-1, 1].map((side) => ({ x: side * 0.86, y: 0.04, z: 2.61, radius: 0.27 }));
}

/** A thruster bell: metal shell, bright lip and an emissive exhaust disc. */
function addNozzle(
  group: THREE.Group,
  x: number,
  y: number,
  z: number,
  radius: number,
  dark: THREE.Material,
  glow: THREE.Material,
): void {
  const shell = new THREE.Mesh(
    new THREE.CylinderGeometry(radius, radius * 0.86, radius * 1.5, 16, 1, true),
    dark,
  );
  shell.rotation.x = Math.PI / 2;
  shell.position.set(x, y, z);
  group.add(shell);

  const lip = new THREE.Mesh(new THREE.TorusGeometry(radius * 0.98, radius * 0.09, 8, 24), dark);
  lip.position.set(x, y, z + radius * 0.75);
  group.add(lip);

  const core = new THREE.Mesh(new THREE.CircleGeometry(radius * 0.76, 10), glow);
  core.position.set(x, y, z + radius * 0.78);
  group.add(core);
}

/** Builds the low-poly ship mesh for a given hull. The caller owns the group. */
export function buildShipModel(def: ShipDef): THREE.Group {
  const group = new THREE.Group();
  const hull = hullMaterial(def);
  const dark = darkMaterial(def);
  const panel = panelMaterial(def);
  const cockpitMat = cockpitMaterial(def);
  const glow = glowMaterial(def);
  const accent = accentMaterial(def);

  if (def.id === 'lancer') {
    const nose = new THREE.Mesh(new THREE.ConeGeometry(0.54, 5.2, 12), hull);
    nose.rotation.x = -Math.PI / 2;
    nose.scale.set(1, 1, 0.68);
    nose.position.z = -0.3;
    group.add(nose);

    const spine = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.36, 2.4), panel);
    spine.position.set(0, 0.02, 1.5);
    group.add(spine);

    const canopy = new THREE.Mesh(new THREE.SphereGeometry(0.3, 20, 14), cockpitMat);
    canopy.scale.set(0.95, 0.52, 1.85);
    canopy.position.set(0, 0.3, 0.15);
    group.add(canopy);

    const canopyFrame = new THREE.Mesh(new THREE.BoxGeometry(0.66, 0.06, 0.14), dark);
    canopyFrame.position.set(0, 0.33, -0.2);
    group.add(canopyFrame);

    for (const side of [-1, 1]) {
      const nacelle = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.34, 1.5), hull);
      nacelle.position.set(side * 0.62, 0.02, 1.6);
      group.add(nacelle);

      const wing = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.1, 0.78), hull);
      wing.position.set(side * 1.55, 0, 0.95);
      wing.rotation.y = side * -0.5;
      wing.rotation.z = side * 0.2;
      group.add(wing);

      const stripe = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.05, 0.1), accent);
      stripe.position.set(side * 1.55, 0.07, 0.62);
      stripe.rotation.y = side * -0.5;
      stripe.rotation.z = side * 0.2;
      group.add(stripe);

      const tip = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.32, 1.25), dark);
      tip.position.set(side * 2.86, 0.02, 1.3);
      group.add(tip);

      const cannon = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 1.7, 10), dark);
      cannon.rotation.x = Math.PI / 2;
      cannon.position.set(side * 2.86, -0.02, 0.35);
      group.add(cannon);

      const muzzle = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.12, 10), accent);
      muzzle.rotation.x = Math.PI / 2;
      muzzle.position.set(side * 2.86, -0.02, -0.48);
      group.add(muzzle);

      addNozzle(group, side * 0.62, 0.02, 2.25, 0.2, dark, glow);
    }

    const fin = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.75, 0.95), dark);
    fin.position.set(0, 0.48, 1.75);
    group.add(fin);

    const finAccent = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.16, 0.8), accent);
    finAccent.position.set(0, 0.82, 1.78);
    group.add(finAccent);

    // Interceptor detailing: canards, wingtip vanes, sensor mast and hot engine collars.
    for (const side of [-1, 1]) {
      addDetailBox(group, panel, [0.95, 0.06, 0.42], [side * 0.72, 0.08, -1.32], [0, side * -0.36, side * 0.05]);
      addDetailBox(group, dark, [0.86, 0.03, 0.1], [side * 0.78, 0.13, -1.48], [0, side * -0.36, side * 0.05]);

      addDetailBox(group, dark, [0.07, 0.52, 0.5], [side * 2.88, 0.22, 1.18], [0, 0, side * -0.16]);
      addDetailBox(group, accent, [0.08, 0.07, 0.4], [side * 2.9, 0.47, 1.18], [0, 0, side * -0.16]);

      addDetailCylinder(group, dark, 0.1, 0.34, [side * 2.86, -0.02, -0.02], [Math.PI / 2, 0, 0], 6);
      addDetailCylinder(group, glow, 0.065, 0.05, [side * 2.86, -0.02, -0.2], [Math.PI / 2, 0, 0], 6);

      const collar = new THREE.Mesh(new THREE.TorusGeometry(0.27, 0.035, 8, 20), accent);
      collar.position.set(side * 0.62, 0.02, 1.02);
      group.add(collar);

      addDetailBox(group, panel, [0.24, 0.08, 1.3], [side * 1.3, 0.05, 0.92], [0, side * -0.5, side * 0.2]);
      addDetailBox(group, dark, [0.08, 0.22, 0.34], [side * 1.92, 0.1, 1.36], [0, side * -0.5, side * 0.2]);
    }

    addDetailBox(group, panel, [0.44, 0.08, 1.5], [0, 0.25, 1.32]);
    for (let i = 0; i < 3; i++) {
      addDetailBox(group, dark, [0.5, 0.035, 0.09], [0, 0.3, 0.92 + i * 0.42]);
    }

    addDetailCylinder(group, dark, 0.022, 0.95, [0, 0.62, 0.72], [0, 0, 0], 4, 0.012);
    addDetailSphere(group, glow, 0.055, [0, 1.1, 0.72], [1, 1, 1], 6);
    addDetailSphere(group, cockpitMat, 0.16, [0, -0.17, -1.62], [1, 0.62, 1.6], 8);
    addDetailBox(group, accent, [0.36, 0.04, 0.16], [0, -0.03, -2.1]);
  } else if (def.id === 'bulwark') {
    const hullBody = new THREE.Mesh(new THREE.BoxGeometry(2.5, 0.74, 3.3), hull);
    hullBody.position.set(0, 0, 0.35);
    group.add(hullBody);

    const belly = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.2, 3), dark);
    belly.position.set(0, -0.44, 0.35);
    group.add(belly);

    const nose = new THREE.Mesh(new THREE.ConeGeometry(1.02, 3, 12), hull);
    nose.rotation.x = -Math.PI / 2;
    nose.scale.set(1, 1, 0.74);
    nose.position.set(0, 0.02, -2.05);
    group.add(nose);

    const nosePlate = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.16, 1.3), panel);
    nosePlate.position.set(0, 0.16, -1.5);
    group.add(nosePlate);

    const canopy = new THREE.Mesh(new THREE.BoxGeometry(0.86, 0.42, 1.15), cockpitMat);
    canopy.position.set(0, 0.44, -0.5);
    group.add(canopy);

    const canopyRim = new THREE.Mesh(new THREE.BoxGeometry(1, 0.1, 0.16), accent);
    canopyRim.position.set(0, 0.4, -1.1);
    group.add(canopyRim);

    const rib = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.18, 2.6), panel);
    rib.position.set(0, 0.42, 0.7);
    group.add(rib);

    for (const side of [-1, 1]) {
      const pod = new THREE.Mesh(new THREE.BoxGeometry(1.35, 0.68, 2.5), dark);
      pod.position.set(side * 2, -0.06, 0.75);
      group.add(pod);

      const podTop = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.14, 2.2), panel);
      podTop.position.set(side * 2, 0.33, 0.75);
      group.add(podTop);

      const wing = new THREE.Mesh(new THREE.BoxGeometry(1.25, 0.18, 1.95), hull);
      wing.position.set(side * 3.05, 0.02, 0.55);
      wing.rotation.z = side * -0.06;
      group.add(wing);

      const stripe = new THREE.Mesh(new THREE.BoxGeometry(1.05, 0.06, 0.12), accent);
      stripe.position.set(side * 3.05, 0.13, -0.3);
      group.add(stripe);

      const cannon = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.17, 2.1, 10), dark);
      cannon.rotation.x = Math.PI / 2;
      cannon.position.set(side * 3.55, -0.04, -0.45);
      group.add(cannon);

      const muzzle = new THREE.Mesh(new THREE.CylinderGeometry(0.21, 0.21, 0.16, 10), accent);
      muzzle.rotation.x = Math.PI / 2;
      muzzle.position.set(side * 3.55, -0.04, -1.47);
      group.add(muzzle);

      for (const inner of [0, 0.66]) {
        addNozzle(group, side * (1.55 + inner), 0.02, 2.15, 0.22, dark, glow);
      }
    }

    const fin = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.95, 1.15), dark);
    fin.position.set(0, 0.78, 1.35);
    group.add(fin);

    const finAccent = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.2, 0.95), accent);
    finAccent.position.set(0, 1.2, 1.38);
    group.add(finAccent);

    // Heavy assault dressing: layered armour, turret, missile bay and emitters.
    addDetailBox(group, panel, [2.05, 0.16, 2.25], [0, 0.46, 0.62]);
    addDetailBox(group, dark, [2.3, 0.12, 0.32], [0, 0.36, 1.72]);
    for (const side of [-1, 1]) {
      addDetailBox(group, dark, [0.16, 0.5, 2.95], [side * 1.34, -0.09, 0.52]);
      addDetailBox(group, panel, [0.1, 0.24, 2.35], [side * 1.42, 0.08, 0.52]);
      addDetailBox(group, accent, [0.06, 0.08, 1.9], [side * 1.47, 0.18, 0.52]);

      addDetailBox(group, dark, [0.2, 0.62, 1.1], [side * 3.82, 0.05, 0.92]);
      addDetailBox(group, accent, [0.22, 0.07, 0.9], [side * 3.82, 0.38, 0.92]);
      addDetailCylinder(group, dark, 0.09, 1.45, [side * 3.55, -0.28, -0.18], [Math.PI / 2, 0, 0], 6);

      addDetailBox(group, panel, [1.05, 0.34, 0.86], [side * 2.78, 0.33, -0.82], [0, 0, side * 0.08]);
      for (let k = 0; k < 3; k++) {
        addDetailCylinder(
          group,
          glow,
          0.055,
          0.06,
          [side * (2.48 + k * 0.28), 0.34, -1.27],
          [Math.PI / 2, 0, 0],
          6,
        );
      }

      const collar = new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.045, 8, 20), accent);
      collar.position.set(side * 1.55, 0.02, 1.5);
      group.add(collar);
      const collarOuter = new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.045, 8, 20), accent);
      collarOuter.position.set(side * 2.21, 0.02, 1.5);
      group.add(collarOuter);

      addDetailBox(group, dark, [0.16, 0.18, 1.35], [side * 1.0, -0.46, 0.82]);
      addDetailBox(group, accent, [0.18, 0.06, 0.3], [side * 3.05, 0.15, -0.8]);
    }

    // Dorsal turret.
    addDetailCylinder(group, dark, 0.56, 0.16, [0, 0.62, -0.12], [0, 0, 0], 8, 0.48);
    addDetailBox(group, panel, [0.52, 0.34, 0.55], [0, 0.8, -0.3]);
    for (const side of [-1, 1]) {
      addDetailCylinder(group, dark, 0.07, 1.1, [side * 0.12, 0.8, -0.92], [Math.PI / 2, 0, 0], 6);
      addDetailCylinder(group, glow, 0.045, 0.06, [side * 0.12, 0.8, -1.46], [Math.PI / 2, 0, 0], 6);
      addDetailCylinder(group, dark, 0.018, 0.8, [side * 0.72, 0.82, 1.34], [0, 0, side * 0.16], 4, 0.01);
      addDetailSphere(group, glow, 0.05, [side * 0.84, 1.22, 1.34], [1, 1, 1], 6);
    }

    addDetailBox(group, accent, [0.8, 0.05, 0.18], [0, 0.55, -1.55]);
    addDetailSphere(group, cockpitMat, 0.22, [0, 0.24, -2.0], [1, 0.7, 1.1], 8);
    addDetailBox(group, dark, [1.72, 0.08, 0.2], [0, -0.2, -1.98]);
  } else {
    const nose = new THREE.Mesh(new THREE.ConeGeometry(0.84, 4.5, 12), hull);
    nose.rotation.x = -Math.PI / 2;
    nose.scale.set(1, 1, 0.64);
    nose.position.z = -0.15;
    group.add(nose);

    const spine = new THREE.Mesh(new THREE.BoxGeometry(1, 0.42, 2.6), panel);
    spine.position.set(0, 0.16, 1.25);
    group.add(spine);

    const canopy = new THREE.Mesh(new THREE.SphereGeometry(0.44, 20, 14), cockpitMat);
    canopy.scale.set(0.95, 0.5, 1.55);
    canopy.position.set(0, 0.36, -0.25);
    group.add(canopy);

    const canopyFrame = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.07, 0.16), dark);
    canopyFrame.position.set(0, 0.38, -0.72);
    group.add(canopyFrame);

    const wing = new THREE.Mesh(new THREE.BoxGeometry(7, 0.2, 1.6), hull);
    wing.position.set(0, 0, 0.72);
    group.add(wing);

    const wingUnder = new THREE.Mesh(new THREE.BoxGeometry(6.4, 0.12, 1.2), panel);
    wingUnder.position.set(0, -0.14, 0.72);
    group.add(wingUnder);

    for (const side of [-1, 1]) {
      const nacelle = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.4, 1.7), hull);
      nacelle.position.set(side * 0.86, 0.04, 1.85);
      group.add(nacelle);

      const stripe = new THREE.Mesh(new THREE.BoxGeometry(3, 0.06, 0.12), accent);
      stripe.position.set(side * 1.85, 0.12, -0.02);
      group.add(stripe);

      const tip = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.24, 1.15), dark);
      tip.position.set(side * 2.75, 0.02, 0.95);
      tip.rotation.z = side * 0.14;
      group.add(tip);

      const tipAccent = new THREE.Mesh(new THREE.BoxGeometry(1.35, 0.07, 0.12), accent);
      tipAccent.position.set(side * 2.75, 0.14, 0.4);
      tipAccent.rotation.z = side * 0.14;
      group.add(tipAccent);

      const cannon = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 1.6, 10), dark);
      cannon.rotation.x = Math.PI / 2;
      cannon.position.set(side * 3.25, 0, -0.25);
      group.add(cannon);

      const muzzle = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.14, 10), accent);
      muzzle.rotation.x = Math.PI / 2;
      muzzle.position.set(side * 3.25, 0, -1);
      group.add(muzzle);

      const intake = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.44, 1.3), dark);
      intake.position.set(side * 1.05, -0.02, 0.55);
      group.add(intake);

      const intakeLip = new THREE.Mesh(new THREE.BoxGeometry(0.64, 0.1, 0.1), accent);
      intakeLip.position.set(side * 1.05, 0.2, -0.05);
      group.add(intakeLip);

      addNozzle(group, side * 0.86, 0.04, 2.4, 0.27, dark, glow);
    }

    const fin = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.9, 1.05), dark);
    fin.position.set(0, 0.6, 1.6);
    group.add(fin);

    const finAccent = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.18, 0.9), accent);
    finAccent.position.set(0, 1, 1.62);
    group.add(finAccent);

    // Fleet-standard detailing: armour spine, wing slats, missile pods and sensor mast.
    addDetailBox(group, panel, [0.56, 0.1, 2.9], [0, 0.45, 1.0]);
    for (let i = 0; i < 4; i++) {
      addDetailBox(group, dark, [0.76, 0.04, 0.1], [0, 0.51, 0.12 + i * 0.55]);
    }
    addDetailBox(group, dark, [1.12, 0.08, 0.28], [0, 0.4, 2.18]);

    for (const side of [-1, 1]) {
      addDetailBox(group, panel, [0.34, 0.13, 2.15], [side * 0.58, 0.31, 1.18]);
      addDetailBox(group, dark, [3.25, 0.08, 0.14], [side * 1.76, 0.1, 0.06], [0, side * 0.05, side * 0.02]);
      addDetailBox(group, accent, [2.9, 0.035, 0.09], [side * 1.74, 0.17, 0.34], [0, side * 0.05, side * 0.02]);

      // Underwing missile pod.
      addDetailBox(group, dark, [0.56, 0.26, 1.15], [side * 2.34, -0.19, 0.82]);
      addDetailBox(group, panel, [0.62, 0.07, 0.5], [side * 2.34, -0.03, 0.98]);
      for (let k = 0; k < 2; k++) {
        addDetailCylinder(
          group,
          glow,
          0.08,
          0.08,
          [side * (2.2 + k * 0.28), -0.2, 0.22],
          [Math.PI / 2, 0, 0],
          6,
        );
      }

      addDetailBox(group, dark, [0.08, 0.48, 0.48], [side * 3.42, 0.2, 1.16], [0, 0, side * 0.12]);
      addDetailBox(group, glow, [0.09, 0.08, 0.34], [side * 3.43, 0.43, 1.16], [0, 0, side * 0.12]);

      addDetailCylinder(group, dark, 0.13, 0.4, [side * 3.25, 0, 0.42], [Math.PI / 2, 0, 0], 6);
      addDetailBox(group, panel, [0.7, 0.08, 1.05], [side * 1.6, -0.16, 1.16]);
      addDetailBox(group, accent, [0.34, 0.05, 0.12], [side * 2.95, 0.16, 0.02]);
    }

    addDetailCylinder(group, dark, 0.025, 1.1, [0, 0.72, 0.5], [0, 0, 0], 4, 0.012);
    addDetailSphere(group, glow, 0.06, [0, 1.28, 0.5], [1, 1, 1], 6);
    addDetailSphere(group, cockpitMat, 0.17, [0, -0.18, -1.72], [1, 0.62, 1.45], 8);
    addDetailBox(group, accent, [0.42, 0.05, 0.2], [0, -0.2, -2.08]);
    addDetailBox(group, dark, [0.9, 0.07, 0.32], [0, 0.18, -1.5]);
  }

  group.scale.setScalar(def.scale);
  return group;
}