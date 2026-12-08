import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { ShipDef } from './ships';
import { dressShipMaterial, makeCanopyMaterial } from './shipDetail';

const MODELS: Record<string, string> = {
  vanguard: '/models/scout.gltf',
  lancer: '/models/intercept.gltf',
  bulwark: '/models/heavy.gltf',
};

const cache = new Map<string, THREE.Group>();
const loader = new GLTFLoader();

function engineGlow(color: number): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity: 0.85,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
}

function hangarBox(
  group: THREE.Group,
  material: THREE.Material,
  size: [number, number, number],
  pos: [number, number, number],
  rot: [number, number, number] = [0, 0, 0],
): void {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), material);
  mesh.position.set(...pos);
  mesh.rotation.set(...rot);
  group.add(mesh);
}

function hangarCylinder(
  group: THREE.Group,
  material: THREE.Material,
  radius: number,
  height: number,
  pos: [number, number, number],
  rot: [number, number, number] = [0, 0, 0],
  segments = 6,
  radiusTop = radius,
): void {
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radiusTop, radius, height, segments), material);
  mesh.position.set(...pos);
  mesh.rotation.set(...rot);
  group.add(mesh);
}

function hangarGlow(color: number): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity: 0.95,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
}

/**
 * Dresses the converted user glTF with a fuselage, tapered wings, canopy and
 * engines so the flat source meshes read as a finished craft in the hangar.
 * Cached per ship and marked as shared so scene swaps never dispose it.
 */
