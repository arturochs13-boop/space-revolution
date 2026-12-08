import * as THREE from 'three';
import type { GameAudio } from './audio';
import type { BreachHud } from './meta';
import type { LevelTheme } from './levels';
import { mulberry32 } from './rng';

/**
 * Self-contained first-person breach aboard the enemy capital ship.
 *
 * The game owns the camera, renderer and mission phase; this class owns the
 * corridor, the armed doors and the destructible core. It never
 * touches React state directly: HUD reads `getHud()` and progression is
 * reported through callbacks so the mission controller stays in charge.
 */

export interface BreachCallbacks {
  onTrivia(door: 1 | 2): void;
  onHurt(amount: number): void;
  onKill(points: number): void;
  onCoreDestroyed(): void;
}

type GuardTier = 'scout' | 'heavy';

interface Guard {
  group: THREE.Group;
  home: THREE.Vector3;
  section: 1 | 2 | 3;
  zone: [number, number];
  tier: GuardTier;
  hp: number;
  alive: boolean;
  fireTimer: number;
  charge: number;
  burst: number;
  bob: number;
  hit: number;
  death: number;
  legs: THREE.Mesh[];
  gunTip: THREE.Object3D;
  chargeGlow: THREE.Mesh;
  chargeMat: THREE.MeshBasicMaterial;
}

interface Drone {
  group: THREE.Group;
  hp: number;
  alive: boolean;
  fireTimer: number;
  bob: number;
  orbit: number;
  hit: number;
  death: number;
  eye: THREE.Mesh;
  eyeMat: THREE.MeshBasicMaterial;
}

interface Door {
  id: 1 | 2;
  z: number;
  open: boolean;
  asked: boolean;
  slide: number;
  panels: THREE.Mesh[];
  lampMat: THREE.MeshBasicMaterial;
  sealMat: THREE.MeshBasicMaterial;
  alarm: number;
}

interface Bolt {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  life: number;
}

interface Tracer {
  group: THREE.Group;
  mats: THREE.MeshBasicMaterial[];
  life: number;
  max: number;
}

const EYE = 1.7;
const CROUCH_EYE = 1.2;
const SPEED = 4.6;
const GRAVITY = 26;
const JUMP_SPEED = 8.4;
const CORE_MAX = 640;
const DOOR_1_Z = -58;
const DOOR_2_Z = -114;
const CORE_Z = -186;
const BACK_Z = -206;
/** Third archway that frames the reactor chamber. */
const REACTOR_ARCH_Z = -152;

const ZONE_1: [number, number] = [-52, 0];
const ZONE_2: [number, number] = [-108, -62];
const ZONE_3: [number, number] = [-200, -120];

export class BreachMode {
  readonly group = new THREE.Group();

  private audio: GameAudio;
  private callbacks: BreachCallbacks;
  private theme: LevelTheme = 'asteroids';
  /** Sector trim colours: every lamp, sign and coil reads from these. */
  private accent = 0x67e8f9;
  private accent2 = 0xff5fb8;
  private accent3 = 0xffc06b;
  private container: HTMLElement;
  private scene: THREE.Scene | null = null;
  private camera: THREE.PerspectiveCamera | null = null;

  private yaw = 0;
  private pitch = 0;
  private pos = new THREE.Vector3(0, EYE, 2);
  private bob = 0;
  private shake = 0;
  private recoil = 0;
  private velY = 0;
  private grounded = true;
  private jumpHeld = false;

  

  private doors: Door[] = [];
  private guards: Guard[] = [];
  private drones: Drone[] = [];
  private bolts: Bolt[] = [];
  private tracers: Tracer[] = [];
  private droneMaterial: THREE.MeshStandardMaterial | null = null;
  private alarmFlash = 0;
  private weaponCoil: THREE.MeshBasicMaterial | null = null;
  private weaponKick = 0;
  /** Enemy fire is pooled: guards no longer allocate a sphere per shot. */
  private geoBoltLight = new THREE.SphereGeometry(0.1, 6, 5);
  private geoBoltHeavy = new THREE.SphereGeometry(0.14, 6, 5);
  private boltPool: Bolt[] = [];
  private weapon: THREE.Group | null = null;
  /** Segunda pistola: se dispara alternando manos, así que tiene su propio fogonazo. */
  private offhand: THREE.Group | null = null;
  private muzzle: THREE.PointLight | null = null;
  private muzzleOff: THREE.PointLight | null = null;
  private muzzleMesh: THREE.Mesh | null = null;
  private muzzleMeshOff: THREE.Mesh | null = null;
  private muzzleTimer = 0;
  private leftKick = 0;
  /** 0 = mano derecha, 1 = mano izquierda. */
  private activeHand = 0;
  private firedHand = 0;
  private fireTimer = 0;
  private tmpD = new THREE.Vector3();

  private core = { hp: CORE_MAX, max: CORE_MAX, alive: true, group: new THREE.Group() };
  private corePivot: THREE.Group | null = null;
  private coreLight: THREE.PointLight | null = null;
  private coreDownTimer = -1;
  private coreNotified = false;

  private exitHatch: THREE.Mesh[] = [];
  private hatchGlow: THREE.Mesh | null = null;

  private reticleEl: HTMLDivElement | null = null;
  private hitEl: HTMLDivElement | null = null;
  private hitTimer = 0;

  private rng = mulberry32(0x5eed);
  private textures: THREE.CanvasTexture[] = [];
  private tmpA = new THREE.Vector3();
  private tmpB = new THREE.Vector3();
  private tmpC = new THREE.Vector3();

  // Shared, low-poly materials. Geometry lives on the meshes and is disposed
  // with the group when the breach ends.
  private matFloor = new THREE.MeshStandardMaterial({ color: 0x141b28, roughness: 0.85, metalness: 0.35 });
  private matWall = new THREE.MeshStandardMaterial({
    color: 0x273246,
    roughness: 0.55,
    metalness: 0.6,
    flatShading: true,
  });
  private matWallDark = new THREE.MeshStandardMaterial({
    color: 0x161f2f,
    roughness: 0.7,
    metalness: 0.45,
    flatShading: true,
  });
  private matPlate = new THREE.MeshStandardMaterial({
    color: 0x3b4a63,
    roughness: 0.42,
    metalness: 0.75,
    flatShading: true,
  });
  // Los remates de neón viven casi pegados a los paneles: el polygon offset
  // hace que ganen la prueba de profundidad y evita el parpadeo por superposición.
  private matNeon = new THREE.MeshBasicMaterial({
    color: 0x67e8f9,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
  });
  private matPink = new THREE.MeshBasicMaterial({
    color: 0xff5fb8,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
  });
  private matAmber = new THREE.MeshBasicMaterial({
    color: 0xffc06b,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
  });
  private matSuit = new THREE.MeshStandardMaterial({
    color: 0x4e5b70,
    roughness: 0.62,
    metalness: 0.25,
    flatShading: true,
  });
  private matFur = new THREE.MeshStandardMaterial({
    color: 0x8a6a4f,
    roughness: 0.9,
    flatShading: true,
  });
  private matVisor = new THREE.MeshStandardMaterial({
    color: 0x061820,
    emissive: 0x67e8f9,
    emissiveIntensity: 2.2,
    roughness: 0.25,
    metalness: 0.4,
  });
  private matGun = new THREE.MeshStandardMaterial({
    color: 0x1b2433,
    roughness: 0.4,
    metalness: 0.8,
    flatShading: true,
  });
  /** Acero pulido de alto brillo: cañón, freno de boca, tornillos y cantoneras. */
  private matPolish = new THREE.MeshStandardMaterial({
    color: 0xd9e4f2,
    roughness: 0.13,
    metalness: 1,
    envMapIntensity: 1.9,
  });
  /** Aluminio cepillado del receptor (mapa de rayado asignado en buildWeapon). */
  private matBrushed = new THREE.MeshStandardMaterial({
    color: 0x8f9db0,
    roughness: 0.34,
    metalness: 0.92,
    envMapIntensity: 1.4,
  });
  private matCore = new THREE.MeshStandardMaterial({
    color: 0xffc06b,
    emissive: 0xff5fb8,
    emissiveIntensity: 2.4,
    roughness: 0.35,
    metalness: 0.2,
    flatShading: true,
  });
  private matBolt = new THREE.MeshBasicMaterial({ color: 0xff6b6b });
  private matBeam = new THREE.MeshBasicMaterial({
    color: 0x9ff6ff,
    transparent: true,
    opacity: 0.95,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });

  constructor(
    container: HTMLElement,
    audio: GameAudio,
    callbacks: BreachCallbacks,
    theme: LevelTheme = 'asteroids',
  ) {
    this.container = container;
    this.audio = audio;
    this.callbacks = callbacks;
    this.group.visible = false;
    this.applyTheme(theme);
    this.buildCorridor();
    this.buildDoors();
    this.buildCore();
    this.buildGuards();
    this.buildWeapon();
    this.buildThemeDressing();
  }

  /**
   * Re-skins the whole capital-ship interior for the sector being played:
   * same layout and collision, different materials, trim lights and dressing.
   */
  private applyTheme(theme: LevelTheme): void {
    this.theme = theme;
    if (theme === 'ruins') {
      this.accent = 0xffc46b;
      this.accent2 = 0xff9a3d;
      this.accent3 = 0xffe6a3;
      this.matFloor.color.setHex(0x6f5236);
      this.matFloor.roughness = 0.94;
      this.matFloor.metalness = 0.02;
      this.matWall.color.setHex(0xa07a4c);
      this.matWall.roughness = 0.9;
      this.matWall.metalness = 0.03;
      this.matWallDark.color.setHex(0x6b4f33);
      this.matWallDark.roughness = 0.95;
      this.matWallDark.metalness = 0.02;
      this.matPlate.color.setHex(0x8f6a42);
      this.matPlate.roughness = 0.82;
      this.matPlate.metalness = 0.12;
      this.matSuit.color.setHex(0x6b6449);
      this.matVisor.color.setHex(0x2a1806);
      this.matVisor.emissive.setHex(0xffb347);
      this.matGun.color.setHex(0x4a3a26);
      this.matGun.metalness = 0.5;
      this.matCore.color.setHex(0xffd166);
      this.matCore.emissive.setHex(0xff8a3d);
      this.matBolt.color.setHex(0xffb347);
      this.matBeam.color.setHex(0xffd9a0);
    } else if (theme === 'ice') {
      this.accent = 0xbfefff;
      this.accent2 = 0x9be7ff;
      this.accent3 = 0xe8f8ff;
      this.matFloor.color.setHex(0x1b2a33);
      this.matWall.color.setHex(0x3a515e);
      this.matWallDark.color.setHex(0x1d2c34);
      this.matPlate.color.setHex(0x6b8794);
      this.matSuit.color.setHex(0x5a6f7a);
      this.matVisor.emissive.setHex(0xbfefff);
      this.matCore.color.setHex(0xd8f4ff);
      this.matCore.emissive.setHex(0x5bb6d8);
      this.matBolt.color.setHex(0x9be7ff);
      this.matBeam.color.setHex(0xd8f8ff);
    } else if (theme === 'acid') {
      // Corroded hull: black-green metal with acid-green trim and core.
      this.accent = 0x9dff4d;
      this.accent2 = 0x39ff14;
      this.accent3 = 0xd7ff8a;
      this.matFloor.color.setHex(0x101d12);
      this.matFloor.roughness = 0.9;
      this.matFloor.metalness = 0.3;
      this.matWall.color.setHex(0x24351f);
      this.matWall.roughness = 0.68;
      this.matWall.metalness = 0.45;
      this.matWallDark.color.setHex(0x131f13);
      this.matWallDark.roughness = 0.8;
      this.matWallDark.metalness = 0.35;
      this.matPlate.color.setHex(0x33452c);
      this.matPlate.roughness = 0.5;
      this.matPlate.metalness = 0.65;
      this.matSuit.color.setHex(0x4a5c3e);
      this.matVisor.color.setHex(0x061a06);
      this.matVisor.emissive.setHex(0x9dff4d);
      this.matGun.color.setHex(0x22301f);
      this.matGun.metalness = 0.6;
      this.matCore.color.setHex(0xd7ff8a);
      this.matCore.emissive.setHex(0x39ff14);
      this.matBolt.color.setHex(0x9dff4d);
      this.matBeam.color.setHex(0xd7ff8a);
    } else if (theme === 'lava') {
      this.accent = 0xff7a1f;
      this.accent2 = 0xff3b1f;
      this.accent3 = 0xffd166;
      this.matFloor.color.setHex(0x1c0d09);
      this.matWall.color.setHex(0x33170f);
      this.matWallDark.color.setHex(0x1c0b08);
      this.matPlate.color.setHex(0x4a2517);
      this.matSuit.color.setHex(0x5c3a2a);
      this.matVisor.color.setHex(0x1a0502);
      this.matVisor.emissive.setHex(0xff5a00);
      this.matCore.color.setHex(0xffa53d);
      this.matCore.emissive.setHex(0xff3b1f);
      this.matBolt.color.setHex(0xff7a1f);
      this.matBeam.color.setHex(0xffb066);
    } else if (theme === 'city') {
      this.accent = 0x67e8f9;
      this.accent2 = 0xff5fb8;
      this.accent3 = 0xffc06b;
    }
    // Neon/trim materials are basic colours: retint them for every sector.
    this.matNeon.color.setHex(this.accent);
    this.matPink.color.setHex(this.accent2);
    this.matAmber.color.setHex(this.accent3);
    // The DOM reticle follows the same trim colour as the weapon and lamps.
    this.container.style.setProperty(
      '--breach-accent',
      `#${this.accent.toString(16).padStart(6, '0')}`,
    );
  }

