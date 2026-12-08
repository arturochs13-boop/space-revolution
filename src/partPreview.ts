import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { blueprintShipDef, buildCustomShipModel, buildPartModel } from './game/customHull';
import { buildShipModel, shipById } from './game/ships';
import { PART_CATALOG, TEMPLATES, TEMPLATE_IDS } from './shared/hangar';
import type { HangarBlueprint, HangarTemplateId, PartKind } from './shared/hangar';

/**
 * Miniaturas de las piezas y de los cascos para el hangar. Se renderizan una
 * sola vez fuera de pantalla (192 px, un contexto WebGL temporal) y se guardan
 * como data URL, así el menú muestra la pieza real en vez de una etiqueta de
 * texto sin coste de rendimiento en cada apertura.
 */
export interface HangarThumbnails {
  parts: Record<string, string>;
  templates: Record<string, string>;
}

let cached: HangarThumbnails | null = null;
let failed = false;

function disposeTree(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    mesh.geometry?.dispose();
    const material = mesh.material;
    if (Array.isArray(material)) material.forEach((entry) => entry.dispose());
    else material?.dispose();
  });
}

export function hangarThumbnails(): HangarThumbnails | null {
  if (cached) return cached;
  if (failed) return null;

  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
  } catch {
    failed = true;
    return null;
  }

  const size = 192;
  renderer.setPixelRatio(1);
  renderer.setSize(size, size, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.22;
  renderer.setClearColor(0x000000, 0);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 50);

  const key = new THREE.DirectionalLight(0xe6f4ff, 2.6);
  key.position.set(3.4, 5.2, 3.8);
  scene.add(key);
  const rim = new THREE.DirectionalLight(0x9ad8ff, 1.9);
  rim.position.set(-4, 1.6, -3.2);
  scene.add(rim);
  const fill = new THREE.DirectionalLight(0xffffff, 1.1);
  fill.position.set(-1.5, -2, 3.4);
  scene.add(fill);
  scene.add(new THREE.HemisphereLight(0xa9d9ff, 0x0a1420, 1));

  const pmrem = new THREE.PMREMGenerator(renderer);
  const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environment = env;
  scene.environmentIntensity = 0.95;
  pmrem.dispose();

  const aim = new THREE.Vector3(0, 0, 0);
  const fit = (model: THREE.Object3D, dir: THREE.Vector3): THREE.Group => {
    const box = new THREE.Box3().setFromObject(model);
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const radius = Math.max(sphere.radius, 0.001);
    model.position.sub(sphere.center);
    const wrapper = new THREE.Group();
    wrapper.add(model);
    wrapper.scale.setScalar(1 / radius);
    // Encuadre: la esfera unitaria cabe entera en un FOV de 30°.
    camera.position.copy(dir).normalize().multiplyScalar(4.6);
    camera.lookAt(aim);
    camera.updateMatrixWorld(true);
    return wrapper;
  };

  const shoot = (model: THREE.Object3D, dir: THREE.Vector3): string => {
    const wrapper = fit(model, dir);
    scene.add(wrapper);
    renderer.render(scene, camera);
    const url = renderer.domElement.toDataURL('image/png');
    scene.remove(wrapper);
    disposeTree(wrapper);
    return url;
  };

  const parts: Record<string, string> = {};
  const templates: Record<string, string> = {};
  const partDir = new THREE.Vector3(1.15, 0.95, -1.5);
  const hullDir = new THREE.Vector3(1.35, 0.62, -1.55);

  try {
    for (const kind of Object.keys(PART_CATALOG) as PartKind[]) {
      const spec = PART_CATALOG[kind];
      const slot = spec.slots.includes('wingL') && !spec.slots.includes('nose') ? 'wingR' : 'nose';
      parts[kind] = shoot(buildPartModel(kind, TEMPLATES.vanguard.hull, spec.accent, slot), partDir);
    }
    for (const id of TEMPLATE_IDS) {
      const ship = shipById(id);
      templates[id] = shoot(buildShipModel(ship), hullDir);
    }
  } catch {
    failed = true;
  }

  env.dispose();
  renderer.dispose();
  renderer.forceContextLoss();
  renderer.domElement.remove();

  if (failed) return null;
  cached = { parts, templates };
  return cached;
}

/**
 * Retrato de una nave guardada: se construye el casco real (mismas piezas,
 * mismo montaje y misma pintura) y se fotografía fuera de pantalla, así la
 * tarjeta del hangar enseña exactamente lo que se guardó. El renderer se
 * comparte entre retratos y la imagen se cachea por contenido del plano.
 */
interface ShipRig {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  env: THREE.Texture;
}

const shipCache = new Map<string, string>();
const SHIP_CACHE_MAX = 48;
let shipRig: ShipRig | null = null;
let shipRigFailed = false;

function getShipRig(): ShipRig | null {
  if (shipRig) return shipRig;
  if (shipRigFailed) return null;
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
  } catch {
    shipRigFailed = true;
    return null;
  }
  const size = 320;
  renderer.setPixelRatio(1);
  renderer.setSize(size, size, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.16;
  renderer.setClearColor(0x000000, 0);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 60);
  const key = new THREE.DirectionalLight(0xe6f4ff, 2.5);
  key.position.set(3.6, 5.4, 3.2);
  scene.add(key);
  const rim = new THREE.DirectionalLight(0x9ad8ff, 2);
  rim.position.set(-4.2, 1.4, -3.4);
  scene.add(rim);
  scene.add(new THREE.HemisphereLight(0xa9d9ff, 0x0a1420, 0.95));

  const pmrem = new THREE.PMREMGenerator(renderer);
  const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environment = env;
  scene.environmentIntensity = 0.9;
  pmrem.dispose();

  shipRig = { renderer, scene, camera, env };
  return shipRig;
}

/** Clave por contenido: dos planos iguales comparten retrato. */
function blueprintKey(blueprint: HangarBlueprint): string {
  return [
    blueprint.template,
    blueprint.paint.hull,
    blueprint.paint.accent,
    blueprint.parts.map((part) => `${part.slot}:${part.kind}`).join('|'),
  ].join('#');
}

export function blueprintThumbnail(blueprint: HangarBlueprint): string | null {
  const key = blueprintKey(blueprint);
  const hit = shipCache.get(key);
  if (hit) return hit;

  const rig = getShipRig();
  if (!rig) return null;

  const { renderer, scene, camera } = rig;
  try {
    const model = buildCustomShipModel(blueprint, blueprintShipDef(blueprint));
    const box = new THREE.Box3().setFromObject(model);
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const radius = Math.max(sphere.radius, 0.001);
    model.position.sub(sphere.center);
    const wrapper = new THREE.Group();
    wrapper.add(model);
    wrapper.scale.setScalar(1 / radius);
    scene.add(wrapper);
    camera.position.set(1.35, 0.62, -1.55).normalize().multiplyScalar(4.6);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld(true);
    renderer.render(scene, camera);
    const url = renderer.domElement.toDataURL('image/png');
    scene.remove(wrapper);
    disposeTree(wrapper);
    if (shipCache.size >= SHIP_CACHE_MAX) {
      const oldest = shipCache.keys().next().value;
      if (oldest !== undefined) shipCache.delete(oldest);
    }
    shipCache.set(key, url);
    return url;
  } catch {
    return null;
  }
}