export function dressHull(base: THREE.Group, def: ShipDef): THREE.Group {
  const group = new THREE.Group();
  group.userData.shared = true;
  const bbox = new THREE.Box3().setFromObject(base);
  const size = bbox.getSize(new THREE.Vector3());
  const center = bbox.getCenter(new THREE.Vector3());
  const length = Math.max(size.z, 0.001);
  const width = Math.max(size.x, 0.001);
  const height = Math.max(size.y, 0.001);

  const hullMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(def.hull).multiplyScalar(0.92),
    metalness: 0.94,
    roughness: 0.24,
    clearcoat: 0.75,
    clearcoatRoughness: 0.06,
    flatShading: false,
    envMapIntensity: 1.8,
  });
  dressShipMaterial(hullMat, def, 'hull');
  const darkMat = new THREE.MeshPhysicalMaterial({
    color: 0x2c3a50,
    metalness: 0.92,
    roughness: 0.3,
    clearcoat: 0.65,
    clearcoatRoughness: 0.1,
    flatShading: false,
    envMapIntensity: 1.5,
  });
  dressShipMaterial(darkMat, def, 'dark');
  const trimMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(def.hull).multiplyScalar(0.54),
    metalness: 0.9,
    roughness: 0.3,
    clearcoat: 0.7,
    clearcoatRoughness: 0.1,
    flatShading: false,
    envMapIntensity: 1.6,
  });
  dressShipMaterial(trimMat, def, 'trim');
  const cockpitMat = makeCanopyMaterial(def);

  base.traverse((child) => {
    if ((child as THREE.Mesh).isMesh) (child as THREE.Mesh).material = hullMat;
  });
  base.position.sub(center);
  group.add(base);

  const bodyW = Math.max(width * 0.5, 0.62);
  const bodyH = Math.max(height * 1.5, 0.44);
  const bodyY = height * 0.5 + bodyH * 0.32;
  const body = new THREE.Mesh(new THREE.BoxGeometry(bodyW, bodyH, length * 0.74), trimMat);
  body.position.set(0, bodyY, length * 0.02);
  group.add(body);

  const nose = new THREE.Mesh(new THREE.ConeGeometry(bodyW * 0.56, length * 0.5, 14), hullMat);
  nose.rotation.x = -Math.PI / 2;
  nose.position.set(0, bodyY, -length * 0.56);
  group.add(nose);

  const cockpit = new THREE.Mesh(new THREE.SphereGeometry(bodyW * 0.42, 24, 16), cockpitMat);
  cockpit.scale.set(0.9, 0.5, 1.65);
  cockpit.position.set(0, height * 0.5 + bodyH * 0.78, -length * 0.22);
  group.add(cockpit);

  const wingRoot = width * 0.42;
  const span = Math.max(1.55, width * 0.7);
  for (const side of [-1, 1]) {
    const shape = new THREE.Shape();
    shape.moveTo(0, -length * 0.24);
    shape.lineTo(span, -length * 0.04);
    shape.lineTo(span, length * 0.2);
    shape.lineTo(0, length * 0.36);
    shape.closePath();
    const wingGeo = new THREE.ExtrudeGeometry(shape, { depth: 0.075, bevelEnabled: false });
    wingGeo.rotateX(-Math.PI / 2);
    const wing = new THREE.Mesh(wingGeo, hullMat);
    if (side < 0) wing.scale.x = -1;
    wing.position.set(side * wingRoot, height * 0.18, 0);
    wing.rotation.z = side * 0.06;
    group.add(wing);

    const tip = new THREE.Mesh(new THREE.BoxGeometry(span * 0.2, 0.16, length * 0.3), darkMat);
    tip.position.set(side * (wingRoot + span * 0.9), height * 0.26, length * 0.08);
    group.add(tip);

    const cannon = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.07, length * 0.46, 10), darkMat);
    cannon.rotation.x = Math.PI / 2;
    cannon.position.set(side * (wingRoot + span * 0.72), height * 0.2, -length * 0.3);
    group.add(cannon);

    const bell = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.11, 0.3, 14), darkMat);
    bell.rotation.x = Math.PI / 2;
    bell.position.set(side * bodyW * 0.55, height * 0.6, length * 0.38);
    group.add(bell);

    const flame = new THREE.Mesh(new THREE.SphereGeometry(0.1, 7, 5), engineGlow(def.accent));
    flame.scale.set(1, 1, 2.8);
    flame.position.set(side * bodyW * 0.55, height * 0.6, length * 0.38 + 0.26);
    group.add(flame);
  }

  const fin = new THREE.Mesh(new THREE.BoxGeometry(0.07, Math.max(0.52, height * 1.6), length * 0.26), darkMat);
  fin.position.set(0, height * 0.5 + bodyH * 0.9, length * 0.26);
  fin.rotation.x = -0.12;
  group.add(fin);

  const spine = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.05, length * 0.72), engineGlow(def.accent));
  spine.position.set(0, height * 0.5 + bodyH * 0.95, -length * 0.02);
  group.add(spine);

  // Hangar detailing: layered spine armour, intakes, ordnance and nav beacons.
  const trimDark = new THREE.MeshPhysicalMaterial({
    color: 0x283548,
    metalness: 0.9,
    roughness: 0.3,
    clearcoat: 0.6,
    clearcoatRoughness: 0.1,
    flatShading: false,
    envMapIntensity: 1.5,
  });
  dressShipMaterial(trimDark, def, 'dark');
  const navMat = hangarGlow(def.accent);

  hangarBox(
    group,
    trimMat,
    [bodyW * 0.36, 0.07, length * 0.58],
    [0, height * 0.5 + bodyH * 0.86, length * 0.02],
  );
  for (let i = 0; i < 4; i++) {
    hangarBox(
      group,
      trimDark,
      [bodyW * 0.44, 0.03, length * 0.035],
      [0, height * 0.5 + bodyH * 0.91, -length * 0.2 + i * length * 0.13],
    );
  }

  for (const side of [-1, 1]) {
    const wingX = side * (wingRoot + span * 0.5);
    hangarBox(group, trimDark, [span * 0.34, 0.07, length * 0.09], [wingX, height * 0.24, -length * 0.12]);
    hangarBox(group, trimMat, [span * 0.28, 0.05, length * 0.05], [wingX, height * 0.27, length * 0.1]);

    hangarBox(
      group,
      trimMat,
      [bodyW * 0.22, bodyH * 0.28, length * 0.2],
      [side * bodyW * 0.62, bodyY - bodyH * 0.08, length * 0.06],
    );
    hangarBox(
      group,
      trimDark,
      [bodyW * 0.16, bodyH * 0.14, length * 0.08],
      [side * bodyW * 0.64, bodyY + bodyH * 0.12, length * 0.12],
    );

    // Underwing pod with twin launch tubes.
    const podX = side * (wingRoot + span * 0.48);
    hangarBox(group, trimDark, [Math.max(0.22, bodyW * 0.2), 0.16, length * 0.22], [podX, height * 0.02, length * 0.14]);
    for (let k = 0; k < 2; k++) {
      hangarCylinder(
        group,
        navMat,
        0.045,
        0.06,
        [podX + (k === 0 ? -0.07 : 0.07), height * 0.02, length * 0.14 - length * 0.11],
        [Math.PI / 2, 0, 0],
        6,
      );
    }

    // Wingtip beacon and antenna.
    hangarBox(group, navMat, [0.09, 0.06, 0.28], [side * (wingRoot + span * 0.94), height * 0.31, length * 0.02]);
    hangarCylinder(
      group,
      trimDark,
      0.012,
      Math.max(0.4, length * 0.32),
      [side * (wingRoot + span * 0.92), height * 0.5, length * 0.2],
      [0, 0, 0],
      4,
      0.006,
    );

    // Armour skirt and retracted landing skid.
    hangarBox(group, trimDark, [bodyW * 0.12, 0.08, length * 0.34], [side * bodyW * 0.44, -bodyH * 0.38, length * 0.12]);
    hangarBox(group, trimMat, [0.05, 0.05, length * 0.26], [side * bodyW * 0.52, -bodyH * 0.46, length * 0.16]);

    // Sensor lens near the canopy.
    hangarCylinder(
      group,
      navMat,
      0.05,
      0.045,
      [side * bodyW * 0.3, height * 0.5 + bodyH * 0.62, -length * 0.34],
      [Math.PI / 2, 0, 0],
      6,
    );
  }

  // Tail antenna mast and formation lights.
  hangarCylinder(group, trimDark, 0.018, Math.max(0.5, length * 0.34), [0, height * 0.5 + bodyH * 1.2, length * 0.3], [0, 0, 0], 4, 0.01);
  hangarBox(group, navMat, [0.05, 0.05, 0.12], [0, height * 0.5 + bodyH * 1.34, length * 0.3]);
  hangarBox(group, navMat, [bodyW * 0.5, 0.025, 0.06], [0, height * 0.5 + bodyH * 0.6, length * 0.42]);

  // Firulais: mascota del hangar, solo en el menú. Low-poly, estática, junto al casco.
  buildFirulais(group, length, height);

  group.scale.setScalar(def.scale);
  return group;
}

