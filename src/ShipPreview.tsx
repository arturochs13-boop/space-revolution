import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { buildShipModel } from './game/ships';
import type { ShipDef } from './game/ships';
import { buildCustomShipModel } from './game/customHull';
import type { HangarBlueprint } from './shared/hangar';

/** Releases a preview-only hull; shared surface maps stay owned by the game. */
function disposeGroup(group: THREE.Group): void {
  group.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    mesh.geometry?.dispose();
    const material = mesh.material;
    if (Array.isArray(material)) material.forEach((entry) => entry.dispose());
    else material?.dispose();
  });
}

/**
 * Live 3D hangar portrait used as the background of the selected-hull panel.
 * It builds the exact same procedural hull the player flies, so the preview
 * always matches the ship in the sector. One renderer is shared for the menu.
 */
export function ShipPreview({ ship, blueprint }: { ship: ShipDef; blueprint?: HangarBlueprint | null }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const holderRef = useRef<THREE.Group | null>(null);
  const accentRef = useRef<THREE.PointLight | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        powerPreference: 'low-power',
      });
    } catch {
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.6));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.02;
    renderer.setClearColor(0x000000, 0);
    renderer.domElement.className = 'ship-callout-stage-canvas';
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 60);
    camera.position.set(4.15, 1.7, -5.15);
    camera.lookAt(0, -0.28, 0);

    scene.add(new THREE.HemisphereLight(0xa9d9ff, 0x050a12, 0.85));
    const key = new THREE.DirectionalLight(0xdff2ff, 2.3);
    key.position.set(3.5, 5.5, -4.5);
    scene.add(key);
    const fill = new THREE.DirectionalLight(0x7dd3fc, 0.55);
    fill.position.set(-4.5, 1.2, -1.5);
    scene.add(fill);
    const rim = new THREE.DirectionalLight(0xffffff, 1.8);
    rim.position.set(-3.5, 2.6, 3.8);
    scene.add(rim);
    const accent = new THREE.PointLight(0x67e8f9, 12, 9, 2);
    accent.position.set(1.7, 0.2, 2.4);
    scene.add(accent);
    accentRef.current = accent;

    const holder = new THREE.Group();
    holder.position.y = 0.22;
    scene.add(holder);
    holderRef.current = holder;

    const pmrem = new THREE.PMREMGenerator(renderer);
    const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = env;
    scene.environmentIntensity = 0.85;
    pmrem.dispose();

    const resize = () => {
      const width = host.clientWidth;
      const height = host.clientHeight;
      if (!width || !height) return;
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    resize();

    let elapsed = 0;
    let last = 0;
    let raf = 0;
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (document.hidden || host.clientWidth === 0) return;
      // 30 fps is plenty for a slow portrait orbit and keeps the menu light.
      if (now - last < 32) return;
      const dt = last ? Math.min((now - last) / 1000, 0.05) : 1 / 60;
      last = now;
      elapsed += dt;
      holder.rotation.y = -0.55 + Math.sin(elapsed * 0.32) * 0.42;
      holder.position.y = 0.22 + Math.sin(elapsed * 0.85) * 0.02;
      renderer.render(scene, camera);
    };
    raf = requestAnimationFrame(loop);

    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      env.dispose();
      holder.clear();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
      holderRef.current = null;
      accentRef.current = null;
    };
  }, []);

  useEffect(() => {
    const holder = holderRef.current;
    const accent = accentRef.current;
    if (!holder) return;
    accent?.color.setHex(ship.accent);

    // The hangar portrait must show the flyable hull, not the legacy glTF prop.
    // A custom blueprint adds its fitted modules to the same template mesh.
    const model = blueprint ? buildCustomShipModel(blueprint, ship) : buildShipModel(ship);
    const box = new THREE.Box3().setFromObject(model);
    const center = box.getCenter(new THREE.Vector3());
    const radius = Math.max(box.getSize(new THREE.Vector3()).length() * 0.5, 0.001);
    model.position.sub(center);

    const wrapper = new THREE.Group();
    wrapper.add(model);
    wrapper.scale.setScalar(1.95 / radius);
    holder.add(wrapper);

    return () => {
      holder.remove(wrapper);
      disposeGroup(wrapper);
    };
  }, [ship, blueprint]);

  return <div className="ship-callout-stage" ref={hostRef} aria-hidden />;
}