  /** One or two instanced props that make the corridor read as this sector. */
  private buildThemeDressing(): void {
    if (this.theme === 'ruins') {
      const pillars = new THREE.InstancedMesh(
        new THREE.BoxGeometry(0.55, 3.6, 0.55),
        this.matWall,
        22,
      );
      const vines = new THREE.InstancedMesh(
        new THREE.BoxGeometry(0.16, 1.6, 0.06),
        new THREE.MeshStandardMaterial({ color: 0x4f7d3c, roughness: 0.9, flatShading: true }),
        26,
      );
      const dummy = new THREE.Object3D();
      for (let i = 0; i < 22; i++) {
        const side = i % 2 === 0 ? -1 : 1;
        const z = 4 - (i / 22) * 206;
        dummy.position.set(side * 5.62, 2.1, z);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 0.85 + (i % 4) * 0.07, 1);
        dummy.updateMatrix();
        pillars.setMatrixAt(i, dummy.matrix);
      }
      for (let i = 0; i < 26; i++) {
        const side = i % 2 === 0 ? -1 : 1;
        const z = 2 - (i / 26) * 206;
        dummy.position.set(side * 5.5, 3.5 - (i % 3) * 0.5, z);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(0.6, 0.5 + (i % 4) * 0.32, 1);
        dummy.updateMatrix();
        vines.setMatrixAt(i, dummy.matrix);
      }
      pillars.instanceMatrix.needsUpdate = true;
      vines.instanceMatrix.needsUpdate = true;
      this.group.add(pillars, vines);
    } else if (this.theme === 'ice') {
      const shards = new THREE.InstancedMesh(
        new THREE.OctahedronGeometry(1, 0),
        this.matNeon,
        30,
      );
      const dummy = new THREE.Object3D();
      for (let i = 0; i < 30; i++) {
        const side = i % 2 === 0 ? -1 : 1;
        const z = 2 - (i / 30) * 204;
        dummy.position.set(side * 5.55, 1.2 + (i % 5) * 0.55, z);
        dummy.scale.set(0.09, 0.4 + (i % 3) * 0.28, 0.09);
        dummy.rotation.set(0.2, i, 0.1);
        dummy.updateMatrix();
        shards.setMatrixAt(i, dummy.matrix);
      }
      shards.instanceMatrix.needsUpdate = true;
      this.group.add(shards);
    } else if (this.theme === 'lava' || this.theme === 'acid') {
      const seams = new THREE.InstancedMesh(
        new THREE.BoxGeometry(0.9, 0.03, 1.4),
        this.matPink,
        44,
      );
      const dummy = new THREE.Object3D();
      for (let i = 0; i < 44; i++) {
        const side = i % 2 === 0 ? -1 : 1;
        const z = 2 - (i / 44) * 206;
        dummy.position.set(side * (2.2 + (i % 4) * 0.7), 0.17, z);
        dummy.scale.set(0.7, 1, 0.5 + (i % 3) * 0.5);
        dummy.rotation.set(0, i * 0.7, 0);
        dummy.updateMatrix();
        seams.setMatrixAt(i, dummy.matrix);
      }
      seams.instanceMatrix.needsUpdate = true;
      this.group.add(seams);
    }
  }

  // ------------------------------------------------------------------ public

  enter(scene: THREE.Scene, camera: THREE.PerspectiveCamera): void {
    this.scene = scene;
    this.camera = camera;
    this.pos.set(0, EYE, 2);
    this.velY = 0;
    this.grounded = true;
    this.jumpHeld = false;
    this.yaw = 0;
    this.pitch = 0;
    this.group.visible = true;
    scene.add(this.group);
    // The camera must be in the graph for the first-person weapon to render.
    scene.add(camera);
    if (this.weapon) camera.add(this.weapon);
    if (this.offhand) camera.add(this.offhand);
    this.updateCamera(0);
    this.createDom();
    this.audio.engine(false);
    this.audio.music('breach');
  }

  exit(scene: THREE.Scene): void {
    if (this.camera && this.weapon) this.camera.remove(this.weapon);
    if (this.camera && this.offhand) this.camera.remove(this.offhand);
    if (this.camera) scene.remove(this.camera);
    scene.remove(this.group);
    this.removeDom();
    this.scene = null;
    this.camera = null;
  }

  getHud(): BreachHud {
    const door = !this.doors[0]?.open ? 1 : !this.doors[1]?.open ? 2 : 0;
    const objective = !this.doors[0]?.open
      ? 'Bulkhead 1 · Solve the Reddit challenge'
      : !this.doors[1]?.open
        ? 'Bulkhead 2 · Solve the Reddit challenge'
        : this.core.alive
          ? 'Destroy the core of the capital ship'
          : 'Core destroyed · Extract';
    return {
      door,
      objective,
      coreHp: Math.max(0, Math.round(this.core.hp)),
      coreMax: this.core.max,
      enemies: this.guards.filter((guard) => guard.alive).length + this.drones.filter((drone) => drone.alive).length,
    };
  }

  answerDoor(door: 1 | 2): void {
    const target = this.doors.find((item) => item.id === door);
    if (!target || target.open) return;
    target.open = true;
    target.alarm = 0;
    target.lampMat.color.setHex(0x7dffb2);
    target.sealMat.color.setHex(target.id === 1 ? this.accent : this.accent2);
    target.sealMat.opacity = 0.12;
    this.audio.ready();
  }

  /**
   * Wrong answer protocol: red alert on the bulkhead and a security drone
   * squad drops into the corridor. Blueprint stays playable, just meaner.
   */
  triggerAlarm(door: 1 | 2, strike: number): void {
    const target = this.doors.find((item) => item.id === door);
    if (target) {
      target.alarm = 1;
      target.lampMat.color.setHex(0xff5f5f);
    }
    this.alarmFlash = 1;
    this.shake = Math.min(0.5, this.shake + 0.3);
    this.audio.warn();
    const wanted = 2 + Math.min(2, Math.floor(strike / 2));
    this.spawnDrones(wanted);
  }

  update(
    dt: number,
    keys: Set<string>,
    lookX: number,
    lookY: number,
    firing: boolean,
    sensitivity: number,
  ): void {
    if (!this.camera) return;
    if (!this.core.alive) {
      // Blowout freezes movement before the camera hands over to the
      // extraction fly-through.
      this.updateCoreDestruction(dt);
      this.updateCamera(dt);
      return;
    }

    // Sensitivity is applied once by the input layer (mouse and touch deltas
    // arrive pre-scaled). Applying it here too made high settings unusable.
    this.yaw -= lookX * 0.0022;
    this.pitch = THREE.MathUtils.clamp(this.pitch - lookY * 0.0022, -1.25, 1.25);
    void sensitivity;

    const forward = (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) - (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0);
    const strafe = (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) - (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0);
    const moving = forward !== 0 || strafe !== 0;
    const shift = keys.has('ShiftLeft') || keys.has('ShiftRight');
    const len = Math.hypot(forward, strafe) || 1;
    const fx = -Math.sin(this.yaw);
    const fz = -Math.cos(this.yaw);
    const rx = Math.cos(this.yaw);
    const rz = -Math.sin(this.yaw);
    const dirX = moving ? (fx * forward + rx * strafe) / len : fx;
    const dirZ = moving ? (fz * forward + rz * strafe) / len : fz;

    // Crouch lowers the camera but still allows a slow walk; releasing Shift
    // stands back up. Space jumps: the vertical speed is integrated here so the
    // camera arcs up and lands instead of snapping to a new height.
    const targetEye = shift ? CROUCH_EYE : EYE;
    const wantsJump = keys.has('Space');
    if (wantsJump && !this.jumpHeld && this.grounded) {
      this.velY = JUMP_SPEED;
      this.grounded = false;
      this.audio.roll();
    }
    this.jumpHeld = wantsJump;
    if (this.grounded) {
      this.pos.y = THREE.MathUtils.lerp(this.pos.y, targetEye, Math.min(1, dt * 8));
    } else {
      this.velY -= GRAVITY * dt;
      this.pos.y += this.velY * dt;
      if (this.pos.y <= targetEye && this.velY <= 0) {
        this.pos.y = targetEye;
        this.velY = 0;
        this.grounded = true;
      }
    }
    const speed = SPEED * (shift ? 0.42 : 1);
    if (moving) {
      this.pos.x += dirX * speed * dt;
      this.pos.z += dirZ * speed * dt;
      this.bob += dt * (shift ? 5 : 9);
    } else {
      this.bob += dt * (shift ? 1.4 : 2);
    }

    this.pos.x = THREE.MathUtils.clamp(this.pos.x, -5.1, 5.1);
    this.pos.z = Math.max(this.minZ(), Math.min(2.2, this.pos.z));

    this.updateDoors(dt);
    this.checkDoorPrompt();
    this.updateGuards(dt);
    this.updateDrones(dt);
    this.updateBolts(dt);
    this.fireTimer = Math.max(0, this.fireTimer - dt);
    if (firing && this.fireTimer <= 0) this.fire();
    this.updateFeedback(dt);
    this.updateCamera(dt);
  }

  // ------------------------------------------------------------------- build

  private buildCorridor(): void {
    const floor = new THREE.Mesh(new THREE.BoxGeometry(12.4, 0.3, 212), this.matFloor);
    floor.position.set(0, -0.15, -100);
    this.group.add(floor);

    // Floor plates, centre guide rails and grating make the deck read as a
    // built corridor instead of a flat plane. Plates are instanced so the
    // extra detail costs two draw calls.
    {
      const plateGeo = new THREE.BoxGeometry(5.6, 0.06, 3.7);
      const plateCount = 2 * Math.ceil(210 / 4);
      const plates = new THREE.InstancedMesh(plateGeo, this.matPlate, plateCount);
      const dummy = new THREE.Object3D();
      let n = 0;
      for (let z = 3; z > BACK_Z; z -= 4) {
        for (const side of [-1, 1]) {
          dummy.position.set(side * 3.05, 0.035, z - 2);
          dummy.rotation.set(0, 0, 0);
          dummy.updateMatrix();
          plates.setMatrixAt(n++, dummy.matrix);
        }
      }
      plates.count = n;
      plates.instanceMatrix.needsUpdate = true;
      this.group.add(plates);

      const grateGeo = new THREE.BoxGeometry(4.6, 0.05, 0.9);
      const grateCount = Math.ceil(200 / 12);
      const grates = new THREE.InstancedMesh(grateGeo, this.matWallDark, grateCount);
      let g = 0;
      for (let z = -4; z > BACK_Z; z -= 12) {
        dummy.position.set(0, 0.055, z);
        dummy.updateMatrix();
        grates.setMatrixAt(g++, dummy.matrix);
      }
      grates.count = g;
      grates.instanceMatrix.needsUpdate = true;
      this.group.add(grates);
    }

    // Recessed guide strips and a dark cable channel down the middle.
    const channel = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.04, 208), this.matWallDark);
    channel.position.set(0, 0.02, -100);
    this.group.add(channel);
    for (const side of [-1, 1]) {
      const guide = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.03, 208), this.matNeon);
      guide.position.set(side * 0.92, 0.06, -100);
      this.group.add(guide);
    }

    // Seal the entrance so the corridor never leaks the space backdrop.
    const backWall = new THREE.Mesh(new THREE.BoxGeometry(12.4, 4.9, 0.4), this.matWallDark);
    backWall.position.set(0, 2.2, 5.8);
    this.group.add(backWall);

    const ceiling = new THREE.Mesh(new THREE.BoxGeometry(12.4, 0.3, 212), this.matWallDark);
    ceiling.position.set(0, 4.55, -100);
    this.group.add(ceiling);

    // Overhead structure: cross trusses, cooling ducts and hanging clamp rings.
    {
      const trussGeo = new THREE.BoxGeometry(11.8, 0.26, 0.3);
      const trussCount = Math.ceil(210 / 4);
      const trusses = new THREE.InstancedMesh(trussGeo, this.matPlate, trussCount);
      const dummy = new THREE.Object3D();
      let t = 0;
      for (let z = 2; z > BACK_Z; z -= 4) {
        dummy.position.set(0, 4.22, z);
        dummy.updateMatrix();
        trusses.setMatrixAt(t++, dummy.matrix);
      }
      trusses.count = t;
      trusses.instanceMatrix.needsUpdate = true;
      this.group.add(trusses);
    }
    for (const side of [-1, 1]) {
      const duct = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.26, 210, 8, 1, true), this.matWallDark);
      duct.rotation.x = Math.PI / 2;
      duct.position.set(side * 3.4, 4.28, -100);
      this.group.add(duct);
      for (let z = 0; z > BACK_Z; z -= 16) {
        const clamp = new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.04, 4, 8), this.matPlate);
        clamp.rotation.y = Math.PI / 2;
        clamp.position.set(side * 3.4, 4.28, z);
        this.group.add(clamp);
      }
    }

    // Soft fill from above so the metal reads before the neon kicks in.
    const fill = new THREE.HemisphereLight(this.accent, 0x091019, 1.1);
    fill.position.set(0, 4.2, -40);
    this.group.add(fill);

    for (const side of [-1, 1]) {
      const wall = new THREE.Mesh(new THREE.BoxGeometry(0.4, 4.7, 212), this.matWallDark);
      wall.position.set(side * 6.15, 2.2, -100);
      this.group.add(wall);

      // Panelling, conduits and continuous neon rails along each wall.
      for (let z = 2; z > BACK_Z; z -= 8) {
        const panel = new THREE.Mesh(new THREE.BoxGeometry(0.22, 3.3, 6.6), this.matWall);
        panel.position.set(side * 5.92, 2.15, z - 3.2);
        this.group.add(panel);

        const inset = new THREE.Mesh(new THREE.BoxGeometry(0.09, 1.5, 3.1), this.matWallDark);
        inset.position.set(side * 5.74, 1.6, z - 3.2);
        this.group.add(inset);

        const trim = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.11, 5.8), this.matNeon);
        trim.position.set(side * 5.76, 2.75, z - 3.2);
        this.group.add(trim);

        const lowTrim = new THREE.Mesh(
          new THREE.BoxGeometry(0.06, 0.06, 5.2),
          side < 0 ? this.matPink : this.matAmber,
        );
        lowTrim.position.set(side * 5.76, 0.28, z - 3.2);
        this.group.add(lowTrim);

        const vent = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.5, 2.4), this.matWallDark);
        vent.position.set(side * 5.8, 0.65, z - 3.2);
        this.group.add(vent);

        const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 6.4, 5), this.matPlate);
        pipe.rotation.x = Math.PI / 2;
        pipe.position.set(side * 5.6, 3.95, z - 3.2);
        this.group.add(pipe);

        // Structural rib between panels plus vertical cable bundles.
        const rib = new THREE.Mesh(new THREE.BoxGeometry(0.34, 4.4, 0.34), this.matPlate);
        rib.position.set(side * 5.8, 2.2, z);
        this.group.add(rib);
        for (let c = 0; c < 3; c++) {
          const cable = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 4.1, 4), this.matWallDark);
          cable.position.set(side * 5.68, 2.3, z - 2.7 + c * 0.28);
          this.group.add(cable);
        }
        const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.3, 0.8), this.matNeon);
        lamp.position.set(side * 5.72, 3.35, z - 3.2);
        this.group.add(lamp);
      }
    }

    // Ceiling strips and sparse point lights keep the corridor readable without
    // a light per panel (important for mobile GPUs).
    for (let z = 0; z > BACK_Z; z -= 6) {
      const strip = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.09, 0.34), this.matNeon);
      strip.position.set(0, 4.36, z);
      this.group.add(strip);
      if (z % 18 === 0) {
        const sideStrip = new THREE.Mesh(
          new THREE.BoxGeometry(0.28, 0.06, 1.1),
          (z / 18) % 2 === 0 ? this.matPink : this.matNeon,
        );
        sideStrip.position.set((z / 18) % 4 === 0 ? -4.3 : 4.3, 4.32, z);
        this.group.add(sideStrip);
      }
    }
    for (const [z, tint, power] of [
      [-16, this.accent, 11],
      [-44, this.accent, 9],
      [-70, this.accent2, 8],
      [-96, this.accent, 9],
      [-126, 0xffc06b, 8],
      [-156, this.accent, 9],
      [-190, this.accent2, 10],
    ] as [number, number, number][]) {
      const light = new THREE.PointLight(tint, power, 28, 2);
      light.position.set(0, 3.7, z);
      this.group.add(light);
    }

    // Amber warning chevrons before each checkpoint.
    for (const z of [DOOR_1_Z + 6, DOOR_2_Z + 6, REACTOR_ARCH_Z + 6, CORE_Z + 14]) {
      for (let i = -2; i <= 2; i++) {
        const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.03, 1.5), this.matAmber);
        stripe.position.set(i * 1.9, 0.02, z);
        stripe.rotation.y = Math.PI / 4;
        this.group.add(stripe);
      }
    }

    this.addSign('SEC-01 · BULKHEAD', new THREE.Vector3(-3.2, 3.25, DOOR_1_Z + 2.4), this.accent, 2.4);
    this.addSign('SEC-02 · BULKHEAD', new THREE.Vector3(3.2, 3.25, DOOR_2_Z + 2.4), this.accent2, 2.4);
    this.addSign('BAY 03 · REACTOR', new THREE.Vector3(-3.4, 3.25, REACTOR_ARCH_Z + 2.2), 0xffc06b, 2.6);
    this.addSign('CORE REACTOR', new THREE.Vector3(0, 3.3, CORE_Z + 13), 0xffc06b, 3.2);
    this.addSign('EXTRACT', new THREE.Vector3(0, 3.5, BACK_Z + 3.4), 0x7dffb2, 2.2);

    // Widened bulkhead arches make the core chamber read as a different room.
    for (const z of [DOOR_1_Z, DOOR_2_Z, REACTOR_ARCH_Z]) {
      for (const side of [-1, 1]) {
        const jamb = new THREE.Mesh(new THREE.BoxGeometry(1.1, 4.6, 1.1), this.matPlate);
        jamb.position.set(side * 5.3, 2.2, z);
        this.group.add(jamb);
      }
      const header = new THREE.Mesh(new THREE.BoxGeometry(11.8, 0.7, 1.0), this.matPlate);
      header.position.set(0, 4.05, z);
      this.group.add(header);
      for (const side of [-1, 1]) {
        // Warning chevrons and a bolted flange around each arch.
        for (let i = 0; i < 5; i++) {
          const chevron = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.12, 0.06), this.matAmber);
          chevron.position.set(side * (3.1 + i * 0.5), 3.5, z + 0.62);
          chevron.rotation.z = 0.6;
          this.group.add(chevron);
        }
        const flange = new THREE.Mesh(new THREE.BoxGeometry(0.16, 4.2, 0.16), this.matWallDark);
        flange.position.set(side * 4.71, 2.2, z + 0.5);
        this.group.add(flange);
      }
    }

    const hatchGlow = new THREE.Mesh(
      new THREE.PlaneGeometry(9, 4.2),
      new THREE.MeshBasicMaterial({ color: this.accent, transparent: true, opacity: 0.55, side: THREE.DoubleSide }),
    );
    hatchGlow.position.set(0, 2.1, BACK_Z - 1.2);
    this.group.add(hatchGlow);
    this.hatchGlow = hatchGlow;

    for (const side of [-1, 1]) {
      const panel = new THREE.Mesh(new THREE.BoxGeometry(4.7, 4.4, 0.35), this.matPlate);
      panel.position.set(side * 2.55, 2.2, BACK_Z);
      this.group.add(panel);
      this.exitHatch.push(panel);
    }
  }

  private addSign(text: string, pos: THREE.Vector3, color: number, width: number): void {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 96;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = 'rgba(4, 10, 18, 0.88)';
    ctx.fillRect(0, 0, 512, 96);
    ctx.strokeStyle = `#${color.toString(16).padStart(6, '0')}`;
    ctx.lineWidth = 5;
    ctx.strokeRect(4, 4, 504, 88);
    ctx.font = 'bold 42px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#e6fbff';
    ctx.fillText(text, 256, 50);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    this.textures.push(texture);
    const material = new THREE.MeshBasicMaterial({ map: texture, transparent: true, side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, width * 0.1875), material);
    mesh.position.copy(pos);
    this.group.add(mesh);
  }

  private buildDoors(): void {
    for (const [index, z] of [DOOR_1_Z, DOOR_2_Z].entries()) {
      const id = (index + 1) as 1 | 2;
      const accent = id === 1 ? this.matNeon : this.matPink;
      const panels: THREE.Mesh[] = [];

      // Door housing: a heavy lintel with hazard blinker pods.
      const lintel = new THREE.Mesh(new THREE.BoxGeometry(10.6, 0.6, 0.9), this.matWallDark);
      lintel.position.set(0, 3.95, z + 0.1);
      this.group.add(lintel);
      for (let i = -4; i <= 4; i++) {
        const tooth = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.16, 0.08), this.matAmber);
        tooth.position.set(i * 0.95, 3.95, z + 0.58);
        tooth.rotation.z = 0.5;
        this.group.add(tooth);
      }

      const lampMat = new THREE.MeshBasicMaterial({ color: id === 1 ? this.accent : this.accent2 });
      for (const side of [-1, 1]) {
        const panel = new THREE.Mesh(new THREE.BoxGeometry(5.35, 3.7, 0.32), this.matPlate);
        panel.position.set(side * 2.62, 1.98, z);
        this.group.add(panel);
        panels.push(panel);

        // Recessed armour ribbing and a strip of warning chevrons.
        for (let row = 0; row < 3; row++) {
          const rib = new THREE.Mesh(new THREE.BoxGeometry(4.4, 0.34, 0.1), this.matWallDark);
          rib.position.set(0, 0.45 + row * 1.05, 0.19);
          panel.add(rib);
        }
        for (let i = 0; i < 4; i++) {
          const chevron = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.14, 0.06), this.matAmber);
          chevron.position.set(-1.75 + i * 1.15, 3.0, 0.21);
          chevron.rotation.z = 0.6;
          panel.add(chevron);
        }

        const trim = new THREE.Mesh(new THREE.BoxGeometry(0.1, 3.4, 0.06), accent);
        trim.position.set(side * 0.25, 1.98, 0.2);
        panel.add(trim);

        const pod = new THREE.Mesh(new THREE.SphereGeometry(0.15, 8, 6), lampMat);
        pod.position.set(side * 4.45, 4.0, 0.35);
        this.group.add(pod);

        // Side console with a live screen, so the door reads as hackable.
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.62, 1.5, 0.5), this.matWallDark);
        post.position.set(side * 4.55, 0.75, z + 1.1);
        this.group.add(post);
        const screenMat = new THREE.MeshBasicMaterial({ color: id === 1 ? 0x0d4b57 : 0x4b0d33 });
        const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.42, 0.3), screenMat);
        screen.position.set(side * 4.55, 1.45, z + 1.36);
        screen.rotation.x = -0.4;
        this.group.add(screen);
        const scan = new THREE.Mesh(new THREE.PlaneGeometry(0.3, 0.03), accent);
        scan.position.set(side * 4.55, 1.45, z + 1.37);
        scan.rotation.x = -0.4;
        this.group.add(scan);
      }

      // Energy seal across the seam; goes dark once the bulkhead opens.
      const sealMat = new THREE.MeshBasicMaterial({
        color: id === 1 ? this.accent : this.accent2,
        transparent: true,
        opacity: 0.7,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const seal = new THREE.Mesh(new THREE.PlaneGeometry(0.16, 3.5), sealMat);
      seal.position.set(0, 1.98, z + 0.24);
      this.group.add(seal);

      const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.18, 8, 6), lampMat);
      lamp.position.set(0, 3.75, z + 0.5);
      this.group.add(lamp);

      this.doors.push({ id, z, open: false, asked: false, slide: 0, panels, lampMat, sealMat, alarm: 0 });
    }
  }

  private buildCore(): void {
    const group = new THREE.Group();
    group.position.set(0, 0, CORE_Z);
    this.group.add(group);

    // Tiered pedestal with bolted plates, vent slots and a hazard ring.
    const pedestal = new THREE.Mesh(new THREE.CylinderGeometry(2.6, 3.4, 1.1, 8), this.matPlate);
    pedestal.position.y = 0.55;
    group.add(pedestal);
    const pedestalTop = new THREE.Mesh(new THREE.CylinderGeometry(2.3, 2.65, 0.3, 8), this.matWallDark);
    pedestalTop.position.y = 1.24;
    group.add(pedestalTop);
    const hazardRing = new THREE.Mesh(new THREE.TorusGeometry(3.05, 0.1, 5, 40), this.matAmber);
    hazardRing.rotation.x = Math.PI / 2;
    hazardRing.position.y = 0.08;
    group.add(hazardRing);
    const floorGlow = new THREE.Mesh(
      new THREE.RingGeometry(2.9, 3.25, 40),
      new THREE.MeshBasicMaterial({ color: this.accent2, transparent: true, opacity: 0.28, side: THREE.DoubleSide, depthWrite: false }),
    );
    floorGlow.rotation.x = -Math.PI / 2;
    floorGlow.position.y = 0.06;
    group.add(floorGlow);
    for (let i = 0; i < 8; i++) {
      const angle = (i / 8) * Math.PI * 2;
      const bolt = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.06, 6), this.matWallDark);
      bolt.position.set(Math.cos(angle) * 3.1, 0.14, Math.sin(angle) * 3.1);
      group.add(bolt);
      const vent = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.4, 0.08), this.matWallDark);
      vent.position.set(Math.cos(angle) * 2.74, 0.72, Math.sin(angle) * 2.74);
      vent.rotation.y = -angle;
      group.add(vent);
    }

    // Containment pylons around the chamber, each with an emitter and cable.
    for (let i = 0; i < 4; i++) {
      const angle = (i / 4) * Math.PI * 2 + Math.PI / 4;
      const px = Math.cos(angle) * 4.1;
      const pz = Math.sin(angle) * 4.1;
      const pylon = new THREE.Mesh(new THREE.BoxGeometry(0.5, 4.2, 0.5), this.matWallDark);
      pylon.position.set(px, 2.1, pz);
      pylon.rotation.y = -angle;
      group.add(pylon);
      const pylonTrim = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.16, 0.56), this.matPlate);
      pylonTrim.position.set(px, 3.4, pz);
      group.add(pylonTrim);
      const emitter = new THREE.Mesh(
        new THREE.SphereGeometry(0.14, 8, 6),
        i % 2 === 0 ? this.matNeon : this.matPink,
      );
      emitter.position.set(px, 3.85, pz);
      group.add(emitter);
      const brace = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.18, 1.5), this.matPlate);
      brace.position.set(px, 1.5, pz);
      brace.rotation.y = -angle + Math.PI / 2;
      group.add(brace);
    }

    // Main containment rings, each on its own tilt.
    for (let i = 0; i < 4; i++) {
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(2.6 + i * 0.36, 0.09, 6, 36),
        i === 1 ? this.matPink : i === 2 ? this.matNeon : this.matAmber,
      );
      ring.position.y = 2.5;
      ring.rotation.set(Math.PI / 2 + i * 0.22, i * 0.62, i * 0.14);
      group.add(ring);
    }

    // Emitter gimbal: a bright inner core, faceted shell and wire cage.
    const core = new THREE.Mesh(new THREE.IcosahedronGeometry(1.45, 1), this.matCore);
    core.position.y = 2.5;
    group.add(core);
    const coreInner = new THREE.Mesh(
      new THREE.IcosahedronGeometry(1.02, 2),
      new THREE.MeshBasicMaterial({ color: 0xfff0fb, transparent: true, opacity: 0.9 }),
    );
    coreInner.position.y = 2.5;
    group.add(coreInner);
    const shell = new THREE.Mesh(
      new THREE.IcosahedronGeometry(1.95, 1),
      new THREE.MeshBasicMaterial({ color: 0xff8fd0, wireframe: true, transparent: true, opacity: 0.32 }),
    );
    shell.position.y = 2.5;
    shell.name = 'shell';
    group.add(shell);

    const cage = new THREE.Mesh(new THREE.OctahedronGeometry(2.15, 0), this.matWall);
    cage.position.y = 2.5;
    cage.name = 'cage';
    group.add(cage);
    // Thruster nozzles under the core vent excess plasma into the pedestal.
    for (let i = 0; i < 3; i++) {
      const angle = (i / 3) * Math.PI * 2;
      const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.24, 0.4, 8), this.matPlate);
      nozzle.position.set(Math.cos(angle) * 0.9, 1.15, Math.sin(angle) * 0.9);
      group.add(nozzle);
    }

    const pivot = new THREE.Group();
    pivot.position.y = 2.5;
    group.add(pivot);
    for (let i = 0; i < 4; i++) {
      const vane = new THREE.Mesh(new THREE.BoxGeometry(0.18, 2.6, 0.6), this.matPlate);
      vane.rotation.z = (i / 4) * Math.PI * 2;
      vane.position.set(Math.cos((i / 4) * Math.PI * 2) * 2.2, Math.sin((i / 4) * Math.PI * 2) * 2.2, 0);
      pivot.add(vane);
    }
    this.corePivot = pivot;

    const light = new THREE.PointLight(this.accent2, 10, 26, 2);
    light.position.set(0, 2.5, 0);
    group.add(light);
    this.coreLight = light;
    const rimLight = new THREE.PointLight(this.accent, 4, 18, 2);
    rimLight.position.set(0, 4.4, -2.2);
    group.add(rimLight);

    // Glowing feed lines run from the pylons into the pedestal.
    for (let i = 0; i < 4; i++) {
      const angle = (i / 4) * Math.PI * 2 + Math.PI / 4;
      const feed = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.05, 1.5), i % 2 === 0 ? this.matNeon : this.matPink);
      feed.position.set(Math.cos(angle) * 3.3, 0.31, Math.sin(angle) * 3.3);
      feed.rotation.y = -angle;
      group.add(feed);
    }

    for (let i = 0; i < 3; i++) {
      const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.24, 5.6, 6), this.matWallDark);
      pipe.position.set((i - 1) * 3.1, 2.5, 1.4);
      pipe.rotation.z = -(i - 1) * 0.2;
      group.add(pipe);
      const band = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.24, 0.24), this.matAmber);
      band.position.set((i - 1) * 3.1, 3.4, 1.4);
      group.add(band);
    }

    this.core.group = group;
  }

  private buildGuards(): void {
    const layouts: { section: 1 | 2 | 3; x: number; z: number; tier?: GuardTier }[] = [
      { section: 1, x: -2.7, z: -24 },
      { section: 1, x: 2.5, z: -36 },
      { section: 1, x: -1.4, z: -46 },
      { section: 2, x: 2.9, z: -72 },
      { section: 2, x: -2.8, z: -84 },
      { section: 2, x: 1.2, z: -96 },
      { section: 2, x: -1.6, z: -104, tier: 'heavy' },
      { section: 3, x: -3.1, z: -140 },
      { section: 3, x: 3.1, z: -158 },
      { section: 3, x: 0.4, z: -170, tier: 'heavy' },
      { section: 3, x: -2.2, z: -181 },
    ];
    layouts.forEach((layout, index) => this.guards.push(this.buildGuard(layout, index)));
  }

  private buildGuard(
    layout: { section: 1 | 2 | 3; x: number; z: number; tier?: GuardTier },
    index: number,
  ): Guard {
    const tier: GuardTier = layout.tier ?? 'scout';
    const heavy = tier === 'heavy';
    const group = new THREE.Group();
    group.position.set(layout.x, 0, layout.z);
    this.group.add(group);

    const trimMat =
      layout.section === 1 ? this.matNeon : layout.section === 2 ? this.matPink : this.matAmber;

    // Soft suit body under layered armour.
    const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.4, 0.6, 5, 10), this.matSuit);
    torso.position.y = 1.28;
    group.add(torso);

    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.3, 0.12, 10), this.matWallDark);
    collar.position.y = 1.68;
    group.add(collar);

    const chest = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.36, 0.16), this.matPlate);
    chest.position.set(0, 1.35, 0.3);
    chest.rotation.x = -0.04;
    group.add(chest);
    const chestCore = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.12, 0.03), trimMat);
    chestCore.position.set(0, 1.4, 0.39);
    group.add(chestCore);
    // Bulkhead sector identifier.
    const badge = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.07, 0.05), this.matWallDark);
    badge.position.set(-0.12, 1.27, 0.39);
    group.add(badge);

    // Flexible abdomen slats.
    for (let i = 0; i < 3; i++) {
      const slat = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.06, 0.1), this.matWallDark);
      slat.position.set(0, 1.14 - i * 0.09, 0.28);
      group.add(slat);
    }

    const hips = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.2, 0.32), this.matWallDark);
    hips.position.y = 0.84;
    group.add(hips);
    const belt = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.085, 0.36), this.matPlate);
    belt.position.y = 0.93;
    group.add(belt);
    const buckle = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.075, 0.04), trimMat);
    buckle.position.set(0, 0.93, 0.19);
    group.add(buckle);
    for (const side of [-1, 1]) {
      const pouch = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.16, 0.12), this.matSuit);
      pouch.position.set(side * 0.26, 0.85, 0.1);
      group.add(pouch);
    }

    // Helmet: rounded shell, framed visor, ear pods and antenna.
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.3, 14, 10), this.matSuit);
    head.position.y = 2.0;
    head.scale.set(1, 1.06, 0.98);
    group.add(head);
    const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.32, 14, 8, 0, Math.PI * 2, 0, Math.PI * 0.55), this.matPlate);
    helmet.position.y = 2.02;
    helmet.scale.set(1.02, 1.04, 1);
    group.add(helmet);
    const visorFrame = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.16, 0.05), this.matWallDark);
    visorFrame.position.set(0, 2.03, 0.26);
    group.add(visorFrame);
    const visor = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.1, 0.06), this.matVisor);
    visor.position.set(0, 2.03, 0.29);
    group.add(visor);
    for (const side of [-1, 1]) {
      const pod = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.08, 10), this.matPlate);
      pod.rotation.z = Math.PI / 2;
      pod.position.set(side * 0.3, 2.0, 0);
      group.add(pod);
      const podGlow = new THREE.Mesh(new THREE.CircleGeometry(0.035, 8), trimMat);
      podGlow.rotation.y = side * (Math.PI / 2);
      podGlow.position.set(side * 0.345, 2.0, 0);
      group.add(podGlow);
    }
    const antenna = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.018, 0.34, 5), this.matPlate);
    antenna.position.set(0.18, 2.28, -0.08);
    antenna.rotation.z = -0.18;
    group.add(antenna);

    // Layered pauldrons with an edge trim.
    for (const side of [-1, 1]) {
      const pauldron = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.28, 0.44), this.matPlate);
      pauldron.position.set(side * 0.55, 1.6, 0);
      pauldron.rotation.z = side * -0.14;
      group.add(pauldron);
      const edge = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.06, 0.46), trimMat);
      edge.position.set(side * 0.55, 1.46, 0);
      edge.rotation.z = side * -0.14;
      group.add(edge);
    }

    // Right arm braced around the rifle, left hand supporting the foregrip.
    const upperArm = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.1, 0.5, 8), this.matSuit);
    upperArm.position.set(0.58, 1.32, 0.2);
    upperArm.rotation.x = -0.85;
    group.add(upperArm);
    const foreArm = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.44, 0.18), this.matPlate);
    foreArm.position.set(0.58, 1.08, 0.44);
    foreArm.rotation.x = -0.2;
    group.add(foreArm);
    const glove = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.14, 0.2), this.matWallDark);
    glove.position.set(0.58, 0.99, 0.58);
    group.add(glove);

    const supportArm = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.095, 0.52, 8), this.matSuit);
    supportArm.position.set(-0.34, 1.3, 0.32);
    supportArm.rotation.set(-0.55, 0, -0.85);
    group.add(supportArm);
    const supportGlove = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.13, 0.18), this.matWallDark);
    supportGlove.position.set(0.24, 1.05, 0.62);
    group.add(supportGlove);

    // Rifle: receiver, barrel, coil cell and stock.
    const gun = new THREE.Group();
    gun.position.set(0.58, 1.04, 0.62);
    group.add(gun);
    const gunBody = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.16, 0.5), this.matGun);
    gun.add(gunBody);
    const gunRail = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.04, 0.3), this.matPlate);
    gunRail.position.set(0, 0.1, 0);
    gun.add(gunRail);
    const gunBarrel = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.045, 0.4, 8), this.matPlate);
    gunBarrel.rotation.x = Math.PI / 2;
    gunBarrel.position.set(0, 0.01, 0.4);
    gun.add(gunBarrel);
    const coil = new THREE.Mesh(new THREE.TorusGeometry(0.055, 0.012, 5, 10), trimMat);
    coil.rotation.x = Math.PI / 2;
    coil.position.set(0, 0.01, 0.24);
    gun.add(coil);
    const stock = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.12, 0.2), this.matWallDark);
    stock.position.set(0, -0.01, -0.32);
    gun.add(stock);
    const mag = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.2, 0.11), this.matPlate);
    mag.position.set(0, -0.15, 0.02);
    mag.rotation.x = 0.12;
    gun.add(mag);

    const tip = new THREE.Object3D();
    tip.position.set(0, 0.01, 0.62);
    gun.add(tip);

    // Backpack with twin coolant tanks and a vent stack.
    const backpack = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.5, 0.22), this.matGun);
    backpack.position.set(0, 1.34, -0.32);
    group.add(backpack);
    for (const side of [-1, 1]) {
      const tank = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.085, 0.44, 10), this.matPlate);
      tank.position.set(side * 0.14, 1.32, -0.46);
      group.add(tank);
      const tankCap = new THREE.Mesh(new THREE.SphereGeometry(0.085, 10, 6), this.matWallDark);
      tankCap.position.set(side * 0.14, 1.54, -0.46);
      group.add(tankCap);
    }
    const vent = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.1, 0.06), this.matWallDark);
    vent.position.set(0, 1.12, -0.42);
    group.add(vent);

    // Section colour trim so players can read which door they belong to.
    const trim = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.06, 0.08), trimMat);
    trim.position.set(0, 1.55, 0.37);
    group.add(trim);

    const legs: THREE.Mesh[] = [];
    for (const side of [-1, 1]) {
      const legGeo = new THREE.BoxGeometry(0.24, 0.72, 0.28);
      legGeo.translate(0, -0.36, 0);
      const leg = new THREE.Mesh(legGeo, this.matWallDark);
      leg.position.set(side * 0.22, 0.8, 0);
      group.add(leg);
      legs.push(leg);

      const thigh = new THREE.Mesh(new THREE.BoxGeometry(0.27, 0.3, 0.31), this.matPlate);
      thigh.position.set(0, -0.18, 0.01);
      leg.add(thigh);
      const knee = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.14, 0.3), this.matWallDark);
      knee.position.set(0, -0.37, 0.03);
      leg.add(knee);
      const boot = new THREE.Mesh(new THREE.BoxGeometry(0.27, 0.17, 0.4), this.matPlate);
      boot.position.set(0, -0.66, 0.06);
      leg.add(boot);
      const bootGlow = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.03, 0.05), trimMat);
      bootGlow.position.set(0, -0.69, 0.24);
      leg.add(bootGlow);
    }

    if (heavy) {
      // Heavy units trade speed for armour plates, a reinforced shoulder and more HP.
      const plate = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.56, 0.14), this.matPlate);
      plate.position.set(0, 1.32, 0.37);
      group.add(plate);
      const plateTrim = new THREE.Mesh(new THREE.BoxGeometry(0.66, 0.08, 0.03), trimMat);
      plateTrim.position.set(0, 1.14, 0.45);
      group.add(plateTrim);
      const spine = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.72, 0.2), this.matWallDark);
      spine.position.set(0, 1.75, -0.2);
      group.add(spine);
      for (const side of [-1, 1]) {
        const kneeGuard = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.24, 0.12), this.matPlate);
        kneeGuard.position.set(side * 0.22, 0.44, 0.18);
        group.add(kneeGuard);
      }
      group.scale.setScalar(1.16);
    }

    const chargeMat = new THREE.MeshBasicMaterial({
      color: heavy ? 0xffc06b : 0xff8fa3,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const chargeGlow = new THREE.Mesh(new THREE.SphereGeometry(heavy ? 0.2 : 0.14, 7, 6), chargeMat);
    chargeGlow.position.set(0.58, 1.05, 1.22);
    group.add(chargeGlow);

    return {
      group,
      home: new THREE.Vector3(layout.x, 0, layout.z),
      section: layout.section,
      zone: layout.section === 1 ? ZONE_1 : layout.section === 2 ? ZONE_2 : ZONE_3,
      tier,
      hp: heavy ? 180 : 100,
      alive: true,
      fireTimer: 1.4 + this.rng() * 1.6 + index * 0.12,
      charge: 0,
      burst: 0,
      bob: this.rng() * Math.PI * 2,
      hit: 0,
      death: 0,
      legs,
      gunTip: tip,
      chargeGlow,
      chargeMat,
    };
  }

  /**
   * Micro-textura procedural del metal: rayas de cepillado, moteado y arañazos.
   * Se genera una vez por modo breach y se comparte entre los materiales.
   */
  private makeMetalMaps(tint: number): {
    map: THREE.CanvasTexture;
    roughnessMap: THREE.CanvasTexture;
  } {
    const size = 256;
    const albedo = document.createElement('canvas');
    albedo.width = size;
    albedo.height = size;
    const rough = document.createElement('canvas');
    rough.width = size;
    rough.height = size;
    const actx = albedo.getContext('2d');
    const rctx = rough.getContext('2d');
    if (!actx || !rctx) {
      const empty = new THREE.CanvasTexture(albedo);
      return { map: empty, roughnessMap: new THREE.CanvasTexture(rough) };
    }

    const base = new THREE.Color(tint);
    // Ruido determinista (sin Math.random): cada fila es una pasada de lija.
    for (let y = 0; y < size; y++) {
      const n = Math.sin(y * 12.9898 + 4.1414) * 43758.5453;
      const f = n - Math.floor(n);
      const shade = 0.78 + f * 0.34;
      const line = base.clone().multiplyScalar(shade);
      actx.fillStyle = `#${line.getHexString()}`;
      actx.fillRect(0, y, size, 1);
      const grit = Math.round(96 + f * 118);
      rctx.fillStyle = `rgb(${grit}, ${grit}, ${grit})`;
      rctx.fillRect(0, y, size, 1);
    }

    // Vetas largas y micro-arañazos diagonales del pulido.
    for (let i = 0; i < 42; i++) {
      const fy = Math.sin(i * 91.7) * 43758.5453;
      const y = Math.floor((fy - Math.floor(fy)) * size);
      const alpha = 0.05 + (i % 5) * 0.035;
      actx.fillStyle = `rgba(226, 240, 255, ${alpha.toFixed(3)})`;
      actx.fillRect(0, y, size, i % 3 === 0 ? 2 : 1);
      rctx.fillStyle = 'rgba(30, 30, 30, 0.35)';
      rctx.fillRect(0, y, size, 1);
    }
    for (let i = 0; i < 26; i++) {
      const fx = Math.sin(i * 37.19) * 834.23;
      const fy = Math.sin(i * 53.77) * 411.91;
      const x = (fx - Math.floor(fx)) * size;
      const y = (fy - Math.floor(fy)) * size;
      const len = 8 + (i % 7) * 6;
      actx.strokeStyle = i % 4 === 0 ? 'rgba(255, 255, 255, 0.13)' : 'rgba(4, 8, 14, 0.22)';
      actx.lineWidth = 1;
      actx.beginPath();
      actx.moveTo(x, y);
      actx.lineTo(x + len, y + len * 0.22);
      actx.stroke();
    }

    const map = new THREE.CanvasTexture(albedo);
    map.colorSpace = THREE.SRGBColorSpace;
    map.wrapS = THREE.RepeatWrapping;
    map.wrapT = THREE.RepeatWrapping;
    map.repeat.set(2, 3);
    const roughnessMap = new THREE.CanvasTexture(rough);
    roughnessMap.wrapS = THREE.RepeatWrapping;
    roughnessMap.wrapT = THREE.RepeatWrapping;
    roughnessMap.repeat.set(2, 3);
    this.textures.push(map, roughnessMap);
    return { map, roughnessMap };
  }

  private buildWeapon(): void {
    // Metal labrado: el receptor usa acero cepillado y el cañón acero pulido.
    const brushed = this.makeMetalMaps(0x33404f);
    this.matGun.map = brushed.map;
    this.matGun.roughnessMap = brushed.roughnessMap;
    this.matGun.bumpMap = brushed.roughnessMap;
    this.matGun.bumpScale = 0.012;
    this.matGun.metalness = 0.9;
    this.matGun.roughness = 0.36;
    this.matGun.envMapIntensity = 1.35;
    const polished = this.makeMetalMaps(0xc9d7e8);
    this.matPolish.roughnessMap = polished.roughnessMap;
    this.matPolish.map = polished.map;
    this.matBrushed.map = brushed.map;
    this.matBrushed.roughnessMap = brushed.roughnessMap;

    const weapon = new THREE.Group();
    weapon.position.set(0.34, -0.32, -0.68);
    weapon.rotation.y = -0.08;

    // Receiver: a layered frame with a separate top slide and side plates.
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.19, 0.19, 0.56), this.matGun);
    weapon.add(body);
    const slide = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.055, 0.5), this.matBrushed);
    slide.position.set(0, 0.12, -0.02);
    weapon.add(slide);
    // Filo pulido del cierre: el brillo que separa el arma de una caja gris.
    const slideTrim = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.012, 0.48), this.matPolish);
    slideTrim.position.set(0, 0.148, -0.02);
    weapon.add(slideTrim);
    const underRail = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.05, 0.36), this.matPolish);
    underRail.position.set(0, -0.12, -0.12);
    weapon.add(underRail);

    for (const side of [-1, 1]) {
      const plate = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.13, 0.36), this.matBrushed);
      plate.position.set(side * 0.105, 0.01, -0.08);
      weapon.add(plate);
      // Heat-exchange fins along the shroud.
      for (let i = 0; i < 4; i++) {
        const fin = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.1, 0.035), this.matPolish);
        fin.position.set(side * 0.125, 0.01, -0.24 - i * 0.07);
        fin.rotation.z = side * 0.08;
        weapon.add(fin);
      }
      const screw = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.012, 6), this.matPolish);
      screw.rotation.z = Math.PI / 2;
      screw.position.set(side * 0.13, 0.075, 0.12);
      weapon.add(screw);
    }

    const shroud = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.17, 0.3), this.matBrushed);
    shroud.position.set(0, 0.02, -0.16);
    weapon.add(shroud);
    const shroudLip = new THREE.Mesh(new THREE.BoxGeometry(0.27, 0.045, 0.05), this.matPolish);
    shroudLip.position.set(0, 0.02, -0.31);
    weapon.add(shroudLip);

    // Tambor de revólver: seis recámaras torneadas sobre el eje del cañón.
    const drum = new THREE.Mesh(new THREE.CylinderGeometry(0.105, 0.105, 0.15, 14), this.matBrushed);
    drum.rotation.x = Math.PI / 2;
    drum.position.set(0, 0.02, -0.37);
    weapon.add(drum);
    const drumFace = new THREE.Mesh(new THREE.CylinderGeometry(0.092, 0.092, 0.014, 14), this.matPolish);
    drumFace.rotation.x = Math.PI / 2;
    drumFace.position.set(0, 0.02, -0.446);
    weapon.add(drumFace);
    for (let i = 0; i < 6; i++) {
      const angle = (i / 6) * Math.PI * 2;
      const chamber = new THREE.Mesh(new THREE.CylinderGeometry(0.017, 0.017, 0.02, 8), this.matGun);
      chamber.rotation.x = Math.PI / 2;
      chamber.position.set(
        Math.cos(angle) * 0.055,
        0.02 + Math.sin(angle) * 0.055,
        -0.452,
      );
      weapon.add(chamber);
    }

    // Barrel assembly: shroud tube, inner emitter and a muzzle brake.
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, 0.5, 16), this.matPolish);
    barrel.rotation.x = Math.PI / 2;
    barrel.position.set(0, 0.02, -0.45);
    weapon.add(barrel);
    const inner = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.024, 0.54, 8), this.matGun);
    inner.rotation.x = Math.PI / 2;
    inner.position.set(0, 0.02, -0.47);
    weapon.add(inner);
    const brake = new THREE.Mesh(new THREE.CylinderGeometry(0.082, 0.068, 0.1, 14), this.matPolish);
    brake.rotation.x = Math.PI / 2;
    brake.position.set(0, 0.02, -0.66);
    weapon.add(brake);
    for (let i = 0; i < 3; i++) {
      const port = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.022, 0.014), this.matGun);
      port.position.set(0, 0.055, -0.62 - i * 0.035);
      weapon.add(port);
    }

    // Coils pulse with each shot; the heat sink fins glow between bursts.
    this.weaponCoil = new THREE.MeshBasicMaterial({ color: this.accent });
    for (let i = 0; i < 4; i++) {
      const coil = new THREE.Mesh(new THREE.TorusGeometry(0.085, 0.016, 5, 14), this.weaponCoil);
      coil.rotation.x = Math.PI / 2;
      coil.position.set(0, 0.02, -0.49 - i * 0.045);
      weapon.add(coil);
    }
    const coilSpine = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.03, 0.36), this.weaponCoil);
    coilSpine.position.set(0, 0.14, -0.54);
    weapon.add(coilSpine);

    // Energy cell with a visible core and a status window.
    const cellShell = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.15, 0.2), this.matGun);
    cellShell.position.set(0, 0.17, -0.02);
    weapon.add(cellShell);
    const cell = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.11, 0.14), this.matNeon);
    cell.position.set(0, 0.17, -0.02);
    weapon.add(cell);
    const cellCap = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.03, 0.21), this.matPolish);
    cellCap.position.set(0, 0.245, -0.02);
    weapon.add(cellCap);
    const holo = new THREE.Mesh(
      new THREE.PlaneGeometry(0.09, 0.05),
      new THREE.MeshBasicMaterial({ color: 0x7dffb2, transparent: true, opacity: 0.7, side: THREE.DoubleSide }),
    );
    holo.position.set(0.13, 0.03, -0.02);
    holo.rotation.y = Math.PI / 2;
    weapon.add(holo);

    // Sight block with an emitter lens.
    const sight = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.07, 0.14), this.matGun);
    sight.position.set(0, 0.19, -0.2);
    weapon.add(sight);
    const lens = new THREE.Mesh(new THREE.CircleGeometry(0.022, 10), this.weaponCoil);
    lens.position.set(0, 0.205, -0.27);
    weapon.add(lens);

    // Angled grip, trigger guard and back strap.
    const grip = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.27, 0.14), this.matGun);
    grip.position.set(0, -0.18, 0.13);
    grip.rotation.x = 0.24;
    weapon.add(grip);
    const gripPad = new THREE.Mesh(new THREE.BoxGeometry(0.115, 0.1, 0.02), this.matPlate);
    gripPad.position.set(0, -0.2, 0.203);
    gripPad.rotation.x = 0.24;
    weapon.add(gripPad);
    const guard = new THREE.Mesh(new THREE.TorusGeometry(0.075, 0.012, 5, 12, Math.PI), this.matPolish);
    guard.rotation.set(Math.PI / 2, 0, 0);
    guard.position.set(0, -0.08, 0.06);
    weapon.add(guard);
    const trigger = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.07, 0.02), this.matGun);
    trigger.position.set(0, -0.06, 0.07);
    trigger.rotation.x = -0.2;
    weapon.add(trigger);

    const glow = new THREE.Mesh(
      new THREE.SphereGeometry(0.085, 8, 6),
      new THREE.MeshBasicMaterial({ color: this.accent, transparent: true, opacity: 0.95 }),
    );
    glow.position.set(0, 0.02, -0.71);
    glow.visible = false;
    glow.name = 'muzzle';
    weapon.add(glow);
    this.muzzleMesh = glow;

    const light = new THREE.PointLight(this.accent, 0, 8, 2);
    light.position.set(0, 0.02, -0.72);
    light.name = 'muzzleLight';
    weapon.add(light);
    this.muzzle = light;

    // Segunda pistola: mismo metal y mismas geometrías, colocada en la otra
    // mano y ligeramente girada hacia el centro para el gesto de duelo.
    const offhand = weapon.clone(true);
    offhand.position.set(-0.34, -0.32, -0.68);
    offhand.rotation.y = 0.08;
    const offMuzzleMesh = offhand.getObjectByName('muzzle') as THREE.Mesh | null;
    const offMuzzle = offhand.getObjectByName('muzzleLight') as THREE.PointLight | null;
    if (offMuzzleMesh) offMuzzleMesh.visible = false;
    if (offMuzzle) offMuzzle.intensity = 0;

    this.weapon = weapon;
    this.offhand = offhand;
    this.muzzleMeshOff = offMuzzleMesh;
    this.muzzleOff = offMuzzle;
  }

  // ------------------------------------------------------------------ update

  private minZ(): number {
    if (!this.doors[0]?.open) return DOOR_1_Z + 1.05;
    if (!this.doors[1]?.open) return DOOR_2_Z + 1.05;
    return BACK_Z + 1.6;
  }

  private updateDoors(dt: number): void {
    const now = performance.now() * 0.001;
    for (const door of this.doors) {
      if (door.open) {
        door.slide = Math.min(1, door.slide + dt * 1.5);
        const offset = door.slide * 5.1;
        if (door.panels[0]) door.panels[0].position.x = -2.62 - offset;
        if (door.panels[1]) door.panels[1].position.x = 2.62 + offset;
        door.sealMat.opacity = Math.max(0, 0.7 - door.slide);
        continue;
      }
      if (door.alarm > 0) {
        const blink = Math.sin(now * 9) > 0;
        door.lampMat.color.setHex(blink ? 0xff4040 : 0x3a0b12);
        door.sealMat.opacity = 0.45 + Math.sin(now * 6) * 0.3;
        door.sealMat.color.setHex(blink ? 0xff5f5f : 0xff2030);
      } else {
        door.sealMat.opacity = 0.55 + Math.sin(now * 1.6 + door.id) * 0.12;
      }
    }
    if (!this.core.alive) {
      for (const [index, panel] of this.exitHatch.entries()) {
        panel.position.x += (index === 0 ? -1 : 1) * dt * 3.4;
      }
      if (this.hatchGlow) {
        const material = this.hatchGlow.material as THREE.MeshBasicMaterial;
        material.opacity = 0.35 + Math.sin(performance.now() * 0.004) * 0.2;
      }
    }
  }

  private checkDoorPrompt(): void {
    for (const door of this.doors) {
      if (door.open || door.asked) continue;
      if (this.pos.z < door.z + 3.4) {
        door.asked = true;
        this.callbacks.onTrivia(door.id);
        return;
      }
    }
  }

  private sectionUnlocked(section: 1 | 2 | 3): boolean {
    if (section === 1) return true;
    if (section === 2) return !!this.doors[0]?.open;
    return !!this.doors[1]?.open;
  }

  private updateGuards(dt: number): void {
    const camera = this.camera;
    if (!camera) return;
    const time = performance.now() * 0.001;
    const baseScale = (guard: Guard): number => (guard.tier === 'heavy' ? 1.16 : 1);

    for (const guard of this.guards) {
      guard.hit = Math.max(0, guard.hit - dt * 4);
      if (!guard.alive) {
        if (guard.death >= 0) {
          guard.death += dt;
          guard.group.rotation.z = Math.min(1.4, guard.death * 2.4);
          guard.group.position.y = -Math.min(0.8, guard.death * 0.8);
          if (guard.death > 1.4) {
            guard.group.visible = false;
            guard.death = -1;
          }
        }
        continue;
      }

      const dx = this.pos.x - guard.group.position.x;
      const dz = this.pos.z - guard.group.position.z;
      const dist = Math.hypot(dx, dz);
      const aggressive = this.sectionUnlocked(guard.section) && dist < 30;
      guard.bob += dt * 4;

      let targetX = guard.home.x + Math.sin(time * 0.9 + guard.bob) * 0.55;
      let targetZ = guard.home.z;
      if (aggressive) {
        // Close to mid range and strafe instead of hovering on the spawn point.
        targetZ = guard.home.z + THREE.MathUtils.clamp((this.pos.z - guard.home.z) * 0.4, -7, 7);
        targetX = THREE.MathUtils.clamp(
          guard.home.x + Math.sin(time * 0.7 + guard.bob) * 1.5 + dx * 0.12,
          -4.3,
          4.3,
        );
      }
      const ease = 1 - Math.exp(-2.4 * dt);
      guard.group.position.x += (targetX - guard.group.position.x) * ease;
      guard.group.position.z += (targetZ - guard.group.position.z) * ease;
      guard.group.position.z = THREE.MathUtils.clamp(
        guard.group.position.z,
        guard.zone[0],
        guard.zone[1],
      );
      guard.group.position.y = Math.abs(Math.sin(time * 4 + guard.bob)) * 0.035;
      guard.group.rotation.y = Math.atan2(dx, dz);
      const scale = baseScale(guard) * (1 + guard.hit * 0.12);
      guard.group.scale.setScalar(scale);
      guard.legs[0].rotation.x = Math.sin(time * 5 + guard.bob) * 0.28;
      guard.legs[1].rotation.x = -Math.sin(time * 5 + guard.bob) * 0.28;

      if (!aggressive) {
        guard.charge = 0;
        guard.burst = 0;
        guard.chargeMat.opacity = 0;
        continue;
      }

      // Telegraph, then fire a short burst. Heavies charge longer and hit harder.
      if (guard.charge > 0) {
        guard.charge -= dt;
        const k = 1 - Math.max(0, guard.charge) / 0.42;
        guard.chargeMat.opacity = 0.25 + k * 0.75;
        guard.chargeGlow.scale.setScalar(1 + k * 0.9);
        if (guard.charge <= 0) {
          guard.chargeMat.opacity = 0;
          guard.chargeGlow.scale.setScalar(1);
          guard.burst = guard.tier === 'heavy' ? 3 : 2;
          guard.fireTimer = 0;
        }
      } else if (guard.burst > 0) {
        guard.fireTimer -= dt;
        if (guard.fireTimer <= 0) {
          guard.burst -= 1;
          guard.fireTimer = 0.17;
          guard.chargeMat.opacity = guard.burst <= 0 ? 0 : 1;
          this.spawnGuardBolt(guard);
        }
      } else {
        guard.fireTimer -= dt;
        if (guard.fireTimer <= 0) {
          guard.fireTimer = (guard.tier === 'heavy' ? 2.5 : 2.1) + this.rng() * 1.2;
          guard.charge = 0.42;
        }
      }
    }
  }

  private spawnGuardBolt(guard: Guard): void {
    if (!this.camera) return;
    const origin = guard.gunTip.getWorldPosition(this.tmpC);
    const dir = this.tmpA.copy(this.camera.position).sub(origin).normalize();
    dir.x += (this.rng() - 0.5) * 0.055;
    dir.y += (this.rng() - 0.5) * 0.04;
    dir.normalize();
    this.fireBolt(origin, dir, guard.tier === 'heavy' ? 0.14 : 0.1, guard.tier === 'heavy' ? 12.5 : 11);
  }

  /** Reuses a pooled sphere instead of building and disposing one per shot. */
  private fireBolt(origin: THREE.Vector3, dir: THREE.Vector3, radius: number, speed: number): void {
    const bolt =
      this.boltPool.pop() ??
      ({ mesh: new THREE.Mesh(this.geoBoltLight, this.matBolt), vel: new THREE.Vector3(), life: 0 } as Bolt);
    bolt.mesh.geometry = radius >= 0.13 ? this.geoBoltHeavy : this.geoBoltLight;
    bolt.mesh.position.copy(origin);
    bolt.mesh.visible = true;
    if (!bolt.mesh.parent) this.group.add(bolt.mesh);
    bolt.vel.copy(dir).multiplyScalar(speed);
    bolt.life = 6;
    this.bolts.push(bolt);
    this.audio.laser();
  }

  private buildDrone(x: number, y: number, z: number): Drone {
    const group = new THREE.Group();
    group.position.set(x, y, z);
    if (!this.droneMaterial) {
      this.droneMaterial = new THREE.MeshStandardMaterial({
        color: 0x1b2433,
        roughness: 0.35,
        metalness: 0.85,
        flatShading: true,
        emissive: 0x30000f,
        emissiveIntensity: 0.6,
      });
    }
    // Faceted armoured shell with separate top and belly plates.
    const body = new THREE.Mesh(new THREE.IcosahedronGeometry(0.38, 0), this.droneMaterial);
    body.scale.set(1.1, 0.82, 1.25);
    group.add(body);
    const topPlate = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.06, 0.36), this.matPlate);
    topPlate.position.set(0, 0.2, -0.02);
    group.add(topPlate);
    const belly = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.05, 0.3), this.matWallDark);
    belly.position.set(0, -0.19, 0);
    group.add(belly);

    // Gimbal rings: one horizontal, one vertical, plus the forward energy ring.
    const gimbal = new THREE.Mesh(new THREE.TorusGeometry(0.5, 0.022, 4, 24), this.matPlate);
    gimbal.rotation.x = Math.PI / 2;
    group.add(gimbal);
    const gyro = new THREE.Mesh(new THREE.TorusGeometry(0.46, 0.018, 4, 20), this.matWallDark);
    gyro.rotation.y = Math.PI / 2;
    group.add(gyro);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.55, 0.045, 6, 22), this.matBolt);
    ring.rotation.x = Math.PI / 2;
    ring.position.z = 0.3;
    group.add(ring);

    // Engine nacelles with glowing exhaust cones.
    for (const side of [-1, 1]) {
      const nacelle = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.15, 0.5, 8), this.droneMaterial);
      nacelle.rotation.z = Math.PI / 2;
      nacelle.position.set(side * 0.42, 0.02, -0.05);
      group.add(nacelle);
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.06, 8), this.matPlate);
      cap.rotation.z = Math.PI / 2;
      cap.position.set(side * 0.68, 0.02, -0.05);
      group.add(cap);
      const exhaust = new THREE.Mesh(
        new THREE.ConeGeometry(0.09, 0.28, 7, 1, true),
        this.matBolt,
      );
      exhaust.rotation.x = Math.PI / 2;
      exhaust.position.set(side * 0.42, 0.02, -0.4);
      group.add(exhaust);
      const node = new THREE.Mesh(new THREE.SphereGeometry(0.05, 6, 5), this.matNeon);
      node.position.set(side * 0.42, 0.02, -0.28);
      group.add(node);
    }

    // Sensor head: armoured brow, lens housing and glowing eye.
    const brow = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.1, 0.16), this.matPlate);
    brow.position.set(0, 0.15, 0.3);
    brow.rotation.x = -0.18;
    group.add(brow);
    const housing = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.19, 0.16, 10), this.matWallDark);
    housing.rotation.x = Math.PI / 2;
    housing.position.set(0, 0.02, 0.38);
    group.add(housing);
    const core = new THREE.Mesh(new THREE.SphereGeometry(0.1, 7, 6), this.matNeon);
    core.position.set(0, 0.02, 0.42);
    group.add(core);
    const eyeMat = new THREE.MeshBasicMaterial({ color: 0xff5f5f });
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.11, 8, 7), eyeMat);
    eye.position.set(0, 0.02, 0.5);
    group.add(eye);

    // Fins with a hazard tip and a thin antenna.
    for (const side of [-1, 1]) {
      const fin = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.06, 0.2), this.matPlate);
      fin.position.set(side * 0.34, 0.14, -0.18);
      fin.rotation.z = side * 0.32;
      group.add(fin);
      const tip = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.03, 0.16), this.matAmber);
      tip.position.set(side * 0.5, 0.2, -0.18);
      tip.rotation.z = side * 0.32;
      group.add(tip);
    }
    const antenna = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.014, 0.34, 4), this.matPlate);
    antenna.position.set(-0.14, 0.38, -0.12);
    antenna.rotation.z = 0.22;
    group.add(antenna);
    this.group.add(group);
    return {
      group,
      hp: 70,
      alive: true,
      fireTimer: 0.9 + this.rng() * 0.8,
      bob: this.rng() * Math.PI * 2,
      orbit: this.rng() * Math.PI * 2,
      hit: 0,
      death: 0,
      eye,
      eyeMat,
    };
  }

  private spawnDrones(count: number): void {
    const alive = this.drones.filter((drone) => drone.alive).length;
    const room = Math.max(0, 8 - alive);
    const total = Math.min(count, room);
    for (let i = 0; i < total; i++) {
      // They drop in behind the pilot, cutting off the retreat to the airlock.
      const side = i % 2 === 0 ? -1 : 1;
      const z = THREE.MathUtils.clamp(this.pos.z + 6 + i * 1.6, BACK_Z + 8, 1.2);
      this.drones.push(this.buildDrone(side * (2.1 + this.rng()), 2.5 + this.rng() * 0.5, z));
    }
  }

  private updateDrones(dt: number): void {
    const camera = this.camera;
    if (!camera) return;
    const time = performance.now() * 0.001;
    for (const drone of this.drones) {
      drone.hit = Math.max(0, drone.hit - dt * 4);
      if (!drone.alive) {
        if (drone.death >= 0) {
          drone.death += dt;
          drone.group.position.y = Math.max(0.25, drone.group.position.y - dt * 3.4);
          drone.group.rotation.z += dt * 6;
          if (drone.death > 1.1) {
            drone.group.visible = false;
            drone.death = -1;
          }
        }
        continue;
      }

      const radius = 6.2 + Math.sin(drone.bob) * 1.1;
      drone.bob += dt * 1.6;
      const angle = drone.orbit + time * 0.5;
      const tx = THREE.MathUtils.clamp(
        this.pos.x + Math.cos(angle) * radius,
        -4.6,
        4.6,
      );
      const tz = THREE.MathUtils.clamp(
        this.pos.z + Math.sin(angle) * radius,
        Math.max(this.minZ() + 4.5, BACK_Z + 5),
        0.5,
      );
      const ty = 2.3 + Math.sin(time * 1.8 + drone.bob) * 0.32;
      const ease = 1 - Math.exp(-1.8 * dt);
      drone.group.position.x += (tx - drone.group.position.x) * ease;
      drone.group.position.y += (ty - drone.group.position.y) * ease;
      drone.group.position.z += (tz - drone.group.position.z) * ease;
      drone.group.rotation.y = Math.atan2(
        this.pos.x - drone.group.position.x,
        this.pos.z - drone.group.position.z,
      );
      const pulse = 0.8 + Math.sin(time * 7 + drone.bob) * 0.2;
      drone.eyeMat.color.setRGB(1, 0.3 * pulse, 0.3 * pulse);
      drone.eye.scale.setScalar(1 + pulse * 0.25 + drone.hit * 0.6);
      drone.group.scale.setScalar(1 + drone.hit * 0.16);
      drone.fireTimer -= dt;
      if (drone.fireTimer <= 0) {
        drone.fireTimer = 1.6 + this.rng() * 0.9;
        this.spawnDroneBolt(drone);
      }
    }
  }

  private spawnDroneBolt(drone: Drone): void {
    if (!this.camera) return;
    const origin = this.tmpC.copy(drone.group.position);
    const dir = this.tmpA.copy(this.camera.position).sub(origin).normalize();
    dir.x += (this.rng() - 0.5) * 0.09;
    dir.y += (this.rng() - 0.5) * 0.07;
    dir.normalize();
    this.fireBolt(origin, dir, 0.12, 9.8);
  }

  private updateBolts(dt: number): void {
    if (!this.camera) return;
    const player = this.camera.position;
    for (let i = this.bolts.length - 1; i >= 0; i--) {
      const bolt = this.bolts[i];
      bolt.life -= dt;
      bolt.mesh.position.addScaledVector(bolt.vel, dt);
      const hit = bolt.mesh.position.distanceTo(this.tmpB.set(player.x, player.y - 0.3, player.z)) < 0.62;
      if (hit) {
        this.callbacks.onHurt(9);
        this.shake = Math.min(0.4, this.shake + 0.25);
      }
      if (hit || bolt.life <= 0) {
        this.group.remove(bolt.mesh);
        bolt.mesh.visible = false;
        if (this.boltPool.length < 48) this.boltPool.push(bolt);
        this.bolts.splice(i, 1);
      }
    }
  }

  private updateFeedback(dt: number): void {
    this.hitTimer = Math.max(0, this.hitTimer - dt);
    if (this.hitEl) this.hitEl.classList.toggle('is-on', this.hitTimer > 0);
    this.muzzleTimer = Math.max(0, this.muzzleTimer - dt * 14);
    const flash = this.muzzleTimer > 0.05;
    const rightHand = this.firedHand === 0;
    if (this.muzzle) this.muzzle.intensity = rightHand ? this.muzzleTimer * 5 : 0;
    if (this.muzzleMesh) this.muzzleMesh.visible = flash && rightHand;
    if (this.muzzleOff) this.muzzleOff.intensity = rightHand ? 0 : this.muzzleTimer * 5;
    if (this.muzzleMeshOff) this.muzzleMeshOff.visible = flash && !rightHand;
    this.recoil = Math.max(0, this.recoil - dt * 11);
    this.weaponKick = Math.max(0, this.weaponKick - dt * 9);
    this.leftKick = Math.max(0, this.leftKick - dt * 9);
    this.alarmFlash = Math.max(0, this.alarmFlash - dt * 1.4);
    if (this.weaponCoil) {
      const pulse = 0.7 + Math.sin(performance.now() * 0.006) * 0.25 + this.muzzleTimer * 0.6;
      this.weaponCoil.color.setRGB(0.35 * pulse, 0.95 * pulse, 1.1 * pulse);
    }
    this.shake = Math.max(0, this.shake - dt * 3);
    if (this.corePivot) this.corePivot.rotation.z += dt * 0.7;
    for (let i = this.tracers.length - 1; i >= 0; i--) {
      const tracer = this.tracers[i];
      tracer.life -= dt;
      const k = Math.max(0, tracer.life / tracer.max);
      for (const mat of tracer.mats) {
        const base = (mat.userData.base as number | undefined) ?? 1;
        mat.opacity = base * k;
      }
      if (tracer.life <= 0) {
        this.group.remove(tracer.group);
        tracer.group.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          if (!mesh.isMesh) return;
          mesh.geometry.dispose();
          const material = mesh.material;
          if (Array.isArray(material)) material.forEach((item) => item.dispose());
          else material.dispose();
        });
        this.tracers.splice(i, 1);
      }
    }
  }

  private updateCamera(dt: number): void {
    if (!this.camera) return;
    const shakeX = this.shake > 0 ? (this.rng() - 0.5) * this.shake : 0;
    const shakeY = this.shake > 0 ? (this.rng() - 0.5) * this.shake : 0;
    this.camera.rotation.order = 'YXZ';
    this.camera.rotation.set(
      this.pitch + this.recoil * 0.016 + shakeY,
      this.yaw + shakeX,
      0,
    );
    this.camera.position.set(
      this.pos.x,
      this.pos.y + Math.sin(this.bob) * 0.032,
      this.pos.z,
    );
    const fov = 74;
    if (Math.abs(this.camera.fov - fov) > 0.01) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }
    if (this.weapon) {
      this.weapon.visible = true;
      this.weapon.position.z = -0.68 + this.weaponKick * 0.06;
      this.weapon.position.x = 0.34 + this.weaponKick * 0.03;
      this.weapon.rotation.x = this.recoil * 0.07;
      this.weapon.rotation.z = this.weaponKick * 0.05;
    }
    if (this.offhand) {
      this.offhand.visible = true;
      this.offhand.position.z = -0.68 + this.leftKick * 0.06;
      this.offhand.position.x = -0.34 - this.leftKick * 0.03;
      this.offhand.rotation.x = this.recoil * 0.07;
      this.offhand.rotation.z = -this.leftKick * 0.05;
    }
    void dt;
  }

  // ------------------------------------------------------------------- combat

  private fire(): void {
    const camera = this.camera;
    if (!camera || this.coreDownTimer >= 0) return;
    // The camera transform is normally refreshed after combat. Refresh it now
    // with this frame's yaw/pitch so the shot lands where the reticle points
    // instead of aiming with last frame's orientation.
    this.updateCamera(0);
    camera.updateMatrixWorld(true);
    this.fireTimer = 0.11;
    // Add a small camera kick instead of snapping to a full 2° recoil every
    // shot; automatic fire stays steady and the weapon still animates fully.
    // Disparo alterno: cada bala sale de la pistola de la otra mano, así que el
    // fogonazo viaja de un lado al otro de la pantalla mientras se mantiene el fuego.
    const hand = this.activeHand;
    this.activeHand = hand === 0 ? 1 : 0;
    this.firedHand = hand;
    this.recoil = Math.min(1, this.recoil + 0.55);
    this.weaponKick = hand === 0 ? 1 : 0.3;
    this.leftKick = hand === 1 ? 1 : 0.3;
    this.muzzleTimer = 1;
    this.audio.laser();

    const origin = camera.getWorldPosition(new THREE.Vector3());
    const dir = camera.getWorldDirection(new THREE.Vector3());
    // Beam leaves the barrel, not the eye, so the shot reads as first-person.
    const activeMuzzle = hand === 0 ? this.muzzleMesh : this.muzzleMeshOff;
    const muzzle = activeMuzzle?.getWorldPosition(new THREE.Vector3()) ?? origin;
    const start = muzzle.clone();
    if (start.distanceToSquared(origin) < 0.04) start.copy(origin).addScaledVector(dir, 0.8);

    const candidates: {
      point: THREE.Vector3;
      depth: number;
      type: 'guard' | 'drone' | 'core';
      guard?: Guard;
      drone?: Drone;
    }[] = [];
    const consider = (
      center: THREE.Vector3,
      radius: number,
      type: 'guard' | 'drone' | 'core',
      target?: Guard | Drone,
    ): void => {
      const to = this.tmpB.copy(center).sub(origin);
      const depth = to.dot(dir);
      if (depth < 1 || depth > 60) return;
      const perp = this.tmpD.copy(to).addScaledVector(dir, -depth).length();
      if (perp > radius) return;
      candidates.push({
        point: center.clone(),
        depth,
        type,
        guard: type === 'guard' ? (target as Guard) : undefined,
        drone: type === 'drone' ? (target as Drone) : undefined,
      });
    };

    for (const guard of this.guards) {
      if (!guard.alive || !this.sectionUnlocked(guard.section)) continue;
      const center = guard.group.position.clone().add(new THREE.Vector3(0, 1.25, 0));
      consider(center, guard.tier === 'heavy' ? 1.0 : 0.85, 'guard', guard);
    }
    for (const drone of this.drones) {
      if (!drone.alive) continue;
      consider(drone.group.position.clone(), 0.52, 'drone', drone);
    }
    if (this.core.alive && this.doors[1]?.open) {
      consider(this.tmpC.set(0, 2.5, CORE_Z), 1.9, 'core');
    }

    candidates.sort((a, b) => a.depth - b.depth);
    const best = candidates[0] ?? null;
    const end = best ? best.point : this.tmpC.copy(origin).addScaledVector(dir, 60);
    this.spawnTracer(start, end, best !== null);
    if (!best) return;

    if (best.type === 'guard' && best.guard) {
      const guard = best.guard;
      guard.hp -= 40;
      guard.hit = 1;
      if (guard.hp <= 0) {
        guard.alive = false;
        guard.death = 0;
        this.audio.explosion();
        this.callbacks.onKill(140 + guard.section * 60 + (guard.tier === 'heavy' ? 160 : 0));
      } else {
        this.audio.hit();
        this.hitTimer = 0.1;
      }
    } else if (best.type === 'drone' && best.drone) {
      const drone = best.drone;
      drone.hp -= 40;
      drone.hit = 1;
      this.hitTimer = 0.1;
      if (drone.hp <= 0) {
        drone.alive = false;
        drone.death = 0;
        this.audio.explosion();
        this.callbacks.onKill(160);
      } else {
        this.audio.hit();
      }
    } else if (best.type === 'core') {
      this.damageCore(70);
      this.hitTimer = 0.12;
    }
  }

  private damageCore(amount: number): void {
    if (!this.core.alive) return;
    this.core.hp -= amount;
    this.audio.hit();
    if (this.core.hp > 0) return;
    this.core.hp = 0;
    this.core.alive = false;
    this.coreDownTimer = 1.35;
    this.coreNotified = false;
    this.audio.boom();
    this.shake = 0.8;
    const material = this.matCore;
    material.emissive.setHex(0x441122);
    material.emissiveIntensity = 0.2;
    if (this.coreLight) this.coreLight.intensity = 2;
  }

  private updateCoreDestruction(dt: number): void {
    this.coreDownTimer -= dt;
    this.updateDoors(dt);
    this.shake = Math.max(0, this.shake - dt * 1.6);
    if (this.coreLight) {
      this.coreLight.intensity = Math.max(0, 2 + Math.sin(performance.now() * 0.03) * 2);
    }
    if (this.coreDownTimer <= 0 && !this.coreNotified) {
      this.coreNotified = true;
      this.callbacks.onCoreDestroyed();
    }
    this.updateFeedback(dt);
    this.updateBolts(dt);
    this.updateGuards(dt);
    this.updateDrones(dt);
  }

  private spawnTracer(from: THREE.Vector3, to: THREE.Vector3, impact: boolean): void {
    const delta = new THREE.Vector3().subVectors(to, from);
    const length = delta.length();
    if (length < 0.1) return;
    const dir = delta.clone().normalize();
    const group = new THREE.Group();

    const makeMat = (color: number, opacity: number): THREE.MeshBasicMaterial => {
      const mat = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      mat.userData.base = opacity;
      return mat;
    };

    const coreMat = makeMat(0xe8fdff, 1);
    const glowMat = makeMat(0x5ee9ff, 0.5);
    const core = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, length, 4, 1, true), coreMat);
    const glow = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.022, length, 6, 1, true), glowMat);
    for (const beam of [core, glow]) {
      beam.position.copy(from).addScaledVector(delta, 0.5);
      beam.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
      group.add(beam);
    }

    const mats = [coreMat, glowMat];
    if (impact) {
      const flashMat = makeMat(0xfff1c1, 0.95);
      const flash = new THREE.Mesh(new THREE.SphereGeometry(0.24, 7, 6), flashMat);
      flash.position.copy(to);
      group.add(flash);
      const ringMat = makeMat(0x9ff6ff, 0.8);
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.02, 4, 12), ringMat);
      ring.position.copy(to);
      ring.lookAt(from);
      group.add(ring);
      mats.push(flashMat, ringMat);
    }

    this.group.add(group);
    this.tracers.push({ group, mats, life: 0.14, max: 0.14 });
  }

  // -------------------------------------------------------------------- DOM

  private createDom(): void {
    const reticle = document.createElement('div');
    reticle.className = 'ab-breach-reticle';
    reticle.innerHTML = '<i></i><i></i><i></i><i></i><b></b>';
    this.container.appendChild(reticle);
    this.reticleEl = reticle;

    const hit = document.createElement('div');
    hit.className = 'ab-breach-hit';
    hit.innerHTML = '<i></i><i></i><i></i><i></i>';
    this.container.appendChild(hit);
    this.hitEl = hit;
  }

  /** Hides the crosshair while a full-screen console (trivia) owns the input. */
  setReticleVisible(visible: boolean): void {
    if (this.reticleEl) this.reticleEl.style.display = visible ? '' : 'none';
    if (this.hitEl && !visible) this.hitEl.classList.remove('is-on');
  }

  private removeDom(): void {
    this.reticleEl?.remove();
    this.hitEl?.remove();
    this.reticleEl = null;
    this.hitEl = null;
  }

  // ---------------------------------------------------------------- teardown

  dispose(): void {
    if (this.scene) this.exit(this.scene);
    this.group.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.isMesh) {
        mesh.geometry?.dispose();
        const material = mesh.material;
        if (Array.isArray(material)) material.forEach((item) => item.dispose());
        else material?.dispose();
      }
    });
    for (const texture of this.textures) texture.dispose();
    this.textures = [];
    // Bolts share two cached spheres now: drop the pool and free them once.
    this.bolts = [];
    this.boltPool = [];
    this.geoBoltLight.dispose();
    this.geoBoltHeavy.dispose();
    this.matBolt.dispose();
    for (const tracer of this.tracers) {
      tracer.group.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh) return;
        mesh.geometry.dispose();
        const material = mesh.material;
        if (Array.isArray(material)) material.forEach((item) => item.dispose());
        else material.dispose();
      });
    }
    this.tracers = [];
    if (this.weapon) {
      this.weapon.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh) return;
        mesh.geometry?.dispose();
        const material = mesh.material;
        if (Array.isArray(material)) material.forEach((item) => item.dispose());
        else material?.dispose();
      });
    }
    this.removeDom();
  }
}