/** Firulais, el perro del hangar. Cuerpo low-poly de primitivas, estático y solo visible en el menú. */
function buildFirulais(group: THREE.Group, length: number, hangarHeight: number): void {
  const dog = new THREE.Group();
  const fur = new THREE.MeshStandardMaterial({ color: 0x8b5a2b, roughness: 0.85, metalness: 0.05 });
  const lightFur = new THREE.MeshStandardMaterial({ color: 0xd2a679, roughness: 0.9, metalness: 0.02 });
  const darkFur = new THREE.MeshStandardMaterial({ color: 0x5d3a1a, roughness: 0.9, metalness: 0.02 });
  const noseMat = new THREE.MeshStandardMaterial({ color: 0x1a1a1a, roughness: 0.1, metalness: 0.1 });
  const eyeMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.3, metalness: 0.05 });
  const pupilMat = new THREE.MeshStandardMaterial({ color: 0x000000, roughness: 0.1, metalness: 0.0 });

  // Cuerpo alargado.
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.4, 1.1), fur);
  body.position.set(0, hangarHeight * 0.5 + 0.28, -length * 0.05);
  dog.add(body);

  // Pecho más claro.
  const chest = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.3, 0.55), lightFur);
  chest.position.set(0, hangarHeight * 0.5 + 0.4, -length * 0.28);
  dog.add(chest);

  // Cabeza.
  const head = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.45, 0.5), fur);
  head.position.set(0, hangarHeight * 0.5 + 0.55, -length * 0.52);
  dog.add(head);

  // Orejas.
  for (const side of [-1, 1]) {
    const ear = new THREE.Mesh(new THREE.ConeGeometry(0.14, 0.22, 4), darkFur);
    ear.position.set(side * 0.24, hangarHeight * 0.5 + 0.72, -length * 0.48);
    ear.rotation.set(0, 0, side * 0.3);
    dog.add(ear);
  }

  // Nariz.
  const nose = new THREE.Mesh(new THREE.SphereGeometry(0.06, 6, 6), noseMat);
  nose.position.set(0, hangarHeight * 0.5 + 0.48, -length * 0.72);
  dog.add(nose);

  // Ojos.
  for (const side of [-1, 1]) {
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.05, 6, 6), eyeMat);
    eye.position.set(side * 0.16, hangarHeight * 0.5 + 0.6, -length * 0.62);
    dog.add(eye);
    const pupil = new THREE.Mesh(new THREE.SphereGeometry(0.02, 4, 4), pupilMat);
    pupil.position.set(side * 0.16, hangarHeight * 0.5 + 0.6, -length * 0.66);
    dog.add(pupil);
  }

  // Patas.
  for (const side of [-1, 1]) {
    for (const front of [-1, 1]) {
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.28, 6), darkFur);
      leg.position.set(side * 0.3, hangarHeight * 0.5 + 0.12, -length * 0.05 + front * 0.3);
      dog.add(leg);
    }
  }

  // Cola.
  const tail = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.02, 0.3, 6), fur);
  tail.position.set(0, hangarHeight * 0.5 + 0.32, length * 0.42);
  tail.rotation.x = -0.4;
  dog.add(tail);

  dog.position.z = length * 0.15;
  group.add(dog);
}

/** Loads (once) the hangar version of a ship built from the user's glTF. */
export function loadHangarHull(def: ShipDef): Promise<THREE.Group> {
  const cached = cache.get(def.id);
  if (cached) return Promise.resolve(cached);
  const url = MODELS[def.id];
  if (!url) return Promise.reject(new Error(`No model for ${def.id}`));
  return loader.loadAsync(url).then((gltf) => {
    const dressed = dressHull(gltf.scene, def);
    cache.set(def.id, dressed);
    return dressed;
  });
}

/** Frees cached hangar hulls and their shared materials on game disposal. */
export function clearHangarCache(): void {
  for (const group of cache.values()) {
    group.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      mesh.geometry?.dispose();
      const material = mesh.material;
      if (Array.isArray(material)) material.forEach((entry) => entry.dispose());
      else material?.dispose();
    });
  }
  cache.clear();
}
