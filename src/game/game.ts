import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { FXAAPass } from 'three/addons/postprocessing/FXAAPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { GameAudio, type MusicTrack } from './audio';
import { BreachMode } from './breach';
import { pickOtherTrivia, pickTrivia, type TriviaQuestion } from './trivia';
import { levelById, type BossDef, type LevelDef, type LevelTheme } from './levels';
import {
  bestFor,
  rankFor,
  type BreachHud,
  type GameSnapshot,
  type GameStatus,
  type MissionPhase,
  type Mode,
  type TriviaPrompt,
} from './meta';
import { dailySeed, mulberry32, utcDateKey } from './rng';
import { buildShipModel, engineAnchors, shipById, type ShipDef } from './ships';
import { skullBossFor } from './finale';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  BatchedRenderer,
  Bezier,
  ConeEmitter,
  ConstantColor,
  ConstantValue,
  IntervalValue,
  ParticleSystem,
  PiecewiseBezier,
  RenderMode,
  SizeOverLife,
  Vector4,
} from 'three.quarks';
import { atmosphereFor } from './atmosphere';
import { disposeShipDetailResources } from './shipDetail';
import {
  disposeWorldDetailResources,
  getAsteroidGeometries,
  getWorldDetailMaps,
} from './worldDetail';
import { blueprintShipDef, buildCustomShipModel } from './customHull';
import {
  quatFromEulerYXZ,
  quatMultiply,
  quatRotate,
  quatToEulerYXZ,
  type FlightInput,
  type FlightPose,
} from '../net/flightModel';
import type { MultiplayerSession } from '../net/session';
import { mpMapById, mpObstacles, type MpBounds, type MpMapDef, type MpMapId } from './mpMaps';
import type { TeamId } from '../net/protocol';
import type { HangarBlueprint } from '../shared/hangar';

export type { GameSnapshot, GameStatus, Mode } from './meta';

export interface StartConfig {
  levelId?: string;
  shipId?: string;
  /** Daily Game: el nivel generado no vive en el catálogo estático. */
  levelDef?: LevelDef;
}

const BOUND_X = 11.5;
const BOUND_Y_MIN = -7;
const BOUND_Y_MAX = 12;
const ARENA_RADIUS = 104;
const LASER_RANGE = 280;
const MISSILE_MAX = 4;
/** PvP racks carry half the single-player load; they still reload on their own. */
const MISSILE_MAX_MP = 2;
const MISSILE_RELOAD = 6;
const MISSILE_SPEED = 132;
const MISSILE_DAMAGE = 60;
const MISSILE_TURN = 9.5;
const MISSILE_SPLASH = 8.5;
const BOOST_DRAIN = 0.34;
const BOOST_REGEN = 0.16;
const BASE_FOV = 62;

/**
 * Envuelve un ángulo a (-PI, PI]. El morro puede pasar de la vertical y seguir
 * girando: así el jugador encadena un backflip completo sin tope duro.
 */
function wrapPi(angle: number): number {
  const turn = Math.PI * 2;
  return angle - turn * Math.floor((angle + Math.PI) / turn);
}
const ROLL_DURATION = 0.55;
/**
 * Presupuesto de píxeles por frame (canvas * DPR). El DPR del equipo se respeta
 * hasta este techo: en pantallas 1080p o menores no se reduce nada, pero en
 * 1440p/4K evita dibujar 8-12 Mpx por un low-poly que no los necesita.
 */
const PIXEL_BUDGET = {
  low: 1_800_000,
  auto: 3_000_000,
  high: 4_500_000,
} as const;
const TRACER_POOL_MAX = 48;
const BOLT_POOL_MAX = 64;
const PARTICLE_POOL_MAX = 64;

interface Target {
  readonly radius: number;
  readonly alive: boolean;
  getPosition(out: THREE.Vector3): void;
  damage(amount: number): void;
}

/**
 * A remote pilot exposed as a lock target. Position is refreshed from the
 * interpolated snapshot every frame; missile damage goes through the session so
 * only the host bills it (and Teams rejects a wingman).
 */
class RemoteTarget implements Target {
  readonly pos = new THREE.Vector3();
  readonly radius = 3.6;
  alive = true;
  team: TeamId = 'red';
  constructor(
    readonly id: string,
    private readonly apply: (amount: number) => void,
  ) {}
  getPosition(out: THREE.Vector3): void {
    out.copy(this.pos);
  }
  damage(amount: number): void {
    this.apply(amount);
  }
}

interface Rock {
  mesh: THREE.Mesh;
  radius: number;
  hp: number;
  drift: THREE.Vector3;
  alive: boolean;
  /** Glowing ice formation: shatters brighter and pays a bonus. */
  ice?: boolean;
}

interface RingObj {
  mesh: THREE.Mesh;
  passed: boolean;
}

interface Drone {
  group: THREE.Group;
  target: Target;
  active: boolean;
  alive: boolean;
  hp: number;
  fireTimer: number;
  bob: number;
}

/** Sector paint job plus the extra airframe trim baked into the drone mesh. */
interface DroneSkin {
  hull: number;
  hullEmissive: number;
  plate: number;
  glow: number;
  eye: number;
  crest: 'raider' | 'lightbar' | 'shards' | 'vents' | 'pods' | 'stone';
}

/** One baked drone airframe: four merged meshes and their four materials. */
interface DroneTemplate {
  hull: THREE.BufferGeometry;
  plate: THREE.BufferGeometry;
  glow: THREE.BufferGeometry;
  eye: THREE.BufferGeometry;
  hullMat: THREE.MeshStandardMaterial;
  plateMat: THREE.MeshStandardMaterial;
  glowMat: THREE.MeshBasicMaterial;
  eyeMat: THREE.MeshBasicMaterial;
}

/** A small piece of the sector itself falling through the flight lane. */
interface Hazard {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  spin: THREE.Vector3;
  radius: number;
  damage: number;
  life: number;
  /** Downward acceleration; lava and acid bombs arc up out of the river. */
  gravity: number;
  /** Altitude where it buries itself and stops existing. */
  floorY: number;
  /** Already hit the fighter (or the floor), so it cannot damage twice. */
  spent: boolean;
}

interface Bolt {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  life: number;
}

interface Tracer {
  mesh: THREE.Mesh;
  life: number;
}

interface Missile {
  mesh: THREE.Object3D;
  vel: THREE.Vector3;
  target: Target | null;
  life: number;
  trail: number;
}

interface Shockwave {
  mesh: THREE.Mesh;
  life: number;
  maxLife: number;
}

interface Particle {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  spin: THREE.Vector3;
  life: number;
  maxLife: number;
}

const UP = new THREE.Vector3(0, 1, 0);

/** Peligro animado de un domo online (roca, flecha o aro de hielo). */
interface MpDangerNode {
  kind: 'rock' | 'arrow' | 'ring';
  mesh: THREE.Object3D;
  cx: number;
  cy: number;
  cz: number;
  /** Radio de la trayectoria o media longitud del barrido. */
  orbit: number;
  height: number;
  speed: number;
  phase: number;
  /** Radio de impacto (o del aro, si es un anillo). */
  radius: number;
  damage: number;
  ringR?: number;
  tube?: number;
  axis?: number;
  /** Ángulo de la línea que recorre una flecha. */
  laneAngle?: number;
}

export class AeroBreakerGame {
  private container: HTMLElement;
  private onState: (snapshot: GameSnapshot) => void;

  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private renderer: THREE.WebGLRenderer;
  private composer: EffectComposer | null = null;
  private bloomPass: UnrealBloomPass | null = null;
  private bloomLevel = 0.6;
  private postEnabled = true;
  private environmentTarget: THREE.WebGLRenderTarget | null = null;
  private atmosphere = atmosphereFor('asteroids');
  private worldMaps = getWorldDetailMaps();
  private asteroidGeos = getAsteroidGeometries();
  /** Acid Rivers uses its own baked green basalt/river fields, never lava. */
  private get rockMap(): THREE.CanvasTexture {
    return this.level.theme === 'acid' ? this.worldMaps.acidMap : this.worldMaps.lavaMap;
  }
  private get flowMap(): THREE.CanvasTexture {
    return this.level.theme === 'acid' ? this.worldMaps.acidFlow : this.worldMaps.lavaFlow;
  }
  private get crackMap(): THREE.CanvasTexture {
    return this.level.theme === 'acid' ? this.worldMaps.acidCracks : this.worldMaps.lavaCracks;
  }
  /** Impact glow per sector: the toxic basin never flashes warm. */
  private impactColor(): number {
    if (this.level.theme === 'ice') return 0x9be7ff;
    if (this.level.theme === 'acid') return 0x9dff4d;
    return 0xffd166;
  }
  private impactColorAlt(): number {
    if (this.level.theme === 'ice') return 0x38e1ff;
    if (this.level.theme === 'acid') return 0x39ff14;
    return 0xff8a3d;
  }
  private cullGroups: { group: THREE.Group; z: number }[] = [];
  /**
   * Rail-only geometry that can be trimmed ring by ring as the ship passes it.
   * Never touched in the boss arena or the first-person breach sequence.
   */
  private trailTrims: {
    mesh: THREE.Mesh;
    fromZ: number;
    toZ: number;
    rings: number;
    perRing: number;
  }[] = [];
  private trailTimer = 0;
  private lavaMats: THREE.MeshStandardMaterial[] = [];
  private clock = new THREE.Clock();
  private raf = 0;
  private disposed = false;
  /**
   * Escala dinámica de resolución (0.55-1). El medidor de frame la baja cuando
   * el equipo no sostiene ~50 FPS y la recupera cuando sobra margen: es la
   * palanca más directa sobre fill rate, calor y batería en móvil.
   */
  private adaptiveScale = 1;
  private perfTime = 0;
  private perfFrames = 0;
  private perfNextAt = 0;
  private lastTickAt = 0;
  /** Último valor escrito en el overlay de flash: evita recálculo de estilo por frame. */
  private flashDom = -1;
  /** Listen-server session driving the P2P arena; null while playing solo. */
  private mp: MultiplayerSession | null = null;
  /** Remote hulls rendered from interpolated snapshots, keyed by player id. */
  private mpRemoteHulls = new Map<
    string,
    { group: THREE.Group; shipId: string; tag: string; label: THREE.Sprite; texture: THREE.CanvasTexture }
  >();
  /** Remote hulls exposed to the missile lock; refreshed with the snapshots. */
  private mpTargets = new Map<string, RemoteTarget>();
  /** Peligros animados del domo (rocas, flechas, aros de hielo). */
  private mpDangers: MpDangerNode[] = [];
  /** Visible limits of the online arena currently built. */
  private mpBounds: MpBounds | null = null;
  /** Custom blueprint currently worn by the hull (menu preview / online). */
  private customBlueprint: HangarBlueprint | null = null;

  private world = new THREE.Group();
  private sun = new THREE.DirectionalLight(0xbfd8ff, 2.4);
  private ambient = new THREE.AmbientLight(0x4a5f88, 1.1);
  private hemi = new THREE.HemisphereLight(0x9fd8ff, 0x0a1220, 0.55);
  private shipLight = new THREE.PointLight(0x9be8ff, 1.6, 34, 2);
  private menuFill = new THREE.DirectionalLight(0xa5f3fc, 2.1);
  private menuRim = new THREE.DirectionalLight(0xffc07a, 1.5);
  private cityFill = new THREE.DirectionalLight(0xff5fb8, 0.85);
  private themeRim = new THREE.DirectionalLight(0x67e8f9, 1.1);
  private themeAccent = new THREE.PointLight(0x8b5cf6, 0.55, 48, 2);

  private ship = new THREE.Group();
  private tilt = new THREE.Group();
  private rollGroup = new THREE.Group();
  /** Explosiones/vigas/navier: cuelgan del casco para seguir sus giros sin borrarse al cambiar de nave. */
  private fxGroup = new THREE.Group();
  private vel = new THREE.Vector3();
  private shieldRegen = 0;

  private status: GameStatus = 'menu';
  private mode: Mode = 'rail';
  private phase: MissionPhase = 'flight';
  private level: LevelDef = levelById('kepler');
  private shipDef: ShipDef = shipById('vanguard');
  private breach: BreachMode | null = null;
  private trivia: {
    door: 1 | 2;
    question: TriviaQuestion;
    error: string | null;
    strikes: number;
  } | null = null;
  private extractionTimer = 0;
  private coreDown = false;
  private time = 0;
  private seed = dailySeed();
  private dateKey = utcDateKey();
  private railEnd = -3000;
  private railSpeed = 58;
  private arenaCenter = new THREE.Vector3(0, 0, -3180);

  private score = 0;
  private best = 0;
  private bestBefore = 0;
  private newBest = false;
  private combo = 1;
  private maxCombo = 1;
  private comboTimer = 0;
  private shields = 100;
  private maxShields = 100;
  private lastDamageAt = -99;
  private prevShipZ = 0;
  private ringsPassed = 0;
  private ringsTotal = 0;
  private kills = 0;
  private shotsFired = 0;
  private shotsHit = 0;
  // Contadores acumulativos del run: la guía del tutorial los usa para no
  // perder acciones de un solo fotograma (tap de boost, roll, misil).
  private boostsUsed = 0;
  private rollsUsed = 0;
  private missilesFired = 0;
  private audio = new GameAudio(false);
  private reducedMotion = false;
  private quality: 'auto' | 'high' | 'low' = 'auto';
  private aimSensitivity = 1.5;
  /** Tope de fotogramas por segundo pedido por el jugador (0 = sin tope). */
  private fpsCap = 0;
  /** Sensibilidad del apuntado táctil (arrastre y botones de acción). */
  private touchAimSensitivity = 1;
  /**
   * Tutoría estilo War Thunder: el mundo se detiene mientras dura cada lección
   * hasta que el jugador ejecuta el control pedido. La mira, la cámara y los
   * contadores de entrada siguen vivos para poder completarla.
   */
  private tutorialHold = false;
  /** Bioma constructor del tramo actual en el Daily Game híbrido. */
  private segmentTheme: LevelTheme | null = null;
  /** Contadores de entrada: se registran al pulsar, no al simular. */
  private tutorialInputs = { aim: 0, steer: 0, fire: 0, boost: 0, roll: 0, missile: 0, camera: 0 };
  /** Tema que están construyendo los helpers del tramo actual. */
  private buildTheme(): LevelTheme {
    return this.segmentTheme ?? this.level.theme;
  }
  private resetTutorialInputs(): void {
    this.tutorialInputs = { aim: 0, steer: 0, fire: 0, boost: 0, roll: 0, missile: 0, camera: 0 };
  }

  private rocks: Rock[] = [];
  private rings: RingObj[] = [];
  private drones: Drone[] = [];
  private bolts: Bolt[] = [];
  private tracers: Tracer[] = [];
  private missiles: Missile[] = [];
  private particles: Particle[] = [];
  private shockwaves: Shockwave[] = [];
  /** Buffers reutilizables del bucle: evitan basura por frame y por disparo. */
  private readonly targetScratch: Target[] = [];
  private readonly aimDirVec = new THREE.Vector3();
  private readonly tracerPool: THREE.Mesh[] = [];
  private readonly particlePool: Particle[] = [];
  private readonly boltPool: THREE.Mesh[] = [];
  /** Cockpit camera: ship hidden, camera mounted on the nose. Persists per session. */
  private firstPerson = false;

  private bossGroup: THREE.Group | null = null;
  private bossTarget: Target | null = null;
  private bossAlive = false;
  private bossHp = 0;
  private bossMax = 1200;
  private bossPhase = 1;
  private bossBurst = 2.5;
  private bossRadial = 5;
  private bossTelegraph = 0;
  private bossPendingRadial = false;
  private bossExposed = 0;
  private bossFightTimer = 0;
  private bossFightSiren = false;
  private bossFightSirenActive = false;
  private bossSpawned = 0;
  private beamPivot: THREE.Group | null = null;
  private beamMesh: THREE.Mesh | null = null;
  private bossLight: THREE.PointLight | null = null;
  /** Staged death animation: bosses explode before the stage advances or the run ends. */
  private bossDying = false;
  private bossDeathTimer = 0;
  private bossDeathTotal = 2.5;
  private bossDeathNext = 0;
  private bossDeathBurst = false;
  private bossDeathFrags: {
    mesh: THREE.Mesh;
    vel: THREE.Vector3;
    spin: THREE.Vector3;
    life: number;
    maxLife: number;
  }[] = [];
  private bossDeathParts: {
    obj: THREE.Object3D;
    base: THREE.Vector3;
    dir: THREE.Vector3;
    spin: THREE.Vector3;
  }[] = [];
  private bossDeathCenter = new THREE.Vector3();
  /**
   * Victory fly-out: once the last core dies the mission is not declared over
   * until the fighter has cleared the arena toward the horizon. The result
   * screen (status `won`) only fires when this cinematic ends.
   */
  private victoryStarted = false;
  private victoryTimer = 0;
  private victoryDuration = 3.8;
  private victorySpeed = 0;
  private victoryDir = new THREE.Vector3(0, 0, -1);
  private victoryCam = new THREE.Vector3();
  private victoryTrailTimer = 0;
  private victoryTrail: { sprite: THREE.Sprite; life: number; maxLife: number; base: number }[] = [];
  private victoryTrailPool: THREE.Sprite[] = [];
  /** Cinematic hand-off into the on-foot breach: time-stop, then the themed door. */
  private breachIntro: { timer: number } | null = null;
  // Un poco más de aire en cada compás: el congelado se lee y las compuertas
  // se abren con peso, sin que el corte al corredor parezca instantáneo.
  private readonly introFreeze = 2.2;
  private readonly introDoor = 2.7;
  /** Final skull arc: the dome walls and the green healing rings of phase 3. */
  private finaleDomes: THREE.Mesh[] = [];
  private healRings: { mesh: THREE.Mesh; life: number }[] = [];
  private healTimer = 0;
  /** Current boss within the level's boss list (multi-boss campaign). */
  private bossIndex = 0;
  /** Z where the current rail segment started (for overall progress). */
  private stageStartZ = 0;
  /** Arena props (dome, rings, debris, boss…) removed when advancing a stage. */
  private arenaObjects: THREE.Object3D[] = [];

  private reticleEl: HTMLDivElement;
  private tetherEl: HTMLDivElement;
  private aimTrailEl: HTMLDivElement;
  private aimTrailDots: HTMLElement[] = [];
  private flashEl: HTMLDivElement;
  private vignetteEl: HTMLDivElement;
  private hitMarkerEl: HTMLDivElement;
  private popupLayer: HTMLDivElement;
  private reticle = { x: 0, y: 0 };
  private reticleTarget = { x: 0, y: 0 };
  /** War Thunder style cross: four arms that extend with mouse motion. */
  private reticleTransform = '';
  private pointer = { x: 0, y: 0 };
  private pointerSet = false;

  // Arcade flight model used by free flight and the boss arena.
  private flightYaw = 0;
  private flightPitch = 0;
  private flightBank = 0;
  private flightSpeed = 0;
  private steerX = 0;
  private steerY = 0;
  private camLook = new THREE.Vector3(0, 0, -40);
  private tmpEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  /** Orientación del casco en vuelo libre, sin los bloqueos de cardán del YXZ. */
  private tmpHull = new THREE.Quaternion();
  private shipScreen = { x: 0, y: 0 };
  private tetherMaxR = 0;
  private hover = false;

  private keys = new Set<string>();
  private stick = { x: 0, y: 0 };
  /** On-foot pad: x strafes, y walks forward (filled by the touch HUD). */
  private touchMove = { x: 0, y: 0 };
  private touchJump = false;
  private touchCrouch = false;
  /** Reused key set for the FPS phase: keyboard plus the touch pad. */
  private breachKeys = new Set<string>();
  private laserHeld = false;
  private touchFiring = false;
  private burst = 0;
  private laserTimer = 0;
  private heat = 0;
  private overheated = false;
  private isTouch = false;
  private pointerLocked = false;
  private deltaPointer = { x: 0, y: 0 };
  /** Earliest time a new pointer-lock request may be attempted (browser backoff). */
  private lockRetryAt = 0;
  /** Cached stage offset: reading it per pointer event forces a layout. */
  private pointerRect = { left: 0, top: 0 };
  private breachLook = { x: 0, y: 0 };
  private boost = 1;
  private boostHeld = false;
  private boosting = false;
  private boostLocked = false;
  private missilesLeft = MISSILE_MAX;
  private missileMax = MISSILE_MAX;
  private missileReload = 0;
  private missileTimer = 0;
  private lockTarget: Target | null = null;
  private locked = false;

  private rollTime = 0;
  private rollCooldown = 0;
  private rollDir = 1;
  private flash = 0;
  private shake = 0;
  private lastHurtSound = -10;
  private lastHitSound = -10;
  private hitmarkerTimer = 0;
  private emitTimer = 0;
  private lastEmit = 0;
  private resizeObserver: ResizeObserver | null = null;
  /** Última superficie del canvas: evita reasignar buffers sin cambio real. */
  private viewWidth = 0;
  private viewHeight = 0;
  private showcase: THREE.Group | null = null;
  private showcaseSpin: THREE.Object3D[] = [];
  private engineMat: THREE.MeshBasicMaterial | null = null;
  private engineGlowMats: THREE.SpriteMaterial[] = [];
  private navLights: THREE.Sprite[] = [];
  private navLightMats: THREE.SpriteMaterial[] = [];
  private geoFlame: THREE.ConeGeometry | null = null;

  private tmpA = new THREE.Vector3();
  private tmpB = new THREE.Vector3();
  private tmpC = new THREE.Vector3();
  private tmpD = new THREE.Vector3();
  private tmpE = new THREE.Vector3();
  /** Vector "arriba" de la cámara en vuelo libre (evita el volteo al hacer loops). */
  private tmpUp = new THREE.Vector3();

  private glowTexture: THREE.CanvasTexture | null = null;
  private nebulaGroup = new THREE.Group();
  private nebulaSprites: THREE.Sprite[] = [];
  private dust: THREE.Points | null = null;
  private dustPositions: Float32Array | null = null;
  private stars: THREE.Points | null = null;
  private snow: THREE.Points | null = null;
  private snowPositions: Float32Array | null = null;
  private iceSky: THREE.Group | null = null;
  private lavaSky: THREE.Group | null = null;
  private iceCavern: THREE.Group | null = null;
  /** The enclosed rail tunnel/shell for ice and lava; dropped before arenas. */
  private railShell: THREE.Group | null = null;
  /** Themed portal that closes each rail stretch just before the boss arena. */
  private bossGate: THREE.Group | null = null;
  private bossGateTime = 0;
  private bossGateTexture: THREE.Texture | null = null;
  private bossGateMembrane: THREE.MeshBasicMaterial | null = null;
  private bossGateHalo: THREE.MeshBasicMaterial | null = null;
  private bossGateGlyphs: THREE.InstancedMesh | null = null;
  private bossGateGlyphCount = 0;
  private bossGateGlyphColor = new THREE.Color(0xffffff);
  private bossGateSwirls: THREE.Mesh[] = [];
  private bossGateLight: THREE.PointLight | null = null;
  private gateGlyphTint = new THREE.Color();
  private auroraMeshes: THREE.Mesh[] = [];
  private auroraTexture: THREE.CanvasTexture | null = null;
  private icePlanetTexture: THREE.CanvasTexture | null = null;
  private citySloganTexture: THREE.CanvasTexture | null = null;
  private speedLines: THREE.LineSegments | null = null;
  private speedLinePositions: Float32Array | null = null;
  private engineTrails: THREE.Mesh[] = [];
  private engineGlows: THREE.Sprite[] = [];
  private particleBatch: BatchedRenderer | null = null;
  private engineSparkMat: THREE.MeshBasicMaterial | null = null;
  private thrusterFx: {
    system: ParticleSystem;
    emission: ConstantValue;
    speed: IntervalValue;
    size: IntervalValue;
  }[] = [];
  private sparkFx: {
    system: ParticleSystem;
    emission: ConstantValue;
    speed: IntervalValue;
    size: IntervalValue;
  }[] = [];
  private muzzleFlash: THREE.Sprite | null = null;
  private targetFov = BASE_FOV;

  // Shared geometry / materials (created once, reused across runs).
  private geoRing = new THREE.TorusGeometry(3.2, 0.16, 6, 26);
  private geoDrone = new THREE.OctahedronGeometry(1.3, 0);
  private geoDroneHalo = new THREE.TorusGeometry(1.9, 0.06, 4, 14);
  private geoBolt = new THREE.SphereGeometry(0.42, 6, 5);
  private geoTracer = new THREE.CylinderGeometry(0.1, 0.1, 1, 6, 1, true);
  private geoMissile = new THREE.ConeGeometry(0.2, 1.9, 8);
  private geoMissileFin = new THREE.BoxGeometry(0.62, 0.4, 0.05);
  private geoSpark = new THREE.OctahedronGeometry(0.26, 0);
  private geoShock = new THREE.TorusGeometry(1, 0.07, 6, 28);
  private geoIce = new THREE.ConeGeometry(1, 6, 5);
  private geoIceCliff = new THREE.IcosahedronGeometry(1, 1);
  private geoIceColumn = new THREE.CylinderGeometry(0.2, 1.35, 1, 5);
  private geoIceShard = new THREE.OctahedronGeometry(1, 0);
  private geoIceBox = new THREE.BoxGeometry(1, 1, 1);
  private geoBeam = new THREE.CylinderGeometry(0.7, 1.5, 150, 7, 1, true);
  private geoDome = new THREE.SphereGeometry(ARENA_RADIUS, 32, 20);
  private geoDomeWire = new THREE.SphereGeometry(ARENA_RADIUS * 0.995, 18, 10);
  private geoHealRing = new THREE.TorusGeometry(7, 0.55, 8, 32);
  private geoBossRock = new THREE.DodecahedronGeometry(1, 0);
  private geoBossShard = new THREE.OctahedronGeometry(1, 0);
  private geoBossPlate = new THREE.BoxGeometry(1, 1, 1);
  private geoBossRing = new THREE.TorusGeometry(1, 0.035, 4, 30);
  /** Drone airframes baked per sector: same four draw calls, six silhouettes. */
  private droneTemplates = new Map<LevelTheme, DroneTemplate>();
  /** Falling terrain hazards: ice blocks, ember bombs, acid globs, neon debris. */
  private geoHazardOrb = new THREE.SphereGeometry(1, 10, 8);
  private geoHazardShard = new THREE.OctahedronGeometry(1, 0);
  private geoHazardSlab = new THREE.BoxGeometry(1, 1, 1);
  private hazards: Hazard[] = [];
  private hazardTimer = 3.5;
  /** Oasis ruins: geometry and PBR materials shared by every ruin prop. */
  private geoSandColumn = new THREE.CylinderGeometry(1, 1.16, 1, 8, 1);
  private geoSandBox = new THREE.BoxGeometry(1, 1, 1);
  private geoSandRock = new THREE.IcosahedronGeometry(1, 0);
  private geoCrown = new THREE.ConeGeometry(1, 1, 6, 1, true);

  private matAsteroid = new THREE.MeshStandardMaterial({
    color: 0x8d8982,
    map: this.worldMaps.asteroidMap,
    normalMap: this.worldMaps.asteroidNormal,
    normalScale: new THREE.Vector2(0.9, 0.9),
    roughnessMap: this.worldMaps.asteroidRoughness,
    roughness: 0.97,
    metalness: 0.03,
    envMapIntensity: 0.34,
  });
  private matRing = new THREE.MeshStandardMaterial({
    color: 0x22d3ee,
    emissive: 0x0e7490,
    emissiveIntensity: 2.2,
    roughness: 0.35,
    flatShading: true,
  });
  private matRingHalo = new THREE.MeshBasicMaterial({
    color: 0x67e8f9,
    transparent: true,
    opacity: 0.22,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  /**
   * Hazard body and core. Colours are retinted per sector in applyPalette, so a
   * single material covers ice blocks, ember bombs, acid globs and neon debris.
   */
  private matHazard = new THREE.MeshStandardMaterial({
    color: 0xff8a3d,
    emissive: 0xff5a00,
    emissiveIntensity: 2.1,
    flatShading: true,
    roughness: 0.35,
  });
  private matHazardGlow = new THREE.MeshBasicMaterial({ color: 0xffd166, toneMapped: false });
  private matEnemyBolt = new THREE.MeshBasicMaterial({ color: 0xff5252 });
  private matTracer = new THREE.MeshBasicMaterial({
    color: 0x9defff,
    transparent: true,
    opacity: 0.95,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  private matDome = new THREE.MeshStandardMaterial({
    color: 0x0a1224,
    emissive: 0x0a1a2e,
    side: THREE.BackSide,
    flatShading: true,
    roughness: 1,
  });
  private matDomeWire = new THREE.MeshBasicMaterial({ color: 0x1e3a5f, wireframe: true, transparent: true, opacity: 0.5 });
  private matBossCore = new THREE.MeshStandardMaterial({
    color: 0xffb066,
    emissive: 0xff6a00,
    emissiveIntensity: 1.8,
    flatShading: true,
    roughness: 0.4,
  });
  private matBossShell = new THREE.MeshStandardMaterial({
    color: 0x2b3550,
    metalness: 0.6,
    roughness: 0.45,
    flatShading: true,
  });
  private matBeam = new THREE.MeshBasicMaterial({
    color: 0xff3b3b,
    transparent: true,
    opacity: 0.85,
    side: THREE.DoubleSide,
  });
  private sparkMats = {
    cyan: new THREE.MeshBasicMaterial({
      color: 0x9ff6ff,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
    orange: new THREE.MeshBasicMaterial({
      color: 0xffc06b,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
    red: new THREE.MeshBasicMaterial({
      color: 0xff7b7b,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
    acid: new THREE.MeshBasicMaterial({
      color: 0x9dff4d,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  };
  private matMissile = new THREE.MeshStandardMaterial({
    color: 0xe8eef7,
    emissive: 0xff8a3d,
    emissiveIntensity: 1.1,
    flatShading: true,
    roughness: 0.35,
    metalness: 0.5,
  });
  private matHealRing = new THREE.MeshBasicMaterial({
    color: 0x4ade80,
    transparent: true,
    opacity: 0.9,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  private matMissileGlow = new THREE.MeshBasicMaterial({
    color: 0xffb066,
    transparent: true,
    opacity: 0.95,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  /**
   * Glacial ice is a dielectric: a low IOR (1.31), milky subsurface scattering,
   * a little clearcoat and a rough micro-surface. The physical shader keeps the
   * highlights readable instead of blowing them out into white bloom.
   */
  private matIce = new THREE.MeshPhysicalMaterial({
    color: 0x9bcddc,
    emissive: 0x0a2632,
    emissiveIntensity: 0.18,
    map: this.worldMaps.iceMap,
    normalMap: this.worldMaps.iceNormal,
    normalScale: new THREE.Vector2(0.8, 0.8),
    roughnessMap: this.worldMaps.iceRoughness,
    roughness: 0.48,
    metalness: 0,
    ior: 1.31,
    clearcoat: 0.32,
    clearcoatRoughness: 0.44,
    specularIntensity: 0.8,
    envMapIntensity: 0.52,
  });
  private matIceCliff = new THREE.MeshStandardMaterial({
    color: 0x6c9caf,
    emissive: 0x061b24,
    emissiveIntensity: 0.16,
    map: this.worldMaps.iceMap,
    normalMap: this.worldMaps.iceNormal,
    normalScale: new THREE.Vector2(0.8, 0.8),
    roughnessMap: this.worldMaps.iceRoughness,
    roughness: 0.7,
    metalness: 0.01,
    flatShading: true,
    envMapIntensity: 0.42,
  });
  private matIceCap = new THREE.MeshStandardMaterial({
    color: 0xc4dde6,
    emissive: 0x173743,
    emissiveIntensity: 0.1,
    map: this.worldMaps.iceMap,
    normalMap: this.worldMaps.iceNormal,
    normalScale: new THREE.Vector2(0.8, 0.8),
    roughnessMap: this.worldMaps.iceRoughness,
    roughness: 0.86,
    metalness: 0,
    flatShading: true,
    envMapIntensity: 0.38,
  });
  private matIceAura = new THREE.MeshBasicMaterial({
    color: 0x68c9df,
    transparent: true,
    opacity: 0.2,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  /** Sector-specific boss armour. Shared across fights; emissives retint per boss. */
  private matBossRock = new THREE.MeshStandardMaterial({
    color: 0x505765,
    emissive: 0x0d1119,
    emissiveIntensity: 0.35,
    map: this.worldMaps.asteroidMap,
    normalMap: this.worldMaps.asteroidNormal,
    normalScale: new THREE.Vector2(0.75, 0.75),
    roughnessMap: this.worldMaps.asteroidRoughness,
    roughness: 0.96,
    metalness: 0.08,
    flatShading: true,
    envMapIntensity: 0.45,
  });
  private matBossMetal = new THREE.MeshStandardMaterial({
    color: 0x232b3d,
    emissive: 0x070a12,
    emissiveIntensity: 0.4,
    roughness: 0.38,
    metalness: 0.72,
    flatShading: true,
  });
  /** Oasis stone: same sandstone maps as the ruins, reused for bosses and props. */
  private matSandstone = new THREE.MeshStandardMaterial({
    color: 0xf0cfa3,
    map: this.worldMaps.sandstoneMap,
    normalMap: this.worldMaps.sandstoneNormal,
    normalScale: new THREE.Vector2(1.15, 1.15),
    roughness: 0.94,
    metalness: 0.02,
    envMapIntensity: 0.4,
  });
  private matSandDark = new THREE.MeshStandardMaterial({
    color: 0xb08858,
    map: this.worldMaps.sandstoneMap,
    normalMap: this.worldMaps.sandstoneNormal,
    normalScale: new THREE.Vector2(1, 1),
    roughness: 0.96,
    metalness: 0.02,
    envMapIntensity: 0.3,
  });
  private matFoliage = new THREE.MeshStandardMaterial({
    color: 0x4e7d3c,
    roughness: 0.88,
    metalness: 0,
    flatShading: true,
  });
  private matPalmTrunk = new THREE.MeshStandardMaterial({
    color: 0x6d4c30,
    roughness: 0.95,
    flatShading: true,
  });
  private matBossStone = new THREE.MeshStandardMaterial({
    color: 0xc08a55,
    emissive: 0x2a1608,
    emissiveIntensity: 0.22,
    map: this.worldMaps.sandstoneMap,
    normalMap: this.worldMaps.sandstoneNormal,
    normalScale: new THREE.Vector2(1.1, 1.1),
    roughness: 0.92,
    metalness: 0.02,
    flatShading: true,
    envMapIntensity: 0.4,
  });
  private matBossIce = new THREE.MeshPhysicalMaterial({
    color: 0x9bcddc,
    emissive: 0x0a2632,
    emissiveIntensity: 0.2,
    map: this.worldMaps.iceMap,
    normalMap: this.worldMaps.iceNormal,
    normalScale: new THREE.Vector2(0.8, 0.8),
    roughnessMap: this.worldMaps.iceRoughness,
    roughness: 0.46,
    metalness: 0,
    ior: 1.31,
    clearcoat: 0.28,
    clearcoatRoughness: 0.46,
    envMapIntensity: 0.5,
  });
  private matBossGlow = new THREE.MeshStandardMaterial({
    color: 0x05121c,
    emissive: 0xff6a00,
    emissiveIntensity: 2.2,
    metalness: 0.1,
    roughness: 0.5,
    flatShading: true,
  });
  private matBossHolo = new THREE.MeshBasicMaterial({
    color: 0x67e8f9,
    transparent: true,
    opacity: 0.14,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  private matBossAura = new THREE.MeshBasicMaterial({
    color: 0x86cbdf,
    transparent: true,
    opacity: 0.22,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  private matBossGold = new THREE.MeshStandardMaterial({
    color: 0xffe6a3,
    emissive: 0x5a3a05,
    emissiveIntensity: 0.6,
    roughness: 0.3,
    metalness: 0.75,
    flatShading: true,
  });

  constructor(container: HTMLElement, onState: (snapshot: GameSnapshot) => void) {
    this.container = container;
    this.onState = onState;
    // El perfil táctil se decide antes de construir el mundo: de él dependen
    // el número de partículas, el limitador de frames y el filtrado texturas.
    this.isTouch =
      window.matchMedia('(pointer: coarse)').matches &&
      window.matchMedia('(hover: none)').matches;
    this.applyTextureBudget();

    this.scene.background = new THREE.Color(0x05070f);
    this.scene.fog = new THREE.FogExp2(0x05070f, 0.0045);
    this.scene.add(this.world);
    this.scene.add(this.ambient);
    this.scene.add(this.hemi);
    this.sun.position.set(40, 90, 30);
    this.scene.add(this.sun);
    this.shipLight.position.set(0, 8, 15);
    this.scene.add(this.shipLight);
    this.menuFill.position.set(-30, 26, 44);
    this.menuFill.visible = false;
    this.scene.add(this.menuFill);
    this.menuRim.position.set(44, 12, -16);
    this.menuRim.visible = false;
    this.scene.add(this.menuRim);
    // Camera-side fill so the facades facing the flight path keep their shape.
    this.cityFill.position.set(-70, 46, 72);
    this.cityFill.visible = false;
    this.scene.add(this.cityFill);
    this.themeRim.position.set(38, 12, -24);
    this.scene.add(this.themeRim);
    this.themeAccent.position.set(0, -4, -12);
    this.scene.add(this.themeAccent);

    this.camera = new THREE.PerspectiveCamera(62, 1, 0.3, 6000);

    this.renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.style.touchAction = 'none';
    container.appendChild(this.renderer.domElement);

    this.setupEnvironment();
    this.setupPostProcessing();

    container.classList.add('ab-shell');
    this.tetherEl = document.createElement('div');
    this.tetherEl.className = 'ab-tether';
    this.aimTrailEl = document.createElement('div');
    this.aimTrailEl.className = 'ab-aim-trail';
    for (let i = 0; i < 8; i++) {
      const dot = document.createElement('i');
      this.aimTrailEl.appendChild(dot);
      this.aimTrailDots.push(dot);
    }
    this.reticleEl = document.createElement('div');
    this.reticleEl.className = 'ab-reticle';
    // A single fixed crosshair: no arms or trail that react to cursor travel.
    this.reticleEl.innerHTML =
      '<i class="ab-reticle-core"></i>' +
      '<i class="ab-reticle-ring"></i>' +
      '<i class="ab-reticle-lock"></i>';
    this.flashEl = document.createElement('div');
    this.flashEl.className = 'ab-flash';
    this.vignetteEl = document.createElement('div');
    this.vignetteEl.className = 'ab-vignette';
    this.hitMarkerEl = document.createElement('div');
    this.hitMarkerEl.className = 'ab-hitmarker';
    this.hitMarkerEl.innerHTML = '<i></i><i></i><i></i><i></i>';
    this.popupLayer = document.createElement('div');
    this.popupLayer.className = 'ab-popups';
    container.appendChild(this.tetherEl);
    container.appendChild(this.aimTrailEl);
    container.appendChild(this.reticleEl);
    container.appendChild(this.flashEl);
    container.appendChild(this.vignetteEl);
    container.appendChild(this.hitMarkerEl);
    container.appendChild(this.popupLayer);

    this.glowTexture = this.makeGlowTexture();
    this.buildStars();
    this.buildBackdrop();
    this.buildDust();
    this.buildSpeedLines();
    this.ship.add(this.tilt);
    this.tilt.add(this.rollGroup);
    this.rollGroup.add(this.fxGroup);
    this.installShipModel();
    this.buildEngineFx();

    this.seed = dailySeed();
    this.dateKey = utcDateKey();
    try {
      this.best = Number(localStorage.getItem('aerobreaker.best') ?? '0') || 0;
    } catch {
      this.best = 0;
    }

    this.ship.position.set(0, 1.5, 0);
    this.camera.position.set(0, 5, 15);

    this.bindEvents();
    this.resize();
    this.clock.start();
    this.emit();
    this.raf = requestAnimationFrame(this.tick);
  }

  // ---------------------------------------------------------------- lifecycle

  /** Each themed level keeps its own bed through extraction and the final arena. */
  private levelTrack(): MusicTrack {
    const theme = this.level.theme;
    if (theme === 'city') return 'city';
    if (theme === 'ice') return 'ice';
    if (theme === 'lava') return 'lava';
    if (theme === 'acid') return 'acid';
    if (theme === 'ruins') return 'oasis';
    return 'space';
  }

  /** Cada arena online lleva su propio tema; el resto sigue el del sector. */
  private mpTrack(id: MpMapId): MusicTrack {
    if (id === 'orbital') return 'thrusters';
    if (id === 'cryo') return 'frozen';
    if (id === 'colosseum') return 'colosseum';
    return this.levelTrack();
  }

  /** Height of the arena centre above the ground plane of each sector. */
  private arenaBaseY(): number {
    if (this.level.theme === 'city') return 44;
    if (this.level.theme === 'ruins') return 10;
    return 0;
  }

  start(config: StartConfig = {}): void {
    this.level = config.levelDef ?? levelById(config.levelId ?? this.level.id);
    // Un casco custom equipado manda sobre el id de catálogo que llega del menú.
    this.shipDef = this.customBlueprint ? blueprintShipDef(this.customBlueprint) : shipById(config.shipId ?? this.shipDef.id);
    this.maxShields = this.shipDef.maxShields;
    this.railEnd = -this.level.railLength;
    this.bossIndex = 0;
    this.stageStartZ = 0;
    this.arenaObjects = [];
    // Cada partida arranca con el termostato a plena resolución y lo reajusta.
    this.adaptiveScale = 1;
    this.perfTime = 0;
    this.perfFrames = 0;
    this.railSpeed = 58 * this.shipDef.railSpeed * (this.level.speedScale ?? 1);
    this.arenaCenter.set(0, this.arenaBaseY(), this.railEnd - 180);
    this.seed = (dailySeed() ^ (this.level.seedSalt * 0x9e3779b1)) >>> 0;
    this.dateKey = utcDateKey();
    this.best = bestFor(this.level.id);
    this.bestBefore = this.best;
    this.newBest = false;

    this.tearDownBreach();
    this.phase = 'flight';
    this.trivia = null;
    this.extractionTimer = 0;
    this.coreDown = false;
    for (const ring of this.healRings) this.world.remove(ring.mesh);
    this.healRings = [];
    this.healTimer = 0;
    this.finaleDomes = [];

    this.audio.unlock();
    this.audio.resumeMusic();
    this.audio.music(this.levelTrack());
    this.resetWorld();
    this.installShipModel();
    this.ship.visible = true;
    this.ship.scale.setScalar(1);
    this.applyPalette();
    this.menuFill.visible = false;
    this.menuRim.visible = false;
    this.ship.visible = !this.firstPerson;

    this.status = 'playing';
    this.mode = 'rail';
    // A lock kept from the previous run is fine now: rail aim reads relative
    // mouse deltas, so it never goes stale or freezes the reticle.
    this.time = 0;
    this.score = 0;
    this.combo = 1;
    this.maxCombo = 1;
    this.comboTimer = 0;
    this.shields = this.maxShields;
    this.shieldRegen = 0;
    this.lastDamageAt = -99;
    this.prevShipZ = 0;
    this.ringsPassed = 0;
    this.ringsTotal = 0;
    this.kills = 0;
    this.shotsFired = 0;
    this.shotsHit = 0;
    this.boostsUsed = 0;
    this.rollsUsed = 0;
    this.missilesFired = 0;
    this.tutorialHold = false;
    this.resetTutorialInputs();
    this.lastHitSound = -10;
    this.hitmarkerTimer = 0;
    this.hitMarkerEl.classList.remove('is-on');
    this.vel.set(0, 0, 0);
    this.laserHeld = false;
    this.touchFiring = false;
    this.resetTouchMove();
    this.burst = 0;
    this.heat = 0;
    this.overheated = false;
    this.boost = 1;
    this.boostHeld = false;
    this.boosting = false;
    this.boostLocked = false;
    this.missileMax = MISSILE_MAX;
    this.missilesLeft = MISSILE_MAX;
    this.missileReload = 0;
    this.missileTimer = 0;
    this.lockTarget = null;
    this.locked = false;
    this.rollTime = 0;
    this.rollCooldown = 0;
    this.rollDir = 1;
    this.flash = 0;
    this.shake = 0;
    this.pointerSet = false;
    this.flightYaw = 0;
    this.flightPitch = 0;
    this.flightBank = 0;
    this.flightSpeed = 0;
    this.steerX = 0;
    this.steerY = 0;
    this.camera.fov = BASE_FOV;
    this.camera.up.set(0, 1, 0);
    this.camera.updateProjectionMatrix();
    this.recenterAim();

    // Always spawn at the sector entrance. Without this, restarting after a
    // boss death kept the arena position and re-triggered the boss instantly.
    // free levels removed; always in rail mode
    this.ship.position.set(0, 1.5, 0);
    this.prevShipZ = this.ship.position.z;

    this.ship.rotation.set(0, 0, 0);
    this.tilt.rotation.set(0, 0, 0);
    this.rollGroup.rotation.set(0, 0, 0);
    this.camera.position.set(0, this.ship.position.y + 6, this.ship.position.z + 18);
    this.camera.lookAt(0, this.ship.position.y, this.ship.position.z - 40);
    this.camLook.set(0, this.ship.position.y, this.ship.position.z - 40);

    this.buildRail();
    // Capture the cursor: the rail reticle is a virtual cursor driven by mouse
    // deltas, so the OS pointer can never leave the window or stick at an edge.
    this.requestPointerLock();
    this.emit();
  }

  menu(): void {
    this.status = 'menu';
    this.tearDownBreach();
    this.phase = 'flight';
    this.trivia = null;
    this.extractionTimer = 0;
    this.coreDown = false;
    this.menuFill.visible = true;
    this.menuRim.visible = true;
    this.resetWorld();
    this.installShipModel();
    this.applyPalette();
    this.buildShowcase();
    this.ship.position.set(4.2, 1.4, 0);
    this.ship.rotation.set(0, 0, 0);
    this.tilt.rotation.set(0, 0, 0);
    this.rollGroup.rotation.set(0, 0, 0);
    this.rollTime = 0;
    this.rollCooldown = 0;
    this.rollDir = 1;
    this.pointerSet = false;
    this.flightYaw = 0;
    this.flightPitch = 0;
    this.flightBank = 0;
    this.flightSpeed = 0;
    this.steerX = 0;
    this.steerY = 0;
    this.laserHeld = false;
    this.touchFiring = false;
    this.burst = 0;
    this.boosting = false;
    this.boostHeld = false;
    this.boost = 1;
    this.locked = false;
    this.lockTarget = null;
    this.hitmarkerTimer = 0;
    this.hitMarkerEl.classList.remove('is-on');
    this.camera.fov = BASE_FOV;
    this.camera.up.set(0, 1, 0);
    this.camera.updateProjectionMatrix();
    this.audio.engine(false);
    this.audio.music(null);
    this.vignetteEl.style.opacity = '0';
    this.emit();
  }

  /** Equips a saved custom hull (null restores the stock template). */
  // -------------------------------------------------------------- multiplayer

  /** Drops into the P2P battle arena with an attached listen-server session. */
  startMultiplayer(session: MultiplayerSession): void {
    // The lobby effect can fire twice while React re-renders; the arena stays put.
    if (this.mp === session && this.status === 'playing') return;
    this.mp = session;
    const map = mpMapById(session.settings.mapId);
    // The arena borrows a sector's palette, sky and fog, so each map reads as its own place.
    this.level = levelById(map.levelId);
    this.tearDownBreach();
    this.phase = 'flight';
    this.trivia = null;
    this.victoryStarted = false;
    this.mode = 'boss';
    this.status = 'playing';
    this.time = 0;
    this.score = 0;
    this.combo = 1;
    this.comboTimer = 0;
    this.kills = 0;
    this.heat = 0;
    this.overheated = false;
    this.boost = 1;
    this.boosting = false;
    this.boostHeld = false;
    this.burst = 0;
    this.laserHeld = false;
    this.touchFiring = false;
    this.missileMax = MISSILE_MAX_MP;
    this.missilesLeft = MISSILE_MAX_MP;
    this.missileReload = 0;
    this.rollTime = 0;
    this.rollCooldown = 0;
    this.flash = 0;
    this.shake = 0;
    this.maxShields = this.shipDef.maxShields;
    this.shields = this.maxShields;
    this.resetWorld();
    this.applyPalette();
    this.installShipModel();
    this.ship.visible = !this.firstPerson;
    this.ship.scale.setScalar(1);
    const pose = session.localPose;
    this.ship.position.set(pose.pos.x, pose.pos.y, pose.pos.z);
    this.ship.rotation.set(pose.pitch, pose.yaw, 0, 'YXZ');
    this.flightYaw = pose.yaw;
    this.flightPitch = pose.pitch;
    this.flightBank = 0;
    this.steerX = 0;
    this.steerY = 0;
    this.updateFlightCamera(1, true);
    this.audio.unlock();
    this.audio.resumeMusic();
    this.audio.music(this.mpTrack(map.id));
    this.mpBounds = map.bounds;
    this.buildMultiplayerArena(map);
    this.recenterAim();
    // El cursor queda atrapado en la pestaña durante el combate (Esc lo libera),
    // para que apuntar en el domo no saque el ratón del canvas.
    this.requestPointerLock();
    this.emit();
  }

  /**
   * Visible shell for the open arenas: a dome drawn at the exact collision
   * radius, so a pilot can see the limit they are about to hit.
   */
  private buildArenaDome(radius: number, color: number, wireColor: number): void {
    const group = new THREE.Group();
    group.userData.disposeOnReset = true;
    const shell = new THREE.Mesh(
      new THREE.SphereGeometry(radius, 48, 28),
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.07,
        side: THREE.BackSide,
        depthWrite: false,
      }),
    );
    const wire = new THREE.Mesh(
      new THREE.SphereGeometry(radius * 0.996, 36, 20),
      new THREE.MeshBasicMaterial({
        color: wireColor,
        wireframe: true,
        transparent: true,
        opacity: 0.14,
        side: THREE.BackSide,
        depthWrite: false,
      }),
    );
    group.add(shell, wire);
    this.world.add(group);
  }

  /** Asteroid belt inside a closed dome. The belt wall is the arena edge. */
  private buildBattleArena(bounds: MpBounds): void {
    const radius = bounds.radius;
    this.buildArenaDome(radius, 0x0b1424, 0x2a5c7a);
    const geos = this.asteroidGeos;
    if (geos.length === 0) return;
    const group = new THREE.Group();
    group.userData.disposeOnReset = true;
    const rng = mulberry32(0x5eed);
    const dummy = new THREE.Object3D();
    const buckets: THREE.Matrix4[][] = geos.map(() => []);
    // The same rock list feeds the flight model, so what you see is what you hit.
    const rocks = mpObstacles('orbital');
    rocks.forEach((rock, i) => {
      dummy.position.set(rock.x, rock.y, rock.z);
      dummy.rotation.set(rock.rx, rock.ry, rock.rz);
      dummy.scale.set(rock.sx, rock.sy, rock.sz);
      dummy.updateMatrix();
      buckets[i % geos.length].push(dummy.matrix.clone());
    });
    const tint = new THREE.Color();
    for (let variant = 0; variant < buckets.length; variant += 1) {
      const items = buckets[variant];
      if (items.length === 0) continue;
      const rocks = new THREE.InstancedMesh(geos[variant], this.matAsteroid, items.length);
      for (let i = 0; i < items.length; i += 1) {
        rocks.setMatrixAt(i, items[i]);
        tint.setScalar(1).offsetHSL(0, 0, (rng() - 0.5) * 0.18);
        rocks.setColorAt(i, tint);
      }
      rocks.instanceMatrix.needsUpdate = true;
      if (rocks.instanceColor) rocks.instanceColor.needsUpdate = true;
      rocks.userData.keepGeo = true;
      rocks.userData.keepMat = true;
      group.add(rocks);
    }
    // A glowing equator ring gives the belt a horizon to fly against.
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(radius * 0.985, 2.2, 6, 160),
      new THREE.MeshBasicMaterial({ color: 0x67e8f9, transparent: true, opacity: 0.2 }),
    );
    ring.rotation.x = Math.PI / 2;
    ring.userData.keepGeo = true;
    ring.userData.keepMat = true;
    group.add(ring);
    this.world.add(group);
  }

  /** Builds the chosen online arena and tunes the fog for its size. */
  private buildMultiplayerArena(map: MpMapDef): void {
    const fog = this.scene.fog as THREE.FogExp2 | null;
    if (fog) fog.density = map.fogDensity;
    if (map.id === 'colosseum') {
      this.buildColosseum(map.bounds);
    } else if (map.id === 'cryo') {
      this.buildCryoRing(map.bounds);
    } else {
      this.buildBattleArena(map.bounds);
      this.buildDistantBelt(map.bounds);
    }
    this.buildMpDangers(map);
  }

  /**
   * Peligros animados propios de cada arena. Son meshes deterministas que se
   * mueven en el bucle local y golpean los escudos al tocarlos: asteroides a la
   * deriva en Orbital Belt, aros de hielo en Cryo Ring y flechas en el Grand
   * Colloseum.
   */
  private buildMpDangers(map: MpMapDef): void {
    this.mpDangers = [];
    const bounds = map.bounds;
    const group = new THREE.Group();
    group.userData.disposeOnReset = true;
    const rng = mulberry32(0xda11 + map.id.length * 977);

    if (map.id === 'orbital') {
      const geo = this.asteroidGeos[0] ?? new THREE.IcosahedronGeometry(1, 1);
      for (let i = 0; i < 16; i += 1) {
        const mesh = new THREE.Mesh(geo, this.matAsteroid);
        mesh.userData.keepGeo = this.asteroidGeos.length > 0;
        mesh.userData.keepMat = true;
        const scale = 4 + rng() * 5;
        mesh.scale.setScalar(scale);
        group.add(mesh);
        this.mpDangers.push({
          kind: 'rock',
          mesh,
          cx: 0,
          cy: (rng() - 0.5) * bounds.radius * 1.15,
          cz: 0,
          orbit: bounds.radius * (0.3 + rng() * 0.48),
          height: bounds.radius * 0.4,
          speed: 0.18 + rng() * 0.24,
          phase: rng() * Math.PI * 2,
          radius: scale * 0.9,
          damage: 8,
        });
      }
    } else if (map.id === 'cryo') {
      const iceMat = new THREE.MeshStandardMaterial({
        color: 0xd9f6ff,
        emissive: 0x1d7fa8,
        emissiveIntensity: 0.85,
        roughness: 0.22,
        metalness: 0.1,
        transparent: true,
        opacity: 0.9,
      });
      for (let i = 0; i < 5; i += 1) {
        const ringR = 32 + rng() * 24;
        const mesh = new THREE.Mesh(new THREE.TorusGeometry(ringR, 2.6, 8, 64), iceMat);
        group.add(mesh);
        this.mpDangers.push({
          kind: 'ring',
          mesh,
          cx: (rng() - 0.5) * bounds.radius * 0.9,
          cy: (rng() - 0.5) * bounds.radius * 0.9,
          cz: (rng() - 0.5) * bounds.radius * 0.9,
          orbit: 0,
          height: 0,
          speed: 0.12 + rng() * 0.14,
          phase: rng() * Math.PI * 2,
          radius: ringR,
          damage: 10,
          ringR,
          tube: 2.6,
          axis: rng() * Math.PI,
        });
      }
    } else {
      const arrowMat = new THREE.MeshStandardMaterial({
        color: 0x8c5a2b,
        emissive: 0x3a1c07,
        emissiveIntensity: 0.7,
        metalness: 0.75,
        roughness: 0.4,
      });
      for (let i = 0; i < 12; i += 1) {
        const mesh = new THREE.Group();
        const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 0.9, 15, 6), arrowMat);
        shaft.rotation.x = Math.PI / 2;
        const head = new THREE.Mesh(new THREE.ConeGeometry(2.4, 6, 6), arrowMat);
        head.rotation.x = -Math.PI / 2;
        head.position.z = -9.5;
        const fletch = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.4, 3), arrowMat);
        fletch.position.z = 6.5;
        mesh.add(shaft, head, fletch);
        mesh.userData.keepMat = true;
        group.add(mesh);
        this.mpDangers.push({
          kind: 'arrow',
          mesh,
          cx: 0,
          cy: bounds.floor + 34 + rng() * 110,
          cz: 0,
          orbit: bounds.radius * (0.55 + rng() * 0.32),
          height: 0,
          speed: 0.5 + rng() * 0.45,
          phase: rng() * Math.PI * 2,
          radius: 4.2,
          damage: 7,
          laneAngle: rng() * Math.PI * 2,
        });
      }
    }

    this.world.add(group);
  }

  /** Anima los peligros y factura el escudo cuando el casco los toca. */
  private updateMpDangers(dt: number): void {
    const mp = this.mp;
    if (!mp || this.mpDangers.length === 0) return;
    const t = this.time;
    const shipPos = this.ship.position;

    for (const danger of this.mpDangers) {
      let distance = Infinity;
      if (danger.kind === 'rock') {
        const angle = t * danger.speed + danger.phase;
        danger.mesh.position.set(
          Math.cos(angle) * danger.orbit,
          danger.cy + Math.sin(angle * 1.7) * danger.height * 0.35,
          Math.sin(angle) * danger.orbit,
        );
        danger.mesh.rotation.set(angle * 1.3, angle * 0.8, angle * 0.5);
        distance = shipPos.distanceTo(danger.mesh.position) - danger.radius;
      } else if (danger.kind === 'arrow') {
        const lane = danger.laneAngle ?? 0;
        const sweep = Math.sin(t * danger.speed + danger.phase) * danger.orbit;
        danger.mesh.position.set(Math.cos(lane) * sweep, danger.cy, Math.sin(lane) * sweep);
        danger.mesh.rotation.set(0, -lane + (sweep >= 0 ? 0 : Math.PI), 0);
        distance = shipPos.distanceTo(danger.mesh.position) - danger.radius;
      } else {
        danger.mesh.position.set(danger.cx, danger.cy, danger.cz);
        danger.mesh.rotation.set(0, (danger.axis ?? 0) + t * danger.speed, 0);
        // Distancia al aro: radial dentro del plano del toro y separación axial.
        const axis = (danger.axis ?? 0) + t * danger.speed;
        const dx = shipPos.x - danger.cx;
        const dz = shipPos.z - danger.cz;
        const localX = dx * Math.cos(-axis) - dz * Math.sin(-axis);
        const localZ = dx * Math.sin(-axis) + dz * Math.cos(-axis);
        const radial = Math.hypot(localX, shipPos.y - danger.cy);
        distance = Math.hypot(radial - (danger.ringR ?? danger.radius), localZ) - (danger.tube ?? 2.6);
      }

      if (distance < 4) {
        if (mp.hazardStrike(danger.damage)) {
          this.shake = Math.min(1, this.shake + 0.35);
          this.tmpA.copy(shipPos);
          this.explode(this.tmpA, 'cyan', 6, 0.6);
          this.audio.warn();
        }
      }
    }
  }

  /**
   * Roman amphitheatre. Every limit is drawn: a travertine wall at the exact
   * collision radius, a sand floor, and a velarium awning as the ceiling. The
   * detail budget stays in instanced meshes and a handful of 512 px PBR maps,
   * so the arena is heavy on texture and light on draw calls.
   */
  private buildColosseum(bounds: MpBounds): void {
    const group = new THREE.Group();
    group.userData.disposeOnReset = true;
    const arena = bounds.radius;
    const floorY = bounds.floor;
    const ceiling = bounds.ceiling;
    const wallTop = 140;
    const dummy = new THREE.Object3D();
    const rng = mulberry32(0xc01a5e);

    // Oasis sandstone, cloned so the arena can tile it per surface.
    const stoneMap = this.worldMaps.sandstoneMap.clone();
    stoneMap.wrapS = THREE.RepeatWrapping;
    stoneMap.wrapT = THREE.RepeatWrapping;
    stoneMap.repeat.set(78, 6);
    stoneMap.needsUpdate = true;
    const stoneNormal = this.worldMaps.sandstoneNormal.clone();
    stoneNormal.wrapS = THREE.RepeatWrapping;
    stoneNormal.wrapT = THREE.RepeatWrapping;
    stoneNormal.repeat.copy(stoneMap.repeat);
    stoneNormal.needsUpdate = true;
    const sand = this.worldMaps.arenaSandMap.clone();
    sand.wrapS = THREE.RepeatWrapping;
    sand.wrapT = THREE.RepeatWrapping;
    sand.repeat.set(46, 46);
    sand.needsUpdate = true;
    const sandNormal = this.worldMaps.arenaSandNormal.clone();
    sandNormal.wrapS = THREE.RepeatWrapping;
    sandNormal.wrapT = THREE.RepeatWrapping;
    sandNormal.repeat.copy(sand.repeat);
    sandNormal.needsUpdate = true;

    const stone = new THREE.MeshStandardMaterial({
      color: 0xd9b68c,
      map: stoneMap,
      normalMap: stoneNormal,
      normalScale: new THREE.Vector2(1.7, 1.7),
      roughness: 0.92,
      metalness: 0.02,
      side: THREE.BackSide,
    });
    const stoneDark = new THREE.MeshStandardMaterial({
      color: 0xa98763,
      map: stoneMap,
      normalMap: stoneNormal,
      roughness: 0.95,
      metalness: 0.02,
      side: THREE.BackSide,
    });
    const trim = new THREE.MeshStandardMaterial({
      color: 0xeed3a8,
      map: stoneMap,
      normalMap: stoneNormal,
      roughness: 0.78,
      metalness: 0.06,
    });
    const sandMat = new THREE.MeshStandardMaterial({
      color: 0xe4c79c,
      map: sand,
      normalMap: sandNormal,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughness: 0.98,
      metalness: 0.01,
      emissive: 0x2a1a0c,
      emissiveIntensity: 0.18,
    });
    const cloth = new THREE.MeshStandardMaterial({
      color: 0x2a2438,
      roughness: 0.96,
      metalness: 0.02,
      side: THREE.DoubleSide,
      emissive: 0x140f20,
      emissiveIntensity: 0.7,
    });
    const bannerMat = new THREE.MeshStandardMaterial({
      color: 0xb3322f,
      roughness: 0.88,
      side: THREE.DoubleSide,
      emissive: 0x380d0b,
      emissiveIntensity: 0.45,
    });
    const torchMat = new THREE.MeshBasicMaterial({ color: 0xffb257 });
    const oculusMat = new THREE.MeshBasicMaterial({
      color: 0xffe6b8,
      transparent: true,
      opacity: 0.5,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    // Sand floor: the lowest reachable surface.
    const floor = new THREE.Mesh(new THREE.CircleGeometry(arena, 128), sandMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = floorY;
    group.add(floor);

    // Outer wall: exactly the collision cylinder.
    const wall = new THREE.Mesh(
      new THREE.CylinderGeometry(arena, arena, wallTop - floorY, 128, 1, true),
      stone,
    );
    wall.position.y = (wallTop + floorY) / 2;
    group.add(wall);

    const ringGeo = new THREE.TorusGeometry(arena - 2, 8, 6, 160);
    for (const y of [floorY + 26, wallTop - 26]) {
      const rimRing = new THREE.Mesh(ringGeo, trim);
      rimRing.rotation.x = Math.PI / 2;
      rimRing.position.y = y;
      group.add(rimRing);
    }

    // Four stepped seating rings climb away from the arena floor.
    for (let tier = 1; tier <= 4; tier += 1) {
      const radius = arena + tier * 58;
      const seat = new THREE.Mesh(
        new THREE.CylinderGeometry(radius, radius, 36, 128, 1, true),
        tier % 2 === 0 ? stone : stoneDark,
      );
      seat.position.y = wallTop + tier * 32 - 18;
      group.add(seat);
    }

    // Outer shell so the sky does not show through the top tier.
    const shell = new THREE.Mesh(
      new THREE.CylinderGeometry(arena + 250, arena + 250, 420, 96, 1, true),
      stoneDark,
    );
    shell.position.y = wallTop + 90;
    group.add(shell);

    // 64 arches with their pillars, one instanced draw call each.
    const arches = new THREE.InstancedMesh(
      new THREE.TorusGeometry(30, 5, 6, 20, Math.PI),
      trim,
      64,
    );
    const pillars = new THREE.InstancedMesh(new THREE.BoxGeometry(15, 276, 15), trim, 128);
    const archY = wallTop - 34;
    for (let i = 0; i < 64; i += 1) {
      const angle = (i / 64) * Math.PI * 2;
      dummy.position.set(Math.cos(angle) * (arena - 3), archY, Math.sin(angle) * (arena - 3));
      dummy.rotation.set(0, -angle, 0);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      arches.setMatrixAt(i, dummy.matrix);
      for (let side = 0; side < 2; side += 1) {
        const offset = angle + (side === 0 ? -0.049 : 0.049);
        dummy.position.set(
          Math.cos(offset) * (arena - 3),
          (floorY + archY) / 2,
          Math.sin(offset) * (arena - 3),
        );
        dummy.rotation.set(0, -offset, 0);
        dummy.updateMatrix();
        pillars.setMatrixAt(i * 2 + side, dummy.matrix);
      }
    }
    group.add(arches, pillars);

    // Pilasters and their capitals give the wall real relief, so light travels
    // across the stone instead of over a flat texture.
    const relief = new THREE.MeshStandardMaterial({
      color: 0xc9a77c,
      map: stoneMap,
      normalMap: stoneNormal,
      normalScale: new THREE.Vector2(1.6, 1.6),
      roughness: 0.9,
      metalness: 0.03,
    });
    const pilasters = new THREE.InstancedMesh(
      new THREE.BoxGeometry(12, wallTop - floorY, 24),
      relief,
      64,
    );
    const capitals = new THREE.InstancedMesh(new THREE.BoxGeometry(20, 14, 32), trim, 64);
    for (let i = 0; i < 64; i += 1) {
      const angle = ((i + 0.5) / 64) * Math.PI * 2;
      dummy.position.set(
        Math.cos(angle) * (arena - 10),
        (floorY + wallTop) / 2,
        Math.sin(angle) * (arena - 10),
      );
      dummy.rotation.set(0, -angle, 0);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      pilasters.setMatrixAt(i, dummy.matrix);
      dummy.position.y = wallTop - 22;
      dummy.updateMatrix();
      capitals.setMatrixAt(i, dummy.matrix);
    }
    group.add(pilasters, capitals);

    // Dark gateways at sand level break the base of the wall.
    const gates = new THREE.InstancedMesh(
      new THREE.PlaneGeometry(44, 86),
      new THREE.MeshBasicMaterial({ color: 0x2a1a10, side: THREE.DoubleSide }),
      16,
    );
    for (let i = 0; i < 16; i += 1) {
      const angle = (i / 16) * Math.PI * 2 + 0.098;
      dummy.position.set(
        Math.cos(angle) * (arena - 2.5),
        floorY + 43,
        Math.sin(angle) * (arena - 2.5),
      );
      dummy.rotation.set(0, -angle - Math.PI / 2, 0);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      gates.setMatrixAt(i, dummy.matrix);
    }
    group.add(gates);

    // Banners and braziers break up the wall from the air.
    const banners = new THREE.InstancedMesh(new THREE.PlaneGeometry(46, 96), bannerMat, 32);
    const torches = new THREE.InstancedMesh(new THREE.SphereGeometry(7, 8, 6), torchMat, 32);
    for (let i = 0; i < 32; i += 1) {
      const angle = (i / 32) * Math.PI * 2 + 0.024;
      dummy.position.set(Math.cos(angle) * (arena - 5), 44, Math.sin(angle) * (arena - 5));
      dummy.rotation.set(0, -angle + Math.PI / 2, 0);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      banners.setMatrixAt(i, dummy.matrix);
      dummy.position.set(Math.cos(angle) * (arena - 9), 112, Math.sin(angle) * (arena - 9));
      dummy.updateMatrix();
      torches.setMatrixAt(i, dummy.matrix);
    }
    group.add(banners, torches);

    // Crowd: one instanced box per spectator, coloured from a small palette.
    const crowd = new THREE.InstancedMesh(
      new THREE.BoxGeometry(4.4, 7.5, 4.4),
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9 }),
      420,
    );
    const palette = [0xb3322f, 0x2f5fb3, 0xe0c060, 0x3f8a58, 0xd9d2c4, 0x7a4f9a];
    const seatColor = new THREE.Color();
    for (let i = 0; i < 420; i += 1) {
      const tier = 1 + Math.floor(rng() * 4);
      const angle = rng() * Math.PI * 2;
      const radius = arena + tier * 58 + (rng() - 0.5) * 8;
      dummy.position.set(
        Math.cos(angle) * radius,
        wallTop + tier * 32 + 3.8 + rng() * 3,
        Math.sin(angle) * radius,
      );
      dummy.rotation.set(0, -angle + Math.PI / 2, 0);
      dummy.scale.setScalar(0.85 + rng() * 0.35);
      dummy.updateMatrix();
      crowd.setMatrixAt(i, dummy.matrix);
      seatColor.setHex(palette[Math.floor(rng() * palette.length)]);
      crowd.setColorAt(i, seatColor);
    }
    crowd.instanceMatrix.needsUpdate = true;
    if (crowd.instanceColor) crowd.instanceColor.needsUpdate = true;
    group.add(crowd);

    // Four obelisks and fallen boulders on the sand. Both are solid: this is
    // the same list the netcode uses for collisions and crash damage.
    const props = mpObstacles('colosseum');
    const obeliskList = props.filter((item) => item.kind === 'obelisk');
    const obelisks = new THREE.InstancedMesh(
      new THREE.BoxGeometry(26, 240, 26),
      trim,
      Math.max(1, obeliskList.length),
    );
    obelisks.count = obeliskList.length;
    obeliskList.forEach((prop, i) => {
      dummy.position.set(prop.x, prop.y, prop.z);
      dummy.rotation.set(prop.rx, prop.ry, prop.rz);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      obelisks.setMatrixAt(i, dummy.matrix);
    });
    group.add(obelisks);

    const boulderList = props.filter((item) => item.kind === 'boulder');
    const boulders = new THREE.InstancedMesh(
      new THREE.IcosahedronGeometry(1, 0),
      stoneDark,
      Math.max(1, boulderList.length),
    );
    boulders.count = boulderList.length;
    boulderList.forEach((prop, i) => {
      dummy.position.set(prop.x, prop.y, prop.z);
      dummy.rotation.set(prop.rx, prop.ry, prop.rz);
      dummy.scale.set(prop.sx, prop.sy, prop.sz);
      dummy.updateMatrix();
      boulders.setMatrixAt(i, dummy.matrix);
    });
    group.add(boulders);

    // Velarium: the cloth awning is the ceiling limit, so it must be visible.
    const roof = new THREE.Mesh(new THREE.CircleGeometry(arena + 10, 128), cloth);
    roof.rotation.x = Math.PI / 2;
    roof.position.y = ceiling;
    group.add(roof);

    const beams = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1.6, 1.6), trim, 32);
    for (let i = 0; i < 32; i += 1) {
      const angle = (i / 32) * Math.PI * 2;
      dummy.position.set(
        Math.cos(angle) * arena * 0.5,
        ceiling - 2.4,
        Math.sin(angle) * arena * 0.5,
      );
      dummy.rotation.set(0, -angle, 0);
      dummy.scale.set(arena, 1, 1);
      dummy.updateMatrix();
      beams.setMatrixAt(i, dummy.matrix);
    }
    group.add(beams);

    const oculus = new THREE.Mesh(new THREE.CircleGeometry(72, 48), oculusMat);
    oculus.rotation.x = Math.PI / 2;
    oculus.position.y = ceiling - 3;
    group.add(oculus);

    this.world.add(group);
  }

  /** Frozen ring: textured glacier shards inside the visible dome. */
  private buildCryoRing(bounds: MpBounds): void {
    const radius = bounds.radius;
    const group = new THREE.Group();
    group.userData.disposeOnReset = true;
    const ice = new THREE.MeshStandardMaterial({
      color: 0xd7f2ff,
      map: this.worldMaps.iceMap,
      normalMap: this.worldMaps.iceNormal,
      roughnessMap: this.worldMaps.iceRoughness,
      roughness: 0.3,
      metalness: 0.06,
      emissive: 0x1e5f7a,
      emissiveIntensity: 0.3,
    });
    ice.map?.repeat.set(2.6, 2.6);
    const glow = new THREE.MeshBasicMaterial({
      color: 0x9be7ff,
      transparent: true,
      opacity: 0.3,
    });
    const dummy = new THREE.Object3D();
    const shardList = mpObstacles('cryo');

    const shards = new THREE.InstancedMesh(
      new THREE.IcosahedronGeometry(1, 1),
      ice,
      shardList.length,
    );
    shardList.forEach((prop, i) => {
      dummy.position.set(prop.x, prop.y, prop.z);
      dummy.rotation.set(prop.rx, prop.ry, prop.rz);
      dummy.scale.set(prop.sx, prop.sy, prop.sz);
      dummy.updateMatrix();
      shards.setMatrixAt(i, dummy.matrix);
    });
    group.add(shards);

    const ring = new THREE.Mesh(new THREE.TorusGeometry(radius * 0.9, 12, 8, 160), glow);
    ring.rotation.x = Math.PI / 2;
    group.add(ring);
    const halo = new THREE.Mesh(new THREE.TorusGeometry(radius * 0.55, 4, 6, 128), glow);
    halo.rotation.set(Math.PI / 2.4, 0.4, 0);
    group.add(halo);

    this.buildArenaDome(radius, 0x0a2233, 0x9be7ff);
    this.world.add(group);
  }

  /** Far rocks so the orbital arena reads as a belt, not a fence. */
  private buildDistantBelt(bounds: MpBounds): void {
    const geos = this.asteroidGeos;
    if (geos.length === 0) return;
    const group = new THREE.Group();
    group.userData.disposeOnReset = true;
    const mat = new THREE.MeshStandardMaterial({
      color: 0x6b7280,
      roughness: 0.95,
      metalness: 0.05,
      flatShading: true,
    });
    const rng = mulberry32(0xbe17);
    const dummy = new THREE.Object3D();
    const buckets: THREE.Matrix4[][] = geos.map(() => []);
    for (let i = 0; i < 40; i += 1) {
      const angle = rng() * Math.PI * 2;
      const radius = bounds.radius * (0.86 + rng() * 0.12);
      dummy.position.set(
        Math.cos(angle) * radius,
        (rng() - 0.5) * bounds.radius * 1.1,
        Math.sin(angle) * radius,
      );
      dummy.scale.setScalar(12 + rng() * 26);
      dummy.rotation.set(rng() * Math.PI, rng() * Math.PI, rng() * Math.PI);
      dummy.updateMatrix();
      buckets[i % geos.length].push(dummy.matrix.clone());
    }
    for (let variant = 0; variant < buckets.length; variant += 1) {
      const items = buckets[variant];
      if (items.length === 0) continue;
      const rocks = new THREE.InstancedMesh(geos[variant], mat, items.length);
      items.forEach((matrix, i) => rocks.setMatrixAt(i, matrix));
      rocks.instanceMatrix.needsUpdate = true;
      rocks.userData.keepGeo = true;
      group.add(rocks);
    }
    this.world.add(group);
  }

  /** Frees the arena and returns to the single-player menu. */
  leaveMultiplayer(): void {
    this.mp = null;
    this.mpBounds = null;
    this.mpDangers = [];
    this.missileMax = MISSILE_MAX;
    this.missilesLeft = MISSILE_MAX;
    for (const entry of this.mpRemoteHulls.values()) this.disposeRemoteHull(entry);
    this.mpRemoteHulls.clear();
    this.mpTargets.clear();
    this.menu();
  }

  /** Called by the session when the host confirms damage on our hull. */
  multiplayerDamage(amount: number): void {
    this.flash = Math.min(1, 0.3 + amount / 60);
    this.shake = Math.min(1, this.shake + 0.25);
    this.audio.explosion();
  }

  /** Draws a shot resolved by the host (remote tracers and impacts). */
  multiplayerShot(
    from: { x: number; y: number; z: number },
    end: { x: number; y: number; z: number },
    hit: boolean,
  ): void {
    if (this.disposed) return;
    const a = new THREE.Vector3(from.x, from.y, from.z);
    const b = new THREE.Vector3(end.x, end.y, end.z);
    this.spawnTracer(a, b);
    if (hit) this.explode(b, 'cyan', 4, 0.55);
  }

  /**
   * Boss-arena flight controls, reused verbatim for PvP: mouse aim, banking and
   * smoothed throttle. The axes are what the net layer transmits, so host and
   * guest integrate the exact same input.
   */
  private mpControls(dt: number): FlightInput {
    const w = this.container.clientWidth || 1;
    const h = this.container.clientHeight || 1;
    const dead = (v: number, zone: number): number => {
      const a = Math.abs(v);
      if (a <= zone) return 0;
      return Math.sign(v) * Math.min(1, (a - zone) / (1 - zone));
    };
    const gain = this.aimSensitivity * 1.42;
    const sx = this.pointerSet ? dead((this.pointer.x - w / 2) / (w * 0.5), 0.05) * gain : 0;
    const sy = this.pointerSet ? dead((this.pointer.y - h / 2) / (h * 0.5), 0.06) * gain : 0;
    const ease = Math.min(1, dt * 17);
    this.steerX += (sx + this.stick.x - this.steerX) * ease;
    this.steerY += (sy - this.stick.y - this.steerY) * ease;
    const rollInput = THREE.MathUtils.clamp(
      (this.key('KeyD') || this.key('ArrowRight') ? 1 : 0) -
        (this.key('KeyA') || this.key('ArrowLeft') ? 1 : 0) -
        this.stick.x,
      -1,
      1,
    );
    const throttle = THREE.MathUtils.clamp(
      (this.key('KeyW') || this.key('ArrowUp') ? 1 : 0) -
        (this.key('KeyS') || this.key('ArrowDown') ? 1 : 0) +
        (this.isTouch ? this.stick.y * 0.8 : 0),
      -1,
      1,
    );
    return {
      ax: THREE.MathUtils.clamp(this.steerX, -1, 1),
      ay: THREE.MathUtils.clamp(this.steerY, -1, 1),
      throttle,
      roll: rollInput,
      boost: this.boosting,
    };
  }

  private updateMultiplayer(dt: number): void {
    const mp = this.mp;
    if (!mp) return;
    const pose = mp.stepLocal(dt, this.mpControls(dt));
    this.flightYaw = pose.yaw;
    this.flightPitch = pose.pitch;
    this.flightBank = pose.bank;
    this.ship.position.set(pose.pos.x, pose.pos.y, pose.pos.z);
    // La pose ya trae el alabeo real del casco, así que se aplica entera.
    const hull = quatFromEulerYXZ(pose.pitch, pose.yaw, pose.bank);
    this.ship.quaternion.set(hull.x, hull.y, hull.z, hull.w);
    this.tilt.rotation.set(0, 0, 0);
    this.ship.visible = !this.firstPerson && mp.localAlive;
    // The shield pool is authoritative in the session (host validated).
    this.shields = mp.localShield;
    this.updateFlightCamera(dt, true);
    this.syncRemoteHulls();
    this.multiplayerWallFeedback(pose);
    this.updateMpDangers(dt);
    // Hitting a rock or the wall rattles the camera and throws sparks on the
    // frame the hull stops; the shields are billed by the session.
    if (mp.localImpact > 6) {
      this.shake = Math.min(1, this.shake + Math.min(0.55, mp.localImpact / 90));
      this.tmpA.set(pose.pos.x, pose.pos.y, pose.pos.z);
      this.explode(this.tmpA, 'cyan', 3, 0.32);
    }
  }

  /**
   * Gives the arena boundary a physical presence: the closer the hull grinds
   * to the wall, the harder the camera shakes, with sparks coming off it.
   * Damage itself is billed by the session when the hull actually hits.
   */
  private multiplayerWallFeedback(pose: FlightPose): void {
    const bounds = this.mpBounds;
    if (!bounds) return;
    const gap =
      bounds.shape === 'sphere'
        ? bounds.radius - Math.hypot(pose.pos.x, pose.pos.y, pose.pos.z)
        : Math.min(
            bounds.radius - Math.hypot(pose.pos.x, pose.pos.z),
            pose.pos.y - bounds.floor,
            bounds.ceiling - pose.pos.y,
          );
    if (gap > 16 || gap < 0.1) return;
    const closeness = 1 - gap / 16;
    this.shake = Math.max(this.shake, closeness * 0.3);
    if (Math.random() < 0.35) {
      this.tmpA.set(pose.pos.x, pose.pos.y, pose.pos.z);
      this.explode(this.tmpA, 'cyan', 1, 0.14);
    }
  }

  /** Remote hulls are rebuilt only when a pilot changes ship. */
  private syncRemoteHulls(): void {
    const mp = this.mp;
    if (!mp) return;
    const seen = new Set<string>();
    const teams = mp.settings.mode === 'teams';
    const myTeam = mp.myTeam();
    for (const remote of mp.remotes()) {
      seen.add(remote.id);
      const friendly = teams && remote.team === myTeam;
      const tag = `${friendly ? 'ally' : teams ? 'foe' : 'solo'}:${remote.name}`;
      let entry = this.mpRemoteHulls.get(remote.id);
      if (!entry || entry.shipId !== remote.shipId) {
        if (entry) this.disposeRemoteHull(entry);
        const group = buildShipModel(shipById(remote.shipId));
        this.world.add(group);
        const tagSprite = this.buildNameTag(remote.name, this.nameTagColor(friendly, teams));
        this.world.add(tagSprite.sprite);
        entry = {
          group,
          shipId: remote.shipId,
          tag,
          label: tagSprite.sprite,
          texture: tagSprite.texture,
        };
        this.mpRemoteHulls.set(remote.id, entry);
      } else if (entry.tag !== tag) {
        const next = this.buildNameTag(remote.name, this.nameTagColor(friendly, teams));
        this.world.add(next.sprite);
        entry.label.removeFromParent();
        (entry.label.material as THREE.SpriteMaterial).dispose();
        entry.texture.dispose();
        entry.label = next.sprite;
        entry.texture = next.texture;
        entry.tag = tag;
      }
      const pose = remote.pose;
      entry.group.position.set(pose.pos.x, pose.pos.y, pose.pos.z);
      entry.group.rotation.set(pose.pitch, pose.yaw, pose.bank, 'YXZ');
      entry.group.visible = remote.alive;
      entry.label.position.set(pose.pos.x, pose.pos.y + 8, pose.pos.z);
      entry.label.visible = remote.alive;

      let target = this.mpTargets.get(remote.id);
      if (!target) {
        const id = remote.id;
        target = new RemoteTarget(id, (amount) => this.mp?.missile(id, amount));
        this.mpTargets.set(id, target);
      }
      target.pos.copy(entry.group.position);
      target.alive = remote.alive;
      target.team = remote.team;
    }
    for (const [id, entry] of this.mpRemoteHulls) {
      if (seen.has(id)) continue;
      this.disposeRemoteHull(entry);
      this.mpRemoteHulls.delete(id);
      this.mpTargets.delete(id);
    }
  }

  /** Wingmen read blue, enemies red; a free-for-all tags everyone amber. */
  private nameTagColor(friendly: boolean, teams: boolean): string {
    if (friendly) return '#7dd3fc';
    return teams ? '#fca5a5' : '#fcd34d';
  }

  private disposeRemoteHull(entry: { group: THREE.Group; label: THREE.Sprite; texture: THREE.CanvasTexture }): void {
    entry.group.removeFromParent();
    entry.label.removeFromParent();
    (entry.label.material as THREE.SpriteMaterial).dispose();
    entry.texture.dispose();
  }

  /** Small billboard with the pilot's username over the hull. */
  private buildNameTag(name: string, color: string): { sprite: THREE.Sprite; texture: THREE.CanvasTexture } {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const text = name.slice(0, 22);
      ctx.font = '700 54px "Rajdhani", "Segoe UI", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = 12;
      ctx.strokeStyle = 'rgba(3, 8, 16, 0.92)';
      ctx.strokeText(text, 256, 66);
      ctx.fillStyle = color;
      ctx.fillText(text, 256, 66);
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    const sprite = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false, toneMapped: false }),
    );
    sprite.scale.set(19, 4.75, 1);
    sprite.renderOrder = 6;
    return { sprite, texture };
  }

  setCustomShip(blueprint: HangarBlueprint | null): void {
    this.customBlueprint = blueprint;
    if (blueprint) this.shipDef = blueprintShipDef(blueprint);
    if (this.status === 'menu' || this.mp) {
      this.installShipModel();
      this.applyPalette();
    }
  }

  previewShip(shipId: string): void {
    this.customBlueprint = null;
    this.shipDef = shipById(shipId);
    if (this.status === 'menu') {
      this.installShipModel();
      this.applyPalette();
    }
  }

  previewLevel(levelId: string, levelDef?: LevelDef): void {
    this.level = levelDef ?? levelById(levelId);
    this.applyPalette();
    if (this.status === 'menu') this.buildShowcase();
  }

  setMuted(muted: boolean): void {
    this.audio.setMuted(muted);
  }

  setLevels(music: number, sfx: number): void {
    this.audio.setLevels(music, sfx);
  }

  setQuality(quality: 'auto' | 'high' | 'low'): void {
    this.quality = quality;
    this.applyQuality();
  }

  setBloom(value: number): void {
    this.bloomLevel = Math.max(0, Math.min(1, value));
    if (this.bloomPass) this.bloomPass.strength = this.bloomStrength();
  }

  private bloomStrength(): number {
    return this.bloomLevel * this.atmosphere.bloomStrength * (this.quality === 'high' ? 1.15 : 1);
  }

  setReducedMotion(reduced: boolean): void {
    this.reducedMotion = reduced;
    this.container.classList.toggle('ab-reduced-motion', reduced);
  }

  /** Cockpit camera: C on desktop, the camera button on touch. */
  toggleFirstPerson(): void {
    this.setFirstPerson(!this.firstPerson);
  }

  setFirstPerson(on: boolean): void {
    // On foot the camera is already first person; ignore the toggle there.
    const blocked =
      this.phase === 'breach' || this.phase === 'trivia' || this.phase === 'extraction';
    const next = on && !blocked;
    if (this.firstPerson === next) return;
    this.firstPerson = next;
    this.tutorialInputs.camera += 1;
    if (this.status === 'playing' && !blocked) this.ship.visible = !this.firstPerson;
    // Start the cockpit gunsight centred instead of inheriting the chase cursor.
    if (next) this.recenterAim();
    this.emit();
  }

  setAimSensitivity(value: number): void {
    this.aimSensitivity = Math.max(0.4, Math.min(1.8, value));
  }

  /** Multiplicador extra del apuntado táctil (arrastre y botones). */
  setTouchAimSensitivity(value: number): void {
    this.touchAimSensitivity = Math.max(0.4, Math.min(2.5, value));
  }

  /** 0 = sin tope (se pide el máximo del monitor); otro valor fija los FPS. */
  setFpsCap(value: number): void {
    this.fpsCap = Math.max(0, Math.min(240, value));
  }

  /** El tutorial congela la simulación mientras dura cada lección. */
  setTutorialHold(hold: boolean): void {
    if (this.tutorialHold === hold) return;
    this.tutorialHold = hold;
    if (!hold) this.deltaPointer = { x: 0, y: 0 };
  }

  setFiring(on: boolean): void {
    this.touchFiring = on;
    if (on) {
      this.burst = Math.max(this.burst, 1);
      this.tutorialInputs.fire += 1;
    }
  }

  setBoosting(on: boolean): void {
    this.boostHeld = on;
    if (on) this.tutorialInputs.boost += 1;
  }

  fireMissile(): void {
    if (this.status !== 'playing' || this.missileTimer > 0 || this.missilesLeft <= 0) return;
    if (this.phase === 'breach' || this.phase === 'trivia' || this.phase === 'extraction') return;
    this.ship.getWorldPosition(this.tmpE);
    const target = this.findLockTarget() ?? this.nearestTargetTo(this.tmpE, 220);
    const origin = this.tmpA.set(0, 0.12, -1.6);
    this.ship.localToWorld(origin);
    const dir = this.aimDir();
    this.missileTimer = 0.55;
    this.missilesLeft -= 1;
    this.missilesFired += 1;
    this.tutorialInputs.missile += 1;
    if (this.missilesLeft <= 0) this.missileReload = MISSILE_RELOAD;
    this.audio.missile();
    // PvP carries two rounds, so each press launches one; single player keeps
    // the twin salvo from its four-round rack.
    const sides = this.mp ? [0] : [-1, 1];
    for (const side of sides) {
      const mesh = this.buildMissileMesh();
      mesh.position.copy(origin);
      mesh.position.x += side * 0.95;
      mesh.position.y += side * 0.12;
      const vel = dir.clone().multiplyScalar(MISSILE_SPEED);
      vel.x += side * 3.5;
      vel.y += side * 1.2;
      mesh.quaternion.setFromUnitVectors(UP, vel.clone().normalize());
      this.world.add(mesh);
      this.missiles.push({ mesh, vel, target, life: 3.4, trail: 0 });
    }
    if (target) this.spawnPopup(this.ship.position.clone().addScaledVector(dir, 6), 'LOCKED', 'lock');
  }

  /** Misil con cuerpo, aletas y tobera luminosa (comparten geometría y materiales). */
  private buildMissileMesh(): THREE.Group {
    const group = new THREE.Group();
    const body = new THREE.Mesh(this.geoMissile, this.matMissile);
    group.add(body);
    for (let i = 0; i < 4; i++) {
      const fin = new THREE.Mesh(this.geoMissileFin, this.matMissile);
      fin.position.y = -0.72;
      fin.rotation.y = (i * Math.PI) / 2;
      fin.position.x = Math.sin(fin.rotation.y) * 0.2;
      fin.position.z = Math.cos(fin.rotation.y) * 0.2;
      group.add(fin);
    }
    const nozzle = new THREE.Mesh(this.geoBolt, this.matMissileGlow);
    nozzle.scale.set(0.4, 0.4, 0.4);
    nozzle.position.y = -0.95;
    group.add(nozzle);
    return group;
  }

  /** Enemigo vivo más cercano a un punto (para que los misiles no salgan a ciegas). */
  private nearestTargetTo(from: THREE.Vector3, maxDistance: number): Target | null {
    let best: Target | null = null;
    let bestDist = maxDistance;
    for (const target of this.enemyTargets()) {
      target.getPosition(this.tmpB);
      const dist = this.tmpB.distanceTo(from);
      if (dist < bestDist) {
        bestDist = dist;
        best = target;
      }
    }
    return best;
  }

  /** Detonación con daño en área a naves y asteroides cercanos. */
  private detonateMissile(pos: THREE.Vector3, primary: Target | null): void {
    const blast = pos.clone();
    this.explode(blast, 'orange', 26, 1.55);
    this.explode(blast, 'cyan', 6, 0.8);
    this.spawnShockwave(blast, 0xffb066, 1.0);
    this.spawnShockwave(blast, 0xfff0c2, 0.6);
    this.shake = Math.min(0.9, this.shake + 0.28);
    for (const target of this.enemyTargets()) {
      if (target === primary) continue;
      target.getPosition(this.tmpB);
      if (this.tmpB.distanceTo(blast) <= MISSILE_SPLASH + target.radius) {
        target.damage(Math.round(MISSILE_DAMAGE * 0.45));
      }
    }
    for (const rock of this.rocks) {
      if (!rock.alive) continue;
      if (rock.mesh.position.distanceTo(blast) <= MISSILE_SPLASH + rock.radius) {
        this.damageRock(rock, Math.round(MISSILE_DAMAGE * 0.6));
      }
    }
  }

  /** Chorro de partículas detrás del misil. */
  private spawnMissileTrail(pos: THREE.Vector3, vel: THREE.Vector3): void {
    const mesh = new THREE.Mesh(this.geoSpark, this.matMissileGlow);
    mesh.position.copy(pos);
    mesh.scale.setScalar(0.34 + Math.random() * 0.16);
    mesh.rotation.set(Math.random() * Math.PI, Math.random() * Math.PI, Math.random() * Math.PI);
    this.world.add(mesh);
    const life = 0.18 + Math.random() * 0.14;
    this.particles.push({
      mesh,
      vel: vel.clone().multiplyScalar(-0.18),
      spin: new THREE.Vector3(0, 0, 0),
      life,
      maxLife: life,
    });
  }

  pause(): void {
    // The hand-off cinematic must never be interrupted by the tactical pause.
    if (this.breachIntro) return;
    if (this.status !== 'playing') return;
    this.status = 'paused';
    this.keys.clear();
    this.laserHeld = false;
    this.touchFiring = false;
    this.burst = 0;
    this.boostHeld = false;
    this.boosting = false;
    this.stick.x = 0;
    this.stick.y = 0;
    this.pointerSet = false;
    this.exitPointerLock();
    this.audio.engine(false);
    this.audio.pauseMusic();
    this.emit();
  }

  resume(): void {
    if (this.status !== 'paused') return;
    this.status = 'playing';
    this.clock.getDelta();
    this.audio.resumeMusic();
    this.emit();
    this.requestPointerLock();
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.unbindEvents();
    this.resizeObserver?.disconnect();
    this.clearShowcase();
    this.dust?.geometry.dispose();
    (this.dust?.material as THREE.Material | undefined)?.dispose();
    this.snow?.geometry.dispose();
    (this.snow?.material as THREE.Material | undefined)?.dispose();
    this.speedLines?.geometry.dispose();
    (this.speedLines?.material as THREE.Material | undefined)?.dispose();
    for (const sprite of this.nebulaSprites) (sprite.material as THREE.SpriteMaterial).dispose();
    for (const mat of this.engineGlowMats) mat.dispose();
    for (const mat of this.navLightMats) mat.dispose();
    this.engineMat?.dispose();
    this.geoFlame?.dispose();
    for (const sprite of [...this.victoryTrail.map((puff) => puff.sprite), ...this.victoryTrailPool]) {
      sprite.removeFromParent();
      (sprite.material as THREE.SpriteMaterial).dispose();
    }
    this.victoryTrail = [];
    this.victoryTrailPool = [];
    if (this.muzzleFlash) (this.muzzleFlash.material as THREE.SpriteMaterial).dispose();
    this.breach?.dispose();
    this.breach = null;
    this.disposeWorldChildren();
    this.railShell = null;
    this.cullGroups = [];
    this.trailTrims = [];
    this.lavaMats = [];
    this.clearShipModel();
    this.scene.environment = null;
    this.environmentTarget?.dispose();
    this.environmentTarget = null;
    for (const fx of [...this.thrusterFx, ...this.sparkFx]) {
      fx.system.dispose();
      fx.system.emitter.removeFromParent();
    }
    this.thrusterFx = [];
    this.sparkFx = [];
    if (this.particleBatch) {
      for (const batch of this.particleBatch.batches) batch.dispose();
      this.scene.remove(this.particleBatch);
      this.particleBatch = null;
    }
    this.engineSparkMat?.dispose();
    this.engineSparkMat = null;
    disposeShipDetailResources();
    this.disposeSharedResources();
    disposeWorldDetailResources();
    this.composer?.dispose();
    this.composer = null;
    this.bloomPass = null;
    this.renderer.dispose();
    this.renderer.domElement.remove();
    this.reticleEl.remove();
    this.tetherEl.remove();
    this.aimTrailEl.remove();
    this.aimTrailDots = [];
    this.flashEl.remove();
    this.vignetteEl.remove();
    this.hitMarkerEl.remove();
    this.popupLayer.remove();
    this.glowTexture?.dispose();
    this.auroraTexture?.dispose();
    this.icePlanetTexture?.dispose();
    this.citySloganTexture?.dispose();
    this.audio.dispose();
    this.container.classList.remove('ab-shell');
    this.container.classList.remove('ab-reduced-motion');
    this.container.classList.remove('is-boosting');
    delete this.container.dataset.state;
  }

  // ---------------------------------------------------------------- input API

  setVirtualStick(x: number, y: number): void {
    this.stick.x = THREE.MathUtils.clamp(x, -1, 1);
    this.stick.y = THREE.MathUtils.clamp(y, -1, 1);
    if (Math.hypot(this.stick.x, this.stick.y) > 0.3) this.tutorialInputs.steer += 1;
  }

  /** First-person pad: x strafes, y walks forward (range -1..1). */
  setTouchMove(x: number, y: number): void {
    this.isTouch = true;
    this.touchMove.x = THREE.MathUtils.clamp(x, -1, 1);
    this.touchMove.y = THREE.MathUtils.clamp(y, -1, 1);
  }

  setTouchJump(on: boolean): void {
    this.isTouch = true;
    this.touchJump = on;
  }

  setTouchCrouch(on: boolean): void {
    this.isTouch = true;
    this.touchCrouch = on;
  }

  private resetTouchMove(): void {
    this.touchMove.x = 0;
    this.touchMove.y = 0;
    this.touchJump = false;
    this.touchCrouch = false;
  }

  /**
   * The breach walks on digital WASD keys, so the touch pad writes into a
   * reused key set instead of forking the on-foot movement code.
   */
  private onFootKeys(): Set<string> {
    const keys = this.breachKeys;
    keys.clear();
    for (const code of this.keys) keys.add(code);
    if (this.touchMove.y > 0.28) keys.add('KeyW');
    else if (this.touchMove.y < -0.28) keys.add('KeyS');
    if (this.touchMove.x > 0.28) keys.add('KeyD');
    else if (this.touchMove.x < -0.28) keys.add('KeyA');
    if (this.touchCrouch) keys.add('ShiftLeft');
    if (this.touchJump) keys.add('Space');
    return keys;
  }

  nudgeReticle(dx: number, dy: number): void {
    const w = this.container.clientWidth || 1;
    const h = this.container.clientHeight || 1;
    this.pointerSet = true;
    // El dedo manda: el cursor avanza exactamente lo que se desplaza el dedo,
    // escalado por la sensibilidad. Arrastre en pantalla y botones comparten
    // este mismo camino, así los dos se sienten idénticos.
    const gain = this.aimSensitivity * this.touchAimSensitivity;
    dx *= gain;
    dy *= gain;
    this.tutorialInputs.aim += Math.abs(dx) + Math.abs(dy);
    // The FPS camera is relative-look, so touch aim must feed its own deltas
    // instead of the absolute cockpit gunsight.
    if (this.phase === 'breach') {
      this.breachLook.x += dx;
      this.breachLook.y += dy;
    }
    this.pointer.x = THREE.MathUtils.clamp(this.pointer.x + dx, 8, Math.max(9, w - 8));
    this.pointer.y = THREE.MathUtils.clamp(this.pointer.y + dy, 8, Math.max(9, h - 8));
    this.reticleTarget.x = this.pointer.x;
    this.reticleTarget.y = this.pointer.y;
  }

  enableTouchInput(): void {
    this.isTouch = true;
  }

  requestPointerLock(): void {
    if (this.status !== 'playing' || this.isTouch) return;
    const el = this.renderer.domElement;
    if (document.pointerLockElement === el) return;
    // Chrome refuses a fresh lock for ~1s after an exit; back off instead of
    // hammering the API, which fires pointerlockerror and drops the aim.
    if (performance.now() < this.lockRetryAt) return;
    try {
      const result = el.requestPointerLock() as unknown as Promise<void> | undefined;
      result?.catch(() => {
        this.lockRetryAt = performance.now() + 1200;
      });
    } catch {
      /* pointer lock unavailable: absolute cursor aim still works */
      this.lockRetryAt = performance.now() + 1200;
    }
  }

  exitPointerLock(): void {
    document.exitPointerLock?.();
  }

  isPointerLocked(): boolean {
    return this.pointerLocked;
  }

  barrelRoll(): void {
    if (this.status !== 'playing') return;
    if (this.phase === 'breach' || this.phase === 'trivia' || this.phase === 'extraction') return;
    if (this.rollTime > 0 || this.rollCooldown > 0) return;
    this.rollTime = ROLL_DURATION;
    this.rollCooldown = this.shipDef.rollCooldown;
    this.rollsUsed += 1;
    this.tutorialInputs.roll += 1;
    this.rollDir *= -1;
    this.audio.roll();
    this.spawnPopup(this.ship.position.clone(), 'BARREL ROLL', 'roll');
    this.emit();
  }

  /** Put the aiming point back at screen centre after mode changes and pointer lock. */
  private recenterAim(): void {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    this.pointer.x = this.reticle.x = this.reticleTarget.x = w / 2;
    this.pointer.y = this.reticle.y = this.reticleTarget.y = h / 2;
    this.pointerSet = true;
    this.deltaPointer.x = 0;
    this.deltaPointer.y = 0;
  }

  // ------------------------------------------------------------------- setup

  private buildStars(): void {
    const count = this.isTouch ? 1200 : 2200;
    const positions = new Float32Array(count * 3);
    const rng = mulberry32(1337);
    for (let i = 0; i < count; i++) {
      positions[i * 3] = (rng() * 2 - 1) * 1600;
      positions[i * 3 + 1] = (rng() * 2 - 1) * 700;
      positions[i * 3 + 2] = 200 - rng() * 4400;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.PointsMaterial({
      color: 0x9fb4d8,
      size: 1.4,
      sizeAttenuation: true,
      fog: false,
      transparent: true,
      opacity: 0.85,
    });
    this.stars = new THREE.Points(geo, mat);
    this.scene.add(this.stars);
  }

  private makeGlowTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const gradient = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
      gradient.addColorStop(0, 'rgba(255,255,255,1)');
      gradient.addColorStop(0.22, 'rgba(255,255,255,0.7)');
      gradient.addColorStop(0.55, 'rgba(255,255,255,0.2)');
      gradient.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, 128, 128);
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
  }

  /** Cheap painted nebulae: additive sprites, no post-processing required. */
  private buildBackdrop(): void {
    const colors = [0x1d4ed8, 0x6d28d9, 0x0891b2, 0xbe185d, 0x0ea5e9, 0x4338ca];
    const rng = mulberry32(0x51a7c0de);
    for (let i = 0; i < 9; i++) {
      const mat = new THREE.SpriteMaterial({
        map: this.glowTexture,
        color: colors[i % colors.length],
        transparent: true,
        opacity: 0.1 + rng() * 0.12,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        fog: false,
      });
      const sprite = new THREE.Sprite(mat);
      sprite.position.set((rng() * 2 - 1) * 1300, -120 + rng() * 720, -300 - rng() * 3100);
      const size = 300 + rng() * 620;
      sprite.scale.set(size, size * (0.55 + rng() * 0.35), 1);
      sprite.userData.spin = (rng() * 2 - 1) * 0.006;
      this.nebulaGroup.add(sprite);
      this.nebulaSprites.push(sprite);
    }
    this.scene.add(this.nebulaGroup);
  }

  /** Local dust that streams past the ship, wrapping around it forever. */
  private buildDust(): void {
    const count = this.isTouch ? 220 : 380;
    this.dustPositions = new Float32Array(count * 3);
    const rng = mulberry32(0xd057);
    for (let i = 0; i < count; i++) {
      this.dustPositions[i * 3] = (rng() * 2 - 1) * 95;
      this.dustPositions[i * 3 + 1] = (rng() * 2 - 1) * 52;
      this.dustPositions[i * 3 + 2] = -210 + rng() * 230;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.dustPositions, 3));
    const mat = new THREE.PointsMaterial({
      color: 0x9fc9e8,
      size: 0.42,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
      sizeAttenuation: true,
    });
    this.dust = new THREE.Points(geo, mat);
    this.dust.frustumCulled = false;
    this.scene.add(this.dust);
  }

  private buildSpeedLines(): void {
    const count = this.isTouch ? 48 : 80;
    this.speedLinePositions = new Float32Array(count * 6);
    const rng = mulberry32(0x5eed);
    for (let i = 0; i < count; i++) {
      const angle = rng() * Math.PI * 2;
      const radius = 9 + rng() * 42;
      const x = Math.cos(angle) * radius;
      const y = Math.sin(angle) * radius * 0.62;
      const z = -120 + rng() * 130;
      const len = 5 + rng() * 18;
      const base = i * 6;
      this.speedLinePositions[base] = x;
      this.speedLinePositions[base + 1] = y;
      this.speedLinePositions[base + 2] = z;
      this.speedLinePositions[base + 3] = x;
      this.speedLinePositions[base + 4] = y;
      this.speedLinePositions[base + 5] = z - len;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.speedLinePositions, 3));
    const mat = new THREE.LineBasicMaterial({
      color: 0x9be8ff,
      transparent: true,
      opacity: 0.14,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.speedLines = new THREE.LineSegments(geo, mat);
    this.speedLines.frustumCulled = false;
    this.speedLines.visible = false;
    this.scene.add(this.speedLines);
  }

  private buildEngineFx(): void {
    this.geoFlame = new THREE.ConeGeometry(0.34, 1, 6, 1, true);
    const mat = new THREE.MeshBasicMaterial({
      color: this.shipDef.accent,
      transparent: true,
      opacity: 0.7,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.engineMat = mat;
    for (let i = 0; i < 4; i++) {
      const flame = new THREE.Mesh(this.geoFlame, mat);
      flame.rotation.x = Math.PI / 2;
      flame.position.set(0, 0, 2.2);
      flame.renderOrder = 2;
      // Engine FX live under the hull so they follow rolls and banking.
      this.fxGroup.add(flame);
      this.engineTrails.push(flame);

      const glowMat = new THREE.SpriteMaterial({
        map: this.glowTexture,
        color: this.shipDef.accent,
        transparent: true,
        opacity: 0.7,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const glow = new THREE.Sprite(glowMat);
      glow.position.set(0, 0, 2.05);
      glow.scale.setScalar(1.9);
      this.fxGroup.add(glow);
      this.engineGlows.push(glow);
      this.engineGlowMats.push(glowMat);
    }

    // Navigation beacons on the wingtips: red to port, green to starboard.
    const tipX = this.shipDef.id === 'lancer' ? 2.86 : this.shipDef.id === 'bulwark' ? 3.82 : 3.42;
    const tipY = this.shipDef.id === 'lancer' ? 0.2 : this.shipDef.id === 'bulwark' ? 0.3 : 0.1;
    const tipZ = this.shipDef.id === 'lancer' ? 1.2 : 1.15;
    for (let i = 0; i < 2; i++) {
      const navMat = new THREE.SpriteMaterial({
        map: this.glowTexture,
        color: i === 0 ? 0xff4d6d : 0x7cffb2,
        transparent: true,
        opacity: 0.8,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const nav = new THREE.Sprite(navMat);
      nav.position.set(
        (i === 0 ? -1 : 1) * tipX * this.shipDef.scale,
        tipY * this.shipDef.scale,
        tipZ * this.shipDef.scale,
      );
      nav.scale.setScalar(0.7 * this.shipDef.scale);
      this.fxGroup.add(nav);
      this.navLights.push(nav);
      this.navLightMats.push(navMat);
    }
    this.syncEngineAnchors();
    this.syncNavLights();

    const muzzleMat = new THREE.SpriteMaterial({
      map: this.glowTexture,
      color: 0xbdf6ff,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.muzzleFlash = new THREE.Sprite(muzzleMat);
    this.muzzleFlash.position.set(0, 0.04, -3.3);
    this.muzzleFlash.scale.setScalar(2.4);
    this.fxGroup.add(this.muzzleFlash);
    this.buildThrusterParticles();
    this.recolorEngine();
  }

  /**
   * GPU-batched exhaust and boost sparks from three.quarks. Four emitters at
   * most (the heavy hull), with deterministic emission * lifetime budgets:
   * flames <= 64 and sparks <= 26 particles per engine, about 360 total.
   */
  private buildThrusterParticles(): void {
    const material = new THREE.MeshBasicMaterial({
      map: this.glowTexture,
      color: this.shipDef.accent,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
      side: THREE.DoubleSide,
    });
    this.engineSparkMat = material;
    const batch = new BatchedRenderer();
    batch.renderOrder = 3;
    batch.visible = false;
    this.scene.add(batch);
    this.particleBatch = batch;

    for (let i = 0; i < 4; i++) {
      const coreEmission = new ConstantValue(24);
      const coreSpeed = new IntervalValue(5, 9);
      const coreSize = new IntervalValue(0.32, 0.56);
      const core = new ParticleSystem({
        duration: 1,
        looping: true,
        shape: new ConeEmitter({ radius: 0.07, angle: 0.16, thickness: 1 }),
        startLife: new IntervalValue(0.15, 0.3),
        startSpeed: coreSpeed,
        startSize: coreSize,
        startColor: new ConstantColor(new Vector4(1, 1, 1, 1)),
        emissionOverTime: coreEmission,
        worldSpace: true,
        material,
        renderMode: RenderMode.BillBoard,
        behaviors: [
          new SizeOverLife(new PiecewiseBezier([[new Bezier(0.92, 0.76, 0.34, 0), 0]])),
        ],
      });
      core.emitter.renderOrder = 3;
      core.play();
      this.fxGroup.add(core.emitter);
      batch.addSystem(core);
      this.thrusterFx.push({ system: core, emission: coreEmission, speed: coreSpeed, size: coreSize });

      const sparkEmission = new ConstantValue(3);
      const sparkSpeed = new IntervalValue(9, 15);
      const sparkSize = new IntervalValue(0.09, 0.17);
      const sparks = new ParticleSystem({
        duration: 1,
        looping: true,
        shape: new ConeEmitter({ radius: 0.1, angle: 0.55, thickness: 1 }),
        startLife: new IntervalValue(0.22, 0.42),
        startSpeed: sparkSpeed,
        startSize: sparkSize,
        startColor: new ConstantColor(new Vector4(1, 1, 1, 1)),
        emissionOverTime: sparkEmission,
        worldSpace: true,
        material,
        renderMode: RenderMode.StretchedBillBoard,
        behaviors: [
          new SizeOverLife(new PiecewiseBezier([[new Bezier(1, 0.8, 0.28, 0), 0]])),
        ],
      });
      sparks.emitter.renderOrder = 3;
      sparks.play();
      this.fxGroup.add(sparks.emitter);
      batch.addSystem(sparks);
      this.sparkFx.push({ system: sparks, emission: sparkEmission, speed: sparkSpeed, size: sparkSize });
    }
    this.syncThrusterAnchors();
  }

  private syncThrusterAnchors(): void {
    const anchors = engineAnchors(this.shipDef);
    const scale = this.shipDef.scale;
    for (const list of [this.thrusterFx, this.sparkFx]) {
      for (let i = 0; i < list.length; i++) {
        const emitter = list[i].system.emitter;
        const anchor = anchors[i];
        if (!anchor) {
          emitter.visible = false;
          continue;
        }
        emitter.visible = true;
        emitter.position.set(anchor.x * scale, anchor.y * scale, anchor.z * scale);
      }
    }
  }

  /** Matches the exhaust flames to the active hull's nozzles. */
  private syncEngineAnchors(): void {
    const anchors = engineAnchors(this.shipDef);
    const scale = this.shipDef.scale;
    for (let i = 0; i < this.engineTrails.length; i++) {
      const flame = this.engineTrails[i];
      const glow = this.engineGlows[i];
      const anchor = anchors[i];
      const used = Boolean(anchor);
      flame.visible = used;
      glow.visible = used;
      if (!anchor) continue;
      const x = anchor.x * scale;
      const y = anchor.y * scale;
      const z = anchor.z * scale;
      const radiusScale = (anchor.radius / 0.27) * scale;
      flame.position.set(x, y, z);
      flame.userData.baseZ = z;
      flame.userData.radiusScale = radiusScale;
      glow.position.set(x, y, z - 0.18 * scale);
      glow.userData.baseScale = 1.35 + anchor.radius * 2.2;
    }
    this.syncThrusterAnchors();
  }

  /** Rewrites the wingtip beacon transforms when the hull changes. */
  private syncNavLights(): void {
    const tipX = this.shipDef.id === 'lancer' ? 2.86 : this.shipDef.id === 'bulwark' ? 3.82 : 3.42;
    const tipY = this.shipDef.id === 'lancer' ? 0.2 : this.shipDef.id === 'bulwark' ? 0.3 : 0.1;
    const tipZ = this.shipDef.id === 'lancer' ? 1.2 : 1.15;
    for (let i = 0; i < this.navLights.length; i++) {
      this.navLights[i].position.set(
        (i === 0 ? -1 : 1) * tipX * this.shipDef.scale,
        tipY * this.shipDef.scale,
        tipZ * this.shipDef.scale,
      );
    }
  }

  private recolorEngine(): void {
    this.engineMat?.color.setHex(this.shipDef.accent).multiplyScalar(0.62);
    this.engineSparkMat?.color.setHex(this.shipDef.accent);
    for (const mat of this.engineGlowMats) mat.color.setHex(this.shipDef.accent);
    this.shipLight.color.setHex(this.shipDef.accent);
  }

  private updateEngineFx(dt: number): void {
    if (!this.engineMat) return;
    // Cockpit view hides the whole fighter, so its exhaust, nav lights and
    // muzzle sprite are already clipped: skip every visual write this frame.
    if (!this.ship.visible) return;
    const speed = this.mode === 'rail' ? 1 : Math.min(1.8, Math.abs(this.flightSpeed) / 42);
    const menu = this.status === 'menu';
    const active = this.status === 'playing';
    const power = menu ? 0.4 : active ? (this.boosting ? 1.8 : 0.9 + speed * 0.35) : 0.2;
    const t = this.time;
    const turb = Math.sin(t * 21) * 0.12 + Math.sin(t * 37 + 1) * 0.08 + Math.sin(t * 13) * 0.05;
    const baseLen = 0.7 + power * 1.7;
    const len = baseLen * (1 + turb * power);
    const accent = this.shipDef.accent;
    this.engineMat.opacity = menu ? 0 : Math.min(0.95, 0.3 + power * 0.45);
    // Mutate the existing generators instead of allocating new systems in the
    // frame loop. This keeps particle counts bounded and the GC quiet.
    const exhaustPower = menu || !active ? 0 : power;
    for (const fx of this.thrusterFx) {
      fx.emission.value = menu ? 0 : active ? 60 + exhaustPower * 42 : 0;
      fx.speed.a = 4.4 + exhaustPower * 1.8;
      fx.speed.b = 7.2 + exhaustPower * 3.1;
      fx.size.a = 0.28 + exhaustPower * 0.08;
      fx.size.b = 0.48 + exhaustPower * 0.13;
    }
    for (const fx of this.sparkFx) {
      fx.emission.value = menu ? 0 : active ? (this.boosting ? 26 : 5) : 0;
      fx.speed.a = 8 + exhaustPower * 2.4;
      fx.speed.b = 13 + exhaustPower * 4.2;
      fx.size.a = 0.08 + exhaustPower * 0.025;
      fx.size.b = 0.15 + exhaustPower * 0.04;
    }
    for (const flame of this.engineTrails) {
      if (!flame.visible) continue;
      const rs = (flame.userData.radiusScale as number | undefined) ?? 1;
      const thickness =
        (1 + power * 0.14 + Math.sin(t * 23 + flame.position.x) * 0.1 * power) * rs;
      flame.scale.set(thickness, len, thickness);
      flame.position.z = ((flame.userData.baseZ as number | undefined) ?? 2.2) + len / 2;
      const flameMat = flame.material as THREE.MeshBasicMaterial;
      flameMat.color.setHex(accent);
      flameMat.opacity = menu ? 0 : Math.min(0.95, 0.45 + power * 0.35);
    }

    const pulse = 0.75 + Math.sin(t * (this.boosting ? 28 : 10)) * 0.14;
    for (let i = 0; i < this.engineGlows.length; i++) {
      const glow = this.engineGlows[i];
      if (!glow.visible) continue;
      const base = (glow.userData.baseScale as number | undefined) ?? 1.9;
      const size = menu ? base * 0.32 : (base + power * 0.6) * pulse;
      glow.scale.setScalar(size);
      this.engineGlowMats[i].color.setHex(accent);
      this.engineGlowMats[i].opacity = menu ? 0 : active ? Math.min(0.95, 0.5 + power * 0.3) : 0.15;
    }
    for (let i = 0; i < this.navLights.length; i++) {
      const nav = this.navLights[i];
      const mat = this.navLightMats[i];
      const blink = 0.35 + Math.max(0, Math.sin(t * 3.1 + i * Math.PI)) * 0.65;
      mat.opacity = blink;
      nav.scale.setScalar((0.55 + blink * 0.35) * this.shipDef.scale);
    }
    if (this.muzzleFlash) {
      const firing = active && (this.laserHeld || this.touchFiring) && !this.overheated;
      const mat = this.muzzleFlash.material as THREE.SpriteMaterial;
      mat.opacity = firing ? 0.55 + Math.random() * 0.35 : 0;
      this.muzzleFlash.scale.setScalar(2 + (firing ? Math.random() * 0.8 : 0));
    }
  }

  private updateAtmosphere(dt: number): void {
    const ship = this.ship;
    this.shipLight.position.set(ship.position.x, ship.position.y + 4.5, ship.position.z + 7);
    const accent = this.atmosphere.accentOffset;
    this.themeAccent.position.set(
      ship.position.x + accent[0],
      ship.position.y + accent[1],
      ship.position.z + accent[2],
    );

    // Asteroid chunks are cheap, but anything far ahead or already passed is
    // removed from the draw list until the ship comes back into range.
    for (const cull of this.cullGroups) {
      const ahead = ship.position.z - cull.z;
      cull.group.visible = ahead < 1080 && ahead > -260;
    }

    // Shared scrolling magma maps only update offsets, never new textures.
    if (this.level.theme === 'lava' || this.level.theme === 'acid') {
      const flow = this.flowMap;
      flow.offset.y = (this.time * 0.035) % 1;
      flow.offset.x = Math.sin(this.time * 0.12) * 0.035;
      const pulse = 0.72 + Math.sin(this.time * 1.4) * 0.16;
      for (const mat of this.lavaMats) mat.emissiveIntensity = pulse;
    }

    const forward = this.mode === 'rail' ? 1 : Math.min(2.2, Math.abs(this.flightSpeed) / 28 + 0.25);
    const pace = (this.boosting ? 2.4 : 1) * (this.status === 'playing' ? 1 : 0.22);

    if (this.dust) {
      this.dust.position.set(ship.position.x, ship.position.y, ship.position.z);
      const pos = this.dustPositions;
      if (pos) {
        const step = dt * 34 * forward * pace;
        for (let i = 2; i < pos.length; i += 3) {
          pos[i] += step;
          if (pos[i] > 24) {
            pos[i] -= 236;
            pos[i - 2] = (Math.random() * 2 - 1) * 95;
            pos[i - 1] = (Math.random() * 2 - 1) * 52;
          }
        }
        const attr = this.dust.geometry.getAttribute('position') as THREE.BufferAttribute;
        attr.needsUpdate = true;
      }
      (this.dust.material as THREE.PointsMaterial).opacity = this.quality === 'low' ? 0 : 0.4 + (this.boosting ? 0.28 : 0);
    }

    if (this.lavaSky) {
      // The ash sky follows the camera so the volcano sector never opens onto
      // empty space, while staying behind every peak and the canyon walls.
      this.lavaSky.position.set(this.camera.position.x, 0, this.camera.position.z);
      this.lavaSky.visible = this.mode === 'rail';
    }

    if (this.iceSky) {
      // Sky layer follows the ship so the planet and auroras stay on the horizon.
      this.iceSky.position.set(this.camera.position.x, 0, this.camera.position.z);
      for (let i = 0; i < this.auroraMeshes.length; i++) {
        const mesh = this.auroraMeshes[i];
        const mat = mesh.material as THREE.MeshBasicMaterial;
        const base = (mesh.userData.baseOpacity as number) ?? 0.2;
        mat.opacity = base * (0.7 + Math.sin(this.time * 0.28 + i * 1.9) * 0.3);
        mesh.position.x = ((mesh.userData.baseX as number) ?? 0) + Math.sin(this.time * 0.035 + i * 2.3) * 80;
      }
    }

    if (this.snow) {
      this.snow.position.set(ship.position.x, ship.position.y, ship.position.z);
      const pos = this.snowPositions;
      if (pos) {
        const step = dt * 48 * forward * pace;
        const drift = Math.sin(this.time * 0.8) * 6 + 3;
        for (let i = 0; i < pos.length; i += 3) {
          pos[i] += drift * dt;
          pos[i + 1] -= (4 + (i % 7)) * dt;
          pos[i + 2] += step;
          if (pos[i + 2] > 45) {
            pos[i + 2] -= 330;
            pos[i] = (Math.random() * 2 - 1) * 110;
            pos[i + 1] = (Math.random() * 2 - 1) * 60;
          }
          if (pos[i] > 110) pos[i] -= 220;
          if (pos[i] < -110) pos[i] += 220;
          if (pos[i + 1] < -60) pos[i + 1] += 120;
        }
        const attr = this.snow.geometry.getAttribute('position') as THREE.BufferAttribute;
        attr.needsUpdate = true;
      }
      this.snow.visible = this.quality !== 'low';
      (this.snow.material as THREE.PointsMaterial).opacity = this.quality === 'low' ? 0 : 0.85;
    }

    if (this.speedLines) {
      const visible = this.status === 'playing' && (this.boosting || this.mode === 'rail');
      this.speedLines.visible = visible && this.quality !== 'low';
      if (visible) {
        this.speedLines.position.copy(ship.position);
        this.speedLines.quaternion.copy(this.camera.quaternion);
        const pos = this.speedLinePositions;
        if (pos) {
          const step = dt * (this.boosting ? 185 : 95);
          for (let i = 0; i < pos.length; i += 3) {
            pos[i + 2] += step;
            if (pos[i + 2] > 12) {
              pos[i + 2] -= 140;
            }
          }
          const attr = this.speedLines.geometry.getAttribute('position') as THREE.BufferAttribute;
          attr.needsUpdate = true;
        }
        const mat = this.speedLines.material as THREE.LineBasicMaterial;
        mat.opacity = this.boosting ? 0.5 : this.mode === 'rail' ? 0.12 : 0;
      }
    }

    for (const sprite of this.nebulaSprites) {
      const mat = sprite.material as THREE.SpriteMaterial;
      mat.rotation += (sprite.userData.spin as number) * dt;
    }
  }

  private clearShowcase(): void {
    if (!this.showcase) return;
    const group = this.showcase;
    this.world.remove(group);
    group.traverse((obj) => {
      if ((obj as THREE.Sprite).isSprite) {
        (obj as THREE.Sprite).material.dispose();
        return;
      }
      const mesh = obj as THREE.Mesh;
      mesh.geometry?.dispose();
      const mat = mesh.material;
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
      else mat?.dispose();
    });
    this.showcase = null;
    this.showcaseSpin = [];
  }

  /**
   * The menu diorama: a theme-aware hangar bay that orbits the hero ship.
   * Rebuilt whenever the player previews another sector or hull.
   */
  private buildShowcase(): void {
    this.clearShowcase();
    const group = new THREE.Group();
    const rng = mulberry32(0xbeef);
    const p = this.level.palette;
    const theme = this.level.theme;
    const ringColors =
      theme === 'ice'
        ? [0x9be7ff, 0x7dd3fc, 0x67e8f9]
        : theme === 'lava'
          ? [0xff8a3d, 0xffb347, 0xff5a00]
          : theme === 'acid'
            ? [0x9dff4d, 0x5cff2e, 0xd7ff8a]
            : theme === 'city'
              ? [0xff3fb4, 0x67e8f9, 0xa78bfa]
              : [0x67e8f9, 0xffa94d, 0x67e8f9];

    for (let i = 0; i < 3; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: ringColors[i],
        transparent: true,
        opacity: i === 1 ? 0.14 : 0.22,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const ring = new THREE.Mesh(new THREE.TorusGeometry(5.4 + i * 1.9, 0.03 + i * 0.008, 4, 60), mat);
      ring.rotation.set(Math.PI / 2 + (rng() - 0.5) * 0.8, rng() * 0.9, rng() * 0.5);
      ring.position.set(0, 0.4 + i * 0.3, -4.2 - i * 1.6);
      group.add(ring);
      this.showcaseSpin.push(ring);
    }

    // Holographic landing pad under the hull.
    const padMat = new THREE.MeshBasicMaterial({
      color: p.ring,
      transparent: true,
      opacity: 0.16,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const pad = new THREE.Mesh(new THREE.TorusGeometry(4.4, 0.05, 4, 72), padMat);
    pad.rotation.x = Math.PI / 2;
    pad.position.set(0, -2.1, 0.4);
    group.add(pad);

    if (theme === 'city') {
      const towerMat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(p.city).multiplyScalar(1.5),
        metalness: 0.45,
        roughness: 0.5,
        flatShading: true,
      });
      const signMat = new THREE.MeshBasicMaterial({ color: 0xff3fb4 });
      for (let i = 0; i < 8; i++) {
        const h = 3.5 + rng() * 9;
        const w = 1.1 + rng() * 1.7;
        const tower = new THREE.Mesh(new THREE.BoxGeometry(w, h, w), towerMat);
        const angle = (i / 8) * Math.PI * 2 + rng() * 0.3;
        const radius = 16 + rng() * 7;
        tower.position.set(Math.cos(angle) * radius, -2.4 + h / 2, Math.sin(angle) * radius - 2.5);
        tower.rotation.y = angle;
        group.add(tower);
        const strip = new THREE.Mesh(new THREE.BoxGeometry(w * 0.82, 0.1, 0.1), signMat);
        strip.position.set(tower.position.x, tower.position.y + h * 0.28, tower.position.z + w * 0.52);
        strip.rotation.y = angle;
        group.add(strip);
      }
    } else if (theme === 'ice') {
      const iceMat = new THREE.MeshPhysicalMaterial({
        color: 0x9bcddc,
        emissive: 0x0a2632,
        emissiveIntensity: 0.2,
        roughness: 0.48,
        metalness: 0,
        ior: 1.31,
        clearcoat: 0.3,
        clearcoatRoughness: 0.44,
        flatShading: true,
      });
      for (let i = 0; i < 10; i++) {
        const shard = new THREE.Mesh(new THREE.OctahedronGeometry(0.28 + rng() * 0.7, 0), iceMat);
        const angle = rng() * Math.PI * 2;
        const radius = 7.5 + rng() * 6;
        shard.position.set(Math.cos(angle) * radius, -2 + rng() * 6, Math.sin(angle) * radius * 0.8 - 2);
        shard.scale.set(1, 2.4 + rng() * 1.6, 1);
        shard.rotation.set(rng() * 0.5, rng() * Math.PI, rng() * 0.5);
        shard.userData.spin = 0.18 + rng() * 0.4;
        group.add(shard);
        this.showcaseSpin.push(shard);
      }
    } else {
      const rockMat = new THREE.MeshStandardMaterial({
        color: p.rock,
        emissive: p.rockGlow,
        emissiveIntensity: 0.5,
        roughness: 0.95,
        flatShading: true,
      });
      for (let i = 0; i < 9; i++) {
        const rock = new THREE.Mesh(new THREE.IcosahedronGeometry(0.32 + rng() * 1.05, 1), rockMat);
        const angle = rng() * Math.PI * 2;
        const radius = 7 + rng() * 6;
        rock.position.set(
          Math.cos(angle) * radius,
          -2.2 + rng() * 6,
          Math.sin(angle) * radius * 0.8 - 2.5,
        );
        rock.rotation.set(rng() * Math.PI, rng() * Math.PI, rng() * Math.PI);
        rock.userData.spin = 0.12 + rng() * 0.4;
        group.add(rock);
        this.showcaseSpin.push(rock);
      }

      // Distant ringed planet to give the hangar a horizon.
      const planet = new THREE.Mesh(
        new THREE.IcosahedronGeometry(6.5, 2),
        new THREE.MeshStandardMaterial({
          color: 0x2b3f6b,
          emissive: 0x101c34,
          emissiveIntensity: 0.7,
          roughness: 1,
          flatShading: true,
        }),
      );
      planet.position.set(7.5, 7.5, -27);
      group.add(planet);
      const planetRing = new THREE.Mesh(
        new THREE.TorusGeometry(10, 0.14, 4, 64),
        new THREE.MeshBasicMaterial({
          color: p.ring,
          transparent: true,
          opacity: 0.32,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }),
      );
      planetRing.position.copy(planet.position);
      planetRing.rotation.set(Math.PI / 2.3, 0.4, 0.18);
      group.add(planetRing);
    }

    // Floating motes give the hangar bay atmosphere.
    for (let i = 0; i < 10; i++) {
      const geom = new THREE.IcosahedronGeometry(0.06 + rng() * 0.1, 0);
      const mat = new THREE.MeshBasicMaterial({
        color: rng() < 0.2 ? (this.level.theme === 'acid' ? 0xd7ff8a : 0xffa94d) : p.ring,
        transparent: true,
        opacity: 0.42,
      });
      const mote = new THREE.Mesh(geom, mat);
      const angle = rng() * Math.PI * 2;
      const radius = 6 + rng() * 4.5;
      mote.position.set(Math.cos(angle) * radius, (rng() - 0.5) * 5.5, Math.sin(angle) * radius * 0.6);
      mote.userData.spin = 0.3 + rng() * 0.9;
      group.add(mote);
      this.showcaseSpin.push(mote);
    }

    const glowMat = new THREE.SpriteMaterial({
      map: this.glowTexture,
      color: p.ring,
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: false,
    });
    const glow = new THREE.Sprite(glowMat);
    glow.position.set(0, 0.2, -4);
    glow.scale.set(19, 11, 1);
    group.add(glow);

    this.world.add(group);
    this.showcase = group;
  }

  /**
   * HDR bloom for the neon/emissive art plus FXAA, because the renderer keeps
   * MSAA off. Low quality (and auto on touch devices) skips the composer and
   * renders straight to the canvas to protect the framerate.
   */
  /**
   * A tiny procedural room gives every metallic surface believable reflections
   * without shipping an HDR file. The PMREM target is owned by the game and
   * disposed with the renderer.
   */
  private setupEnvironment(): void {
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const room = new RoomEnvironment();
    this.environmentTarget = pmrem.fromScene(room, 0.035);
    this.scene.environment = this.environmentTarget.texture;
    this.scene.environmentIntensity = 0.72;
    room.dispose();
    pmrem.dispose();
  }

  private setupPostProcessing(): void {
    const composer = new EffectComposer(this.renderer);
    composer.addPass(new RenderPass(this.scene, this.camera));
    const bloom = new UnrealBloomPass(
      new THREE.Vector2(1, 1),
      this.bloomStrength(),
      this.atmosphere.bloomRadius,
      this.atmosphere.bloomThreshold,
    );
    composer.addPass(bloom);
    composer.addPass(new OutputPass());
    composer.addPass(new FXAAPass());
    this.composer = composer;
    this.bloomPass = bloom;
  }

  /**
   * DPR efectivo: respeta el del equipo pero nunca supera el presupuesto de
   * píxeles. En 1080p suele devolver 1 (idéntico a antes); en 4K recorta el
   * despilfarro de fill rate sin tocar la nitidez del primer plano.
   */
  private effectivePixelRatio(): number {
    const dpr = window.devicePixelRatio || 1;
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    const ratioByBudget = Math.sqrt(PIXEL_BUDGET[this.quality] / Math.max(1, w * h));
    const dprCap = this.quality === 'low' ? 1 : 1.5;
    // 0.6 es el suelo: por debajo el upscale se nota en el HUD y en el casco.
    return THREE.MathUtils.clamp(Math.min(dpr, dprCap, ratioByBudget), 0.6, 2);
  }

  private applyQuality(): void {
    const ratio = this.renderRatio();
    this.renderer.setPixelRatio(ratio);
    this.composer?.setPixelRatio(ratio);
    this.postEnabled = this.quality !== 'low' && !(this.isTouch && this.quality !== 'high');
    // Ice no longer uses `transmission`: that feature makes three.js render the
    // whole scene a second time into a refraction buffer every frame, which is
    // what tanked the framerate in the glacier tunnel. The glassy read now
    // comes from clearcoat, IOR and specular highlights with no extra pass.
    if (this.bloomPass) this.bloomPass.strength = this.bloomStrength();
    if (this.dust) this.dust.visible = this.quality !== 'low';
    if (this.speedLines && this.quality === 'low') this.speedLines.visible = false;
    this.resize();
  }

  private spawnPopup(worldPos: THREE.Vector3, text: string, kind: string): void {
    if (this.reducedMotion) return;
    const w = this.container.clientWidth || 1;
    const h = this.container.clientHeight || 1;
    const p = this.tmpC.copy(worldPos).project(this.camera);
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || p.z > 1) return;
    const x = (p.x * 0.5 + 0.5) * w;
    const y = (-p.y * 0.5 + 0.5) * h;
    if (x < -40 || y < -40 || x > w + 40 || y > h + 40) return;
    while (this.popupLayer.childElementCount > 9) this.popupLayer.firstElementChild?.remove();
    const el = document.createElement('div');
    el.className = `ab-popup ab-popup--${kind}`;
    el.textContent = text;
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
    this.popupLayer.appendChild(el);
    window.setTimeout(() => el.remove(), 1000);
  }

  private pulseHitmarker(): void {
    this.hitmarkerTimer = 0.14;
    this.hitMarkerEl.classList.add('is-on');
  }

  /** Shared, long-lived GPU resources owned by the game instance. */
  private disposeSharedResources(): void {
    for (const geo of [
      this.geoRing,
      this.geoDrone,
      this.geoDroneHalo,
      this.geoBolt,
      this.geoTracer,
      this.geoMissile,
      this.geoMissileFin,
      this.geoSpark,
      this.geoShock,
      this.geoIce,
      this.geoIceCliff,
      this.geoIceColumn,
      this.geoIceShard,
      this.geoIceBox,
      this.geoBeam,
      this.geoDome,
      this.geoDomeWire,
      this.geoHealRing,
      this.geoBossRock,
      this.geoBossShard,
      this.geoBossPlate,
      this.geoBossRing,
    ]) {
      geo.dispose();
    }
    // Drone airframes: one baked template per sector visited this session.
    for (const template of this.droneTemplates.values()) {
      template.hull.dispose();
      template.plate.dispose();
      template.glow.dispose();
      template.eye.dispose();
      template.hullMat.dispose();
      template.plateMat.dispose();
      template.glowMat.dispose();
      template.eyeMat.dispose();
    }
    this.droneTemplates.clear();
    this.geoHazardOrb.dispose();
    this.geoHazardShard.dispose();
    this.geoHazardSlab.dispose();
    for (const mat of [
      this.matAsteroid,
      this.matRing,
      this.matRingHalo,
      this.matHazard,
      this.matHazardGlow,
      this.matEnemyBolt,
      this.matTracer,
      this.matDome,
      this.matDomeWire,
      this.matBossCore,
      this.matBossShell,
      this.matBeam,
      this.matMissile,
      this.matMissileGlow,
      this.matHealRing,
      this.matIce,
      this.matIceCliff,
      this.matIceCap,
      this.matIceAura,
      this.matBossRock,
      this.matBossMetal,
      this.matBossIce,
      this.matBossGlow,
      this.matBossHolo,
      this.matBossAura,
      this.matBossGold,
      this.sparkMats.cyan,
      this.sparkMats.orange,
      this.sparkMats.red,
      this.sparkMats.acid,
    ]) {
      mat.dispose();
    }
  }

  private spawnShockwave(pos: THREE.Vector3, color: number, size = 1): void {
    const mat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(this.geoShock, mat);
    mesh.position.copy(pos);
    mesh.scale.setScalar(size);
    this.world.add(mesh);
    this.shockwaves.push({ mesh, life: 0.55, maxLife: 0.55 });
  }

  private updateShockwaves(dt: number): void {
    for (let i = this.shockwaves.length - 1; i >= 0; i--) {
      const wave = this.shockwaves[i];
      wave.life -= dt;
      const t = 1 - Math.max(0, wave.life) / wave.maxLife;
      wave.mesh.scale.setScalar(0.8 + t * 6);
      wave.mesh.quaternion.copy(this.camera.quaternion);
      (wave.mesh.material as THREE.MeshBasicMaterial).opacity = Math.max(0, 0.8 * (1 - t));
      if (wave.life <= 0) {
        this.world.remove(wave.mesh);
        (wave.mesh.material as THREE.MeshBasicMaterial).dispose();
        this.shockwaves.splice(i, 1);
      }
    }
  }

  private findLockTarget(): Target | null {
    const w = this.container.clientWidth || 1;
    const h = this.container.clientHeight || 1;
    let best: Target | null = null;
    let bestDistance = 132;
    for (const target of this.enemyTargets()) {
      target.getPosition(this.tmpA);
      const dist = this.tmpA.distanceTo(this.camera.position);
      if (dist > 360) continue;
      const p = this.tmpB.copy(this.tmpA).project(this.camera);
      if (p.z > 1 || p.z < -1) continue;
      const x = (p.x * 0.5 + 0.5) * w;
      const y = (-p.y * 0.5 + 0.5) * h;
      const screenDist = Math.hypot(x - this.reticle.x, y - this.reticle.y);
      if (screenDist < bestDistance) {
        bestDistance = screenDist;
        best = target;
      }
    }
    return best;
  }

  /** Removes the current hull; cached glTF groups are kept for later previews. */
  private clearShipModel(): void {
    for (const child of [...this.rollGroup.children]) {
      if (child === this.fxGroup) continue;
      if (!child.userData.shared) {
        child.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          mesh.geometry?.dispose();
          const mat = mesh.material;
          if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
          else mat?.dispose();
        });
      }
      this.rollGroup.remove(child);
    }
  }

  private installShipModel(): void {
    this.clearShipModel();
    // A custom blueprint adds its modules on top of the stock template mesh.
    this.rollGroup.add(
      this.customBlueprint
        ? buildCustomShipModel(this.customBlueprint, this.shipDef)
        : buildShipModel(this.shipDef),
    );
    this.scene.add(this.ship);
    this.recolorEngine();
    this.syncEngineAnchors();
    this.syncNavLights();
  }

  private applyPalette(): void {
    const p = this.level.palette;
    const preset = atmosphereFor(this.level.theme);
    this.atmosphere = preset;
    this.renderer.toneMappingExposure = preset.exposure;
    (this.scene.background as THREE.Color).setHex(preset.background);
    const fog = this.scene.fog as THREE.FogExp2;
    fog.color.setHex(preset.fogColor);
    fog.density = preset.fogDensity;

    this.scene.environmentIntensity = preset.environmentIntensity;
    this.sun.color.setHex(preset.sunColor);
    this.sun.intensity = preset.sunIntensity;
    this.sun.position.set(...preset.sunPosition);
    this.ambient.color.setHex(preset.ambientColor);
    this.ambient.intensity = preset.ambientIntensity;
    this.hemi.color.setHex(preset.hemiSky);
    this.hemi.groundColor.setHex(preset.hemiGround);
    this.hemi.intensity = preset.hemiIntensity;

    this.themeRim.color.setHex(preset.rimColor);
    this.themeRim.intensity = preset.rimIntensity;
    this.themeRim.position.set(...preset.rimPosition);
    this.themeAccent.color.setHex(preset.accentColor);
    this.themeAccent.intensity = preset.accentIntensity;
    this.themeAccent.distance = preset.accentDistance;

    this.cityFill.visible = this.level.theme === 'city';
    if (this.bloomPass) {
      this.bloomPass.threshold = preset.bloomThreshold;
      this.bloomPass.radius = preset.bloomRadius;
      this.bloomPass.strength = this.bloomStrength();
    }
    // A volcanic or toxic sky is ash and smoke, never open space.
    const daylight = this.level.theme === 'ruins';
    const ashSky = this.level.theme === 'lava' || this.level.theme === 'acid';
    if (this.stars) this.stars.visible = !ashSky && !daylight;
    this.nebulaGroup.visible = !ashSky && !daylight;
    // Asteroids read as neutral basalt in every sector. Their brightness still
    // follows the sector, but the albedo no longer carries blue/purple/red tint.
    const rockHsl = { h: 0, s: 0, l: 0 };
    new THREE.Color(p.rock).getHSL(rockHsl);
    if (this.level.theme === 'acid') {
      // The basin's basalt is stained by the rivers: green-black rock with a
      // faint toxic glow instead of neutral grey.
      this.matAsteroid.color.setHex(0x2c3d28);
      this.matAsteroid.emissive.setHex(0x12370f);
      this.matAsteroid.emissiveIntensity = 0.45;
    } else {
      this.matAsteroid.color.setHSL(0.58, 0.02, THREE.MathUtils.clamp(rockHsl.l * 1.55, 0.32, 0.7));
      this.matAsteroid.emissive.setRGB(0.01, 0.011, 0.013);
      this.matAsteroid.emissiveIntensity = 0.22;
    }
    this.matRing.color.setHex(p.ring);
    this.matRing.emissive.setHex(p.ringGlow);
    this.matRingHalo.color.setHex(p.ring);
    // Every sector drops its own debris: the same mesh is tinted to match.
    const hazard = this.hazardProfile();
    this.matHazard.color.setHex(hazard.color);
    this.matHazard.emissive.setHex(hazard.emissive);
    this.matHazard.emissiveIntensity = this.level.theme === 'ice' ? 1.35 : 2.1;
    this.matHazardGlow.color.setHex(hazard.glow);
    // Drone volleys carry the sector colour too (icy blue, toxic green, ember).
    this.matEnemyBolt.color.setHex(hazard.glow);
    const acid = this.level.theme === 'acid';
    this.matBossCore.color.setHex(acid ? 0xc4ff8a : 0xffb066);
    this.matBossCore.emissive.set(acid ? 0x39ff14 : 0xff6a00);
    this.matDome.emissive.setHex(this.level.theme === 'city' ? 0x160b2e : 0x0a1a2e);
    this.matDomeWire.color.setHex(0x1e3a5f);
    // Clase de tema para dar más contraste al reticle según el sector (ej. hielo).
    this.container.classList.remove(
      'ab-theme-ice',
      'ab-theme-city',
      'ab-theme-asteroids',
      'ab-theme-ruins',
      'ab-theme-lava',
      'ab-theme-acid',
    );
    this.container.classList.add(`ab-theme-${this.level.theme}`);
    // Ancients carved their guardians from the same rock as the city.
    this.matBossMetal.color.setHex(
      this.level.theme === 'ruins' ? 0xb98a58 : this.level.theme === 'acid' ? 0x27362a : 0x232b3d,
    );
    this.matBossMetal.metalness = this.level.theme === 'ruins' ? 0.12 : 0.72;
    this.matBossMetal.roughness = this.level.theme === 'ruins' ? 0.9 : 0.38;
    // Toxic boss plating: dark basalt with a green corrosion glow.
    this.matBossRock.color.setHex(this.level.theme === 'acid' ? 0x2c3d28 : 0x505765);
    this.matBossRock.emissive.setHex(this.level.theme === 'acid' ? 0x12370f : 0x0d1119);
    this.matBossRock.emissiveIntensity = this.level.theme === 'acid' ? 0.5 : 0.35;
  }

  private disposeWorldChildren(): void {
    this.disposeBossGate();
    for (const child of [...this.world.children]) {
      child.traverse((obj) => {
        const instanced = obj as THREE.InstancedMesh;
        if (instanced.isInstancedMesh) instanced.dispose();
        if (!child.userData.disposeOnReset) return;
        const mesh = obj as THREE.Mesh;
        if (!mesh.userData.keepGeo) mesh.geometry?.dispose();
        if (!mesh.userData.keepMat) {
          const mat = mesh.material;
          if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
          else mat?.dispose();
        }
      });
      this.world.remove(child);
    }
  }

  private resetWorld(): void {
    this.breachIntro = null;
    this.clearShowcase();
    this.clearHazards();
    this.hazardTimer = 3.5 / (this.level.hazardScale ?? 1);
    this.disposeWorldChildren();
    this.railShell = null;
    this.cullGroups = [];
    this.trailTrims = [];
    this.lavaMats = [];
    for (const missile of this.missiles) this.world.remove(missile.mesh);
    for (const wave of this.shockwaves) {
      this.world.remove(wave.mesh);
      (wave.mesh.material as THREE.MeshBasicMaterial).dispose();
    }
    this.missiles = [];
    this.shockwaves = [];
    this.rocks = [];
    this.rings = [];
    this.drones = [];
    this.bolts = [];
    this.tracers = [];
    this.particles = [];
    this.popupLayer.replaceChildren();
    this.locked = false;
    this.lockTarget = null;
    this.hover = false;
    this.bossGroup = null;
    this.bossTarget = null;
    this.bossAlive = false;
    this.bossHp = 0;
    this.bossPhase = 1;
    this.bossBurst = 2.5;
    this.bossRadial = 5;
    this.bossTelegraph = 0;
    this.bossPendingRadial = false;
    this.bossExposed = 0;
    this.bossSpawned = 0;
    this.healRings = [];
    this.healTimer = 0;
    this.finaleDomes = [];
    this.beamPivot = null;
    this.beamMesh = null;
    this.bossLight = null;
    this.bossDying = false;
    this.bossDeathTimer = 0;
    this.bossDeathNext = 0;
    this.bossDeathParts = [];
    this.clearBossDeathFx();
    this.victoryStarted = false;
    this.victoryTimer = 0;
    this.victorySpeed = 0;
    this.victoryTrailTimer = 0;
    this.clearVictoryTrail();
    this.bossIndex = 0;
    this.arenaObjects = [];
    this.iceSky = null;
    this.lavaSky = null;
    this.iceCavern = null;
    this.auroraMeshes = [];
    this.snow = null;
    this.snowPositions = null;
    this.heat = 0;
    this.overheated = false;
  }

  // ------------------------------------------------------------------- level

  private buildRail(): void {
    const mix = this.level.daily?.mix ?? [this.level.theme];
    this.buildRailSegment(-80, this.railEnd, 0);
    if (mix.includes('ice')) this.buildSnow();
    if (mix.includes('lava') || mix.includes('acid')) this.buildLavaSky();
    if (mix.includes('ruins')) this.buildOasisSky();
  }

  /** One rail stretch between two bosses. Later segments are denser and tougher. */
  private buildRailSegment(fromZ: number, toZ: number, stage: number): void {
    this.disposeBossGate();
    // Daily Game: cada tramo se construye con uno de los dos biomas del día.
    const mix = this.level.daily?.mix;
    this.segmentTheme = mix ? mix[stage % mix.length] : null;
    const theme = this.buildTheme();
    const rng = mulberry32((this.seed ^ Math.imul(stage + 1, 0x9e3779b9)) >>> 0);
    if (this.level.tutorial) {
      this.buildTutorialRange(rng, fromZ, toZ);
      this.segmentTheme = null;
      this.buildBossGate(toZ, 0);
      return;
    }
    if (theme === 'city') this.buildCity(rng, fromZ + 20, toZ - 260, -58 - stage * 0.04);
    if (theme === 'ruins') this.buildOasis(rng, fromZ + 20, toZ - 260, -26 - stage * 0.04);
    const droneHp = 3 + Math.floor(stage / 2);

    let z = fromZ;
    while (z > toZ + 60) {
      z -= (24 + rng() * 30) / ((1 + stage * 0.1) * (this.level.densityScale ?? 1));
      const roll = rng();
      if (theme === 'city') {
        if (roll < 0.4) this.addRing(rng, z);
        else if (roll < 0.8) {
          this.addDrone(rng, z, droneHp);
          if (rng() > 0.6) this.addDrone(rng, z - 26, droneHp);
        }
        continue;
      }
      if (theme === 'lava' || theme === 'acid') {
        if (roll < 0.36) {
          this.addRock(rng, z);
        } else if (roll < 0.46) {
          this.addRock(rng, z - 14);
          this.addRock(rng, z + 10);
        } else if (roll < 0.84) {
          this.addRing(rng, z);
        } else {
          this.addDrone(rng, z, droneHp);
          if (rng() > 0.55) this.addDrone(rng, z - 22, droneHp);
        }
        continue;
      }
      if (theme === 'ruins') {
        if (roll < 0.24) {
          this.addRock(rng, z);
          if (rng() > 0.6) this.addRock(rng, z - 16);
        } else if (roll < 0.82) {
          this.addRing(rng, z);
        } else {
          this.addDrone(rng, z, droneHp);
          if (rng() > 0.6) this.addDrone(rng, z - 22, droneHp);
        }
        continue;
      }
      if (theme === 'ice') {
        if (roll < 0.32) {
          this.addRock(rng, z);
        } else if (roll < 0.52) {
          this.addIceCluster(rng, z);
        } else if (roll < 0.58) {
          this.addRock(rng, z - 14);
          this.addRock(rng, z + 10);
        } else if (roll < 0.84) {
          this.addRing(rng, z);
        } else {
          this.addDrone(rng, z, droneHp);
          if (rng() > 0.55) this.addDrone(rng, z - 22, droneHp);
        }
        continue;
      }
      if (roll < 0.46) {
        this.addRock(rng, z);
      } else if (roll < 0.64) {
        this.addRock(rng, z - 14);
        this.addRock(rng, z + 10);
      } else if (roll < 0.85) {
        this.addRing(rng, z);
      } else {
        this.addDrone(rng, z, droneHp);
        if (rng() > 0.55) this.addDrone(rng, z - 22, droneHp);
      }
    }
    this.buildSegmentDecor(rng, fromZ, toZ, stage);
    this.segmentTheme = null;
    this.buildBossGate(toZ, stage);
  }

  /**
   * Training range: a flat corridor with a single ground grid, a line of rings
   * and a few harmless targets. No asteroids or scenery, so every lesson is
   * readable at a glance.
   */
  private buildTutorialRange(rng: () => number, fromZ: number, toZ: number): void {
    const span = Math.abs(fromZ - toZ);
    const midZ = (fromZ + toZ) / 2;
    this.buildCorridorBeacons(fromZ, toZ);

    const grid = new THREE.GridHelper(120, 24, 0x22d3ee, 0x0e7490);
    grid.position.set(0, -12, midZ);
    grid.scale.z = Math.max(1, span / 120);
    const gridMat = grid.material as THREE.LineBasicMaterial;
    gridMat.transparent = true;
    gridMat.opacity = 0.3;
    gridMat.depthWrite = false;
    grid.userData.disposeOnReset = true;
    this.world.add(grid);

    for (const z of [-200, -370, -540, -720, -900, -1080]) this.addRing(rng, z);
    this.addDrone(rng, -300, 2);
    this.addDrone(rng, -640, 2);
    this.addDrone(rng, -1000, 2);
  }

  /** Edge lights along the flight corridor: instant speed and depth cues. */
  private buildCorridorBeacons(fromZ: number, toZ: number): void {
    const p = this.level.palette;
    const span = Math.abs(fromZ - toZ);
    const count = Math.max(4, Math.floor(span / 52));
    const theme = this.level.theme;
    const mesh = new THREE.InstancedMesh(
      new THREE.BoxGeometry(0.34, 2.2, 0.34),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(p.ring).multiplyScalar(0.72) }),
      count * 2,
    );
    const dummy = new THREE.Object3D();
    for (let i = 0; i < count; i++) {
      const z = fromZ - ((i + 0.5) / count) * span;
      for (let side = 0; side < 2; side++) {
        const x = (side === 0 ? -1 : 1) * (theme === 'city' ? 12.8 : 14.2);
        const y = theme === 'city' ? 2.5 : -6 + (i % 4) * 2.6;
        dummy.position.set(x, y, z);
        dummy.scale.set(1, theme === 'ice' ? 1.9 : 1, 1);
        dummy.rotation.set(0, 0, 0);
        dummy.updateMatrix();
        mesh.setMatrixAt(i * 2 + side, dummy.matrix);
      }
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.userData.disposeOnReset = true;
    this.world.add(mesh);
  }

  /**
   * Lightweight instanced scenery so every stretch reads as a place:
   * side debris + crystals (space/ice), gantry arches + traffic lanes (city).
   */
  private buildSegmentDecor(rng: () => number, fromZ: number, toZ: number, stage: number): void {
    const p = this.level.palette;
    // El decorado también sigue al bioma del tramo en el reto diario.
    const theme = this.buildTheme();
    const span = Math.abs(fromZ - toZ);
    const midZ = (fromZ + toZ) / 2;
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    void stage;
    this.buildCorridorBeacons(fromZ, toZ);

    if (theme === 'city') {
      // Gantry arches spanning the corridor.
      const archCount = Math.max(2, Math.floor(span / 240));
      const archMat = new THREE.MeshStandardMaterial({
        color: p.city,
        roughness: 0.6,
        metalness: 0.5,
        flatShading: true,
      });
      const arches = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), archMat, archCount * 3);
      for (let i = 0; i < archCount; i++) {
        const z = fromZ - (i + 0.5) * (span / archCount);
        for (let part = 0; part < 3; part++) {
          if (part === 2) dummy.position.set(0, 24, z);
          else dummy.position.set(part === 0 ? -17 : 17, 2, z);
          dummy.scale.set(part === 2 ? 36 : 1.6, part === 2 ? 1.6 : 46, 1.6);
          dummy.rotation.set(0, 0, 0);
          dummy.updateMatrix();
          arches.setMatrixAt(i * 3 + part, dummy.matrix);
        }
      }
      arches.instanceMatrix.needsUpdate = true;
      arches.userData.disposeOnReset = true;
      this.world.add(arches);

      // Emissive caps on the arches + two hover-traffic light lanes.
      const caps = new THREE.InstancedMesh(
        new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshBasicMaterial({ color: 0xffffff }),
        archCount,
      );
      for (let i = 0; i < archCount; i++) {
        dummy.position.set(0, 25.2, fromZ - (i + 0.5) * (span / archCount));
        dummy.scale.set(30, 0.5, 0.5);
        dummy.rotation.set(0, 0, 0);
        dummy.updateMatrix();
        caps.setMatrixAt(i, dummy.matrix);
        caps.setColorAt(i, color.setHex(i % 3 === 0 ? 0xff3fb4 : p.cityGlow));
      }
      caps.instanceMatrix.needsUpdate = true;
      if (caps.instanceColor) caps.instanceColor.needsUpdate = true;
      caps.userData.disposeOnReset = true;
      this.world.add(caps);

      const laneMat = new THREE.MeshBasicMaterial({
        color: p.cityGlow,
        transparent: true,
        opacity: 0.16,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      for (const [x, y] of [[-9, 20], [9, 27]] as const) {
        const lane = new THREE.Mesh(new THREE.PlaneGeometry(0.7, span), laneMat);
        lane.position.set(x, y, midZ);
        lane.userData.disposeOnReset = true;
        this.world.add(lane);
      }
      return;
    }

    if (theme === 'lava' || theme === 'acid') {
      this.buildLavaTunnel(rng, fromZ, toZ);
      return;
    }

    if (theme === 'ice') {
      this.buildIceTunnel(rng, fromZ, toZ);
      return;
    }

    // Space: four noisy asteroid silhouettes split into view-culled chunks.
    const rockCount = Math.floor(span / 14);
    this.addAsteroidBand(rng, fromZ, toZ, rockCount, {
      minSide: 20,
      maxSide: 120,
      minY: -20,
      maxY: 64,
      minScale: 1.5,
      maxScale: 7,
    });

    const shardCount = Math.floor(span / 34);
    const shardMat = new THREE.MeshBasicMaterial({
      color: p.ring,
      transparent: true,
      opacity: 0.75,
    });
    const shards = new THREE.InstancedMesh(new THREE.OctahedronGeometry(1, 0), shardMat, shardCount);
    for (let i = 0; i < shardCount; i++) {
      const side = rng() < 0.5 ? -1 : 1;
      dummy.position.set(side * (14 + rng() * 22), -14 + rng() * 40, fromZ - rng() * span);
      const s = 0.4 + rng() * 1.3;
      dummy.scale.set(s, s * 2.2, s);
      dummy.rotation.set(rng() * 0.6, rng() * Math.PI, rng() * 0.6);
      dummy.updateMatrix();
      shards.setMatrixAt(i, dummy.matrix);
    }
    shards.instanceMatrix.needsUpdate = true;
    shards.userData.disposeOnReset = true;
    this.world.add(shards);

    // Distant silhouettes add depth and share the same four instanced variants.
    const farCount = Math.max(6, Math.floor(span / 55));
    this.addAsteroidBand(rng, fromZ, toZ, farCount, {
      minSide: 82,
      maxSide: 212,
      minY: -48,
      maxY: 72,
      minScale: 6,
      maxScale: 22,
    });

    // Derelict mining rigs and cargo beams bolted onto the belt.
    const rigCount = Math.max(4, Math.floor(span / 85));
    const rigMat = new THREE.MeshStandardMaterial({
      color: 0x3f4758,
      metalness: 0.58,
      roughness: 0.48,
      flatShading: true,
    });
    const rigParts = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), rigMat, rigCount * 5);
    const rigLights = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshBasicMaterial({ color: 0xffa94d }),
      rigCount * 3,
    );
    for (let i = 0; i < rigCount; i++) {
      const side = rng() < 0.5 ? -1 : 1;
      const baseX = side * (34 + rng() * 46);
      const baseY = -22 + rng() * 42;
      const baseZ = fromZ - ((i + 0.2 + rng() * 0.6) / rigCount) * span;
      const yaw = rng() * Math.PI;
      const width = 10 + rng() * 18;
      const depth = 12 + rng() * 24;
      const pieces: [number, number, number, number, number, number][] = [
        [baseX, baseY, baseZ, width, 1.2, depth],
        [baseX + side * 5, baseY + 4, baseZ, 1.3, 7, 1.3],
        [baseX - side * 6, baseY + 2.4, baseZ + 1, 0.9, 4.5, 0.9],
        [baseX + side * 2, baseY - 4.5, baseZ - 6, width * 0.5, 0.9, 2.2],
        [baseX - side * 2, baseY + 5.2, baseZ + 4, width * 0.62, 0.8, 1.8],
      ];
      for (let p4 = 0; p4 < 5; p4++) {
        const [x, y, z, w, h, d] = pieces[p4];
        dummy.position.set(x, y, z);
        dummy.scale.set(w, h, d);
        dummy.rotation.set(0, yaw, 0);
        dummy.updateMatrix();
        rigParts.setMatrixAt(i * 5 + p4, dummy.matrix);
      }
      for (let l = 0; l < 3; l++) {
        dummy.position.set(
          baseX + (l - 1) * 4.2,
          baseY + 1.4 + (l % 2) * 3.8,
          baseZ - depth * 0.44,
        );
        dummy.scale.set(0.55, 0.18, 0.18);
        dummy.rotation.set(0, yaw, 0);
        dummy.updateMatrix();
        rigLights.setMatrixAt(i * 3 + l, dummy.matrix);
      }
    }
    rigParts.instanceMatrix.needsUpdate = true;
    rigParts.userData.disposeOnReset = true;
    this.world.add(rigParts);
    rigLights.instanceMatrix.needsUpdate = true;
    rigLights.userData.disposeOnReset = true;
    this.world.add(rigLights);
  }

  /**
   * Splits one asteroid band into three chunks and four instanced variants.
   * Each chunk is toggled by distance in updateAtmosphere, so off-screen belts
   * are removed from the draw list without touching shared GPU resources.
   */
  private addAsteroidBand(
    rng: () => number,
    fromZ: number,
    toZ: number,
    count: number,
    opts: {
      minSide: number;
      maxSide: number;
      minY: number;
      maxY: number;
      minScale: number;
      maxScale: number;
    },
  ): void {
    const span = Math.abs(fromZ - toZ);
    const chunks = 3;
    const buckets: { matrix: THREE.Matrix4; shade: number }[][][] = Array.from(
      { length: chunks },
      () => Array.from({ length: this.asteroidGeos.length }, () => []),
    );
    const dummy = new THREE.Object3D();
    for (let i = 0; i < count; i++) {
      const side = rng() < 0.5 ? -1 : 1;
      dummy.position.set(
        side * (opts.minSide + rng() * (opts.maxSide - opts.minSide)),
        opts.minY + rng() * (opts.maxY - opts.minY),
        fromZ - rng() * span,
      );
      const s = opts.minScale + rng() * (opts.maxScale - opts.minScale);
      dummy.scale.set(s, s * (0.7 + rng() * 0.6), s);
      dummy.rotation.set(rng() * Math.PI, rng() * Math.PI, rng() * Math.PI);
      dummy.updateMatrix();
      const chunk = THREE.MathUtils.clamp(
        Math.floor(((fromZ - dummy.position.z) / Math.max(1, span)) * chunks),
        0,
        chunks - 1,
      );
      const variant = Math.floor(rng() * this.asteroidGeos.length) % this.asteroidGeos.length;
      buckets[chunk][variant].push({ matrix: dummy.matrix.clone(), shade: rng() });
    }

    const color = new THREE.Color();
    for (let chunk = 0; chunk < chunks; chunk++) {
      const group = new THREE.Group();
      for (let variant = 0; variant < this.asteroidGeos.length; variant++) {
        const items = buckets[chunk][variant];
        if (items.length === 0) continue;
        const mesh = new THREE.InstancedMesh(
          this.asteroidGeos[variant],
          this.matAsteroid,
          items.length,
        );
        for (let i = 0; i < items.length; i++) {
          mesh.setMatrixAt(i, items[i].matrix);
          color.setScalar(1).offsetHSL(0, 0, (items[i].shade - 0.5) * 0.2);
          mesh.setColorAt(i, color);
        }
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
        mesh.userData.keepGeo = true;
        mesh.userData.keepMat = true;
        group.add(mesh);
      }
      if (group.children.length === 0) continue;
      this.world.add(group);
      this.cullGroups.push({
        group,
        z: fromZ - ((chunk + 0.5) / chunks) * span,
      });
    }
  }

  private buildCity(rng: () => number, fromZ: number, toZ: number, baseY = -58): void {
    const p = this.level.palette;
    const span = Math.abs(fromZ - toZ);
    const midZ = (fromZ + toZ) / 2;
    const dummy = new THREE.Object3D();

    // Plated metal deck: low roughness picks up the environment probe so the
    // ground reads as brushed alloy instead of flat black asphalt.
    const groundMat = new THREE.MeshStandardMaterial({
      color: 0x0b0e1a,
      roughness: 0.48,
      metalness: 0.72,
      envMapIntensity: 1.2,
    });
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(2800, span + 1400), groundMat);
    ground.rotation.x = -Math.PI / 2;
    ground.position.set(0, baseY, midZ);
    ground.userData.disposeOnReset = true;
    this.world.add(ground);

    const grid = new THREE.GridHelper(2800, 140, p.cityGlow, 0x1b2340);
    grid.position.set(0, baseY + 0.06, midZ);
    const gridMat = grid.material as THREE.LineBasicMaterial;
    gridMat.transparent = true;
    gridMat.opacity = 0.34;
    grid.userData.disposeOnReset = true;
    this.world.add(grid);

    const roadMat = new THREE.MeshBasicMaterial({ color: p.cityGlow, transparent: true, opacity: 0.3 });
    for (const side of [-1, 1]) {
      const strip = new THREE.Mesh(new THREE.PlaneGeometry(0.9, span + 200), roadMat);
      strip.rotation.x = -Math.PI / 2;
      strip.position.set(side * 13, baseY + 0.1, midZ);
      strip.userData.disposeOnReset = true;
      this.world.add(strip);
    }

    type Box = { x: number; y: number; z: number; w: number; h: number; d: number; shade: number };
    const buildings: Box[] = [];
    const strips: { x: number; y: number; z: number; w: number; h: number; d: number; color: number }[] = [];
    const windows: { x: number; y: number; z: number; w: number; h: number; d: number; color: number }[] = [];

    for (let z = fromZ; z > toZ; z -= 22) {
      for (const side of [-1, 1]) {
        const count = 1 + Math.floor(rng() * 3);
        for (let i = 0; i < count; i++) {
          const w = 12 + rng() * 26;
          const d = 12 + rng() * 22;
          const h = 32 + rng() * 118;
          let x = side * (30 + i * 30 + rng() * 18);
          let bz = z + rng() * 10;
          // Las torres que caían dentro del domo se empujan hacia fuera: el
          // jefe necesita el cielo despejado, pero la ciudad sigue llena.
          const arenaDx = x - this.arenaCenter.x;
          const arenaDz = bz - this.arenaCenter.z;
          const arenaDist = Math.hypot(arenaDx, arenaDz);
          const keepOut = ARENA_RADIUS + 34;
          if (arenaDist < keepOut) {
            const push = (keepOut - arenaDist) / Math.max(arenaDist, 1);
            x += arenaDx * push;
            bz += arenaDz * push;
          }
          buildings.push({ x, y: baseY + h / 2, z: bz, w, h, d, shade: rng() });
          if (rng() < 0.7) {
            strips.push({
              x: x - side * (w / 2 + 0.5),
              y: baseY + 8 + rng() * Math.max(6, h - 18),
              z: bz + (rng() - 0.5) * d,
              w: 0.7,
              h: 1.2 + rng() * 2.4,
              d: 1.5 + rng() * 7,
              color: rng() < 0.55 ? 0xff3fb4 : p.cityGlow,
            });
          }
          // Lit window bands on the corridor-facing facade: the fastest way
          // to make the towers read as inhabited instead of dark boxes.
          if (Math.abs(x) < 120) {
            const rows = 4 + Math.floor(rng() * 4);
            for (let row = 0; row < rows; row++) {
              if (rng() < 0.2) continue;
              windows.push({
                x: x - side * (w / 2 + 0.34),
                y: baseY + 4 + ((h - 10) * (row + 0.5)) / rows + rng() * 1.5,
                z: bz + (rng() - 0.5) * d * 0.55,
                w: 0.42,
                h: 0.26,
                d: 1.1 + rng() * 3.4,
                color: rng() < 0.14 ? 0xffc06b : rng() < 0.5 ? 0xff3fb4 : p.cityGlow,
              });
            }
          }
          // Crown and corner accent on the face looking down the rail: without
          // them the first thing the player sees is a wall of black boxes.
          if (Math.abs(x) < 150) {
            const accent = rng() < 0.3 ? 0xffc06b : rng() < 0.62 ? 0xff3fb4 : p.cityGlow;
            windows.push({
              x,
              y: baseY + h - 1.4,
              z: bz + d / 2 + 0.3,
              w: w * 0.72,
              h: 0.32,
              d: 0.32,
              color: accent,
            });
            for (let k = 0; k < 4; k++) {
              windows.push({
                x: x + (rng() - 0.5) * w * 0.6,
                y: baseY + 8 + rng() * (h - 16),
                z: bz + d / 2 + 0.28,
                w: 1.2 + rng() * 2.6,
                h: 0.3,
                d: 0.3,
                color: rng() < 0.5 ? accent : p.cityGlow,
              });
            }
          }
        }
      }
    }

    // Distant skyline so the city reads as a real place instead of a corridor.
    for (let i = 0; i < 90; i++) {
      const h = 90 + rng() * 220;
      buildings.push({
        x: (rng() < 0.5 ? -1 : 1) * (260 + rng() * 420),
        y: baseY + h / 2,
        z: fromZ - rng() * (span + 600),
        w: 30 + rng() * 60,
        h,
        d: 30 + rng() * 60,
        shade: rng() * 0.35,
      });
    }

    const boxGeo = new THREE.BoxGeometry(1, 1, 1);
    // Metal hull plating: towers are lit like the ships (high metalness, tight
    // roughness) and the shared RoomEnvironment probe supplies the reflections.
    const boxMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.3,
      metalness: 0.9,
      envMapIntensity: 1.55,
      flatShading: true,
    });
    const towers = new THREE.InstancedMesh(boxGeo, boxMat, buildings.length);
    const matrix = new THREE.Matrix4();
    const quat = new THREE.Quaternion();
    const color = new THREE.Color();
    const base = new THREE.Color(p.city);
    buildings.forEach((b, i) => {
      matrix.compose(
        new THREE.Vector3(b.x, b.y, b.z),
        quat,
        new THREE.Vector3(b.w, b.h, b.d),
      );
      towers.setMatrixAt(i, matrix);
      color.copy(base).offsetHSL(0, 0, (b.shade - 0.5) * 0.16);
      towers.setColorAt(i, color);
    });
    towers.instanceMatrix.needsUpdate = true;
    if (towers.instanceColor) towers.instanceColor.needsUpdate = true;
    towers.userData.disposeOnReset = true;
    this.world.add(towers);

    // Riveted floor slabs on the corridor-facing facades: one extra instanced
    // mesh for the whole city, and the towers stop reading as smooth boxes.
    const ledges: { x: number; y: number; z: number; w: number; h: number; d: number }[] = [];
    for (const b of buildings) {
      if (Math.abs(b.x) > 165 || b.h < 60) continue;
      const face = b.x < 0 ? 1 : -1;
      const rows = Math.min(7, Math.max(2, Math.floor(b.h / 24)));
      for (let row = 1; row < rows; row++) {
        ledges.push({
          x: b.x + face * (b.w / 2 + 0.55),
          y: b.y - b.h / 2 + (b.h * row) / rows,
          z: b.z,
          w: 0.75,
          h: 0.55,
          d: b.d + 1.4,
        });
      }
    }
    if (ledges.length > 0) {
      const ledgeMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), boxMat, ledges.length);
      ledges.forEach((l, i) => {
        matrix.compose(
          new THREE.Vector3(l.x, l.y, l.z),
          quat,
          new THREE.Vector3(l.w, l.h, l.d),
        );
        ledgeMesh.setMatrixAt(i, matrix);
      });
      ledgeMesh.instanceMatrix.needsUpdate = true;
      ledgeMesh.userData.disposeOnReset = true;
      this.world.add(ledgeMesh);
    }

    // Giant philosophical slogans bolted to the skyline (one merged mesh).
    this.buildCitySlogans(buildings, baseY, rng);

    const glowGeo = new THREE.BoxGeometry(1, 1, 1);
    const glowMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const glow = new THREE.InstancedMesh(glowGeo, glowMat, strips.length);
    strips.forEach((s, i) => {
      matrix.compose(new THREE.Vector3(s.x, s.y, s.z), quat, new THREE.Vector3(s.w, s.h, s.d));
      glow.setMatrixAt(i, matrix);
      glow.setColorAt(i, color.setHex(s.color));
    });
    glow.instanceMatrix.needsUpdate = true;
    if (glow.instanceColor) glow.instanceColor.needsUpdate = true;
    glow.userData.disposeOnReset = true;
    this.world.add(glow);

    if (windows.length > 0) {
      const winMesh = new THREE.InstancedMesh(
        new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshBasicMaterial({ color: 0xffffff }),
        windows.length,
      );
      windows.forEach((s, i) => {
        matrix.compose(new THREE.Vector3(s.x, s.y, s.z), quat, new THREE.Vector3(s.w, s.h, s.d));
        winMesh.setMatrixAt(i, matrix);
        winMesh.setColorAt(i, color.setHex(s.color));
      });
      winMesh.instanceMatrix.needsUpdate = true;
      if (winMesh.instanceColor) winMesh.instanceColor.needsUpdate = true;
      winMesh.userData.disposeOnReset = true;
      this.world.add(winMesh);
    }

    // --- City dressing: neon ad towers, skybridges and rooftop masts. ---
    const signTexture = this.buildCitySloganTexture();
    const frameMat = new THREE.MeshStandardMaterial({
      color: 0x171d30,
      metalness: 0.68,
      roughness: 0.4,
      flatShading: true,
    });
    // Frases inspiradoras montadas en el borde de la pista, por encima del
    // techo de vuelo y de cara al piloto que llega: se leen enteras, sin
    // quedar tapadas por las torres ni pasar de canto.
    const signCount = Math.max(9, Math.round(span / 260));
    for (let i = 0; i < signCount; i++) {
      // Los carteles tampoco deben quedar dentro del domo del jefe.
      const signZ = fromZ - ((i + 0.55) / signCount) * span;
      if (Math.hypot(signZ - this.arenaCenter.z, BOUND_X + 6) < ARENA_RADIUS + 48) continue;
      const cell = Math.floor(rng() * 8);
      const side = i % 2 === 0 ? -1 : 1;
      const w = 18 + rng() * 6;
      const h = w * 0.25;
      const geo = new THREE.PlaneGeometry(w, h);
      const uv = geo.getAttribute('uv') as THREE.BufferAttribute;
      const u0 = (cell % 2) / 2;
      const v0 = 1 - (Math.floor(cell / 2) + 1) / 4;
      for (let v = 0; v < uv.count; v++) {
        uv.setXY(v, u0 + uv.getX(v) / 2, v0 + uv.getY(v) / 4);
      }
      uv.needsUpdate = true;
      const signMat = new THREE.MeshBasicMaterial({
        map: signTexture,
        side: THREE.DoubleSide,
        transparent: false,
        toneMapped: false,
      });
      const sign = new THREE.Group();
      const panel = new THREE.Mesh(geo, signMat);
      sign.add(panel);
      // Backing, side rails and the strut back to the tower line are merged into
      // one frame mesh, so a readable sign still costs three draw calls.
      const frameParts: THREE.BufferGeometry[] = [];
      const addPart = (pw: number, ph: number, pd: number, px: number, py: number, pz: number): void => {
        const part = new THREE.BoxGeometry(pw, ph, pd);
        part.translate(px, py, pz);
        frameParts.push(part);
      };
      addPart(w + 1.2, h + 1.2, 0.5, 0, 0, -0.34);
      for (const edge of [-1, 1]) addPart(0.24, h + 1.8, 0.7, edge * (w / 2 + 0.6), 0, -0.3);
      addPart(11, 0.34, 0.34, side * (5.5 + w * 0.1), h / 2 + 0.75, -0.55);
      const mergedFrame = mergeGeometries(frameParts, false);
      for (const part of frameParts) part.dispose();
      const frame = new THREE.Mesh(mergedFrame ?? new THREE.BoxGeometry(w + 1.2, h + 1.2, 0.5), frameMat);
      sign.add(frame);
      // Lit under-strip so the panel reads against the dark facades instead of
      // floating in the void.
      const strip = new THREE.Mesh(
        new THREE.BoxGeometry(w * 0.92, 0.14, 0.16),
        new THREE.MeshBasicMaterial({ color: i % 3 === 0 ? 0xff3fb4 : p.cityGlow, toneMapped: false }),
      );
      strip.position.set(0, -h / 2 - 0.7, 0.1);
      sign.add(strip);

      sign.position.set(
        side * (BOUND_X + 2 + w / 2),
        15 + rng() * 8,
        signZ,
      );
      // Face the oncoming corridor, angled slightly inward.
      sign.rotation.y = -side * 0.22;
      sign.rotation.z = (rng() - 0.5) * 0.03;
      sign.userData.disposeOnReset = true;
      this.world.add(sign);
    }

    const bridgeCount = Math.max(2, Math.floor(span / 540));
    const bridgeMat = new THREE.MeshStandardMaterial({
      color: 0x202739,
      metalness: 0.7,
      roughness: 0.38,
      flatShading: true,
    });
    const bridgeDeck = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), bridgeMat, bridgeCount);
    const bridgeSupports = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), bridgeMat, bridgeCount * 2);
    const bridgeGlow = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshBasicMaterial({ color: p.cityGlow }),
      bridgeCount * 2,
    );
    for (let i = 0; i < bridgeCount; i++) {
      const z = fromZ - ((i + 0.5) / bridgeCount) * span;
      const deckY = 22 + rng() * 17;
      dummy.position.set(0, deckY, z);
      dummy.scale.set(126, 2.2, 7);
      dummy.rotation.set(0, 0, 0);
      dummy.updateMatrix();
      bridgeDeck.setMatrixAt(i, dummy.matrix);
      for (let side = 0; side < 2; side++) {
        const x = side === 0 ? -56 : 56;
        dummy.position.set(x, baseY + (deckY - baseY) / 2, z);
        dummy.scale.set(5.5, deckY - baseY, 6.5);
        dummy.rotation.set(0, 0, 0);
        dummy.updateMatrix();
        bridgeSupports.setMatrixAt(i * 2 + side, dummy.matrix);

        dummy.position.set(x, deckY + 1.5, z + (side === 0 ? 3.6 : -3.6));
        dummy.scale.set(120, 0.16, 0.16);
        dummy.updateMatrix();
        bridgeGlow.setMatrixAt(i * 2 + side, dummy.matrix);
      }
    }
    bridgeDeck.instanceMatrix.needsUpdate = true;
    bridgeDeck.userData.disposeOnReset = true;
    this.world.add(bridgeDeck);
    bridgeSupports.instanceMatrix.needsUpdate = true;
    bridgeSupports.userData.disposeOnReset = true;
    this.world.add(bridgeSupports);
    bridgeGlow.instanceMatrix.needsUpdate = true;
    bridgeGlow.userData.disposeOnReset = true;
    this.world.add(bridgeGlow);

    const mastBuildings = buildings.filter((b) => Math.abs(b.x) < 170 && b.h > 60).slice(0, 48);
    if (mastBuildings.length > 0) {
      const mastGeo = new THREE.BoxGeometry(1, 1, 1);
      const masts = new THREE.InstancedMesh(mastGeo, frameMat, mastBuildings.length);
      const beacons = new THREE.InstancedMesh(
        mastGeo,
        new THREE.MeshBasicMaterial({ color: 0xff5f7a }),
        mastBuildings.length,
      );
      mastBuildings.forEach((b, i) => {
        const height = 4 + rng() * 11;
        const top = b.y + b.h / 2;
        dummy.position.set(b.x, top + height / 2, b.z);
        dummy.scale.set(0.55, height, 0.55);
        dummy.rotation.set(0, 0, 0);
        dummy.updateMatrix();
        masts.setMatrixAt(i, dummy.matrix);

        dummy.position.set(b.x, top + height + 0.25, b.z);
        dummy.scale.set(0.9, 0.5, 0.9);
        dummy.updateMatrix();
        beacons.setMatrixAt(i, dummy.matrix);
      });
      masts.instanceMatrix.needsUpdate = true;
      masts.userData.disposeOnReset = true;
      this.world.add(masts);
      beacons.instanceMatrix.needsUpdate = true;
      beacons.userData.disposeOnReset = true;
      this.world.add(beacons);
    }
  }

  // -------------------------------------------------------------------- oasis

  /**
   * Oasis backdrop: a hazy sun and far mesas. Both are one sprite and one
   * InstancedMesh, so the horizon costs two draw calls for the whole sector.
   */
  private buildOasisSky(): void {
    const group = new THREE.Group();
    group.userData.disposeOnReset = true;
    const sun = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.glowTexture ?? undefined,
        color: 0xffe3b4,
        transparent: true,
        opacity: 0.9,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        fog: false,
      }),
    );
    sun.position.set(-560, 340, -1700);
    sun.scale.setScalar(760);
    group.add(sun);

    const rng = mulberry32((this.seed ^ 0x0a51f00d) >>> 0);
    const dummy = new THREE.Object3D();
    const mesas = new THREE.InstancedMesh(this.geoSandRock, this.matSandDark, 40);
    for (let i = 0; i < 40; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      dummy.position.set(
        side * (170 + rng() * 520),
        -30 + rng() * 34,
        -this.level.railLength * (0.1 + rng() * 0.95),
      );
      const s = 42 + rng() * 110;
      dummy.scale.set(s, s * (0.4 + rng() * 0.5), s * (0.7 + rng() * 0.7));
      dummy.rotation.set(0, rng() * Math.PI, 0);
      dummy.updateMatrix();
      mesas.setMatrixAt(i, dummy.matrix);
    }
    mesas.instanceMatrix.needsUpdate = true;
    mesas.userData.keepGeo = true;
    mesas.userData.keepMat = true;
    group.add(mesas);
    this.world.add(group);
  }

  /**
   * Sunken city stretch: one sand floor, instanced dunes, colonnades, ruined
   * walls, palms and braziers. Everything shares the cached sandstone maps and
   * long-lived geometry/materials, so a whole stage adds ~9 draw calls, not
   * hundreds of meshes like the city.
   */
  private buildOasis(rng: () => number, fromZ: number, toZ: number, baseY = -26): void {
    const span = Math.abs(fromZ - toZ);
    const midZ = (fromZ + toZ) / 2;
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();

    const floorGeo = new THREE.PlaneGeometry(2400, span + 1500);
    const uv = floorGeo.getAttribute('uv') as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) {
      uv.setXY(i, uv.getX(i) * 140, uv.getY(i) * Math.max(8, span / 20));
    }
    uv.needsUpdate = true;
    const floor = new THREE.Mesh(floorGeo, this.matSandstone);
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(0, baseY, midZ);
    floor.userData.disposeOnReset = true;
    floor.userData.keepMat = true;
    this.world.add(floor);

    // Dunes: faceted sandstone mounds that break the flat floor silhouette.
    const duneCount = Math.max(8, Math.floor(span / 110));
    const dunes = new THREE.InstancedMesh(this.geoSandRock, this.matSandDark, duneCount * 2);
    for (let i = 0; i < duneCount; i++) {
      const z = fromZ - ((i + 0.5) / duneCount) * span;
      for (let side = 0; side < 2; side++) {
        dummy.position.set(
          (side === 0 ? -1 : 1) * (78 + rng() * 120),
          baseY + 4 + rng() * 6,
          z + (rng() - 0.5) * 70,
        );
        dummy.scale.set(28 + rng() * 46, 10 + rng() * 22, 34 + rng() * 52);
        dummy.rotation.set(0, rng() * Math.PI, 0);
        dummy.updateMatrix();
        const index = i * 2 + side;
        dunes.setMatrixAt(index, dummy.matrix);
        dunes.setColorAt(index, color.setScalar(0.72 + rng() * 0.32));
      }
    }
    dunes.instanceMatrix.needsUpdate = true;
    if (dunes.instanceColor) dunes.instanceColor.needsUpdate = true;
    dunes.userData.keepGeo = true;
    dunes.userData.keepMat = true;
    this.world.add(dunes);

    // Colonnade: broken columns with their capitals, both sides of the lane.
    const colCount = Math.max(8, Math.floor(span / 32));
    const columns = new THREE.InstancedMesh(this.geoSandColumn, this.matSandstone, colCount);
    const caps = new THREE.InstancedMesh(this.geoSandBox, this.matSandDark, colCount);
    let capCount = 0;
    for (let i = 0; i < colCount; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const z = fromZ - ((i + 0.5) / colCount) * span + (rng() - 0.5) * 10;
      const x = side * (18 + rng() * 9);
      const h = 9 + rng() * 26;
      dummy.position.set(x, baseY + h / 2, z);
      dummy.scale.set(1.15 + rng() * 0.7, h, 1.15 + rng() * 0.7);
      dummy.rotation.set((rng() - 0.5) * 0.06, rng() * Math.PI, (rng() - 0.5) * 0.08);
      dummy.updateMatrix();
      columns.setMatrixAt(i, dummy.matrix);
      columns.setColorAt(i, color.setScalar(0.82 + rng() * 0.24));
      if (rng() < 0.72) {
        dummy.position.set(x, baseY + h + 0.55, z);
        dummy.scale.set(3.4 + rng() * 1.4, 0.9, 3.4 + rng() * 1.4);
        dummy.rotation.set(0, rng() * Math.PI, 0);
        dummy.updateMatrix();
        caps.setMatrixAt(capCount++, dummy.matrix);
      }
    }
    caps.count = capCount;
    for (const mesh of [columns, caps]) {
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.userData.keepGeo = true;
      mesh.userData.keepMat = true;
      this.world.add(mesh);
    }

    // Fallen masonry: leaning blocks and wall stumps outside the lane.
    const blockCount = Math.max(30, Math.floor(span / 16));
    const blocks = new THREE.InstancedMesh(this.geoSandBox, this.matSandstone, blockCount);
    for (let i = 0; i < blockCount; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      dummy.position.set(
        side * (30 + rng() * 46),
        baseY + 1.6 + rng() * 7,
        fromZ - rng() * span,
      );
      dummy.scale.set(5 + rng() * 11, 3 + rng() * 8, 5 + rng() * 9);
      dummy.rotation.set((rng() - 0.5) * 0.35, rng() * Math.PI, (rng() - 0.5) * 0.3);
      dummy.updateMatrix();
      blocks.setMatrixAt(i, dummy.matrix);
      blocks.setColorAt(i, color.setScalar(0.74 + rng() * 0.3));
    }
    blocks.instanceMatrix.needsUpdate = true;
    if (blocks.instanceColor) blocks.instanceColor.needsUpdate = true;
    blocks.userData.keepGeo = true;
    blocks.userData.keepMat = true;
    this.world.add(blocks);

    // Palms: one instanced trunk mesh plus three open-cone fronds per tree.
    const palmCount = Math.max(5, Math.floor(span / 240));
    const trunks = new THREE.InstancedMesh(this.geoSandColumn, this.matPalmTrunk, palmCount);
    const crowns = new THREE.InstancedMesh(this.geoCrown, this.matFoliage, palmCount * 3);
    for (let i = 0; i < palmCount; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const x = side * (24 + rng() * 30);
      const z = fromZ - ((i + 0.5) / palmCount) * span + (rng() - 0.5) * 40;
      const h = 8 + rng() * 9;
      const lean = (rng() - 0.5) * 0.22;
      dummy.position.set(x, baseY + h / 2, z);
      dummy.scale.set(0.45, h, 0.45);
      dummy.rotation.set(0, 0, lean);
      dummy.updateMatrix();
      trunks.setMatrixAt(i, dummy.matrix);
      const topX = x - Math.sin(lean) * h;
      for (let f = 0; f < 3; f++) {
        const a = (f / 3) * Math.PI * 2 + rng();
        dummy.position.set(topX, baseY + h + 0.5, z);
        dummy.scale.set(4.2 + rng() * 1.6, 2.2 + rng() * 0.8, 4.2 + rng() * 1.6);
        dummy.rotation.set(Math.PI * 0.42, a, 0);
        dummy.updateMatrix();
        crowns.setMatrixAt(i * 3 + f, dummy.matrix);
      }
    }
    for (const mesh of [trunks, crowns]) {
      mesh.instanceMatrix.needsUpdate = true;
      mesh.userData.keepGeo = true;
      mesh.userData.keepMat = true;
      this.world.add(mesh);
    }

    // Low scrub along the sand.
    const bushCount = Math.max(16, Math.floor(span / 24));
    const bushes = new THREE.InstancedMesh(this.geoSandRock, this.matFoliage, bushCount);
    for (let i = 0; i < bushCount; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      dummy.position.set(side * (20 + rng() * 55), baseY + 1.2, fromZ - rng() * span);
      const s = 2 + rng() * 3.6;
      dummy.scale.set(s, s * (0.6 + rng() * 0.6), s);
      dummy.rotation.set(0, rng() * Math.PI, 0);
      dummy.updateMatrix();
      bushes.setMatrixAt(i, dummy.matrix);
      bushes.setColorAt(i, color.setScalar(0.75 + rng() * 0.4));
    }
    bushes.instanceMatrix.needsUpdate = true;
    if (bushes.instanceColor) bushes.instanceColor.needsUpdate = true;
    bushes.userData.keepGeo = true;
    bushes.userData.keepMat = true;
    this.world.add(bushes);

    // Braziers: stone plinths with a small emissive flame (amber ring material).
    const brazierCount = Math.max(2, Math.floor(span / 380));
    const plinths = new THREE.InstancedMesh(this.geoSandBox, this.matSandDark, brazierCount * 2);
    const flames = new THREE.InstancedMesh(this.geoSandRock, this.matRing, brazierCount * 2);
    for (let i = 0; i < brazierCount; i++) {
      const z = fromZ - ((i + 0.5) / brazierCount) * span;
      for (let side = 0; side < 2; side++) {
        const x = (side === 0 ? -1 : 1) * 15.5;
        dummy.position.set(x, baseY + 1.4, z);
        dummy.scale.set(1.2, 2.8, 1.2);
        dummy.rotation.set(0, 0, 0);
        dummy.updateMatrix();
        plinths.setMatrixAt(i * 2 + side, dummy.matrix);
        dummy.position.set(x, baseY + 3.4, z);
        dummy.scale.set(0.75, 0.95, 0.75);
        dummy.updateMatrix();
        flames.setMatrixAt(i * 2 + side, dummy.matrix);
      }
    }
    for (const mesh of [plinths, flames]) {
      mesh.instanceMatrix.needsUpdate = true;
      mesh.userData.keepGeo = true;
      mesh.userData.keepMat = true;
      this.world.add(mesh);
    }
  }

  /** Open-air ruin arena: sand disc, ring of giant columns and warm braziers. */
  private buildOasisArena(center: THREE.Vector3): void {
    const rng = mulberry32((this.seed ^ 0x0a51a7ea) >>> 0);
    const dummy = new THREE.Object3D();
    const floorY = center.y - 46;

    const discGeo = new THREE.CircleGeometry(205, 44);
    const uv = discGeo.getAttribute('uv') as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 26, uv.getY(i) * 26);
    uv.needsUpdate = true;
    const disc = new THREE.Mesh(discGeo, this.matSandstone);
    disc.rotation.x = -Math.PI / 2;
    disc.position.set(center.x, floorY, center.z);
    disc.userData.disposeOnReset = true;
    disc.userData.keepMat = true;
    this.world.add(disc);
    this.arenaObjects.push(disc);

    const colCount = 26;
    const columns = new THREE.InstancedMesh(this.geoSandColumn, this.matSandstone, colCount);
    const caps = new THREE.InstancedMesh(this.geoSandBox, this.matSandDark, colCount);
    const architraves = new THREE.InstancedMesh(this.geoSandBox, this.matSandstone, 10);
    for (let i = 0; i < colCount; i++) {
      const angle = (i / colCount) * Math.PI * 2 + rng() * 0.1;
      const radius = 108 + rng() * 22;
      const x = center.x + Math.cos(angle) * radius;
      const z = center.z + Math.sin(angle) * radius;
      const h = 32 + rng() * 54;
      dummy.position.set(x, floorY + h / 2, z);
      dummy.scale.set(2.6 + rng() * 1.2, h, 2.6 + rng() * 1.2);
      dummy.rotation.set((rng() - 0.5) * 0.05, rng() * Math.PI, (rng() - 0.5) * 0.07);
      dummy.updateMatrix();
      columns.setMatrixAt(i, dummy.matrix);
      if (i % 2 === 0) {
        dummy.position.set(x, floorY + h + 1, z);
        dummy.scale.set(7.5, 2.2, 7.5);
        dummy.rotation.set(0, -angle, 0);
        dummy.updateMatrix();
        caps.setMatrixAt(i, dummy.matrix);
      } else {
        caps.setMatrixAt(i, dummy.matrix.setPosition(-9999, -9999, -9999));
      }
    }
    for (let i = 0; i < 10; i++) {
      const angle = (i / 10) * Math.PI * 2 + 0.06;
      const radius = 118;
      dummy.position.set(
        center.x + Math.cos(angle) * radius,
        floorY + 66,
        center.z + Math.sin(angle) * radius,
      );
      dummy.scale.set(13, 2.4, 4.6);
      dummy.rotation.set(0, -angle, 0);
      dummy.updateMatrix();
      architraves.setMatrixAt(i, dummy.matrix);
    }
    for (const mesh of [columns, caps, architraves]) {
      mesh.instanceMatrix.needsUpdate = true;
      mesh.userData.keepGeo = true;
      mesh.userData.keepMat = true;
      this.world.add(mesh);
      this.arenaObjects.push(mesh);
    }

    // Vegetation and rubble frame the ring without adding draw calls per prop.
    const palms = 14;
    const trunks = new THREE.InstancedMesh(this.geoSandColumn, this.matPalmTrunk, palms);
    const crowns = new THREE.InstancedMesh(this.geoCrown, this.matFoliage, palms * 3);
    for (let i = 0; i < palms; i++) {
      const angle = (i / palms) * Math.PI * 2 + rng() * 0.3;
      const radius = 92 + rng() * 14;
      const x = center.x + Math.cos(angle) * radius;
      const z = center.z + Math.sin(angle) * radius;
      const h = 11 + rng() * 9;
      dummy.position.set(x, floorY + h / 2, z);
      dummy.scale.set(0.5, h, 0.5);
      dummy.rotation.set(0, 0, (rng() - 0.5) * 0.18);
      dummy.updateMatrix();
      trunks.setMatrixAt(i, dummy.matrix);
      for (let f = 0; f < 3; f++) {
        dummy.position.set(x, floorY + h + 0.6, z);
        dummy.scale.set(5 + rng() * 2, 2.6, 5 + rng() * 2);
        dummy.rotation.set(Math.PI * 0.42, (f / 3) * Math.PI * 2 + rng(), 0);
        dummy.updateMatrix();
        crowns.setMatrixAt(i * 3 + f, dummy.matrix);
      }
    }
    for (const mesh of [trunks, crowns]) {
      mesh.instanceMatrix.needsUpdate = true;
      mesh.userData.keepGeo = true;
      mesh.userData.keepMat = true;
      this.world.add(mesh);
      this.arenaObjects.push(mesh);
    }

    const braziers = new THREE.InstancedMesh(this.geoSandBox, this.matSandDark, 8);
    for (let i = 0; i < 8; i++) {
      const angle = (i / 8) * Math.PI * 2 + 0.2;
      const radius = 62;
      dummy.position.set(
        center.x + Math.cos(angle) * radius,
        floorY + 2.2,
        center.z + Math.sin(angle) * radius,
      );
      dummy.scale.set(2.2, 4.4, 2.2);
      dummy.rotation.set(0, angle, 0);
      dummy.updateMatrix();
      braziers.setMatrixAt(i, dummy.matrix);
    }
    braziers.instanceMatrix.needsUpdate = true;
    braziers.userData.keepGeo = true;
    braziers.userData.keepMat = true;
    this.world.add(braziers);
    this.arenaObjects.push(braziers);

    const glow = new THREE.PointLight(0xffb066, 6, 320, 2);
    glow.position.set(center.x, center.y + 20, center.z);
    this.world.add(glow);
    this.arenaObjects.push(glow);
  }

  /** Ringed planet, frozen moon and aurora curtains: the ice sector sky. */
  private buildIceSky(): void {
    const group = new THREE.Group();
    group.userData.disposeOnReset = true;

    const planetRadius = 900;
    const planet = new THREE.Mesh(
      new THREE.SphereGeometry(planetRadius, 44, 26),
      new THREE.MeshStandardMaterial({
        map: this.buildIcePlanetTexture(),
        color: 0xd8edf7,
        emissive: 0x0a2436,
        emissiveIntensity: 0.34,
        roughness: 0.9,
        metalness: 0.04,
        fog: false,
      }),
    );
    planet.position.set(-1150, -100, -3000);
    group.add(planet);

    // Snow cap on the planet's north pole.
    const cap = new THREE.Mesh(
      new THREE.SphereGeometry(planetRadius * 1.002, 32, 12, 0, Math.PI * 2, 0, 0.34),
      new THREE.MeshStandardMaterial({
        color: 0xe8f8ff,
        emissive: 0x5f9fb5,
        emissiveIntensity: 0.24,
        roughness: 0.95,
        fog: false,
      }),
    );
    cap.position.copy(planet.position);
    cap.rotation.z = 0.28;
    group.add(cap);

    // Saturn-style ring bands.
    const ringTilt = new THREE.Group();
    ringTilt.position.copy(planet.position);
    ringTilt.rotation.set(0.42, 0, 0.34);
    const bands: Array<[number, number, number, number]> = [
      [1.28, 1.46, 0.24, 0x9fe8ff],
      [1.54, 1.61, 0.46, 0xd8f8ff],
      [1.7, 1.9, 0.18, 0x7fd6ef],
    ];
    for (const [inner, outer, opacity, color] of bands) {
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(planetRadius * inner, planetRadius * outer, 128),
        new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity,
          side: THREE.DoubleSide,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
          fog: false,
        }),
      );
      ring.rotation.x = Math.PI / 2;
      ringTilt.add(ring);
    }
    const ringEdge = new THREE.Mesh(
      new THREE.TorusGeometry(planetRadius * 1.64, 1.8, 4, 160),
      new THREE.MeshBasicMaterial({ color: 0xd8f8ff, transparent: true, opacity: 0.55, fog: false }),
    );
    ringEdge.rotation.x = Math.PI / 2;
    ringTilt.add(ringEdge);
    group.add(ringTilt);

    // Soft halos and a smaller frozen moon to the right.
    if (this.glowTexture) {
      const halo = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: this.glowTexture,
          color: 0x7fd6ef,
          transparent: true,
          opacity: 0.22,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
          fog: false,
        }),
      );
      halo.position.copy(planet.position);
      halo.scale.setScalar(planetRadius * 3.4);
      group.add(halo);

      const moonGlow = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: this.glowTexture,
          color: 0xbfefff,
          transparent: true,
          opacity: 0.18,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
          fog: false,
        }),
      );
      moonGlow.position.set(1100, 380, -2600);
      moonGlow.scale.setScalar(820);
      group.add(moonGlow);
    }

    const moon = new THREE.Mesh(
      new THREE.IcosahedronGeometry(180, 2),
      new THREE.MeshStandardMaterial({
        color: 0xa9d9e9,
        emissive: 0x102f42,
        emissiveIntensity: 0.55,
        roughness: 0.95,
        flatShading: true,
        fog: false,
      }),
    );
    moon.position.set(1100, 380, -2600);
    group.add(moon);

    // Aurora curtains painted on a canvas and layered additively.
    const texture = this.buildAuroraTexture();
    const curtains: Array<[number, number, number, number, number]> = [
      [-260, 290, -1450, 0x74f7d4, 0.38],
      [180, 350, -1820, 0x7dd3fc, 0.31],
      [620, 270, -2150, 0xb39cff, 0.22],
      [-760, 240, -2050, 0x74f7d4, 0.19],
    ];
    for (let i = 0; i < curtains.length; i++) {
      const [x, y, z, color, opacity] = curtains[i];
      const mat = new THREE.MeshBasicMaterial({
        map: texture,
        color,
        transparent: true,
        opacity,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        fog: false,
      });
      const curtain = new THREE.Mesh(new THREE.PlaneGeometry(2600, 760), mat);
      curtain.position.set(x, y, z);
      curtain.rotation.z = (i % 2 === 0 ? -1 : 1) * (0.04 + i * 0.015);
      curtain.userData.baseOpacity = opacity;
      curtain.userData.baseX = x;
      group.add(curtain);
      this.auroraMeshes.push(curtain);
    }

    this.world.add(group);
    this.iceSky = group;
    this.buildSnow();
  }

  /** Banded gas giant surface: pale ice belts, a storm oval and polar frost. */
  private buildIcePlanetTexture(): THREE.CanvasTexture {
    if (this.icePlanetTexture) return this.icePlanetTexture;
    const canvas = document.createElement('canvas');
    canvas.width = 1024;
    canvas.height = 512;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const rng = mulberry32(0x1ce0);
      const bands = ['#dcf5ff', '#a9d8ea', '#c6ebf8', '#8ec7de', '#e8faff', '#b6e1f0'];
      let y = -6;
      let i = 0;
      while (y < 518) {
        const h = 20 + rng() * 38;
        ctx.globalAlpha = 0.55 + rng() * 0.45;
        ctx.fillStyle = bands[i % bands.length];
        ctx.beginPath();
        const wobble = 3 + rng() * 4;
        ctx.moveTo(0, y + Math.sin(i * 1.7) * wobble);
        for (let x = 0; x <= 1024; x += 64) {
          ctx.lineTo(x, y + Math.sin(x * 0.012 + i * 1.7) * wobble);
        }
        for (let x = 1024; x >= 0; x -= 64) {
          ctx.lineTo(x, y + h + Math.sin(x * 0.012 + i * 1.7) * wobble);
        }
        ctx.closePath();
        ctx.fill();
        y += h;
        i += 1;
      }
      ctx.globalAlpha = 1;

      // Bright cloud belt across the equator.
      const belt = ctx.createLinearGradient(0, 170, 0, 280);
      belt.addColorStop(0, 'rgba(255,255,255,0)');
      belt.addColorStop(0.5, 'rgba(255,255,255,0.3)');
      belt.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = belt;
      ctx.fillRect(0, 170, 1024, 110);

      // Soft storm oval so the giant does not look like a flat disc.
      ctx.save();
      ctx.translate(690, 336);
      ctx.rotate(-0.12);
      ctx.scale(1, 0.46);
      const storm = ctx.createRadialGradient(0, 0, 6, 0, 0, 70);
      storm.addColorStop(0, 'rgba(32,88,116,0.6)');
      storm.addColorStop(0.55, 'rgba(58,126,156,0.3)');
      storm.addColorStop(1, 'rgba(58,126,156,0)');
      ctx.fillStyle = storm;
      ctx.beginPath();
      ctx.arc(0, 0, 70, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Polar frost.
      const north = ctx.createLinearGradient(0, 0, 0, 96);
      north.addColorStop(0, 'rgba(250,255,255,0.96)');
      north.addColorStop(1, 'rgba(250,255,255,0)');
      ctx.fillStyle = north;
      ctx.fillRect(0, 0, 1024, 96);
      const south = ctx.createLinearGradient(0, 512, 0, 424);
      south.addColorStop(0, 'rgba(250,255,255,0.92)');
      south.addColorStop(1, 'rgba(250,255,255,0)');
      ctx.fillStyle = south;
      ctx.fillRect(0, 424, 1024, 88);
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.wrapS = THREE.RepeatWrapping;
    this.icePlanetTexture = texture;
    return texture;
  }

  /** Wide, soft aurora ribbons used by the ice sky. Created once and reused. */
  private buildAuroraTexture(): THREE.CanvasTexture {
    if (this.auroraTexture) return this.auroraTexture;
    const canvas = document.createElement('canvas');
    canvas.width = 1024;
    canvas.height = 512;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const rng = mulberry32(0xa0a0);
      ctx.clearRect(0, 0, 1024, 512);
      ctx.filter = 'blur(11px)';
      for (let b = 0; b < 17; b++) {
        const x = rng() * 1024;
        const width = 26 + rng() * 96;
        const top = 40 + rng() * 140;
        const bottom = 400 + rng() * 100;
        const lean = (rng() * 2 - 1) * 70;
        const grad = ctx.createLinearGradient(0, top, 0, bottom);
        grad.addColorStop(0, 'rgba(255,255,255,0)');
        grad.addColorStop(0.22, `rgba(255,255,255,${0.18 + rng() * 0.32})`);
        grad.addColorStop(0.62, 'rgba(255,255,255,0.16)');
        grad.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        const steps = 10;
        for (let s = 0; s <= steps; s++) {
          const t = s / steps;
          const y = top + (bottom - top) * t;
          const px = x + lean * t + Math.sin(t * 4.2 + b) * width * 0.38;
          if (s === 0) ctx.moveTo(px, y);
          else ctx.lineTo(px, y);
        }
        for (let s = steps; s >= 0; s--) {
          const t = s / steps;
          const y = top + (bottom - top) * t;
          const px = x + lean * t + width + Math.sin(t * 4.2 + b) * width * 0.38;
          ctx.lineTo(px, y);
        }
        ctx.closePath();
        ctx.fill();
      }
      ctx.filter = 'none';
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    this.auroraTexture = texture;
    return texture;
  }

  /** 2x4 neon atlas with the big building slogans, drawn once and cached. */
  private buildCitySloganTexture(): THREE.CanvasTexture {
    if (this.citySloganTexture) return this.citySloganTexture;
    const canvas = document.createElement('canvas');
    canvas.width = 2048;
    canvas.height = 1024;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const cells: Array<[string, string, string, string]> = [
        ['NEVER SURRENDER', 'SECTOR-X MOTTO', '#ff3fb4', '#2de2ff'],
        ['RISE AGAIN', 'THE SKY IS NOT THE LIMIT', '#2de2ff', '#ff3fb4'],
        ['THE OBSTACLE IS THE WAY', 'MARCUS AURELIUS', '#ffd166', '#2de2ff'],
        ['KNOW THYSELF', 'DELPHI · 400 BC', '#b39cff', '#ff3fb4'],
        ['AMOR FATI', 'NIETZSCHE', '#ff6b9d', '#ffd166'],
        ['STAY HUNGRY', 'STAY FOOLISH', '#a3e635', '#2de2ff'],
        ['SOLVITUR AMBULANDO', 'SENECA', '#ffa94d', '#ff3fb4'],
        ['THE ONLY WAY OUT IS THROUGH', 'ROBERT FROST', '#67e8f9', '#ff3fb4'],
      ];
      for (let i = 0; i < cells.length; i++) {
        const [label, credit, main, sub] = cells[i];
        const x = (i % 2) * 1024;
        const y = Math.floor(i / 2) * 256;
        ctx.save();
        ctx.translate(x, y);
        ctx.beginPath();
        ctx.rect(0, 0, 1024, 256);
        ctx.clip();
        const bg = ctx.createLinearGradient(0, 0, 0, 256);
        bg.addColorStop(0, '#0a0714');
        bg.addColorStop(0.55, '#120a22');
        bg.addColorStop(1, '#08050f');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, 1024, 256);

        // Thin neon frame plus corner ticks so the panel reads as a lit sign.
        ctx.strokeStyle = main;
        ctx.lineWidth = 8;
        ctx.shadowColor = main;
        ctx.shadowBlur = 26;
        ctx.strokeRect(14, 14, 996, 228);
        ctx.shadowBlur = 0;
        ctx.strokeStyle = 'rgba(255,255,255,0.18)';
        ctx.lineWidth = 1;
        ctx.strokeRect(30, 30, 964, 196);
        ctx.fillStyle = main;
        ctx.globalAlpha = 0.85;
        for (const [cx, cy] of [
          [14, 14],
          [1010, 14],
          [14, 242],
          [1010, 242],
        ] as const) {
          ctx.fillRect(cx - 8, cy - 2, 16, 4);
          ctx.fillRect(cx - 2, cy - 8, 4, 16);
        }
        ctx.globalAlpha = 1;

        // Faint horizontal scanlines: sells the LED/CRT panel look up close.
        ctx.fillStyle = 'rgba(255,255,255,0.045)';
        for (let line = 36; line < 240; line += 6) ctx.fillRect(32, line, 960, 1);

        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        let size = 118;
        const family = '"Arial Black", "Segoe UI", Arial, sans-serif';
        ctx.font = `bold ${size}px ${family}`;
        while (ctx.measureText(label).width > 880 && size > 48) {
          size -= 4;
          ctx.font = `bold ${size}px ${family}`;
        }
        ctx.shadowColor = main;
        ctx.shadowBlur = 30;
        ctx.fillStyle = '#f6f1ff';
        ctx.fillText(label, 512, 118);
        ctx.shadowBlur = 0;

        ctx.fillStyle = sub;
        ctx.font = 'bold 24px "Segoe UI", Arial, sans-serif';
        ctx.letterSpacing = '6px';
        ctx.fillText(credit, 512, 196);
        ctx.letterSpacing = '0px';
        ctx.restore();
      }
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = this.isTouch ? 2 : Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    this.citySloganTexture = texture;
    return texture;
  }

  /**
   * Mounts oversized slogan panels on the corridor-facing towers. Every panel in
   * the chunk shares one atlas material and one merged geometry, so the whole
   * skyline of billboards costs a single draw call.
   */
  private buildCitySlogans(
    buildings: { x: number; y: number; z: number; w: number; h: number; d: number }[],
    baseY: number,
    rng: () => number,
  ): void {
    const cellCount = 8;
    const picked: { x: number; y: number; z: number; w: number; h: number; cell: number }[] = [];
    const towers = buildings
      .filter(
        (b) =>
          Math.abs(b.x) > 26 &&
          Math.abs(b.x) < 130 &&
          b.h > 96 &&
          Math.hypot(b.x - this.arenaCenter.x, b.z - this.arenaCenter.z) > ARENA_RADIUS + 40,
      )
      .sort((a, b) => b.z - a.z);
    let lastZ = Number.POSITIVE_INFINITY;
    let cell = Math.floor(rng() * cellCount);
    for (const b of towers) {
      if (b.z > lastZ - 280) continue;
      const w = Math.min(32, Math.max(16, b.w * 0.88));
      const h = w / 4;
      // Keep the panel inside the band the chase camera actually looks at.
      const panelY = baseY + Math.min(b.h - h / 2 - 8, 52 + rng() * 14);
      // Skip panels a nearer tower would cover from the corridor.
      const hidden = buildings.some(
        (o) =>
          o !== b &&
          o.z > b.z + 2 &&
          Math.abs(o.x - b.x) < (o.w + w) / 2 &&
          panelY + h / 2 > o.y - o.h / 2 &&
          panelY - h / 2 < o.y + o.h / 2,
      );
      if (hidden) continue;
      picked.push({
        x: b.x,
        y: panelY,
        z: b.z + b.d / 2 + 0.8,
        w,
        h,
        cell,
      });
      cell = (cell + 1 + Math.floor(rng() * 2)) % cellCount;
      lastZ = b.z;
    }
    if (picked.length === 0) return;

    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    for (const s of picked) {
      const base = positions.length / 3;
      const hw = s.w / 2;
      const hh = s.h / 2;
      positions.push(
        s.x - hw, s.y - hh, s.z,
        s.x + hw, s.y - hh, s.z,
        s.x + hw, s.y + hh, s.z,
        s.x - hw, s.y + hh, s.z,
      );
      const u0 = (s.cell % 2) / 2;
      const v0 = 1 - (Math.floor(s.cell / 2) + 1) / 4;
      uvs.push(u0, v0, u0 + 0.5, v0, u0 + 0.5, v0 + 0.25, u0, v0 + 0.25);
      indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(
      geo,
      new THREE.MeshBasicMaterial({ map: this.buildCitySloganTexture(), toneMapped: false }),
    );
    mesh.userData.disposeOnReset = true;
    this.world.add(mesh);
  }

  /** Snow flakes that live around the ship and stream past in the ice sector. */
  private buildSnow(): void {
    const count = this.isTouch ? 220 : 360;
    this.snowPositions = new Float32Array(count * 3);
    const rng = mulberry32(0x5f10);
    for (let i = 0; i < count; i++) {
      this.snowPositions[i * 3] = (rng() * 2 - 1) * 110;
      this.snowPositions[i * 3 + 1] = (rng() * 2 - 1) * 60;
      this.snowPositions[i * 3 + 2] = -280 + rng() * 320;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.snowPositions, 3));
    const mat = new THREE.PointsMaterial({
      color: 0xd7f0f6,
      size: 1.45,
      map: this.glowTexture,
      transparent: true,
      opacity: 0.48,
      depthWrite: false,
      sizeAttenuation: true,
    });
    this.snow = new THREE.Points(geo, mat);
    this.snow.frustumCulled = false;
    this.snow.userData.disposeOnReset = true;
    this.world.add(this.snow);
  }

  /**
   * A real enclosed glacier tunnel: irregular inner shell, faceted ice walls,
   * rib arches, hanging icicles, crystal clusters and a frozen river floor.
   */
  private buildIceTunnel(rng: () => number, fromZ: number, toZ: number): void {
    const group = new THREE.Group();
    group.userData.disposeOnReset = true;
    const startZ = fromZ + 230;
    const endZ = toZ - 48;
    const span = Math.max(180, startZ - endZ);
    const ringCount = Math.max(10, Math.ceil(span / 22));
    const sides = 28;
    const positions: number[] = [];
    const colors: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    const color = new THREE.Color();
    const sections: { z: number; cy: number; rx: number; ry: number }[] = [];

    for (let r = 0; r <= ringCount; r++) {
      const t = r / ringCount;
      const z = startZ - t * span;
      const cy = 0.5 + Math.sin(r * 0.21) * 2.6 + Math.sin(r * 0.08 + 0.5) * 1.8;
      const rx = 49 + Math.sin(r * 0.44) * 4.4 + Math.sin(r * 0.12 + 1.2) * 3.2;
      const ry = 42 + Math.sin(r * 0.38 + 0.7) * 3.8 + Math.sin(r * 0.1) * 2.6;
      sections.push({ z, cy, rx, ry });
      for (let s = 0; s < sides; s++) {
        const a = (s / sides) * Math.PI * 2;
        const crag =
          1 +
          Math.sin(a * 3 + r * 0.63) * 0.075 +
          Math.sin(a * 5 - r * 0.31) * 0.05 +
          (rng() - 0.5) * 0.06;
        const x = Math.cos(a) * rx * crag;
        const y = cy + Math.sin(a) * ry * crag;
        const zz = z + Math.sin(a * 2 + r * 0.8) * 2.6 + (rng() - 0.5) * 1.6;
        positions.push(x, y, zz);
        uvs.push((s / sides) * 4, t * (span / 38));
        const ceiling = Math.max(0, Math.sin(a));
        const shade = THREE.MathUtils.clamp(
          0.24 + ceiling * 0.15 + Math.sin(a * 4 + r * 0.5) * 0.04 + rng() * 0.05,
          0.2,
          0.52,
        );
        color.setHSL(0.545 + rng() * 0.02, 0.4, shade);
        colors.push(color.r, color.g, color.b);
      }
    }
    for (let r = 0; r < ringCount; r++) {
      for (let s = 0; s < sides; s++) {
        const next = (s + 1) % sides;
        const a = r * sides + s;
        const b = r * sides + next;
        const c = (r + 1) * sides + s;
        const d = (r + 1) * sides + next;
        indices.push(a, c, b, b, c, d);
      }
    }
    const wallGeo = new THREE.BufferGeometry();
    wallGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    wallGeo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    wallGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    wallGeo.setIndex(indices);
    wallGeo.computeVertexNormals();
    // The tunnel wall fills most of the screen while inside it, so it uses the
    // standard shader: same maps and faceting, a fraction of the physical
    // shader's per-pixel cost.
    const wallMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      map: this.worldMaps.iceMap,
      normalMap: this.worldMaps.iceNormal,
      normalScale: new THREE.Vector2(0.8, 0.8),
      roughnessMap: this.worldMaps.iceRoughness,
      roughness: 0.66,
      metalness: 0.02,
      flatShading: true,
      side: THREE.DoubleSide,
      emissive: 0x08232e,
      emissiveIntensity: 0.18,
      envMapIntensity: 0.4,
    });
    const wall = new THREE.Mesh(wallGeo, wallMat);
    group.add(wall);
    this.trailTrims.push({ mesh: wall, fromZ, toZ, rings: ringCount, perRing: sides * 6 });

    // Frozen river floor with a luminous centre channel.
    const floorLanes = 18;
    const floorPositions: number[] = [];
    const floorColors: number[] = [];
    const floorUvs: number[] = [];
    const floorIndices: number[] = [];
    for (let r = 0; r <= ringCount; r++) {
      const sec = sections[r];
      for (let s = 0; s <= floorLanes; s++) {
        const u = s / floorLanes;
        const x = (u - 0.5) * 104;
        const floorY = sec.cy - sec.ry * 0.75 + Math.sin(u * 5.2 + r * 0.55) * 1.5;
        const z = sec.z + Math.sin(u * 3.4 + r * 0.4) * 1.4;
        floorPositions.push(x, floorY, z);
        floorUvs.push(u * 6, (r / ringCount) * (span / 32));
        const centre = 1 - Math.abs(u - 0.5) * 2;
        const sheet = Math.sin(u * 19 + r * 0.35) * 0.025;
        color.setHSL(0.55, 0.38, 0.26 + centre * 0.09 + sheet + rng() * 0.03);
        floorColors.push(color.r, color.g, color.b);
      }
    }
    for (let r = 0; r < ringCount; r++) {
      for (let s = 0; s < floorLanes; s++) {
        const a = r * (floorLanes + 1) + s;
        const b = a + 1;
        const c = (r + 1) * (floorLanes + 1) + s;
        const d = c + 1;
        floorIndices.push(a, c, b, b, c, d);
      }
    }
    const floorGeo = new THREE.BufferGeometry();
    floorGeo.setAttribute('position', new THREE.Float32BufferAttribute(floorPositions, 3));
    floorGeo.setAttribute('color', new THREE.Float32BufferAttribute(floorColors, 3));
    floorGeo.setAttribute('uv', new THREE.Float32BufferAttribute(floorUvs, 2));
    floorGeo.setIndex(floorIndices);
    floorGeo.computeVertexNormals();
    const floorMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      map: this.worldMaps.iceMap,
      normalMap: this.worldMaps.iceNormal,
      normalScale: new THREE.Vector2(0.8, 0.8),
      roughnessMap: this.worldMaps.iceRoughness,
      roughness: 0.64,
      metalness: 0.06,
      side: THREE.DoubleSide,
      emissive: 0x0a2733,
      emissiveIntensity: 0.15,
      envMapIntensity: 0.55,
    });
    const floor = new THREE.Mesh(floorGeo, floorMat);
    group.add(floor);
    this.trailTrims.push({ mesh: floor, fromZ, toZ, rings: ringCount, perRing: floorLanes * 6 });

    // A soft channel of meltwater that follows the frozen floor instead of a flat plane.
    const riverLanes = 6;
    const riverPositions: number[] = [];
    const riverColors: number[] = [];
    const riverIndices: number[] = [];
    for (let r = 0; r <= ringCount; r++) {
      const sec = sections[r];
      const baseY = sec.cy - sec.ry * 0.75 + 0.6;
      for (let s = 0; s <= riverLanes; s++) {
        const u = s / riverLanes;
        const edge = 1 - Math.abs(u - 0.5) * 2;
        riverPositions.push(
          (u - 0.5) * 22,
          baseY + Math.sin(u * 4.2 + r * 0.6) * 0.24,
          sec.z + Math.sin(u * 2.6 + r * 0.3) * 0.7,
        );
        const glow = 0.18 + edge * 0.62;
        riverColors.push(0.62 * glow, 0.92 * glow, glow);
      }
    }
    for (let r = 0; r < ringCount; r++) {
      for (let s = 0; s < riverLanes; s++) {
        const a = r * (riverLanes + 1) + s;
        const b = a + 1;
        const c = (r + 1) * (riverLanes + 1) + s;
        const d = c + 1;
        riverIndices.push(a, c, b, b, c, d);
      }
    }
    const riverGeo = new THREE.BufferGeometry();
    riverGeo.setAttribute('position', new THREE.Float32BufferAttribute(riverPositions, 3));
    riverGeo.setAttribute('color', new THREE.Float32BufferAttribute(riverColors, 3));
    riverGeo.setIndex(riverIndices);
    const riverMat = new THREE.MeshBasicMaterial({
      color: 0x9ed7e6,
      vertexColors: true,
      transparent: true,
      opacity: 0.085,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const river = new THREE.Mesh(riverGeo, riverMat);
    group.add(river);
    this.trailTrims.push({ mesh: river, fromZ, toZ, rings: ringCount, perRing: riverLanes * 6 });

    // Rib arches anchored to the frozen floor, like the ribs of a glacier.
    const ribGeo = new THREE.TorusGeometry(1, 0.018, 4, 28, Math.PI);
    const ribMat = this.matIceCliff.clone();
    ribMat.emissive.set(0x0b2834);
    ribMat.emissiveIntensity = 0.22;
    const ribStep = 6;
    const ribCount = Math.max(3, Math.floor((sections.length - 1) / ribStep) + 1);
    const ribs = new THREE.InstancedMesh(ribGeo, ribMat, ribCount);
    const dummy = new THREE.Object3D();
    for (let i = 0; i < ribCount; i++) {
      const sec = sections[Math.min(sections.length - 1, i * ribStep)];
      const floorY = sec.cy - sec.ry * 0.75;
      dummy.position.set(0, floorY, sec.z);
      dummy.scale.set(sec.rx * 1.01, sec.cy + sec.ry - floorY + 1.2, 16);
      dummy.rotation.set(0, 0, 0);
      dummy.updateMatrix();
      ribs.setMatrixAt(i, dummy.matrix);
    }
    ribs.instanceMatrix.needsUpdate = true;
    group.add(ribs);

    // Icicles hanging from the roof and the upper walls.
    const iceCone = new THREE.ConeGeometry(1, 6, 5);
    const iceMat = this.matIce.clone();
    const hangCount = Math.max(14, Math.floor(span / 16));
    const hangs = new THREE.InstancedMesh(iceCone, iceMat, hangCount);
    for (let i = 0; i < hangCount; i++) {
      const sec = sections[Math.min(sections.length - 1, Math.round(rng() * (sections.length - 1)))];
      const len = 5 + rng() * 17;
      // Anchor each icicle to the roof of its own cross-section so none float.
      if (i % 3 === 0) {
        const a = Math.PI / 2 + (rng() < 0.5 ? -1 : 1) * (0.55 + rng() * 0.55);
        const wallX = Math.cos(a) * sec.rx * 0.93;
        const wallY = sec.cy + Math.sin(a) * sec.ry * 0.93;
        dummy.position.set(wallX, wallY - len / 2, sec.z);
      } else {
        const x = (rng() * 2 - 1) * 27;
        const ceil =
          sec.cy + sec.ry * Math.sqrt(Math.max(0.15, 1 - (x / sec.rx) * (x / sec.rx))) * 0.96;
        dummy.position.set(x, ceil - len / 2, sec.z);
      }
      dummy.scale.set(0.75 + rng() * 1.5, len / 6, 0.75 + rng() * 1.5);
      dummy.rotation.set(Math.PI, rng() * Math.PI, (rng() - 0.5) * 0.14);
      dummy.updateMatrix();
      hangs.setMatrixAt(i, dummy.matrix);
    }
    hangs.instanceMatrix.needsUpdate = true;
    group.add(hangs);

    const riseCount = Math.max(6, Math.floor(span / 38));
    const rises = new THREE.InstancedMesh(iceCone, iceMat, riseCount);
    for (let i = 0; i < riseCount; i++) {
      const sec = sections[Math.min(sections.length - 1, Math.round(rng() * (sections.length - 1)))];
      const len = 4 + rng() * 13;
      const side = i % 2 === 0 ? -1 : 1;
      dummy.position.set(
        side * (22 + rng() * 18),
        sec.cy - sec.ry * 0.74 + len / 2 - 0.4,
        sec.z + (rng() - 0.5) * 3,
      );
      dummy.scale.set(0.7 + rng() * 1.3, len / 6, 0.7 + rng() * 1.3);
      dummy.rotation.set(0, rng() * Math.PI, (rng() - 0.5) * 0.12);
      dummy.updateMatrix();
      rises.setMatrixAt(i, dummy.matrix);
    }
    rises.instanceMatrix.needsUpdate = true;
    group.add(rises);

    // Wall crystals with glowing tips.
    const shardGeo = new THREE.OctahedronGeometry(1, 0);
    const crystalMat = this.matIce.clone();
    const crystalGlowMat = this.matIceAura.clone();
    const crystalCount = Math.max(10, Math.floor(span / 27));
    const crystals = new THREE.InstancedMesh(shardGeo, crystalMat, crystalCount);
    const tips = new THREE.InstancedMesh(shardGeo, crystalGlowMat, crystalCount);
    for (let i = 0; i < crystalCount; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const sec = sections[Math.min(sections.length - 1, Math.round(rng() * (sections.length - 1)))];
      const floorY = sec.cy - sec.ry * 0.75;
      const x = side * (27 + rng() * 15);
      const y = floorY + 1.5 + rng() * 9;
      const z = sec.z + (rng() - 0.5) * 20;
      const s = 0.7 + rng() * 1.7;
      dummy.position.set(x, y, z);
      dummy.scale.set(s * 0.7, s * 2.3, s * 0.7);
      dummy.rotation.set((rng() - 0.5) * 0.7, rng() * Math.PI, (rng() - 0.5) * 0.7);
      dummy.updateMatrix();
      crystals.setMatrixAt(i, dummy.matrix);

      dummy.position.set(x * 1.02, y + s * 1.8, z);
      dummy.scale.set(s * 0.22, s * 1.4, s * 0.22);
      dummy.rotation.set(0, rng() * Math.PI, 0);
      dummy.updateMatrix();
      tips.setMatrixAt(i, dummy.matrix);
    }
    crystals.instanceMatrix.needsUpdate = true;
    tips.instanceMatrix.needsUpdate = true;
    group.add(crystals);
    group.add(tips);

    // A pair of giant ice columns every few hundred metres breaks the tube repetition.
    const columnGeo = new THREE.CylinderGeometry(0.35, 1.2, 1, 6);
    const columnMat = this.matIceCliff.clone();
    const columnCount = Math.max(2, Math.floor(span / 260));
    const columns = new THREE.InstancedMesh(columnGeo, columnMat, columnCount * 2);
    for (let i = 0; i < columnCount; i++) {
      const sec = sections[Math.min(sections.length - 1, Math.round(((i + 0.5) / columnCount) * (sections.length - 1)))];
      for (const side of [-1, 1]) {
        const h = 22 + rng() * 24;
        dummy.position.set(side * (38 + rng() * 6), sec.cy - sec.ry * 0.74 + h / 2, sec.z + (rng() - 0.5) * 40);
        dummy.scale.set(2 + rng() * 3, h, 2 + rng() * 3);
        dummy.rotation.set((rng() - 0.5) * 0.12, rng() * Math.PI, (rng() - 0.5) * 0.12);
        dummy.updateMatrix();
        columns.setMatrixAt(i * 2 + (side < 0 ? 0 : 1), dummy.matrix);
      }
    }
    columns.instanceMatrix.needsUpdate = true;
    group.add(columns);

    // Glowing meltwater veins that follow the ellipse of the walls and roof.
    const veinMat = new THREE.MeshBasicMaterial({
      color: 0x7fc9dc,
      transparent: true,
      opacity: 0.09,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const veinTracks = [-0.46, 0.58, Math.PI + 0.46, Math.PI - 0.58];
    for (const baseAngle of veinTracks) {
      const points: THREE.Vector3[] = [];
      for (let r = 0; r <= sections.length - 1; r += 2) {
        const sec = sections[r];
        const a = baseAngle + Math.sin(r * 0.55) * 0.06;
        const inset = 0.93 + Math.sin(r * 0.83) * 0.012;
        points.push(
          new THREE.Vector3(
            Math.cos(a) * sec.rx * inset,
            sec.cy + Math.sin(a) * sec.ry * inset,
            sec.z + Math.sin(r * 0.6) * 1.2,
          ),
        );
      }
      if (points.length < 2) continue;
      const curve = new THREE.CatmullRomCurve3(points);
      const veinGeo = new THREE.TubeGeometry(curve, Math.max(10, ringCount * 2), 0.15, 5, false);
      const vein = new THREE.Mesh(veinGeo, veinMat);
      group.add(vein);
    }
    const roofPoints: THREE.Vector3[] = [];
    for (let r = 0; r <= sections.length - 1; r += 2) {
      const sec = sections[r];
      const x = Math.sin(r * 0.45) * 16;
      const roofY =
        sec.cy + sec.ry * Math.sqrt(Math.max(0.2, 1 - (x / sec.rx) * (x / sec.rx))) * 0.94;
      roofPoints.push(new THREE.Vector3(x, roofY, sec.z));
    }
    if (roofPoints.length > 1) {
      const roofCurve = new THREE.CatmullRomCurve3(roofPoints);
      const roofVein = new THREE.Mesh(
        new THREE.TubeGeometry(roofCurve, Math.max(10, ringCount * 2), 0.2, 5, false),
        veinMat,
      );
      group.add(roofVein);
    }

    // Frozen falls: translucent ice sheets clinging to the walls.
    const fallMat = new THREE.MeshBasicMaterial({
      color: 0x94cfdf,
      transparent: true,
      opacity: 0.05,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const fallCount = Math.max(3, Math.floor(span / 180));
    const falls = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), fallMat, fallCount * 2);
    for (let i = 0; i < fallCount; i++) {
      const sec = sections[Math.min(sections.length - 1, Math.round(((i + 0.5) / fallCount) * (sections.length - 1)))];
      for (let s = 0; s < 2; s++) {
        const side = s === 0 ? -1 : 1;
        const h = 18 + rng() * 26;
        const w = 8 + rng() * 10;
        dummy.position.set(side * (sec.rx - 4), sec.cy - sec.ry * 0.6 + h / 2 - 4, sec.z + (rng() - 0.5) * 26);
        dummy.scale.set(w, h, 1);
        dummy.rotation.set(0, side * Math.PI / 2, (rng() - 0.5) * 0.12);
        dummy.updateMatrix();
        falls.setMatrixAt(i * 2 + s, dummy.matrix);
      }
    }
    falls.instanceMatrix.needsUpdate = true;
    group.add(falls);

    this.world.add(group);
    this.railShell = group;
  }

  /** Open volcanic canyon with rivers, lava falls and fire jets. */
  private buildLavaTunnel(rng: () => number, fromZ: number, toZ: number): void {
    const group = new THREE.Group();
    group.userData.disposeOnReset = true;
    const span = Math.abs(fromZ - toZ);
    const midZ = (fromZ + toZ) / 2;
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    // The acid basin reuses the volcano layout with a poison-green palette, so
    // both sectors share one builder instead of drifting apart over time.
    const toxic = this.level.theme === 'acid';

    // Charred basalt shelf below the flight lane.
    const groundMat = new THREE.MeshStandardMaterial({
      color: toxic ? 0x1e3320 : 0x5b3a2c,
      map: this.rockMap,
      normalMap: this.worldMaps.lavaNormal,
      normalScale: new THREE.Vector2(0.95, 0.95),
      roughnessMap: this.worldMaps.lavaRoughness,
      roughness: 0.97,
      metalness: 0.04,
      flatShading: true,
      envMapIntensity: 0.35,
    });
    this.lavaMats.push(groundMat);
    const groundHeight = span + 160;
    const ground = new THREE.Mesh(this.makeTrailPlane(280, groundHeight, 48), groundMat);
    ground.rotation.x = -Math.PI / 2;
    ground.position.set(0, -18, midZ);
    group.add(ground);
    this.trailTrims.push({
      mesh: ground,
      fromZ: midZ + groundHeight / 2,
      toZ: midZ - groundHeight / 2,
      rings: 48,
      perRing: 6,
    });

    // Molten river with a brighter additive core.
    const riverMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      map: this.flowMap,
      toneMapped: false,
    });
    const riverHeight = span + 120;
    const river = new THREE.Mesh(this.makeTrailPlane(52, riverHeight, 36), riverMat);
    river.rotation.x = -Math.PI / 2;
    river.position.set(0, -17.55, midZ);
    group.add(river);
    this.trailTrims.push({
      mesh: river,
      fromZ: midZ + riverHeight / 2,
      toZ: midZ - riverHeight / 2,
      rings: 36,
      perRing: 6,
    });
    const coreMat = new THREE.MeshBasicMaterial({
      color: toxic ? 0x9dff4d : 0xffb347,
      transparent: true,
      opacity: 0.75,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const core = new THREE.Mesh(this.makeTrailPlane(30, riverHeight, 36), coreMat);
    core.rotation.x = -Math.PI / 2;
    core.position.set(0, -17.5, midZ);
    group.add(core);
    this.trailTrims.push({
      mesh: core,
      fromZ: midZ + riverHeight / 2,
      toZ: midZ - riverHeight / 2,
      rings: 36,
      perRing: 6,
    });
    const glowMat = new THREE.MeshBasicMaterial({
      color: toxic ? 0x2f7a12 : 0xff6a00,
      transparent: true,
      opacity: 0.22,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const glow = new THREE.Mesh(this.makeTrailPlane(120, riverHeight, 24), glowMat);
    glow.rotation.x = -Math.PI / 2;
    glow.position.set(0, -17.4, midZ);
    group.add(glow);
    this.trailTrims.push({
      mesh: glow,
      fromZ: midZ + riverHeight / 2,
      toZ: midZ - riverHeight / 2,
      rings: 24,
      perRing: 6,
    });

    // Dark crust plates drifting over the lava.
    const crustMat = new THREE.MeshStandardMaterial({
      color: toxic ? 0x24331f : 0x6b4434,
      emissive: toxic ? 0x1a4d10 : 0x5a1202,
      emissiveIntensity: 0.35,
      map: this.rockMap,
      normalMap: this.worldMaps.lavaNormal,
      normalScale: new THREE.Vector2(0.95, 0.95),
      roughnessMap: this.worldMaps.lavaRoughness,
      roughness: 0.95,
      metalness: 0.1,
      flatShading: true,
      emissiveMap: this.crackMap,
      envMapIntensity: 0.4,
    });
    this.lavaMats.push(crustMat);
    const crustCount = Math.max(14, Math.floor(span / 22));
    const crust = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), crustMat, crustCount);
    for (let i = 0; i < crustCount; i++) {
      const w = 6 + rng() * 22;
      const d = 5 + rng() * 16;
      dummy.position.set((rng() * 2 - 1) * 48, -17.35 + rng() * 0.25, fromZ - rng() * span);
      dummy.scale.set(w, 0.6 + rng() * 0.9, d);
      dummy.rotation.set(0, rng() * Math.PI, 0);
      dummy.updateMatrix();
      crust.setMatrixAt(i, dummy.matrix);
    }
    crust.instanceMatrix.needsUpdate = true;
    group.add(crust);

    // Basalt cliffs walling the canyon on both sides.
    const basaltMat = new THREE.MeshStandardMaterial({
      color: toxic ? 0x23311f : 0x644233,
      emissive: toxic ? 0x1d5a10 : 0x6b1c05,
      emissiveIntensity: 0.42,
      map: this.rockMap,
      normalMap: this.worldMaps.lavaNormal,
      normalScale: new THREE.Vector2(0.95, 0.95),
      roughnessMap: this.worldMaps.lavaRoughness,
      roughness: 0.94,
      metalness: 0.08,
      flatShading: true,
      emissiveMap: this.crackMap,
      envMapIntensity: 0.35,
    });
    this.lavaMats.push(basaltMat);
    const wallCount = Math.max(16, Math.floor(span / 13));
    const walls = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1), basaltMat, wallCount * 2);
    for (let i = 0; i < wallCount; i++) {
      const z = fromZ - ((i + 0.2 + rng() * 0.6) / wallCount) * span;
      for (const side of [-1, 1]) {
        const s = 7 + rng() * 15;
        dummy.position.set(side * (34 + rng() * 26), -14 + rng() * 26, z);
        dummy.scale.set(s, s * (0.8 + rng() * 1.1), s);
        dummy.rotation.set(rng() * Math.PI, rng() * Math.PI, rng() * Math.PI);
        dummy.updateMatrix();
        walls.setMatrixAt(i * 2 + (side < 0 ? 0 : 1), dummy.matrix);
      }
    }
    walls.instanceMatrix.needsUpdate = true;
    group.add(walls);

    // Glowing cracks climbing the cliffs.
    const crackMat = new THREE.MeshBasicMaterial({
      color: toxic ? 0x7dff5f : 0xff7a1f,
      transparent: true,
      opacity: 0.55,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const crackCount = Math.max(10, Math.floor(span / 40));
    const cracks = new THREE.InstancedMesh(new THREE.BoxGeometry(0.35, 1, 0.12), crackMat, crackCount * 2);
    for (let i = 0; i < crackCount; i++) {
      const z = fromZ - ((i + 0.3 + rng() * 0.5) / crackCount) * span;
      for (const side of [-1, 1]) {
        dummy.position.set(side * (29 + rng() * 3), -6 + rng() * 16, z);
        dummy.scale.set(1, 5 + rng() * 14, 1);
        dummy.rotation.set(0, 0, (rng() - 0.5) * 0.4);
        dummy.updateMatrix();
        cracks.setMatrixAt(i * 2 + (side < 0 ? 0 : 1), dummy.matrix);
      }
    }
    cracks.instanceMatrix.needsUpdate = true;
    group.add(cracks);

    // Arches of cooled magma across the corridor.
    const archCount = Math.max(2, Math.floor(span / 230));
    const archMat = new THREE.MeshStandardMaterial({
      color: toxic ? 0x1d2b1a : 0x52392d,
      emissive: toxic ? 0x184d0d : 0x4a1204,
      emissiveIntensity: 0.4,
      map: this.rockMap,
      normalMap: this.worldMaps.lavaNormal,
      normalScale: new THREE.Vector2(0.95, 0.95),
      roughnessMap: this.worldMaps.lavaRoughness,
      roughness: 0.95,
      flatShading: true,
      emissiveMap: this.crackMap,
      envMapIntensity: 0.3,
    });
    this.lavaMats.push(archMat);
    for (let i = 0; i < archCount; i++) {
      const z = fromZ - ((i + 0.5) / archCount) * span;
      for (const side of [-1, 1]) {
        const pillar = new THREE.Mesh(new THREE.CylinderGeometry(2.4 + rng(), 4.2 + rng(), 34, 6), archMat);
        pillar.position.set(side * 22, 0, z);
        pillar.rotation.set((rng() - 0.5) * 0.16, rng() * Math.PI, side * 0.06);
        group.add(pillar);
      }
      const header = new THREE.Mesh(new THREE.BoxGeometry(52, 5, 8), archMat);
      header.position.set(0, 17, z);
      group.add(header);
      const lip = new THREE.Mesh(new THREE.BoxGeometry(46, 0.6, 1.2), crackMat);
      lip.position.set(0, 14.4, z + 4.1);
      group.add(lip);
    }

    // Lava falls pouring off the cliff faces.
    const fallCount = Math.max(4, Math.floor(span / 130));
    const fallMat = new THREE.MeshBasicMaterial({
      color: toxic ? 0x5cff2e : 0xff5a00,
      transparent: true,
      opacity: 0.8,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    for (let i = 0; i < fallCount; i++) {
      const z = fromZ - ((i + 0.25 + rng() * 0.5) / fallCount) * span;
      for (const side of [-1, 1]) {
        if (rng() < 0.35) continue;
        const h = 14 + rng() * 18;
        const fall = new THREE.Mesh(new THREE.PlaneGeometry(5 + rng() * 6, h), fallMat);
        fall.position.set(side * (28 + rng() * 3), -2 + h / 2 - rng() * 6, z);
        fall.rotation.y = side * Math.PI / 2;
        group.add(fall);
        const basinMat = new THREE.MeshBasicMaterial({
          color: toxic ? 0x9dff4d : 0xffa53d,
          transparent: true,
          opacity: 0.5,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        const basin = new THREE.Mesh(new THREE.CircleGeometry(6 + rng() * 5, 12), basinMat);
        basin.rotation.x = -Math.PI / 2;
        basin.position.set(side * 30, -17.3, z);
        group.add(basin);
      }
    }

    // Fire jets rising from the shelf and the river banks.
    const jetCount = Math.max(8, Math.floor(span / 48));
    const flameGeo = new THREE.ConeGeometry(1, 1, 6, 1, true);
    const flameMat = new THREE.MeshBasicMaterial({
      color: toxic ? 0x6dff3a : 0xffa53d,
      transparent: true,
      opacity: 0.72,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const jets = new THREE.InstancedMesh(flameGeo, flameMat, jetCount);
    for (let i = 0; i < jetCount; i++) {
      const side = rng() < 0.5 ? -1 : 1;
      const h = 4 + rng() * 11;
      dummy.position.set(side * (24 + rng() * 12), -17 + h / 2, fromZ - rng() * span);
      dummy.scale.set(0.8 + rng() * 1.6, h, 0.8 + rng() * 1.6);
      dummy.rotation.set((rng() - 0.5) * 0.12, rng() * Math.PI, (rng() - 0.5) * 0.12);
      dummy.updateMatrix();
      jets.setMatrixAt(i, dummy.matrix);
      color.setHex(
        toxic
          ? i % 3 === 0
            ? 0xd7ff8a
            : i % 3 === 1
              ? 0x5cff2e
              : 0x2f7a12
          : i % 3 === 0
            ? 0xffd166
            : i % 3 === 1
              ? 0xff6a00
              : 0xff3b00,
      );
      jets.setColorAt(i, color);
    }
    jets.instanceMatrix.needsUpdate = true;
    if (jets.instanceColor) jets.instanceColor.needsUpdate = true;
    group.add(jets);

    // Embers drifting over the whole canyon.
    const emberCount = Math.max(40, Math.floor(span / 9));
    const emberMat = new THREE.MeshBasicMaterial({
      color: toxic ? 0x9dff4d : 0xffb347,
      transparent: true,
      opacity: 0.7,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const embers = new THREE.InstancedMesh(new THREE.OctahedronGeometry(0.22, 0), emberMat, emberCount);
    for (let i = 0; i < emberCount; i++) {
      dummy.position.set(
        (rng() * 2 - 1) * 46,
        -14 + rng() * 32,
        fromZ - rng() * span,
      );
      dummy.scale.setScalar(0.4 + rng() * 1.5);
      dummy.rotation.set(rng() * Math.PI, rng() * Math.PI, rng() * Math.PI);
      dummy.updateMatrix();
      embers.setMatrixAt(i, dummy.matrix);
    }
    embers.instanceMatrix.needsUpdate = true;
    group.add(embers);

    // Giant volcanoes and ridge lines close the horizon so the sector reads as
    // an infernal landscape instead of an empty starfield.
    this.buildLavaRidges(group, rng, fromZ, span);
    const heroSide = rng() < 0.5 ? -1 : 1;
    this.buildLavaVolcano(
      group,
      heroSide * (360 + rng() * 70),
      fromZ - span * (0.36 + rng() * 0.12),
      0.95 + rng() * 0.22,
      rng,
    );
    this.buildLavaVolcano(
      group,
      -heroSide * (430 + rng() * 80),
      fromZ - span * (0.72 + rng() * 0.12),
      0.6 + rng() * 0.16,
      rng,
    );

    // Warm pools of light keep the corridor readable on mobile GPUs.
    const lights = Math.max(2, Math.floor(span / 320));
    for (let i = 0; i < lights; i++) {
      const light = new THREE.PointLight(toxic ? 0x5cff2e : 0xff6a00, 9, 190, 2);
      light.position.set(0, 6, fromZ - ((i + 0.5) / lights) * span);
      group.add(light);
    }

    this.world.add(group);
    this.railShell = group;
  }

  /** Gradient ash sky that follows the camera and keeps space out of frame. */
  private buildLavaSky(): void {
    if (this.lavaSky) return;
    const hue = this.level.theme === 'acid' ? 0.28 : 0.035;
    const group = new THREE.Group();
    group.userData.disposeOnReset = true;
    const geo = new THREE.SphereGeometry(1, 48, 24);
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3);
    const color = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      const angle = Math.atan2(pos.getZ(i), pos.getX(i));
      const t = (y + 1) / 2;
      // Warm band just above the horizon, fading to soot-black overhead.
      const horizon = Math.exp(-Math.pow((t - 0.5) / 0.12, 2));
      const smoke = Math.max(0, Math.sin(angle * 3.1 + t * 7.4)) * 0.012;
      color.setHSL(hue, 0.82, 0.014 + horizon * 0.14 + smoke);
      colors[i * 3] = color.r;
      colors[i * 3 + 1] = color.g;
      colors[i * 3 + 2] = color.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const shell = new THREE.Mesh(
      geo,
      new THREE.MeshBasicMaterial({
        vertexColors: true,
        side: THREE.BackSide,
        fog: false,
        depthWrite: false,
      }),
    );
    shell.scale.set(5000, 2400, 5000);
    group.add(shell);
    this.world.add(group);
    this.lavaSky = group;
  }

  /** Low-poly basalt ridge line that fills the horizon behind the canyon. */
  private buildLavaRidges(group: THREE.Group, rng: () => number, fromZ: number, span: number): void {
    const hue = this.level.theme === 'acid' ? 0.28 : 0.035;
    const geo = new THREE.ConeGeometry(1, 1, 6, 3, true);
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      const shade = 0.16 + (pos.getY(i) + 0.5) * 0.84;
      colors[i * 3] = shade;
      colors[i * 3 + 1] = shade;
      colors[i * 3 + 2] = shade;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const mat = new THREE.MeshBasicMaterial({ vertexColors: true, fog: false });
    const count = 38;
    const ridges = new THREE.InstancedMesh(geo, mat, count);
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    for (let i = 0; i < count; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const radius = 80 + rng() * 170;
      const height = 110 + rng() * 220;
      dummy.position.set(
        side * (radius + 190 + rng() * 220),
        -18 + height / 2,
        fromZ + 140 - rng() * (span + 280),
      );
      dummy.scale.set(radius, height, radius * (0.7 + rng() * 0.5));
      dummy.rotation.set(0, rng() * Math.PI * 2, 0);
      dummy.updateMatrix();
      ridges.setMatrixAt(i, dummy.matrix);
      ridges.setColorAt(i, color.setHSL(hue, 0.62, 0.1 + rng() * 0.1));
    }
    ridges.instanceMatrix.needsUpdate = true;
    if (ridges.instanceColor) ridges.instanceColor.needsUpdate = true;
    group.add(ridges);
  }

  /** A huge stratovolcano with a glowing crater, lava runs and a smoke plume. */
  private buildLavaVolcano(
    group: THREE.Group,
    x: number,
    z: number,
    scale: number,
    rng: () => number,
  ): void {
    const toxic = this.level.theme === 'acid';
    const hue = toxic ? 0.28 : 0.035;
    const node = new THREE.Group();
    node.position.set(x, -18, z);
    node.scale.setScalar(scale);

    const profile: Array<[number, number]> = [
      [250, 0],
      [238, 28],
      [218, 58],
      [196, 92],
      [170, 130],
      [142, 170],
      [112, 210],
      [84, 248],
      [62, 280],
      [50, 304],
      [46, 318],
      [54, 326],
      [48, 331],
      [38, 323],
      [34, 310],
      [26, 298],
      [14, 290],
      [0, 287],
    ];
    const geo = new THREE.LatheGeometry(
      profile.map(([r, h]) => new THREE.Vector2(r, h)),
      40,
    );
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3);
    const color = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const px = pos.getX(i);
      const py = pos.getY(i);
      const pz = pos.getZ(i);
      const angle = Math.atan2(pz, px);
      const warp =
        1 +
        Math.sin(angle * 5 + py * 0.014) * 0.055 +
        Math.sin(angle * 11 - py * 0.01) * 0.022;
      pos.setX(i, px * warp);
      pos.setZ(i, pz * warp);
      if (py > 296) pos.setY(i, py + Math.sin(angle * 9 + py) * 2.6);
      const heat = THREE.MathUtils.clamp((py - 110) / 200, 0, 1);
      color.setHSL(hue, 0.7, 0.038 + heat * 0.075);
      colors[i * 3] = color.r;
      colors[i * 3 + 1] = color.g;
      colors[i * 3 + 2] = color.b;
    }
    pos.needsUpdate = true;
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();
    node.add(
      new THREE.Mesh(
        geo,
        new THREE.MeshStandardMaterial({
          color: 0xffffff,
          vertexColors: true,
          roughness: 0.96,
          metalness: 0.04,
          flatShading: true,
          side: THREE.DoubleSide,
          emissive: toxic ? 0x0a2406 : 0x240600,
          emissiveIntensity: 0.55,
          fog: false,
        }),
      ),
    );

    // Molten crater and its glowing rim.
    const craterMat = new THREE.MeshBasicMaterial({ color: toxic ? 0x7dff5f : 0xff8a1f, fog: false });
    const crater = new THREE.Mesh(new THREE.CircleGeometry(42, 24), craterMat);
    crater.rotation.x = -Math.PI / 2;
    crater.position.y = 290;
    node.add(crater);
    const core = new THREE.Mesh(
      new THREE.CircleGeometry(24, 18),
      new THREE.MeshBasicMaterial({ color: toxic ? 0xd7ff8a : 0xffd166, fog: false }),
    );
    core.rotation.x = -Math.PI / 2;
    core.position.y = 291;
    node.add(core);
    const rim = new THREE.Mesh(
      new THREE.TorusGeometry(50, 2.4, 5, 34),
      new THREE.MeshBasicMaterial({
        color: toxic ? 0x39ff14 : 0xff6a00,
        transparent: true,
        opacity: 0.85,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        fog: false,
      }),
    );
    rim.rotation.x = Math.PI / 2;
    rim.position.y = 329;
    node.add(rim);

    const halo = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.glowTexture ?? undefined,
        color: toxic ? 0x2f7a12 : 0xff5a00,
        transparent: true,
        opacity: 0.5,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        fog: false,
      }),
    );
    halo.position.y = 330;
    halo.scale.setScalar(280);
    node.add(halo);

    // Lava rivers running down the outer slopes.
    const slope: Array<[number, number]> = [
      [329, 50],
      [304, 50],
      [280, 62],
      [248, 84],
      [210, 112],
      [170, 142],
      [130, 170],
      [92, 196],
      [58, 218],
      [28, 238],
      [0, 250],
    ];
    const radiusAt = (y: number): number => {
      for (let i = 1; i < slope.length; i++) {
        const [y0, r0] = slope[i - 1];
        const [y1, r1] = slope[i];
        if (y <= y0 && y >= y1) {
          const k = (y0 - y) / (y0 - y1 || 1);
          return r0 + (r1 - r0) * k;
        }
      }
      return 250;
    };
    const flowMat = new THREE.MeshBasicMaterial({
      color: toxic ? 0x39ff14 : 0xff5a00,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
    });
    const flowCoreMat = new THREE.MeshBasicMaterial({
      color: toxic ? 0xd7ff8a : 0xffd166,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
    });
    const flows = [0.35, 1.85, 3.25, 4.9];
    for (const baseAngle of flows) {
      const points: THREE.Vector3[] = [];
      for (let s = 0; s <= 8; s++) {
        const t = s / 8;
        const y = 326 - t * 326;
        const angle = baseAngle + Math.sin(t * 2.7 + baseAngle) * 0.11 + t * 0.12;
        const r = radiusAt(y) + 3;
        points.push(new THREE.Vector3(Math.cos(angle) * r, y, Math.sin(angle) * r));
      }
      const curve = new THREE.CatmullRomCurve3(points);
      node.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 18, 3.1, 5, false), flowMat));
      node.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 18, 1.2, 4, false), flowCoreMat));
    }

    // Ash plume drifting off the summit.
    const smokeGeo = new THREE.IcosahedronGeometry(1, 1);
    const smokeMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.26,
      depthWrite: false,
      fog: false,
    });
    const smoke = new THREE.InstancedMesh(smokeGeo, smokeMat, 11);
    const dummy = new THREE.Object3D();
    for (let i = 0; i < 11; i++) {
      const t = i / 10;
      const size = 26 + t * 74;
      dummy.position.set(
        Math.sin(t * 5.4 + rng()) * 34 + t * 62,
        336 + t * 250,
        Math.cos(t * 4.1 + rng()) * 30 - t * 22,
      );
      dummy.scale.set(size, size * 0.62, size);
      dummy.rotation.set(rng() * Math.PI, rng() * Math.PI, rng() * Math.PI);
      dummy.updateMatrix();
      smoke.setMatrixAt(i, dummy.matrix);
      smoke.setColorAt(i, color.setHSL(hue, 0.28, 0.07 + t * 0.05));
    }
    smoke.instanceMatrix.needsUpdate = true;
    if (smoke.instanceColor) smoke.instanceColor.needsUpdate = true;
    node.add(smoke);

    group.add(node);
  }

  /** Molten arena used by every lava boss fight. */
  private buildLavaCavern(center: THREE.Vector3): void {
    const tox = this.level.theme === 'acid';
    const hue = tox ? 0.28 : 0.035;
    const group = new THREE.Group();
    group.userData.disposeOnReset = true;
    const rng = mulberry32((this.seed ^ Math.imul(this.bossIndex + 23, 0x165667b1)) >>> 0);
    const color = new THREE.Color();
    const dummy = new THREE.Object3D();

    // Irregular cavern shell, lit from the lava below.
    const shellGeo = new THREE.SphereGeometry(1, 34, 22);
    const shellPos = shellGeo.getAttribute('position') as THREE.BufferAttribute;
    const shellColors = new Float32Array(shellPos.count * 3);
    for (let i = 0; i < shellPos.count; i++) {
      const x = shellPos.getX(i);
      const y = shellPos.getY(i);
      const z = shellPos.getZ(i);
      const swell =
        1 +
        Math.sin(x * 6.1 + y * 3.7) * 0.07 +
        Math.sin(z * 5.9 - y * 4.3) * 0.055 +
        Math.sin((x + z) * 9.3) * 0.04;
      shellPos.setXYZ(i, x * swell, y * swell, z * swell);
      color.setHSL(hue + rng() * 0.015, 0.62, 0.1 + Math.max(0, -y) * 0.16 + rng() * 0.04);
      shellColors[i * 3] = color.r;
      shellColors[i * 3 + 1] = color.g;
      shellColors[i * 3 + 2] = color.b;
    }
    shellGeo.setAttribute('color', new THREE.BufferAttribute(shellColors, 3));
    shellGeo.computeVertexNormals();
    const shellMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      map: this.rockMap,
      normalMap: this.worldMaps.lavaNormal,
      normalScale: new THREE.Vector2(0.95, 0.95),
      roughnessMap: this.worldMaps.lavaRoughness,
      roughness: 0.92,
      metalness: 0.06,
      flatShading: true,
      side: THREE.BackSide,
      emissive: tox ? 0x134d08 : 0x5a1403,
      emissiveIntensity: 0.8,
      emissiveMap: this.crackMap,
      envMapIntensity: 0.32,
    });
    this.lavaMats.push(shellMat);
    const shell = new THREE.Mesh(shellGeo, shellMat);
    shell.position.copy(center);
    shell.scale.set(242, 152, 230);
    group.add(shell);

    const floorMat = new THREE.MeshStandardMaterial({
      color: tox ? 0x24331f : 0x6a3a28,
      emissive: tox ? 0x164d0a : 0x531203,
      emissiveIntensity: 0.5,
      map: this.rockMap,
      normalMap: this.worldMaps.lavaNormal,
      normalScale: new THREE.Vector2(0.95, 0.95),
      roughnessMap: this.worldMaps.lavaRoughness,
      roughness: 0.95,
      metalness: 0.06,
      flatShading: true,
      emissiveMap: this.crackMap,
      envMapIntensity: 0.35,
    });
    this.lavaMats.push(floorMat);
    const floor = new THREE.Mesh(new THREE.CircleGeometry(206, 46), floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(center.x, center.y - 71.6, center.z);
    group.add(floor);

    const pool = new THREE.Mesh(
      new THREE.RingGeometry(24, 92, 46),
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        map: this.flowMap,
        transparent: true,
        opacity: 0.72,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false,
      }),
    );
    pool.rotation.x = -Math.PI / 2;
    pool.position.set(center.x, center.y - 71.4, center.z);
    group.add(pool);
    const poolCore = new THREE.Mesh(
      new THREE.CircleGeometry(26, 26),
      new THREE.MeshBasicMaterial({ color: tox ? 0x9dff4d : 0xffb347 }),
    );
    poolCore.rotation.x = -Math.PI / 2;
    poolCore.position.set(center.x, center.y - 71.32, center.z);
    group.add(poolCore);

    // Basalt pillars and stalactites framing the dome.
    const basaltMat = new THREE.MeshStandardMaterial({
      color: tox ? 0x23311f : 0x624131,
      emissive: tox ? 0x1d5a10 : 0x5e1704,
      emissiveIntensity: 0.45,
      map: this.rockMap,
      normalMap: this.worldMaps.lavaNormal,
      normalScale: new THREE.Vector2(0.95, 0.95),
      roughnessMap: this.worldMaps.lavaRoughness,
      roughness: 0.94,
      metalness: 0.08,
      flatShading: true,
      emissiveMap: this.crackMap,
      envMapIntensity: 0.3,
    });
    this.lavaMats.push(basaltMat);
    const rimCount = 30;
    const rim = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.5, 1.6, 1, 6), basaltMat, rimCount);
    for (let i = 0; i < rimCount; i++) {
      const angle = (i / rimCount) * Math.PI * 2 + rng() * 0.18;
      const radius = 168 + rng() * 34;
      const h = 34 + rng() * 62;
      dummy.position.set(center.x + Math.cos(angle) * radius, center.y - 72 + h / 2, center.z + Math.sin(angle) * radius);
      dummy.scale.set(3 + rng() * 5, h, 3 + rng() * 5);
      dummy.rotation.set((rng() - 0.5) * 0.16, rng() * Math.PI, (rng() - 0.5) * 0.16);
      dummy.updateMatrix();
      rim.setMatrixAt(i, dummy.matrix);
    }
    rim.instanceMatrix.needsUpdate = true;
    group.add(rim);

    const stalCount = 44;
    const stal = new THREE.InstancedMesh(new THREE.ConeGeometry(1, 1, 5), basaltMat, stalCount);
    for (let i = 0; i < stalCount; i++) {
      const angle = rng() * Math.PI * 2;
      const radius = 40 + rng() * 150;
      const len = 8 + rng() * 26;
      dummy.position.set(
        center.x + Math.cos(angle) * radius,
        center.y + 88 + rng() * 30 - len / 2,
        center.z + Math.sin(angle) * radius,
      );
      dummy.scale.set(1.2 + rng() * 2.4, len, 1.2 + rng() * 2.4);
      dummy.rotation.set(Math.PI, rng() * Math.PI, (rng() - 0.5) * 0.2);
      dummy.updateMatrix();
      stal.setMatrixAt(i, dummy.matrix);
    }
    stal.instanceMatrix.needsUpdate = true;
    group.add(stal);

    // Fire columns licking up the rim.
    const flameMat = new THREE.MeshBasicMaterial({
      color: tox ? 0x6dff3a : 0xff7a1f,
      transparent: true,
      opacity: 0.7,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const flames = new THREE.InstancedMesh(new THREE.ConeGeometry(1, 1, 6, 1, true), flameMat, 24);
    for (let i = 0; i < 24; i++) {
      const angle = (i / 24) * Math.PI * 2 + rng() * 0.25;
      const radius = 92 + rng() * 62;
      const h = 10 + rng() * 22;
      dummy.position.set(center.x + Math.cos(angle) * radius, center.y - 71 + h / 2, center.z + Math.sin(angle) * radius);
      dummy.scale.set(1.6 + rng() * 2.4, h, 1.6 + rng() * 2.4);
      dummy.rotation.set(0, rng() * Math.PI, 0);
      dummy.updateMatrix();
      flames.setMatrixAt(i, dummy.matrix);
    }
    flames.instanceMatrix.needsUpdate = true;
    group.add(flames);

    // Floating embers and glowing fissures on the floor.
    const embers = new THREE.InstancedMesh(
      new THREE.OctahedronGeometry(0.3, 0),
      new THREE.MeshBasicMaterial({ color: tox ? 0x9dff4d : 0xffb347, transparent: true, opacity: 0.75, blending: THREE.AdditiveBlending, depthWrite: false }),
      120,
    );
    for (let i = 0; i < 120; i++) {
      const angle = rng() * Math.PI * 2;
      const radius = 20 + rng() * 170;
      dummy.position.set(center.x + Math.cos(angle) * radius, center.y - 60 + rng() * 80, center.z + Math.sin(angle) * radius);
      dummy.scale.setScalar(0.5 + rng() * 2.2);
      dummy.rotation.set(rng() * Math.PI, rng() * Math.PI, rng() * Math.PI);
      dummy.updateMatrix();
      embers.setMatrixAt(i, dummy.matrix);
    }
    embers.instanceMatrix.needsUpdate = true;
    group.add(embers);

    const fissures = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 0.06, 1),
      new THREE.MeshBasicMaterial({ color: tox ? 0x39ff14 : 0xff5a00, transparent: true, opacity: 0.75, blending: THREE.AdditiveBlending, depthWrite: false }),
      40,
    );
    for (let i = 0; i < 40; i++) {
      const angle = rng() * Math.PI * 2;
      const radius = 30 + rng() * 160;
      dummy.position.set(center.x + Math.cos(angle) * radius, center.y - 71.5, center.z + Math.sin(angle) * radius);
      dummy.scale.set(0.5 + rng() * 0.9, 1, 8 + rng() * 26);
      dummy.rotation.set(0, angle + (rng() - 0.5) * 1.2, 0);
      dummy.updateMatrix();
      fissures.setMatrixAt(i, dummy.matrix);
    }
    fissures.instanceMatrix.needsUpdate = true;
    group.add(fissures);

    const keyLight = new THREE.PointLight(tox ? 0x39ff14 : 0xff5a00, 14, 320, 2);
    keyLight.position.set(center.x, center.y - 38, center.z);
    group.add(keyLight);
    const rimLight = new THREE.PointLight(tox ? 0x9dff4d : 0xffa53d, 8, 260, 2);
    rimLight.position.set(center.x + 40, center.y - 56, center.z - 30);
    group.add(rimLight);

    this.world.add(group);
    this.arenaObjects.push(group);
  }

  /** Enclosed glacier cavern used by every ice boss fight. */
  private buildIceCavern(center: THREE.Vector3): void {
    const group = new THREE.Group();
    group.userData.disposeOnReset = true;
    const rng = mulberry32((this.seed ^ Math.imul(this.bossIndex + 17, 0x27d4eb2d)) >>> 0);
    const color = new THREE.Color();

    const shellGeo = new THREE.SphereGeometry(1, 34, 22);
    const shellPos = shellGeo.getAttribute('position') as THREE.BufferAttribute;
    const shellColors = new Float32Array(shellPos.count * 3);
    for (let i = 0; i < shellPos.count; i++) {
      const x = shellPos.getX(i);
      const y = shellPos.getY(i);
      const z = shellPos.getZ(i);
      const swell =
        1 +
        Math.sin(x * 7.3 + y * 4.1) * 0.06 +
        Math.sin(z * 6.7 - y * 5.3) * 0.05 +
        Math.sin((x + z) * 11.7) * 0.035;
      shellPos.setXYZ(i, x * swell, y * swell, z * swell);
      color.setHSL(0.545, 0.42, 0.2 + Math.max(0, y) * 0.12 + rng() * 0.04);
      shellColors[i * 3] = color.r;
      shellColors[i * 3 + 1] = color.g;
      shellColors[i * 3 + 2] = color.b;
    }
    shellGeo.setAttribute('color', new THREE.BufferAttribute(shellColors, 3));
    shellGeo.computeVertexNormals();
    const shellMat = new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      vertexColors: true,
      map: this.worldMaps.iceMap,
      normalMap: this.worldMaps.iceNormal,
      normalScale: new THREE.Vector2(0.8, 0.8),
      roughnessMap: this.worldMaps.iceRoughness,
      roughness: 0.78,
      metalness: 0.01,
      ior: 1.31,
      specularIntensity: 0.6,
      clearcoat: 0.08,
      clearcoatRoughness: 0.8,
      flatShading: true,
      side: THREE.BackSide,
      emissive: 0x08222d,
      emissiveIntensity: 0.2,
      envMapIntensity: 0.4,
    });
    const shell = new THREE.Mesh(shellGeo, shellMat);
    shell.position.copy(center);
    shell.scale.set(236, 150, 224);
    group.add(shell);

    const floorGeo = new THREE.CircleGeometry(204, 44);
    const floorMat = new THREE.MeshPhysicalMaterial({
      color: 0x7fa9b8,
      emissive: 0x0a2531,
      emissiveIntensity: 0.18,
      ior: 1.31,
      specularIntensity: 0.7,
      clearcoat: 0.16,
      clearcoatRoughness: 0.58,
      map: this.worldMaps.iceMap,
      normalMap: this.worldMaps.iceNormal,
      normalScale: new THREE.Vector2(0.8, 0.8),
      roughnessMap: this.worldMaps.iceRoughness,
      roughness: 0.6,
      metalness: 0.06,
      flatShading: true,
      envMapIntensity: 0.52,
    });
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(center.x, center.y - 72, center.z);
    group.add(floor);

    const poolMat = new THREE.MeshBasicMaterial({
      color: 0x9ed7e6,
      transparent: true,
      opacity: 0.1,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const pool = new THREE.Mesh(new THREE.RingGeometry(28, 62, 48), poolMat);
    pool.rotation.x = -Math.PI / 2;
    pool.position.set(center.x, center.y - 71.4, center.z);
    group.add(pool);

    const dummy = new THREE.Object3D();

    // Rim columns and crystal clusters framing the arena.
    const rimGeo = new THREE.CylinderGeometry(0.35, 1.4, 1, 6);
    const rimMat = this.matIceCliff.clone();
    const rimCount = 26;
    const rim = new THREE.InstancedMesh(rimGeo, rimMat, rimCount);
    for (let i = 0; i < rimCount; i++) {
      const angle = (i / rimCount) * Math.PI * 2 + rng() * 0.18;
      const radius = 168 + rng() * 34;
      const h = 30 + rng() * 58;
      dummy.position.set(center.x + Math.cos(angle) * radius, center.y - 70 + h / 2, center.z + Math.sin(angle) * radius);
      dummy.scale.set(3 + rng() * 5, h, 3 + rng() * 5);
      dummy.rotation.set((rng() - 0.5) * 0.14, rng() * Math.PI, (rng() - 0.5) * 0.14);
      dummy.updateMatrix();
      rim.setMatrixAt(i, dummy.matrix);
    }
    rim.instanceMatrix.needsUpdate = true;
    group.add(rim);

    const clusterGeo = new THREE.OctahedronGeometry(1, 0);
    const clusterMat = this.matIce.clone();
    const clusterGlowMat = this.matIceAura.clone();
    const clusterCount = 30;
    const clusters = new THREE.InstancedMesh(clusterGeo, clusterMat, clusterCount);
    const clusterTips = new THREE.InstancedMesh(clusterGeo, clusterGlowMat, clusterCount);
    for (let i = 0; i < clusterCount; i++) {
      const angle = (i / clusterCount) * Math.PI * 2 + rng() * 0.3;
      const radius = 96 + rng() * 74;
      const s = 1.6 + rng() * 4.2;
      const x = center.x + Math.cos(angle) * radius;
      const z = center.z + Math.sin(angle) * radius;
      const y = center.y - 68 + s;
      dummy.position.set(x, y, z);
      dummy.scale.set(s * 0.7, s * 2.1, s * 0.7);
      dummy.rotation.set((rng() - 0.5) * 0.5, rng() * Math.PI, (rng() - 0.5) * 0.5);
      dummy.updateMatrix();
      clusters.setMatrixAt(i, dummy.matrix);

      dummy.position.set(x, y + s * 1.9, z);
      dummy.scale.set(s * 0.2, s * 1.5, s * 0.2);
      dummy.rotation.set(0, rng() * Math.PI, 0);
      dummy.updateMatrix();
      clusterTips.setMatrixAt(i, dummy.matrix);
    }
    clusters.instanceMatrix.needsUpdate = true;
    clusterTips.instanceMatrix.needsUpdate = true;
    group.add(clusters);
    group.add(clusterTips);

    // Aurora reflected on the cave ceiling, still indoors.
    const aurora = this.buildAuroraTexture();
    for (let i = 0; i < 2; i++) {
      const mat = new THREE.MeshBasicMaterial({
        map: aurora,
        color: i === 0 ? 0x4dbf9e : 0x5b9fc0,
        transparent: true,
        opacity: 0.07 - i * 0.02,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const veil = new THREE.Mesh(new THREE.PlaneGeometry(300, 170), mat);
      veil.rotation.set(-Math.PI / 2 + (i === 0 ? 0.08 : -0.06), i * 0.7, 0.06 - i * 0.12);
      veil.position.set(center.x + (i === 0 ? -28 : 42), center.y + 112, center.z + (i === 0 ? -20 : 36));
      group.add(veil);
    }

    // Glowing meltwater fissures across the frozen floor.
    const crackMat = this.matIceAura.clone();
    crackMat.opacity = 0.18;
    const cracks = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 0.05, 1), crackMat, 36);
    for (let i = 0; i < 36; i++) {
      const angle = rng() * Math.PI * 2;
      const radius = 38 + rng() * 152;
      const len = 7 + rng() * 24;
      dummy.position.set(
        center.x + Math.cos(angle) * radius,
        center.y - 71.75,
        center.z + Math.sin(angle) * radius,
      );
      dummy.scale.set(0.5 + rng() * 0.9, 1, len);
      dummy.rotation.set(0, angle + (rng() - 0.5) * 1.2, 0);
      dummy.updateMatrix();
      cracks.setMatrixAt(i, dummy.matrix);
    }
    cracks.instanceMatrix.needsUpdate = true;
    group.add(cracks);

    // Ice boulders half-buried around the rim.
    const boulderMat = this.matIceCliff.clone();
    boulderMat.emissiveIntensity = 0.08;
    const boulders = new THREE.InstancedMesh(this.geoIceCliff.clone(), boulderMat, 26);
    for (let i = 0; i < 26; i++) {
      const angle = (i / 26) * Math.PI * 2 + rng() * 0.2;
      const radius = 96 + rng() * 82;
      const s = 6 + rng() * 14;
      dummy.position.set(
        center.x + Math.cos(angle) * radius,
        center.y - 72 + s * 0.35,
        center.z + Math.sin(angle) * radius,
      );
      dummy.scale.set(s, s * (0.6 + rng() * 0.5), s);
      dummy.rotation.set(rng() * Math.PI, rng() * Math.PI, rng() * Math.PI);
      dummy.updateMatrix();
      boulders.setMatrixAt(i, dummy.matrix);
    }
    boulders.instanceMatrix.needsUpdate = true;
    group.add(boulders);

    // Shafts of daylight leaking through cracks in the roof.
    const shaftMat = new THREE.MeshBasicMaterial({
      color: 0x86cbdf,
      transparent: true,
      opacity: 0.025,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    for (let i = 0; i < 4; i++) {
      const angle = (i / 4) * Math.PI * 2 + 0.6;
      const radius = 48 + rng() * 62;
      const shaft = new THREE.Mesh(
        new THREE.CylinderGeometry(5 + rng() * 4, 13 + rng() * 7, 190, 10, 1, true),
        shaftMat,
      );
      shaft.position.set(
        center.x + Math.cos(angle) * radius,
        center.y + 15,
        center.z + Math.sin(angle) * radius,
      );
      shaft.rotation.set((rng() - 0.5) * 0.16, rng() * Math.PI, (rng() - 0.5) * 0.16);
      group.add(shaft);
    }

    this.world.add(group);
    this.iceCavern = group;
    this.arenaObjects.push(group);
  }


  private buildIceCanyon(rng: () => number, fromZ: number, toZ: number): void {
    const span = Math.abs(fromZ - toZ);
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();

    // Jagged cliffs framing the corridor.
    const frontCount = Math.max(6, Math.floor(span / 38));
    const front = new THREE.InstancedMesh(this.geoIceCliff, this.matIceCliff, frontCount * 2);
    const caps = new THREE.InstancedMesh(this.geoIceCliff, this.matIceCap, frontCount * 2);
    let capIndex = 0;
    for (let sideIndex = 0; sideIndex < 2; sideIndex++) {
      const side = sideIndex === 0 ? -1 : 1;
      for (let i = 0; i < frontCount; i++) {
        const z = fromZ - ((i + 0.2 + rng() * 0.6) / frontCount) * span;
        const x = side * (48 + rng() * 20);
        const y = -28 + rng() * 34;
        const sx = 8 + rng() * 6;
        const sy = 12 + rng() * 20;
        const sz = 10 + rng() * 14;
        dummy.position.set(x, y, z);
        dummy.scale.set(sx, sy, sz);
        dummy.rotation.set(rng() * Math.PI, rng() * Math.PI, rng() * Math.PI);
        dummy.updateMatrix();
        const index = sideIndex * frontCount + i;
        front.setMatrixAt(index, dummy.matrix);
        front.setColorAt(index, color.setHSL(0.54 + rng() * 0.04, 0.3, 0.55 + rng() * 0.15));

        if (rng() < 0.55) {
          dummy.position.set(x, y + sy * 0.58, z);
          dummy.scale.set(sx * 0.72, sy * 0.2, sz * 0.72);
          dummy.rotation.set(0, rng() * Math.PI, 0);
          dummy.updateMatrix();
          caps.setMatrixAt(capIndex++, dummy.matrix);
        }
      }
    }
    front.instanceMatrix.needsUpdate = true;
    if (front.instanceColor) front.instanceColor.needsUpdate = true;
    this.world.add(front);
    caps.count = capIndex;
    caps.instanceMatrix.needsUpdate = true;
    this.world.add(caps);

    // Columnar glacier walls hugging the lane.
    const columnCount = Math.max(8, Math.floor(span / 44));
    const columns = new THREE.InstancedMesh(this.geoIceColumn, this.matIceCliff, columnCount * 4);
    const columnCaps = new THREE.InstancedMesh(this.geoIce, this.matIceCap, columnCount * 4);
    let columnIndex = 0;
    for (let sideIndex = 0; sideIndex < 2; sideIndex++) {
      const side = sideIndex === 0 ? -1 : 1;
      for (let i = 0; i < columnCount; i++) {
        const baseZ = fromZ - ((i + 0.1 + rng() * 0.8) / columnCount) * span;
        for (let layer = 0; layer < 2; layer++) {
          const shrink = layer === 0 ? 1 : 0.55;
          const x = side * (36 + rng() * 13 + (layer === 0 ? 0 : 2 + rng() * 5));
          const baseY = -36 + rng() * 10;
          const h = (16 + rng() * 24) * shrink;
          const w = (3 + rng() * 4) * shrink;
          dummy.position.set(x, baseY + h / 2, baseZ + (layer === 0 ? 0 : (rng() - 0.5) * 18));
          dummy.scale.set(w, h, w * (0.6 + rng() * 0.5));
          dummy.rotation.set((rng() - 0.5) * 0.14, rng() * Math.PI, (rng() - 0.5) * 0.14);
          dummy.updateMatrix();
          columns.setMatrixAt(columnIndex, dummy.matrix);
          columns.setColorAt(columnIndex, color.setHSL(0.54 + rng() * 0.03, 0.32, 0.48 + rng() * 0.14));

          dummy.position.set(x, baseY + h, dummy.position.z);
          dummy.scale.set(w * 0.55, 0.3 + rng() * 0.18, w * 0.55);
          dummy.rotation.set(0, rng() * Math.PI, 0);
          dummy.updateMatrix();
          columnCaps.setMatrixAt(columnIndex, dummy.matrix);
          columnIndex += 1;
        }
      }
    }
    columns.count = columnIndex;
    columns.instanceMatrix.needsUpdate = true;
    if (columns.instanceColor) columns.instanceColor.needsUpdate = true;
    this.world.add(columns);
    columnCaps.count = columnIndex;
    columnCaps.instanceMatrix.needsUpdate = true;
    this.world.add(columnCaps);

    // Taller back wall for depth.
    const backCount = Math.max(4, Math.floor(span / 60));
    const back = new THREE.InstancedMesh(this.geoIceCliff, this.matIceCliff, backCount * 2);
    for (let sideIndex = 0; sideIndex < 2; sideIndex++) {
      const side = sideIndex === 0 ? -1 : 1;
      for (let i = 0; i < backCount; i++) {
        const z = fromZ - ((i + 0.15 + rng() * 0.7) / backCount) * span;
        dummy.position.set(side * (78 + rng() * 34), -40 + rng() * 58, z);
        dummy.scale.set(14 + rng() * 14, 24 + rng() * 34, 16 + rng() * 22);
        dummy.rotation.set(rng() * Math.PI, rng() * Math.PI, rng() * Math.PI);
        dummy.updateMatrix();
        const index = sideIndex * backCount + i;
        back.setMatrixAt(index, dummy.matrix);
        back.setColorAt(index, color.setHSL(0.55, 0.26, 0.42 + rng() * 0.14));
      }
    }
    back.instanceMatrix.needsUpdate = true;
    if (back.instanceColor) back.instanceColor.needsUpdate = true;
    this.world.add(back);

    // Crystal spires lining the flight lane, with glowing tips.
    const spireCount = Math.max(4, Math.floor(span / 62));
    const spires = new THREE.InstancedMesh(this.geoIce, this.matIce, spireCount * 2);
    const sparks = new THREE.InstancedMesh(this.geoIceShard, this.matIceAura, spireCount * 2);
    for (let sideIndex = 0; sideIndex < 2; sideIndex++) {
      const side = sideIndex === 0 ? -1 : 1;
      for (let i = 0; i < spireCount; i++) {
        const z = fromZ - ((i + 0.2 + rng() * 0.65) / spireCount) * span;
        const x = side * (23 + rng() * 11);
        const baseY = -34 + rng() * 10;
        const h = 10 + rng() * 16;
        const w = 1.5 + rng() * 2.1;
        const index = sideIndex * spireCount + i;
        dummy.position.set(x, baseY + h / 2, z);
        dummy.scale.set(w, h / 6, w);
        dummy.rotation.set((rng() - 0.5) * 0.2, rng() * Math.PI, (rng() - 0.5) * 0.2);
        dummy.updateMatrix();
        spires.setMatrixAt(index, dummy.matrix);

        const tip = 0.5 + rng() * 0.8;
        dummy.position.set(x, baseY + h, z);
        dummy.scale.setScalar(tip);
        dummy.rotation.set(rng() * Math.PI, rng() * Math.PI, rng() * Math.PI);
        dummy.updateMatrix();
        sparks.setMatrixAt(index, dummy.matrix);
      }
    }
    spires.instanceMatrix.needsUpdate = true;
    this.world.add(spires);
    sparks.instanceMatrix.needsUpdate = true;
    this.world.add(sparks);

    // Ice floes floating above and below the lane.
    const floeCount = Math.max(8, Math.floor(span / 52));
    const floes = new THREE.InstancedMesh(this.geoIceCliff, this.matIceCliff, floeCount);
    for (let i = 0; i < floeCount; i++) {
      const side = rng() < 0.5 ? -1 : 1;
      const above = rng() < 0.56;
      const y = above ? 46 + rng() * 54 : -80 + rng() * 30;
      const size = 4 + rng() * 8.5;
      dummy.position.set(side * (40 + rng() * 86), y, fromZ - rng() * span);
      dummy.scale.set(size, 1.2 + rng() * 3.2, size * (0.6 + rng() * 0.8));
      dummy.rotation.set(rng() * Math.PI, rng() * Math.PI, rng() * Math.PI);
      dummy.updateMatrix();
      floes.setMatrixAt(i, dummy.matrix);
      floes.setColorAt(i, color.setHSL(0.54, 0.25, 0.5 + rng() * 0.2));
    }
    floes.instanceMatrix.needsUpdate = true;
    if (floes.instanceColor) floes.instanceColor.needsUpdate = true;
    this.world.add(floes);

    // Natural ice arches crossing the corridor (clearance stays above the lane).
    const archCount = Math.max(1, Math.floor(span / 720));
    const arches = new THREE.InstancedMesh(this.geoIceCliff, this.matIceCliff, archCount * 6);
    const icicles = new THREE.InstancedMesh(this.geoIce, this.matIce, archCount * 6);
    const bars = new THREE.InstancedMesh(this.geoIceBox, this.matIceAura, archCount);
    let archIndex = 0;
    let icicleIndex = 0;
    for (let a = 0; a < archCount; a++) {
      const z = fromZ - ((a + 0.5) / archCount) * span + (rng() - 0.5) * 80;
      const topY = 25 + rng() * 3;
      for (const side of [-1, 1]) {
        dummy.position.set(side * 24, topY - 20, z);
        dummy.scale.set(5 + rng() * 2, 34 + rng() * 6, 6 + rng() * 3);
        dummy.rotation.set((rng() - 0.5) * 0.18, rng() * 0.6, side * 0.08);
        dummy.updateMatrix();
        arches.setMatrixAt(archIndex++, dummy.matrix);

        dummy.position.set(side * 13, topY, z);
        dummy.scale.set(12 + rng() * 4, 6 + rng() * 2.5, 8 + rng() * 3);
        dummy.rotation.set(0, rng() * 0.5, side * (0.16 + rng() * 0.1));
        dummy.updateMatrix();
        arches.setMatrixAt(archIndex++, dummy.matrix);
      }
      dummy.position.set(0, topY + 2, z);
      dummy.scale.set(16 + rng() * 4, 5 + rng() * 2, 9 + rng() * 3);
      dummy.rotation.set(0, rng() * 0.4, 0);
      dummy.updateMatrix();
      arches.setMatrixAt(archIndex++, dummy.matrix);

      dummy.position.set(0, topY + 7, z - 2);
      dummy.scale.set(9 + rng() * 4, 4 + rng() * 2, 7 + rng() * 2);
      dummy.rotation.set(0, rng() * Math.PI, 0);
      dummy.updateMatrix();
      arches.setMatrixAt(archIndex++, dummy.matrix);

      for (let k = 0; k < 6; k++) {
        const len = 3 + rng() * 7;
        dummy.position.set(-12 + rng() * 24, topY - 0.5 - len / 2, z + (rng() - 0.5) * 7);
        dummy.scale.set(0.7 + rng() * 0.7, len / 6, 0.7 + rng() * 0.7);
        dummy.rotation.set(Math.PI, rng() * Math.PI, 0);
        dummy.updateMatrix();
        icicles.setMatrixAt(icicleIndex++, dummy.matrix);
      }

      dummy.position.set(0, topY - 2.3, z);
      dummy.scale.set(26, 0.35, 0.6);
      dummy.rotation.set(0, 0, 0);
      dummy.updateMatrix();
      bars.setMatrixAt(a, dummy.matrix);
    }
    arches.count = archIndex;
    arches.instanceMatrix.needsUpdate = true;
    this.world.add(arches);
    icicles.count = icicleIndex;
    icicles.instanceMatrix.needsUpdate = true;
    this.world.add(icicles);
    bars.instanceMatrix.needsUpdate = true;
    this.world.add(bars);

    // Landmark: a leaning monolith with glowing veins.
    const obeliskZ = fromZ - span * (0.42 + rng() * 0.16);
    const side = rng() < 0.5 ? -1 : 1;
    const obelisk = new THREE.Mesh(this.geoIceCliff, this.matIceCliff);
    obelisk.position.set(side * 28, -6, obeliskZ);
    obelisk.scale.set(4.5, 26, 6);
    obelisk.rotation.set(0.06, rng() * Math.PI, side * 0.13);
    for (let v = 0; v < 3; v++) {
      const vein = new THREE.Mesh(this.geoIceShard, this.matIceAura);
      vein.position.set(0.35 + v * 0.12, -0.28 + v * 0.24, 0.52);
      vein.scale.set(0.12, 0.28, 0.08);
      vein.rotation.z = 0.2;
      obelisk.add(vein);
    }
    this.world.add(obelisk);

    const crown = new THREE.Mesh(this.geoIce, this.matIce);
    crown.position.set(side * 27.6, 20, obeliskZ);
    crown.scale.set(2.1, 2.2, 2.1);
    crown.rotation.y = rng() * Math.PI;
    this.world.add(crown);
  }

  /** Glowing ice formation that shatters for a bonus. */
  private addIceCluster(rnd: () => number, z: number): void {
    const scale = 2.4 + rnd() * 1.8;
    const core = new THREE.Mesh(this.geoIceShard, this.matIce);
    core.position.set((rnd() * 2 - 1) * 7, -3 + rnd() * 10, z);
    core.scale.set(scale * 0.8, scale * 1.5, scale * 0.8);
    core.rotation.set(rnd() * 0.5, rnd() * Math.PI, rnd() * 0.5);
    for (let i = 0; i < 4; i++) {
      const angle = (i / 4) * Math.PI * 2 + rnd() * 0.6;
      const shard = new THREE.Mesh(this.geoIceShard, this.matIce);
      shard.position.set(
        Math.cos(angle) * scale * 0.8,
        (rnd() - 0.35) * scale * 0.9,
        Math.sin(angle) * scale * 0.5,
      );
      shard.scale.set(scale * 0.3, scale * (0.5 + rnd() * 0.5), scale * 0.3);
      shard.rotation.set(rnd() * Math.PI, rnd() * Math.PI, rnd() * Math.PI);
      core.add(shard);
    }
    this.rocks.push({
      mesh: core,
      radius: scale * 1.4,
      hp: Math.round(scale * 9),
      drift: new THREE.Vector3(rnd() < 0.4 ? (rnd() * 2 - 1) * 2 : 0, 0, 0),
      alive: true,
      ice: true,
    });
    this.world.add(core);
  }

  private addRock(rnd: () => number, z: number): void {
    const scale = 1.3 + rnd() * 2.6;
    const ice = this.buildTheme() === 'ice';
    const mesh = new THREE.Mesh(
      ice
        ? this.geoIceCliff
        : this.asteroidGeos[Math.floor(rnd() * this.asteroidGeos.length) % this.asteroidGeos.length],
      ice ? this.matIceCliff : this.matAsteroid,
    );
    mesh.position.set((rnd() * 2 - 1) * (BOUND_X + 3), BOUND_Y_MIN + rnd() * (BOUND_Y_MAX - BOUND_Y_MIN), z);
    mesh.scale.set(scale, scale * (0.7 + rnd() * 0.6), scale);
    mesh.rotation.set(rnd() * Math.PI, rnd() * Math.PI, rnd() * Math.PI);
    if (ice) {
      const shard = new THREE.Mesh(this.geoIceShard, this.matIceAura);
      shard.position.set(0.35, 0.2, 0.1);
      shard.scale.set(0.18, 0.5, 0.18);
      mesh.add(shard);
    }
    const drift = new THREE.Vector3();
    if (rnd() < 0.35) drift.set((rnd() * 2 - 1) * 5, (rnd() * 2 - 1) * 3, 0);
    this.rocks.push({ mesh, radius: scale, hp: Math.round(scale * 7), drift, alive: true, ice });
    this.world.add(mesh);
  }

  private addRing(rnd: () => number, z: number): void {
    const mesh = new THREE.Mesh(this.geoRing, this.matRing);
    mesh.position.set((rnd() * 2 - 1) * 7, -2 + rnd() * 10, z);
    mesh.rotation.z = rnd() * Math.PI;
    const halo = new THREE.Mesh(this.geoRing, this.matRingHalo);
    halo.scale.setScalar(1.14);
    mesh.add(halo);
    this.rings.push({ mesh, passed: false });
    this.ringsTotal += 1;
    this.world.add(mesh);
  }

  /** Airframe paint and silhouette for the sector being flown. */
  private droneSkin(): DroneSkin {
    switch (this.level.theme) {
      case 'city':
        return { hull: 0x2b3450, hullEmissive: 0x1b2a44, plate: 0xc7d6f5, glow: 0x67e8f9, eye: 0xff3fb4, crest: 'lightbar' };
      case 'ice':
        return { hull: 0x86b4c8, hullEmissive: 0x0e5c7a, plate: 0xe2f8ff, glow: 0x9be7ff, eye: 0x38e1ff, crest: 'shards' };
      case 'lava':
        return { hull: 0x3d1d13, hullEmissive: 0x8a2a05, plate: 0x9a5330, glow: 0xff8a3d, eye: 0xffd166, crest: 'vents' };
      case 'acid':
        return { hull: 0x2c3b22, hullEmissive: 0x2f7a12, plate: 0x9dbb6a, glow: 0x9dff4d, eye: 0x39ff14, crest: 'pods' };
      case 'ruins':
        return { hull: 0x6d4b2c, hullEmissive: 0x3a2412, plate: 0xd6a86a, glow: 0xffc46b, eye: 0xffd166, crest: 'stone' };
      default:
        return { hull: 0x5a2428, hullEmissive: 0x7f1d1d, plate: 0xd06a63, glow: 0xff8f8f, eye: 0xff5f5f, crest: 'raider' };
    }
  }

  /**
   * Builds (and caches) the drone airframe for the current sector. The hull,
   * plates, glow and eye are still four merged meshes; the crest pieces are
   * baked into those buckets, so a themed drone costs the same four draws.
   */
  private ensureDroneTemplate(): DroneTemplate {
    const cached = this.droneTemplates.get(this.level.theme);
    if (cached) return cached;
    const skin = this.droneSkin();
    const hull: THREE.BufferGeometry[] = [];
    const plate: THREE.BufferGeometry[] = [];
    const glow: THREE.BufferGeometry[] = [];
    const eye: THREE.BufferGeometry[] = [];
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const e = new THREE.Euler();
    const p = new THREE.Vector3();
    const s = new THREE.Vector3();
    const bake = (
      bucket: THREE.BufferGeometry[],
      geo: THREE.BufferGeometry,
      pos: [number, number, number],
      rot: [number, number, number] = [0, 0, 0],
      scale: [number, number, number] = [1, 1, 1],
    ): void => {
      // mergeGeometries exige atributos e indexación homogéneos: todo non-indexed.
      const baked = geo.index ? geo.toNonIndexed() : geo.clone();
      e.set(rot[0], rot[1], rot[2]);
      q.setFromEuler(e);
      baked.applyMatrix4(m.compose(p.set(...pos), q, s.set(...scale)));
      bucket.push(baked);
    };

    bake(hull, this.geoDrone, [0, 0, 0], [0, 0, 0], [0.8, 0.6, 1.35]);
    for (const side of [-1, 1]) {
      bake(plate, new THREE.BoxGeometry(0.34, 0.2, 1.5), [side * 0.58, 0.06, 0.1], [0, 0, side * 0.28]);
      bake(hull, new THREE.BoxGeometry(0.9, 0.08, 0.5), [side * 0.92, 0.02, -0.55], [0, 0, side * 0.22]);
      bake(hull, new THREE.CylinderGeometry(0.16, 0.2, 0.5, 6), [side * 0.55, -0.16, -0.9], [Math.PI / 2, 0, 0]);
      bake(glow, new THREE.SphereGeometry(0.12, 6, 5), [side * 0.55, -0.16, -1.16]);
    }
    bake(hull, new THREE.BoxGeometry(0.56, 0.1, 0.28), [0, 0.22, 1.14]);
    bake(glow, new THREE.BoxGeometry(0.16, 0.16, 1.85), [0, 0.34, -0.1]);
    bake(glow, this.geoDroneHalo, [0, 0, 0], [Math.PI / 2, 0, 0]);
    bake(eye, new THREE.SphereGeometry(0.24, 8, 6), [0, 0.02, 1.3]);

    // Sector trim: the silhouette itself changes, not only the colour.
    switch (skin.crest) {
      case 'raider':
        // Swept attack blades and a whip antenna.
        for (const side of [-1, 1]) {
          bake(plate, new THREE.BoxGeometry(1.5, 0.07, 0.42), [side * 1.15, 0.18, -0.35], [0, side * 0.35, -side * 0.42]);
        }
        bake(glow, new THREE.BoxGeometry(0.1, 0.46, 0.1), [0, 0.62, -0.62]);
        break;
      case 'lightbar':
        // Police interceptor: roof light bar and two outrigger strobes.
        bake(glow, new THREE.BoxGeometry(1.55, 0.18, 0.26), [0, 0.36, 0.5]);
        for (const side of [-1, 1]) {
          bake(glow, new THREE.BoxGeometry(0.16, 0.3, 0.16), [side * 0.86, 0.2, -0.2]);
        }
        bake(plate, new THREE.BoxGeometry(0.72, 0.1, 0.55), [0, 0.27, -0.78]);
        break;
      case 'shards':
        // Frost crystals growing out of the spine.
        for (const [dx, dz, s] of [[0, -0.35, 1.1], [-0.42, -0.12, 0.78], [0.42, -0.12, 0.78]] as const) {
          bake(glow, this.geoIceShard, [dx, 0.55 + s * 0.35, dz], [0.25, 0, dx * 0.4], [0.16 * s, 0.52 * s, 0.16 * s]);
        }
        bake(plate, new THREE.BoxGeometry(1.15, 0.08, 0.8), [0, 0.3, -0.1]);
        break;
      case 'vents':
        // Three exposed ember vents and two heat fins.
        for (let i = 0; i < 3; i++) {
          bake(glow, new THREE.BoxGeometry(0.5, 0.14, 0.28), [0, 0.37, 0.15 - i * 0.5]);
        }
        for (const side of [-1, 1]) {
          bake(plate, new THREE.BoxGeometry(0.1, 0.55, 0.9), [side * 0.72, 0.1, -0.5], [0, 0, side * 0.3]);
        }
        break;
      case 'pods':
        // Corrosion pods dripping under the belly.
        for (const [dx, dz] of [[0, -0.55], [-0.45, -0.2], [0.45, -0.2]] as const) {
          bake(glow, new THREE.SphereGeometry(0.2, 8, 6), [dx, -0.34, dz], [0, 0, 0], [1, 1.35, 1]);
        }
        bake(plate, new THREE.BoxGeometry(0.9, 0.09, 0.9), [0, 0.28, -0.3]);
        break;
      case 'stone':
        // Weathered stone cap with a bronze glyph plate and side fins.
        bake(plate, new THREE.BoxGeometry(1.25, 0.16, 0.85), [0, 0.34, -0.15]);
        bake(glow, new THREE.BoxGeometry(0.42, 0.3, 0.05), [0, -0.02, 1.33]);
        for (const side of [-1, 1]) {
          bake(plate, new THREE.BoxGeometry(0.12, 0.42, 0.7), [side * 0.7, -0.12, -0.6]);
        }
        break;
    }

    const template: DroneTemplate = {
      hull: mergeGeometries(hull, false) ?? this.geoDrone.clone(),
      plate: mergeGeometries(plate, false) ?? new THREE.BoxGeometry(0.34, 0.2, 1.5),
      glow: mergeGeometries(glow, false) ?? this.geoDroneHalo.clone(),
      eye: mergeGeometries(eye, false) ?? new THREE.SphereGeometry(0.24, 8, 6),
      hullMat: new THREE.MeshStandardMaterial({
        color: skin.hull,
        emissive: skin.hullEmissive,
        emissiveIntensity: 1.35,
        flatShading: true,
        roughness: 0.5,
      }),
      plateMat: new THREE.MeshStandardMaterial({
        color: skin.plate,
        flatShading: true,
        roughness: 0.52,
        metalness: 0.08,
      }),
      glowMat: new THREE.MeshBasicMaterial({
        color: skin.glow,
        transparent: true,
        opacity: 0.7,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
      eyeMat: new THREE.MeshBasicMaterial({ color: skin.eye, toneMapped: false }),
    };
    // Los intermedios ya están copiados en la malla final.
    for (const g of [...hull, ...plate, ...glow, ...eye]) g.dispose();

    this.droneTemplates.set(this.level.theme, template);
    return template;
  }

  private addDrone(rnd: () => number, z: number, hp = 3): void {
    const template = this.ensureDroneTemplate();
    const group = new THREE.Group();
    // Plantilla fusionada: casco facetado, mejillas, aletas, pods, toberas,
    // espina, ojo y halo, en cuatro draw calls compartidos.
    group.add(new THREE.Mesh(template.hull, template.hullMat));
    group.add(new THREE.Mesh(template.plate, template.plateMat));
    group.add(new THREE.Mesh(template.glow, template.glowMat));
    group.add(new THREE.Mesh(template.eye, template.eyeMat));
    group.position.set((rnd() * 2 - 1) * 9, -4 + rnd() * 13, z);
    group.visible = false;

    const drone = {
      group,
      active: false,
      alive: true,
      hp,
      fireTimer: 1.2 + rnd() * 1.6,
      bob: rnd() * Math.PI * 2,
    } as Drone;

    drone.target = {
      radius: 2.4,
      get alive() {
        return drone.alive;
      },
      getPosition: (out: THREE.Vector3) => out.copy(drone.group.position),
      damage: (amount: number) => this.damageDrone(drone, amount),
    };

    this.drones.push(drone);
    this.world.add(group);
  }

  /** Sector hazard timing, colour and punch. */
  private hazardProfile(): {
    color: number;
    emissive: number;
    glow: number;
    damage: number;
    minGap: number;
    maxGap: number;
  } {
    switch (this.level.theme) {
      case 'city':
        // Neon debris shaken loose from the billboards.
        return { color: 0x2a3048, emissive: 0xff3fb4, glow: 0x67e8f9, damage: 12, minGap: 2.4, maxGap: 3.9 };
      case 'ice':
        return { color: 0xc9ecff, emissive: 0x2f9fce, glow: 0x9be7ff, damage: 16, minGap: 1.8, maxGap: 3.1 };
      case 'lava':
        return { color: 0x3a1a10, emissive: 0xff5a00, glow: 0xffb347, damage: 16, minGap: 1.6, maxGap: 2.7 };
      case 'acid':
        return { color: 0x24361d, emissive: 0x4fdc22, glow: 0x9dff4d, damage: 15, minGap: 1.5, maxGap: 2.6 };
      case 'ruins':
        return { color: 0x7d5a36, emissive: 0xc98b3a, glow: 0xffd166, damage: 13, minGap: 2.3, maxGap: 3.7 };
      default:
        return { color: 0x6a5648, emissive: 0xff7a1f, glow: 0xffa94d, damage: 14, minGap: 2.7, maxGap: 4.3 };
    }
  }

  /** Drones fire faster in the city, heavier in the ice, erratically in acid. */
  private droneFireGap(scale = 1): number {
    let base: number;
    switch (this.level.theme) {
      case 'city':
        base = 1.45 + Math.random() * 0.75;
        break;
      case 'lava':
        base = 1.5 + Math.random() * 0.8;
        break;
      case 'acid':
        base = 1.2 + Math.random() * 1.5;
        break;
      case 'ice':
        base = 2.2 + Math.random() * 1.3;
        break;
      case 'ruins':
        base = 2 + Math.random() * 1.2;
        break;
      default:
        base = 1.9 + Math.random() * 1.2;
    }
    return base * scale;
  }

  /**
   * Drops one piece of terrain into the lane ahead. The lead distance is derived
   * from the fall time and the rail speed, so the debris always crosses the
   * fighter's altitude right where the fighter will be, never far behind it.
   */
  private spawnHazard(damage: number): void {
    const theme = this.level.theme;
    // Ice, neon panels, rubble and meteors drop from above. Lava and acid
    // bombs are thrown up out of the river below and arc into the lane.
    const launched = theme === 'lava' || theme === 'acid';
    const gravity = launched ? -11 : 0;
    const speedFactor = this.boosting ? 1.5 : 1;
    let startY: number;
    let velY: number;
    let lead: number;
    let floorY = BOUND_Y_MIN - 3;
    if (launched) {
      const launcherY = -16 + Math.random() * 1.5;
      const apex = 3 + Math.random() * 6;
      startY = launcherY;
      velY = Math.sqrt(2 * 11 * (apex - launcherY));
      lead = this.railSpeed * speedFactor * (velY / 11 + 0.25);
      // Splash back into the river surface, not through the shelf below it.
      floorY = -17;
    } else {
      const fall = 16 + Math.random() * 7;
      startY = 24 + Math.random() * 6;
      const targetY = 1 + Math.random() * 3;
      velY = -fall;
      lead = this.railSpeed * speedFactor * ((startY - targetY) / fall);
    }
    lead = Math.max(launched ? 46 : 56, lead);
    const x = THREE.MathUtils.clamp(
      this.ship.position.x + (Math.random() * 2 - 1) * 15,
      -BOUND_X + 3.2,
      BOUND_X - 3.2,
    );
    const z = this.ship.position.z - lead - Math.random() * 16;

    let mesh: THREE.Mesh;
    let radius = 1.6;
    if (theme === 'ice') {
      // Icicle: stretched shard, bright enough to read against the glacier.
      mesh = new THREE.Mesh(this.geoHazardShard, this.matHazard);
      mesh.scale.set(0.72, 2.1, 0.72);
      radius = 1.45;
    } else if (theme === 'city') {
      // Torn neon panel from a billboard.
      mesh = new THREE.Mesh(this.geoHazardSlab, this.matHazard);
      mesh.scale.set(1.9, 0.32, 0.5);
      radius = 1.75;
    } else if (theme === 'ruins') {
      // Falling sandstone block.
      mesh = new THREE.Mesh(this.geoHazardSlab, this.matHazard);
      mesh.scale.set(1.45, 1.05, 1.15);
      radius = 1.7;
    } else if (theme === 'asteroids') {
      // Micro-meteor.
      mesh = new THREE.Mesh(this.geoHazardShard, this.matHazard);
      mesh.scale.set(1.05, 1.3, 1.0);
      radius = 1.55;
    } else {
      // Lava / acid projectile thrown up out of the river below.
      mesh = new THREE.Mesh(this.geoHazardOrb, this.matHazard);
      const scale = 1.15 + Math.random() * 0.45;
      mesh.scale.set(scale, scale * (theme === 'acid' ? 0.82 : 1.1), scale);
      radius = scale * 1.5;
      const core = new THREE.Mesh(this.geoHazardOrb, this.matHazardGlow);
      core.scale.setScalar(0.55);
      mesh.add(core);
    }
    mesh.position.set(x, startY, z);
    mesh.rotation.set(Math.random() * Math.PI, Math.random() * Math.PI, Math.random() * Math.PI);
    this.world.add(mesh);
    this.hazards.push({
      mesh,
      vel: new THREE.Vector3((Math.random() * 2 - 1) * 2.6, velY, 0),
      spin: new THREE.Vector3(
        (Math.random() * 2 - 1) * 2.4,
        (Math.random() * 2 - 1) * 2.4,
        (Math.random() * 2 - 1) * 2.4,
      ),
      radius,
      damage,
      life: launched ? 5 : (startY - floorY) / Math.abs(velY) + 1.6,
      gravity,
      floorY,
      spent: false,
    });
  }

  private updateHazards(dt: number): void {
    const ship = this.ship;
    for (let i = this.hazards.length - 1; i >= 0; i--) {
      const hazard = this.hazards[i];
      hazard.life -= dt;
      const pos = hazard.mesh.position;
      pos.addScaledVector(hazard.vel, dt);
      hazard.vel.y += hazard.gravity * dt;
      hazard.mesh.rotation.x += hazard.spin.x * dt;
      hazard.mesh.rotation.y += hazard.spin.y * dt;
      hazard.mesh.rotation.z += hazard.spin.z * dt;

      if (!hazard.spent && this.status === 'playing' && pos.distanceTo(ship.position) < hazard.radius + 1.9) {
        hazard.spent = true;
        this.hurt(hazard.damage);
        this.audio.explosion();
        this.explode(pos, this.level.theme === 'ice' ? 'cyan' : this.level.theme === 'acid' ? 'acid' : 'orange', 9, 0.95);
        this.spawnShockwave(pos, this.impactColor(), 0.6);
      }

      const grounded = pos.y < hazard.floorY;
      if (hazard.spent || grounded || hazard.life <= 0) {
        // Splash where it lands, so the corridor keeps feeling alive.
        if (grounded && !hazard.spent) {
          this.explode(
            pos,
            this.level.theme === 'ice' ? 'cyan' : this.level.theme === 'acid' ? 'acid' : 'orange',
            5,
            0.6,
          );
          if (this.level.theme === 'ice' || this.level.theme === 'lava' || this.level.theme === 'acid') {
            this.spawnShockwave(pos, this.impactColor(), 0.45);
          }
        }
        hazard.mesh.removeFromParent();
        this.hazards.splice(i, 1);
      }
    }
  }

  private clearHazards(): void {
    for (const hazard of this.hazards) hazard.mesh.removeFromParent();
    this.hazards = [];
  }

  private bossCount(): number {
    return this.level.kind === 'rail' ? this.level.bosses.length : 0;
  }

  private currentBoss(): BossDef {
    if (this.phase === 'finale') {
      const skull = skullBossFor(this.level.theme);
      return {
        name: skull.name,
        kind: 'skull',
        hp: Math.round(skull.hp * (0.85 + this.level.difficulty * 0.1)),
        scale: skull.scale,
        core: skull.core,
        pattern: 'retro',
        tagline: skull.tagline,
      };
    }
    const list = this.level.bosses;
    return list[Math.min(this.bossIndex, list.length - 1)] ?? list[0];
  }

  private buildArena(): void {
    this.mode = 'boss';
    this.bolts = [];
    // No corridor debris survives into the boss room.
    this.clearHazards();
    const def = this.currentBoss();
    this.bossHp = def.hp;
    this.bossMax = def.hp;
    this.bossPhase = 1;
    this.bossAlive = true;
    this.bossBurst = 2.2;
    this.bossRadial = 4.6;
    this.bossTelegraph = 0;
    this.bossPendingRadial = false;
    this.bossExposed = 0;
    this.bossSpawned = 0;

    const center = this.arenaCenter;
    if (this.level.theme === 'city') center.y = 46;

    this.ship.position.set(center.x, center.y + 4, center.z + 104);
    this.vel.set(0, 0, 0);
    this.flightSpeed = 0;
    this.flightBank = 0;
    this.steerX = 0;
    this.steerY = 0;
    this.prevShipZ = this.ship.position.z;
    this.camera.position.copy(this.ship.position).add(new THREE.Vector3(0, 12, 30));
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(center);

    this.arenaObjects = [];
    this.finaleDomes = [];
    const finale = this.phase === 'finale';
    const themedFinale =
      finale &&
      (this.level.theme === 'ice' ||
        this.level.theme === 'lava' ||
        this.level.theme === 'ruins' ||
        this.level.theme === 'acid');
    if (this.level.theme === 'asteroids' || (finale && !themedFinale)) {
      const domeScale = finale ? 1.34 : 1;
      const dome = new THREE.Mesh(this.geoDome, this.matDome);
      dome.position.copy(center);
      dome.scale.setScalar(domeScale);
      this.world.add(dome);
      this.arenaObjects.push(dome);

      const wire = new THREE.Mesh(this.geoDomeWire, this.matDomeWire);
      wire.position.copy(center);
      wire.scale.setScalar(domeScale);
      this.world.add(wire);
      this.arenaObjects.push(wire);
      if (finale) this.finaleDomes = [dome, wire];
    }

    // Open-air arenas keep their energy hoops; the ice cavern uses its own lighting.
    if (this.level.theme !== 'ice') {
      for (let i = 0; i < 3; i++) {
        const ring = new THREE.Mesh(
          new THREE.TorusGeometry(ARENA_RADIUS * (0.34 + i * 0.12), 0.42, 6, 40),
          this.matRing,
        );
        ring.position.copy(center);
        const tilt = i === 0 ? 0 : i === 1 ? 0.42 : -0.42;
        const yaw = i === 0 ? 0 : i === 1 ? 0.5 : -0.5;
        ring.rotation.set(Math.PI / 2 + tilt, yaw, 0);
        this.world.add(ring);
        this.arenaObjects.push(ring);
      }
    }

    // Debris ring orbiting the arena so the fight has depth cues.
    if (this.level.theme !== 'ice' && this.level.theme !== 'ruins') {
      const rng = mulberry32((this.seed ^ Math.imul(this.bossIndex + 7, 0x85ebca6b)) >>> 0);
      const dummy = new THREE.Object3D();
      const debrisBuckets: THREE.Matrix4[][] = this.asteroidGeos.map(() => []);
      const shades: number[][] = this.asteroidGeos.map(() => []);
      for (let i = 0; i < 26; i++) {
        const angle = (i / 26) * Math.PI * 2 + rng() * 0.4;
        dummy.position.set(
          center.x + Math.cos(angle) * ARENA_RADIUS * 0.88,
          center.y + (rng() - 0.5) * 64,
          center.z + Math.sin(angle) * ARENA_RADIUS * 0.88,
        );
        const s = 0.8 + rng() * 1.7;
        dummy.scale.set(s, s * (0.7 + rng() * 0.6), s);
        dummy.rotation.set(rng() * Math.PI, rng() * Math.PI, rng() * Math.PI);
        dummy.updateMatrix();
        const variant = i % this.asteroidGeos.length;
        debrisBuckets[variant].push(dummy.matrix.clone());
        shades[variant].push(rng());
      }
      const tint = new THREE.Color();
      for (let variant = 0; variant < debrisBuckets.length; variant++) {
        const items = debrisBuckets[variant];
        if (items.length === 0) continue;
        const debris = new THREE.InstancedMesh(this.asteroidGeos[variant], this.matAsteroid, items.length);
        for (let i = 0; i < items.length; i++) {
          debris.setMatrixAt(i, items[i]);
          tint.setScalar(1).offsetHSL(0, 0, (shades[variant][i] - 0.5) * 0.16);
          debris.setColorAt(i, tint);
        }
        debris.instanceMatrix.needsUpdate = true;
        if (debris.instanceColor) debris.instanceColor.needsUpdate = true;
        debris.userData.keepGeo = true;
        debris.userData.keepMat = true;
        this.world.add(debris);
        this.arenaObjects.push(debris);
      }
    }

    // Ice and lava keep their enclosed themed arena through the finale; the
    // other sectors use the energy dome for the three-phase skull.
    if (this.level.theme === 'ice') this.buildIceCavern(center);
    if (this.level.theme === 'lava' || this.level.theme === 'acid') this.buildLavaCavern(center);
    if (this.level.theme === 'ruins') this.buildOasisArena(center);

    this.matBossCore.emissive.set(def.core);
    this.matBossGlow.emissive.set(def.core);
    this.matBossHolo.color.set(def.core);
    this.matBossAura.color.set(def.core);
    this.matBossIce.emissive.set(def.core);
    this.matBossIce.emissiveIntensity = 0.55;
    const boss =
      def.kind === 'warden'
        ? this.buildWarden()
        : def.kind === 'sentinel'
          ? this.buildSentinel()
          : def.kind === 'skull'
            ? this.buildSkull()
            : this.buildCore();
    // Final bosses have hand-built silhouettes; asteroid plating would bury them.
    if (!def.pattern) this.decorateBoss(boss, def);
    boss.scale.setScalar(def.scale);
    boss.position.copy(center).add(new THREE.Vector3(0, 8, -6));
    this.world.add(boss);
    this.bossGroup = boss;
    this.arenaObjects.push(boss);

    // Enter the arena already pointed at the boss.
    const toBoss = this.tmpA.copy(boss.position).sub(this.ship.position);
    const flatDist = Math.hypot(toBoss.x, toBoss.z) || 1;
    this.flightYaw = Math.atan2(-toBoss.x, -toBoss.z);
    this.flightPitch = Math.atan2(toBoss.y, flatDist);
    this.ship.rotation.set(this.flightPitch, this.flightYaw, 0, 'YXZ');
    this.tilt.rotation.set(0, 0, 0);
    this.camLook.copy(boss.position);
    this.rollTime = 0;
    this.rollCooldown = 0;
    this.rollGroup.rotation.set(0, 0, 0);
    this.recenterAim();

    const pivot = new THREE.Group();
    pivot.position.copy(boss.position);
    const beam = new THREE.Mesh(this.geoBeam, this.matBeam);
    beam.rotation.x = Math.PI / 2;
    beam.position.set(0, 0, 75);
    beam.visible = false;
    pivot.add(beam);
    this.world.add(pivot);
    this.arenaObjects.push(pivot);
    this.beamPivot = pivot;
    this.beamMesh = beam;

    const light = new THREE.PointLight(
      this.level.theme === 'ice'
        ? 0x8bdcff
        : this.level.theme === 'lava'
          ? 0xff5a00
          : this.level.theme === 'acid'
            ? 0x6dff3a
            : this.level.theme === 'city'
            ? 0xff6ad5
            : this.level.theme === 'ruins'
              ? 0xffc46b
              : 0xff8a3d,
      4.5,
      300,
    );
    light.position.copy(boss.position);
    this.world.add(light);
    this.arenaObjects.push(light);
    this.bossLight = light;

    const self = this;
    this.bossTarget = {
      radius: (def.kind === 'warden' ? 11 : def.kind === 'skull' ? 17 : 10) * def.scale,
      get alive() {
        return self.bossAlive;
      },
      getPosition: (out: THREE.Vector3) => out.copy(self.bossGroup!.position),
      damage: (amount: number) => self.damageBoss(amount),
    };
    this.compactWorld();
    this.audio.warn();
    this.bossFightTimer = 3;
    this.bossFightSiren = true;
    // Crossing the portal: a short whiteout hides the cut into the arena.
    this.flash = Math.max(this.flash, 0.92);
    this.spawnPopup(
      boss.position.clone(),
      this.phase === 'finale'
        ? `FINAL BOSS · ${def.name.toUpperCase()} · PHASE 1/3`
        : `BOSS ${this.bossIndex + 1}/${this.bossCount()} · ${def.name.toUpperCase()}`,
      'warn',
    );
    this.requestPointerLock();
    this.emit();
  }

  /**
   * A themed portal door seals the end of each rail stretch. It reads as a real
   * piece of architecture (framed ring, clamping segments, pylons anchored above
   * and below the lane) around a soft animated membrane, so the boss entrance no
   * longer looks like a plain wall at the end of the tunnel.
   */
  private buildBossGate(z: number, stage: number): void {
    this.disposeBossGate();
    const theme = this.level.theme;
    const def = this.level.bosses[Math.min(stage, this.level.bosses.length - 1)];
    const accent = new THREE.Color(def?.core ?? this.level.palette.ring);
    const light = accent.clone().lerp(new THREE.Color(0xffffff), 0.42);
    const radius = 31;
    const bore = radius - 3.4;
    const wallOuter = theme === 'lava' || theme === 'acid' ? 42 : 50;

    const gate = new THREE.Group();
    gate.position.set(0, theme === 'city' ? 4 : 2.2, z);

    // Solid, physically lit frame, matched to the sector's materials.
    const frameMat =
      theme === 'ice'
        ? new THREE.MeshPhysicalMaterial({
            color: 0x9ecfdd,
            emissive: 0x0a2833,
            emissiveIntensity: 0.28,
            roughness: 0.38,
            metalness: 0.02,
            clearcoat: 0.4,
            clearcoatRoughness: 0.4,
            flatShading: true,
          })
        : theme === 'lava'
          ? new THREE.MeshStandardMaterial({
              color: 0x2a1712,
              emissive: 0x2a0a02,
              emissiveIntensity: 0.5,
              roughness: 0.92,
              metalness: 0.14,
              flatShading: true,
            })
          : theme === 'acid'
            ? new THREE.MeshStandardMaterial({
                color: 0x1a2b19,
                emissive: 0x123a09,
                emissiveIntensity: 0.55,
                roughness: 0.9,
                metalness: 0.18,
                flatShading: true,
              })
          : theme === 'city'
            ? new THREE.MeshStandardMaterial({
                color: 0x1c2333,
                emissive: 0x0a0f1a,
                emissiveIntensity: 0.4,
                roughness: 0.3,
                metalness: 0.88,
                flatShading: true,
              })
            : theme === 'ruins'
              ? new THREE.MeshStandardMaterial({
                  color: 0xc79a62,
                  emissive: 0x3a2008,
                  emissiveIntensity: 0.32,
                  roughness: 0.88,
                  metalness: 0.04,
                  map: this.worldMaps.sandstoneMap,
                  normalMap: this.worldMaps.sandstoneNormal,
                  flatShading: true,
                })
              : new THREE.MeshStandardMaterial({
                color: 0x3a3f4b,
                emissive: 0x0b0f18,
                emissiveIntensity: 0.35,
                roughness: 0.62,
                metalness: 0.42,
                flatShading: true,
              });

    const trimMat = new THREE.MeshBasicMaterial({
      color: light,
      transparent: true,
      opacity: 0.8,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const haloMat = new THREE.MeshBasicMaterial({
      color: light,
      transparent: true,
      opacity: 0.14,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(radius, theme === 'ice' ? 2.8 : 2.5, 12, 84),
      frameMat,
    );
    gate.add(ring);

    // Bulkhead that seals the tunnel mouth around the portal: the stretch no
    // longer ends in an open tube, it ends in a powered door.
    const bulkMat = frameMat.clone();
    bulkMat.color.multiplyScalar(0.55);
    bulkMat.emissiveIntensity *= 0.5;
    const bulkhead = new THREE.Mesh(new THREE.RingGeometry(bore + 0.5, wallOuter, 84), bulkMat);
    bulkhead.position.z = -1.8;
    gate.add(bulkhead);

    const dummy = new THREE.Object3D();
    const ribCount = 20;
    const ribLen = wallOuter - bore;
    const ribs = new THREE.InstancedMesh(new THREE.BoxGeometry(0.9, ribLen, 1.1), frameMat, ribCount);
    for (let i = 0; i < ribCount; i++) {
      const a = (i / ribCount) * Math.PI * 2;
      const r = bore + ribLen / 2;
      dummy.position.set(Math.cos(a) * r, Math.sin(a) * r, -1.1);
      dummy.rotation.set(0, 0, a - Math.PI / 2);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      ribs.setMatrixAt(i, dummy.matrix);
    }
    ribs.instanceMatrix.needsUpdate = true;
    gate.add(ribs);

    // Glowing seams between the bulkhead plates make the door read at distance.
    const seamCount = 20;
    const seams = new THREE.InstancedMesh(new THREE.BoxGeometry(0.18, ribLen * 0.9, 0.3), trimMat, seamCount);
    for (let i = 0; i < seamCount; i++) {
      const a = ((i + 0.5) / seamCount) * Math.PI * 2;
      const r = bore + ribLen / 2;
      dummy.position.set(Math.cos(a) * r, Math.sin(a) * r, -0.8);
      dummy.rotation.set(0, 0, a - Math.PI / 2);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      seams.setMatrixAt(i, dummy.matrix);
    }
    seams.instanceMatrix.needsUpdate = true;
    gate.add(seams);

    for (const rr of [bore + 6, bore + 12.5, bore + 18.5]) {
      const band = new THREE.Mesh(new THREE.TorusGeometry(rr, 0.2, 5, 64), trimMat);
      band.position.z = -0.7;
      gate.add(band);
    }

    // Bolted clamps around the arch break the perfect circle into segments.
    const clampCount = 14;
    const clamps = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), frameMat, clampCount);
    for (let i = 0; i < clampCount; i++) {
      const a = (i / clampCount) * Math.PI * 2;
      dummy.position.set(Math.cos(a) * radius, Math.sin(a) * radius, 0.6);
      dummy.rotation.set(0, 0, a);
      dummy.scale.set(5.2, 2.8, 3.6);
      dummy.updateMatrix();
      clamps.setMatrixAt(i, dummy.matrix);
    }
    clamps.instanceMatrix.needsUpdate = true;
    gate.add(clamps);

    // Glowing trim on the face of the arch plus a thin inner iris ring.
    const trim = new THREE.Mesh(new THREE.TorusGeometry(radius, 0.34, 6, 84), trimMat);
    trim.position.z = 1.1;
    gate.add(trim);
    const inner = new THREE.Mesh(new THREE.TorusGeometry(bore, 0.26, 5, 72), trimMat);
    inner.position.z = 0.8;
    gate.add(inner);

    // Three approach arches frame the run-up so the portal is visible from far
    // back and the tunnel visibly funnels into it.
    for (let i = 0; i < 3; i++) {
      const archZ = 58 + i * 62;
      const archR = radius + 4 + i * 6;
      const arch = new THREE.Mesh(
        new THREE.TorusGeometry(archR, 0.75, 8, 64),
        i % 2 === 0 ? frameMat : bulkMat,
      );
      arch.position.z = archZ;
      gate.add(arch);
      const archGlow = new THREE.Mesh(new THREE.TorusGeometry(archR - 0.9, 0.16, 4, 64), trimMat);
      archGlow.position.z = archZ + 0.9;
      gate.add(archGlow);
    }

    // Membrane: procedural swirl in the boss's colour, additive so it glows
    // without washing the corridor out.
    const texture = this.makePortalTexture(light);
    this.bossGateTexture = texture;
    const membraneMat = new THREE.MeshBasicMaterial({
      map: texture,
      color: 0xffffff,
      transparent: true,
      opacity: 0.58,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const membrane = new THREE.Mesh(new THREE.CircleGeometry(bore, 72), membraneMat);
    membrane.position.z = -0.2;
    membrane.renderOrder = 2;
    gate.add(membrane);
    this.bossGateMembrane = membraneMat;
    this.bossGateSwirls.push(membrane);

    const swirlMat = membraneMat.clone();
    swirlMat.opacity = 0.28;
    const swirl = new THREE.Mesh(new THREE.CircleGeometry(bore * 0.72, 64), swirlMat);
    swirl.position.z = 0.45;
    swirl.renderOrder = 3;
    gate.add(swirl);
    this.bossGateSwirls.push(swirl);

    const halo = new THREE.Mesh(new THREE.CircleGeometry(wallOuter * 0.88, 64), haloMat);
    halo.position.z = -2.6;
    halo.renderOrder = 1;
    gate.add(halo);
    this.bossGateHalo = haloMat;

    // Twelve sequencer glyphs around the rim make the door feel powered.
    const glyphMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const glyphCount = 12;
    const glyphs = new THREE.InstancedMesh(
      new THREE.BoxGeometry(0.52, 1.45, 0.26),
      glyphMat,
      glyphCount,
    );
    for (let i = 0; i < glyphCount; i++) {
      const a = (i / glyphCount) * Math.PI * 2;
      dummy.position.set(Math.cos(a) * (bore + 1.5), Math.sin(a) * (bore + 1.5), 1.3);
      dummy.rotation.set(0, 0, a);
      dummy.scale.set(1, i % 3 === 0 ? 1.5 : 0.85, 1);
      dummy.updateMatrix();
      glyphs.setMatrixAt(i, dummy.matrix);
      glyphs.setColorAt(i, light.clone().multiplyScalar(0.3));
    }
    glyphs.instanceMatrix.needsUpdate = true;
    if (glyphs.instanceColor) glyphs.instanceColor.needsUpdate = true;
    gate.add(glyphs);
    this.bossGateGlyphs = glyphs;
    this.bossGateGlyphCount = glyphCount;
    this.bossGateGlyphColor.copy(light);

    // Pylons anchor the gate above and below the flight lane.
    const pylonGeo = new THREE.BoxGeometry(5.4, 56, 6.2);
    const stripGeo = new THREE.BoxGeometry(0.5, 40, 0.5);
    for (const side of [-1, 1]) {
      const pylon = new THREE.Mesh(pylonGeo, frameMat);
      pylon.position.set(side * (radius + 4.4), 0, 0.4);
      gate.add(pylon);
      const strip = new THREE.Mesh(stripGeo, trimMat);
      strip.position.set(side * (radius + 4.4 - 2.8), 0, 2.2);
      gate.add(strip);
    }

    // Theme dressing: ice crystals, molten shards or neon fins on the rim.
    if (theme === 'ice' || theme === 'lava' || theme === 'acid') {
      const shardGeo =
        theme === 'ice' ? new THREE.OctahedronGeometry(1, 0) : new THREE.DodecahedronGeometry(1, 0);
      const shardCount = 10;
      const shards = new THREE.InstancedMesh(shardGeo, frameMat, shardCount);
      for (let i = 0; i < shardCount; i++) {
        const a = (i / shardCount) * Math.PI * 2 + 0.2;
        const rr = radius + 2.4 + (i % 2) * 2.2;
        dummy.position.set(Math.cos(a) * rr, Math.sin(a) * rr, 0.4);
        dummy.rotation.set(a * 0.4, a, a);
        dummy.scale.set(1.8, 3.4 + (i % 3) * 1.3, 1.8);
        dummy.updateMatrix();
        shards.setMatrixAt(i, dummy.matrix);
      }
      shards.instanceMatrix.needsUpdate = true;
      gate.add(shards);
    } else if (theme === 'city') {
      const finCount = 14;
      const fins = new THREE.InstancedMesh(new THREE.BoxGeometry(0.35, 4.2, 0.4), trimMat, finCount);
      for (let i = 0; i < finCount; i++) {
        const a = (i / finCount) * Math.PI * 2;
        dummy.position.set(Math.cos(a) * (radius + 3), Math.sin(a) * (radius + 3), 1.8);
        dummy.rotation.set(0, 0, a);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        fins.setMatrixAt(i, dummy.matrix);
      }
      fins.instanceMatrix.needsUpdate = true;
      gate.add(fins);
    }

    const lightFx = new THREE.PointLight(accent.getHex(), 5, 320, 2);
    lightFx.position.set(0, 0, -2);
    gate.add(lightFx);
    this.bossGateLight = lightFx;

    this.world.add(gate);
    this.bossGate = gate;
    this.bossGateTime = 0;
  }

  /** Soft spiral membrane texture used by the boss portal. */
  private makePortalTexture(color: THREE.Color): THREE.CanvasTexture {
    const size = 512;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    const hex = color.getHexString();
    const ar = parseInt(hex.slice(0, 2), 16);
    const ag = parseInt(hex.slice(2, 4), 16);
    const ab = parseInt(hex.slice(4, 6), 16);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    if (!ctx) return texture;

    const c = size / 2;
    const grad = ctx.createRadialGradient(c, c, 3, c, c, c);
    grad.addColorStop(0, 'rgba(255,255,255,0.9)');
    grad.addColorStop(0.22, `rgba(${ar},${ag},${ab},0.8)`);
    grad.addColorStop(0.56, `rgba(${ar},${ag},${ab},0.36)`);
    grad.addColorStop(0.82, `rgba(${ar},${ag},${ab},0.1)`);
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    ctx.lineCap = 'round';
    for (let arm = 0; arm < 6; arm++) {
      const offset = (arm / 6) * Math.PI * 2;
      ctx.beginPath();
      for (let i = 0; i <= 72; i++) {
        const t = i / 72;
        const rr = 10 + t * (c - 18);
        const a = offset + t * 2.4;
        const x = c + Math.cos(a) * rr;
        const y = c + Math.sin(a) * rr;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = `rgba(255,255,255,${0.09 + (arm % 2) * 0.045})`;
      ctx.lineWidth = 3.2;
      ctx.stroke();
    }
    for (const [scale, alpha] of [[0.34, 0.2], [0.52, 0.14], [0.7, 0.09]] as const) {
      ctx.beginPath();
      ctx.arc(c, c, c * scale, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(${ar},${ag},${ab},${alpha})`;
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    return texture;
  }

  /** Counter-rotating swirl, breathing light and a running glyph sequence. */
  private updateBossGate(dt: number): void {
    if (!this.bossGate) return;
    // The door spins up and brightens as the fighter closes in, so the last
    // seconds of the stretch read as "entering" rather than "reaching a wall".
    const gap = this.ship.position.z - this.bossGate.position.z;
    const near = THREE.MathUtils.clamp(1 - gap / 230, 0, 1);
    this.bossGateTime += dt * (1 + near * 1.5);
    const t = this.bossGateTime;
    if (this.bossGateSwirls[0]) this.bossGateSwirls[0].rotation.z = -t * 0.22;
    if (this.bossGateSwirls[1]) this.bossGateSwirls[1].rotation.z = t * 0.34;
    const breathe = 0.5 + Math.sin(t * 1.7) * 0.5;
    if (this.bossGateMembrane) this.bossGateMembrane.opacity = 0.38 + near * 0.22 + breathe * 0.12;
    if (this.bossGateHalo) this.bossGateHalo.opacity = 0.08 + near * 0.06 + breathe * 0.05;
    if (this.bossGateLight) this.bossGateLight.intensity = 3.6 + near * 4.6 + breathe * 1.3;
    const glyphs = this.bossGateGlyphs;
    if (glyphs) {
      for (let i = 0; i < this.bossGateGlyphCount; i++) {
        const pulse = Math.max(0, Math.sin(t * 2.1 - i * 0.62));
        const lit = 0.18 + pulse * pulse * pulse * (0.95 + near * 0.5);
        this.gateGlyphTint.copy(this.bossGateGlyphColor).multiplyScalar(lit);
        glyphs.setColorAt(i, this.gateGlyphTint);
      }
      if (glyphs.instanceColor) glyphs.instanceColor.needsUpdate = true;
    }
  }

  private disposeBossGate(): void {
    const gate = this.bossGate;
    if (gate) {
      this.world.remove(gate);
      gate.traverse((obj) => {
        const instanced = obj as THREE.InstancedMesh;
        if (instanced.isInstancedMesh) instanced.dispose();
        const mesh = obj as THREE.Mesh;
        mesh.geometry?.dispose();
        const mat = mesh.material;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else mat?.dispose();
      });
    }
    this.bossGateTexture?.dispose();
    this.bossGateTexture = null;
    this.bossGate = null;
    this.bossGateMembrane = null;
    this.bossGateHalo = null;
    this.bossGateGlyphs = null;
    this.bossGateGlyphCount = 0;
    this.bossGateSwirls = [];
    this.bossGateLight = null;
    this.bossGateTime = 0;
  }

  private buildCore(): THREE.Group {
    const boss = new THREE.Group();
    const core = new THREE.Mesh(new THREE.IcosahedronGeometry(9, 1), this.matBossCore);
    core.name = 'core';
    boss.add(core);
    for (let i = 0; i < 2; i++) {
      const shell = new THREE.Mesh(new THREE.TorusGeometry(13 + i * 3, 1.2, 6, 26), this.matBossShell);
      shell.rotation.set(Math.PI / 2 + i * 0.6, i * 0.5, 0);
      boss.add(shell);
    }
    for (const side of [-1, 1]) {
      const pod = new THREE.Mesh(new THREE.SphereGeometry(2.6, 8, 6), this.matBossGlow);
      pod.position.set(side * 11, 0, 0);
      boss.add(pod);
    }
    return boss;
  }

  private buildWarden(): THREE.Group {
    const boss = new THREE.Group();
    const hull = new THREE.Mesh(new THREE.BoxGeometry(28, 5.4, 10), this.matBossShell);
    boss.add(hull);

    const spine = new THREE.Mesh(new THREE.BoxGeometry(7, 8, 15), this.matBossShell);
    boss.add(spine);

    const eye = new THREE.Mesh(new THREE.SphereGeometry(4.6, 12, 8), this.matBossCore);
    eye.name = 'core';
    eye.position.set(0, 0, -5);
    boss.add(eye);

    for (const side of [-1, 1]) {
      const pylon = new THREE.Mesh(new THREE.BoxGeometry(3.4, 3.4, 24), this.matBossShell);
      pylon.position.set(side * 15, 0, 2);
      boss.add(pylon);

      const engine = new THREE.Mesh(new THREE.SphereGeometry(1.9, 8, 6), this.matBossGlow);
      engine.position.set(side * 15, 0, 14);
      boss.add(engine);

      const fin = new THREE.Mesh(new THREE.BoxGeometry(0.8, 9, 9), this.matBossShell);
      fin.position.set(side * 9, 3, 4);
      fin.rotation.z = side * 0.3;
      boss.add(fin);
    }

    for (let i = 0; i < 2; i++) {
      const halo = new THREE.Mesh(new THREE.TorusGeometry(17 + i * 4, 0.8, 6, 30), this.matRing);
      halo.rotation.set(Math.PI / 2 + i * 0.5, i * 0.4, 0);
      boss.add(halo);
    }
    return boss;
  }

  private buildSentinel(): THREE.Group {
    const boss = new THREE.Group();
    const core = new THREE.Mesh(new THREE.OctahedronGeometry(7.5, 0), this.matBossCore);
    core.name = 'core';
    boss.add(core);

    const cage = new THREE.Mesh(new THREE.TorusGeometry(11.5, 0.9, 6, 24), this.matBossShell);
    cage.rotation.set(Math.PI / 3, 0.4, 0);
    boss.add(cage);

    for (let i = 0; i < 4; i++) {
      const angle = (i / 4) * Math.PI * 2 + Math.PI / 4;
      const arm = new THREE.Mesh(new THREE.BoxGeometry(2.2, 2.2, 13), this.matBossShell);
      arm.position.set(Math.cos(angle) * 10.5, Math.sin(angle) * 10.5, 0);
      arm.rotation.z = angle;
      boss.add(arm);

      const tip = new THREE.Mesh(new THREE.SphereGeometry(2.1, 8, 6), this.matBossGlow);
      tip.position.set(Math.cos(angle) * 10.5, Math.sin(angle) * 10.5, 6.5);
      boss.add(tip);

      const spike = new THREE.Mesh(new THREE.ConeGeometry(1.5, 6, 5), this.matBossShell);
      spike.rotation.x = -Math.PI / 2;
      spike.position.set(Math.cos(angle) * 10.5, Math.sin(angle) * 10.5, -7);
      boss.add(spike);
    }
    return boss;
  }

  /** Skull: themed flying cranium with a glowing weak point at its centre. */
  private buildSkull(): THREE.Group {
    const boss = new THREE.Group();
    const cranium = new THREE.Mesh(new THREE.SphereGeometry(9, 16, 12), this.matBossShell);
    cranium.scale.set(1, 1.02, 1.12);
    cranium.position.y = 3;
    boss.add(cranium);

    const brow = new THREE.Mesh(new THREE.BoxGeometry(17, 1.6, 3), this.matBossMetal);
    brow.position.set(0, 4.6, 7.2);
    boss.add(brow);

    // Eye sockets: dark voids with the weak point burning between them.
    for (const side of [-1, 1]) {
      const socket = new THREE.Mesh(new THREE.SphereGeometry(3.1, 10, 8), this.matBossMetal);
      socket.position.set(side * 4.1, 1.6, 7.4);
      socket.scale.set(1, 0.9, 0.55);
      boss.add(socket);
    }
    const eye = new THREE.Mesh(new THREE.SphereGeometry(2.1, 12, 9), this.matBossCore);
    eye.name = 'core';
    eye.position.set(0, 1.8, 8.6);
    boss.add(eye);

    const nose = new THREE.Mesh(new THREE.ConeGeometry(1.5, 2.8, 4), this.matBossMetal);
    nose.rotation.x = -Math.PI / 2;
    nose.position.set(0, -1.2, 9.2);
    boss.add(nose);

    const jaw = new THREE.Mesh(new THREE.BoxGeometry(10.5, 3.4, 7.5), this.matBossShell);
    jaw.position.set(0, -6.2, 5.4);
    boss.add(jaw);

    for (let i = 0; i < 8; i++) {
      const tooth = new THREE.Mesh(new THREE.ConeGeometry(0.55, 2.2, 4), this.matBossGold);
      tooth.position.set((i - 3.5) * 1.35, -3.6, 8.6);
      tooth.rotation.x = Math.PI;
      boss.add(tooth);
    }

    // Cheekbones and horns give the silhouette its readable skull profile.
    for (const side of [-1, 1]) {
      const cheek = new THREE.Mesh(new THREE.BoxGeometry(3.2, 2.4, 4.4), this.matBossMetal);
      cheek.position.set(side * 7.6, -1.8, 5.2);
      cheek.rotation.z = side * 0.35;
      boss.add(cheek);
      const horn = new THREE.Mesh(new THREE.ConeGeometry(1.7, 7.5, 5), this.matBossGold);
      horn.position.set(side * 8.6, 6.6, -1.4);
      horn.rotation.z = side * -0.7;
      boss.add(horn);
    }

    // Sector dressing: rock chunks, neon plates or crystal shards on the cranium.
    for (let i = 0; i < 7; i++) {
      const angle = (i / 7) * Math.PI * 2;
      if (this.level.theme === 'asteroids') {
        const rock = new THREE.Mesh(this.geoBossRock, this.matBossRock);
        rock.position.set(Math.cos(angle) * 7.4, 2 + Math.sin(angle) * 5, Math.sin(angle) * 5.4);
        rock.scale.setScalar(1.1 + (i % 3) * 0.5);
        boss.add(rock);
      } else if (this.level.theme === 'city') {
        const plate = new THREE.Mesh(this.geoBossPlate, this.matBossGlow);
        plate.position.set(Math.cos(angle) * 7.8, 2 + Math.sin(angle) * 5.2, Math.sin(angle) * 5.6);
        plate.scale.set(2.2, 0.24, 0.24);
        plate.rotation.set(0, -angle, 0);
        boss.add(plate);
      } else {
        const shard = new THREE.Mesh(this.geoBossShard, this.matBossIce);
        shard.position.set(Math.cos(angle) * 7.2, 2 + Math.sin(angle) * 5, Math.sin(angle) * 5.2);
        shard.scale.set(0.9, 2.4, 0.9);
        shard.rotation.set(angle * 0.4, angle, 0);
        boss.add(shard);
      }
    }

    const halo = new THREE.Mesh(new THREE.TorusGeometry(14, 0.55, 6, 36), this.matBossGlow);
    halo.position.y = 2;
    halo.rotation.x = Math.PI / 2.1;
    this.addGothicDressing(boss);
    boss.add(halo);
    return boss;
  }

  /**
   * Sector armour layered over the base silhouette: mining rock and ore on Kepler,
   * neon plating and holo panels over Neón Prime, frozen crystal armour in the tunnel.
   */
  private decorateBoss(boss: THREE.Group, def: BossDef): void {
    const rng = mulberry32((this.seed ^ Math.imul(this.bossIndex + 31, 0x9e3779b9) ^ def.core) >>> 0);
    const finalBoss = this.bossIndex === this.bossCount() - 1;
    const warden = def.kind === 'warden';
    const round = !warden;

    const adorn = (
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      pos: [number, number, number],
      scale: [number, number, number],
      rot: [number, number, number] = [0, 0, 0],
    ): THREE.Mesh => {
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(...pos);
      mesh.scale.set(...scale);
      mesh.rotation.set(...rot);
      mesh.userData.keepGeo = true;
      boss.add(mesh);
      return mesh;
    };

    const anchor = (index: number): [number, number, number] => {
      if (!warden) {
        const angle = (index / 11) * Math.PI * 2 + rng() * 0.6;
        const radius = 8 + rng() * 7;
        return [Math.cos(angle) * radius, Math.sin(angle) * radius * 0.8, (rng() * 2 - 1) * 7];
      }
      const side = index % 2 === 0 ? -1 : 1;
      const lane = index % 3;
      if (lane === 0) return [side * (8 + rng() * 12), (rng() * 2 - 1) * 4.5, (rng() * 2 - 1) * 7];
      if (lane === 1) return [side * (12 + rng() * 7), 2.5 + rng() * 3.2, (rng() * 2 - 1) * 5];
      return [side * (5 + rng() * 14), -3.5 - rng() * 2, (rng() * 2 - 1) * 6];
    };

    if (this.level.theme === 'asteroids') {
      const chunks = warden ? 14 : 11;
      for (let i = 0; i < chunks; i++) {
        const [x, y, z] = anchor(i);
        const s = 1.5 + rng() * (warden ? 3.2 : 2.4);
        adorn(
          this.geoBossRock,
          this.matBossRock,
          [x, y, z],
          [s, s * (0.7 + rng() * 0.5), s],
          [rng() * Math.PI, rng() * Math.PI, rng() * Math.PI],
        );
        if (i % 2 === 0) {
          const vein = 0.5 + rng() * 0.85;
          adorn(
            this.geoBossShard,
            this.matBossGlow,
            [x * (1.12 + rng() * 0.15), y * 1.18, z + (rng() - 0.5) * 2],
            [vein * 0.55, vein * 1.8, vein * 0.55],
            [rng() * Math.PI, rng() * Math.PI, rng() * Math.PI],
          );
        }
      }
      // Broken mining rings and drill spines soldered onto the hull.
      adorn(this.geoBossRing, this.matBossMetal, [0, 0, 0], [warden ? 20 : 15, warden ? 20 : 15, 1], [0.4, 0.2, 0.6]);
      if (warden) {
        for (const side of [-1, 1]) {
          adorn(this.geoBossPlate, this.matBossMetal, [side * 17, -1, -6], [2.2, 1.1, 8.5], [0.14, 0, 0]);
          adorn(this.geoBossShard, this.matBossGlow, [side * 17, -1, -10.6], [0.75, 1.6, 0.75]);
        }
      }
      if (finalBoss) {
        for (let i = 0; i < 4; i++) {
          const angle = (i / 4) * Math.PI * 2 + 0.4;
          adorn(
            this.geoBossRock,
            this.matBossRock,
            [Math.cos(angle) * 5, (warden ? 5.2 : 11) + Math.sin(angle) * 1.4, Math.sin(angle) * 4],
            [2.4, 2.8, 2.4],
            [rng() * Math.PI, rng() * Math.PI, rng() * Math.PI],
          );
        }
      }
      return;
    }

    if (this.level.theme === 'city') {
      // Armour plating, hot neon rails and floating holo-panels.
      const plates = warden ? 7 : 5;
      for (let i = 0; i < plates; i++) {
        const [x, y, z] = anchor(i);
        adorn(
          this.geoBossPlate,
          this.matBossMetal,
          [x, y, z],
          [2.4 + rng() * 3.4, 0.24 + rng() * 0.5, 1.3 + rng() * 3.6],
          [rng() * 0.4 - 0.2, rng() * Math.PI, rng() * 0.4 - 0.2],
        );
      }
      const bars = warden ? 10 : 8;
      for (let i = 0; i < bars; i++) {
        const [x, y, z] = anchor(i + 2);
        const vertical = i % 2 === 0;
        adorn(
          this.geoBossPlate,
          this.matBossGlow,
          [x * 1.03, y * 1.04, z],
          vertical ? [0.3, 1.8 + rng() * 3.2, 0.3] : [2.2 + rng() * 3.5, 0.24, 0.24],
          [0, rng() * 0.5, 0],
        );
      }
      // Holographic ad planes framing the silhouette.
      for (let i = 0; i < (finalBoss ? 3 : 2); i++) {
        const plane = new THREE.Mesh(new THREE.PlaneGeometry(6.5 + rng() * 3.5, 3.6 + rng() * 2), this.matBossHolo);
        const angle = (i / 3) * Math.PI + rng() * 0.8;
        plane.position.set(Math.cos(angle) * (warden ? 19 : 14), (rng() - 0.5) * 5, Math.sin(angle) * (warden ? 7 : 9));
        plane.rotation.set(0, angle + Math.PI / 2, (rng() - 0.5) * 0.3);
        boss.add(plane);
        for (const edge of [-1, 1]) {
          adorn(
            this.geoBossPlate,
            this.matBossGlow,
            [plane.position.x, plane.position.y + edge * 2, plane.position.z],
            [4.8, 0.1, 0.1],
            [0, plane.rotation.y, 0],
          );
        }
      }
      // Antenna masts with beacons.
      for (const side of warden ? [-1, 1] : [-1]) {
        adorn(
          this.geoBossPlate,
          this.matBossMetal,
          [side * (warden ? 13 : 2), warden ? 6.4 : 12, warden ? 2 : -2],
          [0.35, warden ? 6 : 5, 0.35],
          [0, 0, side * 0.06],
        );
        adorn(
          this.geoBossShard,
          this.matBossGlow,
          [side * (warden ? 13 : 2), warden ? 9.5 : 14.6, warden ? 2 : -2],
          [0.5, 0.8, 0.5],
        );
      }
      if (finalBoss) {
        adorn(this.geoBossRing, this.matBossGlow, [0, 0, -2], [warden ? 23 : 18, warden ? 23 : 18, 1], [1.2, 0.3, 0.2]);
      }
      return;
    }

    if (this.level.theme === 'ruins') {
      // Carved stone chunks, mossy plates and glowing rune seams.
      const stones = warden ? 12 : 9;
      for (let i = 0; i < stones; i++) {
        const [x, y, z] = anchor(i);
        const s = 1.7 + rng() * (warden ? 2.8 : 2.3);
        adorn(
          this.geoBossRock,
          this.matBossStone,
          [x, y, z],
          [s, s * (0.65 + rng() * 0.6), s],
          [rng() * Math.PI, rng() * Math.PI, rng() * Math.PI],
        );
        if (i % 3 === 0) {
          adorn(
            this.geoBossShard,
            this.matBossGlow,
            [x * 1.04, y * 1.05, z],
            [0.3, 0.9 + s * 0.35, 0.3],
            [0, rng() * Math.PI, 0],
          );
        }
      }
      for (let i = 0; i < (finalBoss ? 7 : 5); i++) {
        const [x, y, z] = anchor(i + 3);
        adorn(
          this.geoBossPlate,
          this.matFoliage,
          [x, y - 1, z],
          [0.5, 1.4 + rng() * 2.6, 0.4],
          [0, rng() * Math.PI, (rng() - 0.5) * 0.3],
        );
      }
      adorn(
        this.geoBossRing,
        this.matBossStone,
        [0, 0, 0],
        [warden ? 20 : 15, warden ? 20 : 15, 1],
        [1.0, 0.2, 0.3],
      );
      if (finalBoss) {
        for (let i = 0; i < 5; i++) {
          const angle = (i / 5) * Math.PI * 2;
          adorn(
            this.geoBossRock,
            this.matBossStone,
            [Math.cos(angle) * 8, (warden ? 6.4 : 12) + Math.sin(angle) * 1.6, Math.sin(angle) * 5],
            [2.2, 3.4, 2.2],
            [rng() * Math.PI, rng() * Math.PI, rng() * Math.PI],
          );
        }
      }
      return;
    }

    if (this.level.theme === 'acid') {
      // Corroded basalt growths with glowing acid veins seeping through them.
      const chunks = warden ? 13 : 10;
      for (let i = 0; i < chunks; i++) {
        const [x, y, z] = anchor(i);
        const s = 1.5 + rng() * (warden ? 3 : 2.3);
        adorn(
          this.geoBossRock,
          this.matBossRock,
          [x, y, z],
          [s, s * (0.7 + rng() * 0.5), s],
          [rng() * Math.PI, rng() * Math.PI, rng() * Math.PI],
        );
        if (i % 2 === 0) {
          adorn(
            this.geoBossShard,
            this.matBossGlow,
            [x * 1.08, y * 1.12, z + (rng() - 0.5) * 2],
            [0.4, 1.2 + rng() * 1.4, 0.4],
            [rng() * Math.PI, rng() * Math.PI, rng() * Math.PI],
          );
        }
      }
      // Eroded armour plates bolted over the shell.
      for (let i = 0; i < (finalBoss ? 7 : 5); i++) {
        const [x, y, z] = anchor(i + 2);
        adorn(
          this.geoBossPlate,
          this.matBossMetal,
          [x, y, z],
          [2.2 + rng() * 2.8, 0.3 + rng() * 0.4, 1.4 + rng() * 3],
          [rng() * 0.3 - 0.15, rng() * Math.PI, rng() * 0.3 - 0.15],
        );
      }
      adorn(
        this.geoBossRing,
        this.matBossGlow,
        [0, 0, -1],
        [warden ? 21 : 16, warden ? 21 : 16, 1],
        [0.9, 0.25, 0.4],
      );
      return;
    }

    // Ice: crystal veins, frozen plates, hanging icicles and aurora veils.
    const crystals = warden ? 9 : 7;
    for (let i = 0; i < crystals; i++) {
      const [x, y, z] = anchor(i);
      const s = 0.9 + rng() * (warden ? 2.3 : 1.9);
      adorn(
        this.geoBossShard,
        this.matBossIce,
        [x, y, z],
        [s * 0.65, s * 1.75, s * 0.6],
        [rng() * 0.7 - 0.35, rng() * Math.PI, rng() * 0.7 - 0.35],
      );
      if (i % 2 === 0) {
        adorn(
          this.geoBossShard,
          this.matBossGlow,
          [x * 1.02, y * 1.04, z],
          [s * 0.18, s * 0.9, s * 0.18],
          [0, rng() * Math.PI, 0],
        );
      }
    }
    for (let i = 0; i < 4; i++) {
      const [x, y, z] = anchor(i + 5);
      adorn(
        this.geoBossRock,
        this.matBossIce,
        [x, y - 1, z],
        [2.6 + rng() * 2.4, 0.5 + rng() * 0.7, 1.8 + rng() * 2.2],
        [rng() * 0.5, rng() * Math.PI, rng() * 0.5],
      );
    }
    const icicles = warden ? 7 : 5;
    for (let i = 0; i < icicles; i++) {
      const angle = (i / icicles) * Math.PI * 2 + rng() * 0.4;
      const radius = (warden ? 13 : 9) + rng() * 4;
      adorn(
        this.geoIce,
        this.matBossIce,
        [Math.cos(angle) * radius, -5 - rng() * 3, Math.sin(angle) * radius * 0.7],
        [0.4 + rng() * 0.35, 0.9 + rng() * 1.1, 0.4 + rng() * 0.35],
        [Math.PI, rng() * Math.PI, 0],
      );
    }
    for (let i = 0; i < (finalBoss ? 3 : 2); i++) {
      const veil = new THREE.Mesh(
        new THREE.PlaneGeometry(16 + rng() * 8, 7 + rng() * 4),
        this.matBossAura,
      );
      veil.position.set((rng() - 0.5) * 8, (rng() - 0.5) * 6, (i % 2 === 0 ? -1 : 1) * (10 + rng() * 5));
      veil.rotation.set(0, (rng() - 0.5) * 0.8, (rng() - 0.5) * 0.8);
      boss.add(veil);
    }
    adorn(this.geoBossRing, this.matBossHolo, [0, 0, 0], [warden ? 18 : 13, warden ? 18 : 13, 1], [1.1, 0.2, 0.4]);
    if (finalBoss) {
      for (let i = 0; i < 5; i++) {
        const angle = (i / 5) * Math.PI * 2;
        adorn(
          this.geoBossShard,
          this.matBossIce,
          [Math.cos(angle) * 7, (warden ? 6.2 : 12) + Math.sin(angle) * 2, Math.sin(angle) * 5],
          [1.2, 3.4, 1.2],
          [rng() * 0.4, rng() * Math.PI, rng() * 0.4],
        );
      }
    }
  }

  /** Removes the arena (dome, debris, boss, beam) when advancing to the next stage. */
  private clearArena(): void {
    if (this.bossGroup) {
      this.bossGroup.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.userData.keepGeo) mesh.geometry?.dispose();
      });
    }
    if (this.iceCavern) {
      this.iceCavern.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        mesh.geometry?.dispose();
        const mat = mesh.material;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else mat?.dispose();
      });
      this.iceCavern = null;
    }
    for (const obj of this.arenaObjects) {
      obj.traverse((child) => {
        const instanced = child as THREE.InstancedMesh;
        if (instanced.isInstancedMesh) instanced.dispose();
      });
      this.world.remove(obj);
    }
    this.arenaObjects = [];
    for (const drone of this.drones) this.world.remove(drone.group);
    this.drones = [];
    for (const ring of this.healRings) this.world.remove(ring.mesh);
    this.healRings = [];
    this.finaleDomes = [];
    this.bossGroup = null;
    this.bossTarget = null;
    this.bossAlive = false;
    this.bossDying = false;
    this.bossDeathParts = [];
    this.beamPivot = null;
    this.beamMesh = null;
    this.bossLight = null;
    this.bossFightSirenActive = false;
  }

  private clearBossDeathFx(): void {
    for (const frag of this.bossDeathFrags) this.world.remove(frag.mesh);
    this.bossDeathFrags = [];
    this.bossDeathParts = [];
  }

  /** Lethal hit: hold the stage transition until the boss has visibly come apart. */
  private beginBossDeath(): void {
    if (!this.bossGroup) return;
    this.bossAlive = false;
    this.bossDying = true;
    this.bossDeathTimer = 0;
    this.bossDeathNext = 0;
    this.bossDeathTotal = 2.9 + this.bossIndex * 0.14;
    this.bossDeathBurst = false;
    this.bossDeathCenter.copy(this.bossGroup.position);
    this.bossDeathParts = [];
    this.bossDeathFrags = [];
    this.bossGroup.traverse((obj) => {
      if (obj === this.bossGroup) return;
      this.bossDeathParts.push({
        obj,
        base: obj.position.clone(),
        dir: new THREE.Vector3(
          (Math.random() * 2 - 1) * 1.2,
          (Math.random() * 2 - 1) * 0.9,
          (Math.random() * 2 - 1) * 1.2,
        ).normalize(),
        spin: new THREE.Vector3(
          (Math.random() * 2 - 1) * 2.4,
          (Math.random() * 2 - 1) * 2.8,
          (Math.random() * 2 - 1) * 2.2,
        ),
      });
    });

    // Clear incoming fire so the victory animation is readable and fair.
    for (const bolt of this.bolts) {
      bolt.mesh.removeFromParent();
      bolt.mesh.visible = false;
      if (this.boltPool.length < BOLT_POOL_MAX) this.boltPool.push(bolt.mesh);
    }
    this.bolts = [];
    if (this.beamMesh) this.beamMesh.visible = false;
    if (this.beamPivot) this.beamPivot.visible = false;
    this.bossExposed = 99;
    this.bossHp = 0;
    this.audio.boom();
    this.shake = Math.min(1.4, this.shake + 0.7);
    this.flash = Math.max(this.flash, 0.45);
    this.spawnPopup(this.bossDeathCenter.clone(), 'CORE CRITICAL', 'warn');
  }

  private spawnBossFragment(theme: LevelTheme): void {
    const rng = Math.random;
    const plate = theme !== 'ice' && rng() < 0.45;
    const geo = plate ? this.geoBossPlate : theme === 'ice' ? this.geoBossShard : this.geoBossRock;
    const mat =
      theme === 'ice'
        ? this.matBossIce
        : theme === 'ruins'
          ? this.matBossStone
          : plate || theme === 'city'
            ? this.matBossMetal
            : this.matBossRock;
    const mesh = new THREE.Mesh(geo, mat);
    const angle = rng() * Math.PI * 2;
    const radius = 4 + rng() * 13;
    mesh.position
      .copy(this.bossDeathCenter)
      .add(new THREE.Vector3(Math.cos(angle) * radius, (rng() * 2 - 1) * radius * 0.7, Math.sin(angle) * radius));
    const s = (theme === 'ice' ? 0.8 : 1.2) + rng() * 2.4;
    mesh.scale.set(s * (plate ? 1.6 : 1), s * (plate ? 0.25 : 0.55 + rng() * 0.8), s * (plate ? 1.3 : 1));
    mesh.rotation.set(rng() * Math.PI, rng() * Math.PI, rng() * Math.PI);
    const outward = mesh.position.clone().sub(this.bossDeathCenter).normalize();
    const vel = outward.multiplyScalar(10 + rng() * 26);
    vel.y += (rng() - 0.3) * 10;
    this.world.add(mesh);
    this.bossDeathFrags.push({
      mesh,
      vel,
      spin: new THREE.Vector3((rng() * 2 - 1) * 5, (rng() * 2 - 1) * 5, (rng() * 2 - 1) * 5),
      life: 1.7 + rng() * 1.6,
      maxLife: 3.3,
    });
  }

  private updateBossDeath(dt: number): void {
    const boss = this.bossGroup;
    if (!boss) return;
    this.bossDeathTimer += dt;
    const t = Math.min(1, this.bossDeathTimer / this.bossDeathTotal);
    const theme = this.level.theme;
    const color: 'cyan' | 'orange' | 'red' | 'acid' =
      theme === 'ice' ? 'cyan' : theme === 'city' ? 'cyan' : theme === 'acid' ? 'acid' : 'orange';

    // Phase 1: the hull shudders and implodes; phase 2: it blows apart.
    const implode = t < 0.28 ? 1 - t / 0.28 : 0;
    const burst = Math.max(0, (t - 0.28) / 0.72);
    const jitter = 0.12 + implode * 0.5 + burst * 0.4;
    boss.position.copy(this.bossDeathCenter).add(
      this.tmpA.set(
        (Math.random() * 2 - 1) * jitter,
        (Math.random() * 2 - 1) * jitter,
        (Math.random() * 2 - 1) * jitter,
      ),
    );
    boss.rotation.y += dt * (0.5 + burst * 4.5);
    boss.rotation.x += dt * (0.15 + burst * 1.8);
    boss.rotation.z += dt * (0.12 + burst * 1.3);
    if (this.bossLight) {
      this.bossLight.position.copy(boss.position);
      this.bossLight.intensity = 3.2 + (1 - t) * 3.2 + Math.random() * 2.4 * (1 - t);
    }

    for (const part of this.bossDeathParts) {
      if (!part.obj.parent) continue;
      const out = burst * burst * (4 + t * 13);
      part.obj.position.copy(part.base).multiplyScalar(1 - implode * 0.16).addScaledVector(part.dir, out);
      part.obj.rotation.x += part.spin.x * dt * (0.4 + burst * 2.2);
      part.obj.rotation.y += part.spin.y * dt * (0.4 + burst * 2.2);
      part.obj.rotation.z += part.spin.z * dt * (0.4 + burst * 2.2);
    }

    if (!this.bossDeathBurst && t >= 0.28) {
      this.bossDeathBurst = true;
      this.flash = Math.max(this.flash, 0.8);
      this.shake = 1.3;
      this.audio.boom();
      this.explode(boss.position, color, 34, 1.9);
      this.spawnShockwave(boss.position, this.impactColor(), 1.6);
      this.spawnShockwave(boss.position, 0xffffff, 1.1);
      for (let i = 0; i < 8; i++) this.spawnBossFragment(theme);
    }

    // Staggered internal explosions, growing as the core destabilises.
    this.bossDeathNext -= dt;
    if (this.bossDeathNext <= 0 && t < 0.9) {
      this.bossDeathNext = 0.13 + (1 - t) * 0.16;
      const blast = this.tmpB.copy(boss.position).add(
        this.tmpC.set(
          (Math.random() * 2 - 1) * 14,
          (Math.random() * 2 - 1) * 10,
          (Math.random() * 2 - 1) * 14,
        ),
      );
      this.explode(blast, color, 7 + Math.round(t * 14), 0.8 + t * 1.4);
      if (Math.random() < 0.4) this.spawnShockwave(blast, this.impactColor(), 0.5 + t * 0.9);
      this.spawnBossFragment(theme);
      if (t > 0.28 && Math.random() < 0.6) this.spawnBossFragment(theme);
      if (Math.random() < 0.65) this.audio.explosion(true);
      this.shake = Math.min(1.5, this.shake + 0.1 + t * 0.12);
    }

    // Final chain: white-hot flash, full-size blast and the hull disappears.
    if (t >= 0.84) {
      boss.visible = false;
      if (this.bossDeathParts.length) {
        this.bossDeathParts = [];
        const finalColor: 'cyan' | 'orange' | 'acid' =
          theme === 'ice' ? 'cyan' : theme === 'acid' ? 'acid' : 'orange';
        this.explode(boss.position, finalColor, 58, 3.1);
        this.explode(boss.position, finalColor, 22, 1.8);
        this.spawnShockwave(boss.position, this.impactColor(), 2.9);
        this.spawnShockwave(boss.position, 0xffffff, 1.7);
        this.spawnShockwave(boss.position, this.impactColorAlt(), 2.2);
        this.flash = 1;
        this.shake = 1.6;
        this.audio.boom();
        for (let i = 0; i < 16; i++) this.spawnBossFragment(theme);
      }
    }
    if (t >= 1) this.finishBossDeath();
  }

  private updateBossDebris(dt: number): void {
    for (let i = this.bossDeathFrags.length - 1; i >= 0; i--) {
      const frag = this.bossDeathFrags[i];
      frag.life -= dt;
      frag.mesh.position.addScaledVector(frag.vel, dt);
      frag.vel.multiplyScalar(1 - Math.min(1, dt * 0.55));
      frag.mesh.rotation.x += frag.spin.x * dt;
      frag.mesh.rotation.y += frag.spin.y * dt;
      frag.mesh.rotation.z += frag.spin.z * dt;
      frag.mesh.scale.multiplyScalar(1 - Math.min(1, dt * 0.4));
      if (frag.life <= 0) {
        this.world.remove(frag.mesh);
        this.bossDeathFrags.splice(i, 1);
      }
    }
  }

  private finishBossDeath(): void {
    if (!this.bossDying) return;
    this.bossDying = false;
    this.bossDeathParts = [];
    const pos = this.bossDeathCenter.clone();
    const last = this.bossIndex >= this.bossCount() - 1;
    this.spawnPopup(this.ship.position.clone(), `BOSS ${this.bossIndex + 1}/${this.bossCount()} DOWN`, 'ring');
    for (const drone of this.drones) {
      if (!drone.alive) continue;
      drone.alive = false;
      drone.group.visible = false;
      this.explode(drone.group.position, this.sparkColor(), 8, 0.8);
    }
    this.explode(pos, this.sparkColor(), 24, 1.8);
    this.spawnShockwave(pos, this.impactColor(), 1.8);
    this.kills += 1;
    this.addScore(2500 + this.bossIndex * 500);
    if (this.phase === 'finale' || this.level.tutorial) {
      this.win();
      return;
    }
    // Every sector ends the same way: board the capital ship on foot, then
    // face the three-phase skull in the finale arena.
    if (last) {
      this.clearArena();
      this.beginBreachIntro();
      return;
    }
    this.advanceStage();
  }

  /** Boss down but not the last one: repair, refill and open the next rail segment. */
  private advanceStage(): void {
    const center = this.arenaCenter.clone();

    this.clearArena();
    this.applyPalette();
    this.bossIndex += 1;
    // Back to rail: release the boss-arena pointer lock. The mode is already
    // 'rail' by the time we get here, so the pointer-lock handler no longer
    // treats the release as a tactical pause.

    // Breather: partial repair and full missile racks for the next stretch.
    this.shields = Math.min(this.maxShields, this.shields + this.maxShields * 0.3);
    this.missilesLeft = this.missileMax;
    this.missileReload = 0;
    this.heat = 0;
    this.overheated = false;
    this.flash = 0.6;

    this.mode = 'rail';
    this.requestPointerLock();
    this.stageStartZ = center.z - 60;
    this.ship.position.set(center.x, 8, this.stageStartZ);
    this.vel.set(0, 0, 0);
    this.flightYaw = 0;
    this.flightPitch = 0;
    this.flightBank = 0;
    this.steerX = 0;
    this.steerY = 0;
    this.prevShipZ = this.ship.position.z;
    this.ship.rotation.set(0, 0, 0);
    this.tilt.rotation.set(0, 0, 0);
    this.rollGroup.rotation.set(0, 0, 0);
    this.rollTime = 0;
    this.rollCooldown = 0;
    // El modo vuelo inclina el "arriba" de la cámara con el casco: si se deja
    // así, el rail hereda una vista de lado (y hasta boca abajo) tras el jefe.
    this.camera.up.set(0, 1, 0);
    this.recenterAim();

    const length = 950 + this.bossIndex * 140;
    this.railEnd = this.stageStartZ - length;
    this.arenaCenter.set(0, this.arenaBaseY(), this.railEnd - 180);
    this.buildRailSegment(this.stageStartZ, this.railEnd, this.bossIndex);
    this.emit();
  }

  /** Drop the rail tunnel when its arena starts, so it can never intersect the boss room. */
  private disposeRailShell(): void {
    this.trailTrims = [];
    const group = this.railShell;
    if (!group) return;
    group.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      const instanced = obj as THREE.InstancedMesh;
      if (instanced.isInstancedMesh) instanced.dispose();
      if (!mesh.userData.keepGeo) mesh.geometry?.dispose();
      if (!mesh.userData.keepMat) {
        const mat = mesh.material;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else mat?.dispose();
      }
    });
    this.world.remove(group);
    this.railShell = null;
  }

  private compactWorld(): void {
    this.disposeBossGate();
    this.disposeRailShell();
    // Rail props are no longer needed once the arena starts.
    for (const rock of this.rocks) this.world.remove(rock.mesh);
    for (const ring of this.rings) this.world.remove(ring.mesh);
    for (const drone of this.drones) this.world.remove(drone.group);
    this.rocks = [];
    this.rings = [];
    this.drones = [];
  }

  // ------------------------------------------------------------------ update

  private tick = (): void => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.tick);
    // Limitador en móvil: las pantallas de 120 Hz pedían el doble de frames (y
    // de calor) para un juego que se lee igual a 60.
    const now = performance.now();
    const frameMs = this.lastTickAt > 0 ? now - this.lastTickAt : 0;
    // Tope de FPS: 0 = sin tope (máximo del monitor). El margen de 1.5 ms
    // absorbe el redondeo para no descartar un frame válido por poco.
    const frameBudget = this.fpsCap > 0 ? 1000 / this.fpsCap - 1.5 : 0;
    if (frameBudget > 0 && frameMs > 0 && frameMs < frameBudget) return;
    this.lastTickAt = now;
    const dt = Math.min(this.clock.getDelta(), 0.05);
    // Lección del tutorial en curso: el reloj y la simulación quedan detenidos.
    const held = this.status === 'playing' && this.tutorialHold;
    if (this.status !== 'paused' && !held) this.time += dt;

    if (this.status === 'menu') {
      this.updateMenu(dt);
      this.updateAtmosphere(dt);
      this.audio.engine(false);
    } else if (held) {
      // Mundo congelado por el tutorial: solo suena el motor y la mira responde.
      this.audio.engine(true, 0.3);
    } else if (this.status === 'playing') {
      this.updateShieldRegen(dt);
      if (this.breachIntro) {
        // Time is frozen: only the camera and the hand-off timer advance.
        this.updateBreachIntro(dt);
      } else if (this.victoryStarted) {
        // Mission already won: fly the escape cinematic instead of the fight.
        this.updateVictoryFlight(dt);
      } else if (this.phase === 'breach') {
        this.updateBreach(dt);
      } else if (this.phase === 'trivia') {
        // The door console owns the screen: the corridor stays frozen behind it.
      } else if (this.phase === 'extraction') {
        this.updateExtraction(dt);
      } else {
        this.updateBoost(dt);
        if (this.mp) this.updateMultiplayer(dt);
        else if (this.mode === 'rail') this.updateRail(dt);
        else this.updateBossFight(dt);
        this.updateRoll(dt);
        this.handleFiring(dt);
        this.updateProjectiles(dt);
        this.updateAtmosphere(dt);
        this.audio.engine(true, this.mode === 'rail' ? 0.6 : Math.min(1, this.vel.length() / 60));
      }
      if (this.bossFightSiren && !this.bossFightSirenActive) {
        this.audio.siren();
        this.bossFightSirenActive = true;
      }
    } else if (this.status === 'paused') {
      this.audio.engine(false);
    } else {
      this.updateRoll(dt);
      this.updateProjectiles(dt);
      this.updateAtmosphere(dt);
      this.audio.engine(false);
    }

    const spaceView = this.phase === 'flight' || this.phase === 'finale';
    if (spaceView) {
      this.updateCameraFov(dt);
      this.updateReticleDom(dt);
      this.updateEngineFx(dt);
    }
    if (this.particleBatch) {
      this.particleBatch.visible =
        spaceView && this.status !== 'menu' && this.status !== 'dead' && this.status !== 'won' && this.boosting;
      if (this.particleBatch.visible && this.status !== 'paused') {
        this.particleBatch.update(dt);
      }
    }
    this.updateParticles(dt);
    this.updateBossDebris(dt);
    this.updateShockwaves(dt);
    if (this.hitmarkerTimer > 0) {
      this.hitmarkerTimer -= dt;
      if (this.hitmarkerTimer <= 0) this.hitMarkerEl.classList.remove('is-on');
    }
    this.flash = Math.max(0, this.flash - dt * 2.6);
    const flashOpacity = Math.round(this.flash * 1000) / 1000;
    if (flashOpacity !== this.flashDom) {
      this.flashDom = flashOpacity;
      this.flashEl.style.opacity = flashOpacity.toFixed(3);
    }

    this.emitTimer -= dt;
    if (this.emitTimer <= 0) {
      this.emitTimer = this.status === 'menu' ? 0.4 : 0.1;
      this.emit();
    }

    if (this.postEnabled && this.composer) this.composer.render(dt);
    else this.renderer.render(this.scene, this.camera);
  };

  // El termostato de resolución se retiró. Cambiar el pixel ratio en vuelo
  // reasignaba el drawing buffer del canvas y los render targets del
  // post-proceso, y cada reasignación se veía como un fotograma negro a
  // pantalla completa. La resolución queda fija por tamaño de ventana y
  // calidad; el navegador gobierna el vsync.

  /**
   * En táctil el filtrado anisotrópico y las partículas de relleno se comen
   * fill rate (calor) sin aportar nada a la lectura del juego.
   */
  private applyTextureBudget(): void {
    if (!this.isTouch) return;
    for (const texture of Object.values(this.worldMaps)) texture.anisotropy = 1;
  }

  /** DPR final = presupuesto de píxeles × escala adaptativa del medidor de frame. */
  private renderRatio(): number {
    return THREE.MathUtils.clamp(this.effectivePixelRatio() * this.adaptiveScale, 0.5, 2);
  }

  private updateMenu(dt: number): void {
    const w = this.container.clientWidth || 1;
    const wide = w > 920;
    const baseX = wide ? 3.7 : 0;
    const baseY = wide ? 1.6 : 0.2;
    // La portada muestra el mapa táctico con el hero ship exhibido en el hangar.
    this.ship.visible = true;
    this.camera.position.set(
      baseX + (wide ? 4.2 : 2.4),
      baseY + (wide ? 3.6 : 3.0),
      wide ? 11.2 : 13.8,
    );
    this.camera.lookAt(baseX, wide ? baseY + 0.15 : 2.6, 0);
    // Nudge the framing so the hero ship sits right of the title on desktop.
    this.camera.rotateY(wide ? 0.09 : 0.05);
    this.camera.updateMatrixWorld(true);

    this.ship.scale.setScalar(wide ? 0.9 : 0.72);
    this.ship.position.set(baseX, baseY, 0);
    this.ship.rotation.set(0, Math.PI + 0.34, -0.12);
    this.tilt.rotation.set(0, 0, 0);
    this.rollGroup.rotation.set(0, 0, 0);
    if (this.showcase) this.showcase.position.set(baseX, baseY - 0.15, 0);

    void dt;
  }

  private updateBoost(dt: number): void {
    const wants = this.boostHeld || this.key('ShiftLeft') || this.key('ShiftRight');
    if (this.boostLocked && this.boost > 0.28) this.boostLocked = false;
    if (wants && !this.boostLocked) {
      if (!this.boosting) {
        this.boostsUsed += 1;
        // Shift también cierra la lección de boost del tutorial.
        this.tutorialInputs.boost += 1;
      }
      this.boosting = true;
      this.boost = Math.max(0, this.boost - BOOST_DRAIN * dt);
      if (this.boost <= 0) {
        this.boostLocked = true;
        this.boosting = false;
        this.audio.warn();
      }
    } else {
      this.boosting = false;
      this.boost = Math.min(1, this.boost + BOOST_REGEN * dt);
    }
  }

  private updateShieldRegen(dt: number): void {
    if (this.time - this.lastDamageAt > 5 && this.shields < this.maxShields) {
      this.shields = Math.min(this.maxShields, this.shields + 2.6 * dt);
    }
  }

  private updateCameraFov(dt: number): void {
    const speed = this.mode === 'rail' ? (this.boosting ? 1.5 : 0.4) : Math.min(4, Math.abs(this.flightSpeed) / 26);
    // The cockpit camera sits closer to the action: a few extra degrees keep
    // the near-field readable without touching the chase framing.
    const cockpit = this.firstPerson ? 5 : 0;
    this.targetFov =
      BASE_FOV + cockpit + (this.status === 'playing' ? (this.boosting ? 8.5 : 0) + speed : 0);
    const next = THREE.MathUtils.lerp(this.camera.fov, this.targetFov, 1 - Math.exp(-4 * dt));
    if (Math.abs(next - this.camera.fov) > 0.01) {
      this.camera.fov = next;
      this.camera.updateProjectionMatrix();
    }
  }

  private updateRail(dt: number): void {
    const ship = this.ship;
    this.prevShipZ = ship.position.z;
    ship.position.z -= this.railSpeed * (this.boosting ? 1.55 : 1) * dt;

    let ix = this.inputX();
    let iy = this.inputY();
    // Mouse / aim-pad steering: the cursor offset also moves the fighter, so the
    // rail stage can be flown with the mouse alone (keys still take priority).
    // In the cockpit the mouse aims instead: steering there would drag the view
    // down whenever the gunsight sat off-centre.
    if (this.pointerSet && !this.firstPerson) {
      const w = this.container.clientWidth || 1;
      const h = this.container.clientHeight || 1;
      const dead = (v: number, zone: number): number => {
        const a = Math.abs(v);
        if (a <= zone) return 0;
        return Math.sign(v) * Math.min(1, (a - zone) / (1 - zone));
      };
      // Under pointer lock the aim is a virtual cursor bounded to the tether
      // radius, so full deflection has to be measured against that radius.
      const ringSpan = this.tetherMaxR || Math.min(w, h) * 0.28;
      const spanX = this.pointerLocked ? Math.max(60, ringSpan) : w * 0.5;
      const spanY = this.pointerLocked ? Math.max(60, ringSpan) : h * 0.5;
      const px = dead((this.pointer.x - w / 2) / spanX, 0.16);
      const py = dead((this.pointer.y - h / 2) / spanY, 0.18);
      if (ix === 0) ix = px * 0.85;
      if (iy === 0) iy = -py * 0.85;
    }
    this.vel.x += (ix * 27 * this.shipDef.speed - this.vel.x) * Math.min(1, dt * 9);
    this.vel.y += (iy * 23 * this.shipDef.speed - this.vel.y) * Math.min(1, dt * 9);
    ship.position.x = THREE.MathUtils.clamp(ship.position.x + this.vel.x * dt, -BOUND_X, BOUND_X);
    ship.position.y = THREE.MathUtils.clamp(ship.position.y + this.vel.y * dt, BOUND_Y_MIN, BOUND_Y_MAX);
    this.tilt.rotation.z = -this.vel.x * 0.026;
    this.tilt.rotation.x = this.vel.y * 0.012;

    this.updateCameraRail(dt);
    this.camera.updateMatrixWorld(true);
    this.updateRailWorld(dt);
    this.checkRailCollisions();
    this.updateCombo(dt);

    // Let the fighter and its chase camera actually pass the portal plane before
    // cutting to the arena; otherwise the door vanishes a frame before contact.
    if (ship.position.z <= this.railEnd - 14) this.buildArena();
  }

  // -------------------------------------------------------------- breach arc

  /** Rail approach finished: hide the starfighter and drop into the corridor. */
  /**
   * Final core down: freeze the fighter in time, then let a themed hangar door
   * open before the camera cuts to the on-foot breach. The pause handler ignores
   * this window so the hand-off always plays through.
   */
  private beginBreachIntro(): void {
    if (this.status !== 'playing' || this.phase !== 'flight') return;
    this.breachIntro = { timer: 0 };
    this.releaseFire();
    // The freeze-frame is a third-person shot: never orbit an invisible hull.
    this.firstPerson = false;
    this.ship.visible = true;
    this.boosting = false;
    this.boostHeld = false;
    this.vel.set(0, 0, 0);
    this.flightSpeed = 0;
    this.steerX = 0;
    this.steerY = 0;
    this.flightBank = 0;
    this.tilt.rotation.set(0, 0, 0);
    this.bossFightSiren = false;
    this.bossFightSirenActive = false;
    this.exitPointerLock();
    this.reticleEl.style.display = 'none';
    this.tetherEl.style.display = 'none';
    this.audio.engine(false);
    this.audio.warn();
    this.spawnShockwave(this.ship.position, this.level.palette.ring, 1.3);
    this.flash = Math.max(this.flash, 0.3);
    this.emit();
  }

  /** Freeze-frame orbit, then the door stage; the breach starts when both end. */
  private updateBreachIntro(dt: number): void {
    if (!this.breachIntro) return;
    this.breachIntro.timer += dt;
    const t = this.breachIntro.timer;
    const drift = Math.min(1, t / this.introFreeze);
    // Orbit the locked hull: the time-stop reads as a held camera, not a cut.
    const angle = this.flightYaw + Math.PI + t * 0.16;
    this.tmpA.set(
      this.ship.position.x + Math.sin(angle) * (22 - drift * 6),
      this.ship.position.y + 5 + drift * 2.5,
      this.ship.position.z + Math.cos(angle) * (22 - drift * 6),
    );
    this.camera.position.lerp(this.tmpA, 1 - Math.exp(-2.6 * dt));
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(this.ship.position);
    this.camera.updateMatrixWorld(true);
    this.updateAtmosphere(dt);
    // Sparks orbit the frozen fighter so the hull visibly sits out of time.
    if (Math.random() < dt * 26) {
      const spark = this.ship.position
        .clone()
        .add(
          new THREE.Vector3(
            (Math.random() - 0.5) * 16,
            (Math.random() - 0.5) * 10,
            (Math.random() - 0.5) * 16,
          ),
        );
      this.explode(spark, 'cyan', 1, 0.5);
    }
    if (t >= this.introFreeze + this.introDoor) {
      this.breachIntro = null;
      this.startBreach();
    }
  }

  /**
   * Gothic cathedral dressing for the sector's final skull: exaggerated spires,
   * a pointed arch, a rose window and hanging censers, tinted with the palette
   * of the world it guards.
   */
  private addGothicDressing(boss: THREE.Group): void {
    const theme = this.level.theme;
    const stone =
      theme === 'ice'
        ? this.matBossIce
        : theme === 'ruins'
          ? this.matBossStone
          : theme === 'lava' || theme === 'acid'
            ? this.matBossRock
            : this.matBossMetal;
    const glow = this.matBossGlow;
    const gold = this.matBossGold;
    const accent = new THREE.Color(this.currentBoss().core);

    // Pointed arch: two ribs rising into a gothic ogee over the cranium.
    for (const side of [-1, 1]) {
      const rib = new THREE.Mesh(new THREE.BoxGeometry(1.1, 20, 1.6), stone);
      rib.position.set(side * 10.6, 4.5, -1.2);
      rib.rotation.z = side * 0.06;
      boss.add(rib);
      const pinnacle = new THREE.Mesh(new THREE.ConeGeometry(1.5, 7, 5), stone);
      pinnacle.position.set(side * 10.9, 16.4, -1.2);
      boss.add(pinnacle);
      const finial = new THREE.Mesh(new THREE.OctahedronGeometry(0.85, 0), glow);
      finial.position.set(side * 10.9, 20.2, -1.2);
      boss.add(finial);

      // Flying buttresses: the exaggerated diagonal struts of a cathedral nave.
      for (let i = 0; i < 2; i++) {
        const strut = new THREE.Mesh(new THREE.BoxGeometry(0.75, 9.5, 0.75), stone);
        const baseX = side * (13 + i * 2.2);
        strut.position.set(baseX, 4 + i * 5.4, -4 - i * 2.4);
        strut.rotation.z = side * (0.62 + i * 0.14);
        boss.add(strut);
        const tip = new THREE.Mesh(new THREE.ConeGeometry(0.8, 3.4, 4), gold);
        tip.position.set(baseX - side * 2.4, 0.4 + i * 5.4, -4 - i * 2.4);
        tip.rotation.z = side * 2.4;
        boss.add(tip);
      }

      // Iron chain and a glowing censer under the jaw.
      const chain = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 6.6, 5), gold);
      chain.position.set(side * 5.2, -9.4, 6.2);
      boss.add(chain);
      const censer = new THREE.Mesh(new THREE.SphereGeometry(1.15, 8, 6), glow);
      censer.position.set(side * 5.2, -12.8, 6.2);
      boss.add(censer);
    }

    // Rose window on the brow, ringed around the weak point.
    const roseFrame = new THREE.Mesh(new THREE.TorusGeometry(4.6, 0.5, 6, 24), stone);
    roseFrame.position.set(0, 4.4, 8.2);
    boss.add(roseFrame);
    const roseGlow = new THREE.Mesh(new THREE.TorusGeometry(3.5, 0.28, 6, 24), glow);
    roseGlow.position.set(0, 4.4, 8.35);
    boss.add(roseGlow);
    for (let i = 0; i < 10; i++) {
      const angle = (i / 10) * Math.PI * 2;
      const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.22, 3.4, 0.22), gold);
      spoke.position.set(Math.cos(angle) * 2.1, 4.4 + Math.sin(angle) * 2.1, 8.3);
      spoke.rotation.z = angle + Math.PI / 2;
      boss.add(spoke);
    }

    // Stained-glass shards hanging off the crown, sector-coloured.
    for (let i = 0; i < 8; i++) {
      const angle = (i / 8) * Math.PI * 2;
      const shard = new THREE.Mesh(
        new THREE.PlaneGeometry(1.6 + (i % 3) * 0.5, 5.4),
        this.matBossHolo,
      );
      shard.position.set(
        Math.cos(angle) * 8.4,
        10 + Math.sin(angle) * 2.6,
        Math.sin(angle) * 3.4 - 2,
      );
      shard.rotation.set(0, -angle + Math.PI / 2, Math.sin(angle) * 0.4);
      boss.add(shard);
    }

    // Two tiers of cathedral spires exaggerate the silhouette of the sector boss.
    for (const side of [-1, 1]) {
      for (let tier = 0; tier < 2; tier++) {
        const spire = new THREE.Mesh(
          new THREE.ConeGeometry(2.4 - tier * 0.7, 11 + tier * 4, 6),
          stone,
        );
        spire.position.set(side * (6.4 + tier * 3.4), 14 + tier * 2.6, -5.5 - tier * 1.6);
        spire.rotation.x = -0.12;
        boss.add(spire);
        const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.7, 6, 5), glow);
        beacon.position.set(
          side * (6.4 + tier * 3.4),
          19.6 + tier * 4.6,
          -5.5 - tier * 1.6,
        );
        boss.add(beacon);
      }
    }

    // A faint halo ties the stone to the core colour of the world.
    this.matBossAura.color.copy(accent).lerp(new THREE.Color(0xffffff), 0.25);
  }

  private startBreach(): void {
    if (this.status !== 'playing' || this.phase !== 'flight') return;
    this.phase = 'breach';
    this.mode = 'rail';
    this.trivia = null;
    this.coreDown = false;
    this.extractionTimer = 0;
    this.compactWorld();
    this.rollTime = 0;
    this.rollCooldown = 0;
    this.rollGroup.rotation.set(0, 0, 0);
    this.ship.visible = false;
    this.world.visible = false;
    this.shipLight.visible = false;
    this.nebulaGroup.visible = false;
    if (this.dust) this.dust.visible = false;
    if (this.snow) this.snow.visible = false;
    if (this.speedLines) this.speedLines.visible = false;
    this.reticleEl.style.display = 'none';
    this.tetherEl.style.display = 'none';
    const breachFog: Record<string, [number, number]> = {
      asteroids: [0x040b14, 0.022],
      city: [0x0d0618, 0.02],
      ice: [0x07161f, 0.027],
      lava: [0x1a0603, 0.03],
      acid: [0x03140a, 0.03],
      ruins: [0x2a1c10, 0.026],
    };
    const [fogColor, fogDensity] = breachFog[this.level.theme] ?? breachFog.asteroids;
    this.scene.fog = new THREE.FogExp2(fogColor, fogDensity);
    this.audio.music('breach');
    this.audio.engine(false);
    this.container.classList.add('is-breach');
    this.breach?.dispose();
    this.breach = new BreachMode(this.container, this.audio, {
      onTrivia: (door) => this.openTrivia(door),
      onHurt: (amount) => this.hurt(amount, 0.75),
      onKill: (points) => {
        this.kills += 1;
        this.addScore(points);
        this.bumpCombo();
        this.emit();
      },
      onCoreDestroyed: () => this.startExtraction(),
    }, this.level.theme);
    this.breach.enter(this.scene, this.camera);
    this.camera.fov = 74;
    this.camera.updateProjectionMatrix();
    this.deltaPointer = { x: 0, y: 0 };
    this.breachLook = { x: 0, y: 0 };
    this.resetTouchMove();
    this.lastPointer = { x: -1, y: -1 };
    this.requestPointerLock();
    this.emit();
  }

  private updateBreach(dt: number): void {
    this.breach?.update(
      dt,
      this.onFootKeys(),
      this.deltaPointer.x + this.breachLook.x,
      this.deltaPointer.y + this.breachLook.y,
      this.laserHeld || this.touchFiring,
      this.aimSensitivity,
    );
    this.deltaPointer.x = 0;
    this.deltaPointer.y = 0;
    this.breachLook.x = 0;
    this.breachLook.y = 0;
    this.updateCombo(dt);
  }

  /** The player walked up to a sealed door: hand the console to React. */
  private openTrivia(door: 1 | 2): void {
    if (this.status !== 'playing' || this.phase !== 'breach') return;
    this.phase = 'trivia';
    this.exitPointerLock();
    this.breach?.setReticleVisible(false);
    this.laserHeld = false;
    this.touchFiring = false;
    this.breachLook.x = 0;
    this.breachLook.y = 0;
    this.trivia = {
      door,
      question: pickTrivia(door, (this.seed ^ Math.imul(door, 0x9e3779b1)) >>> 0),
      error: null,
      strikes: 0,
    };
    this.audio.warn();
    this.emit();
  }

  /** Called by the trivia modal. Wrong answers cost shields but never soft-lock. */
  answerTrivia(index: number): void {
    if (this.status !== 'playing' || this.phase !== 'trivia' || !this.trivia) return;
    if (index === this.trivia.question.answer) {
      this.addScore(1500);
      this.bumpCombo();
      this.audio.ready();
      this.breach?.answerDoor(this.trivia.door);
      this.breach?.setReticleVisible(true);
      this.phase = 'breach';
      this.trivia = null;
      this.emit();
      this.requestPointerLock();
      return;
    }
    // Wrong answer: the ship runs a security protocol. Drones deploy into the
    // corridor and the console rotates to a fresh question on this same door.
    this.trivia.strikes += 1;
    const strike = this.trivia.strikes;
    this.trivia.error = `Code rejected · security protocol ${strike} active: drones deployed. −15 shields.`;
    this.trivia.question = pickOtherTrivia(
      this.trivia.door,
      (this.seed ^ Math.imul(strike, 0x45d9f3b)) >>> 0,
      this.trivia.question.id,
    );
    this.breach?.triggerAlarm(this.trivia.door, strike);
    this.audio.warn();
    this.hurt(15, 0.8);
    this.emit();
  }

  /** Core down: fly out through the hangar hatch, then face the trio. */
  private startExtraction(): void {
    if (this.phase !== 'breach' && this.phase !== 'trivia') return;
    this.phase = 'extraction';
    this.trivia = null;
    this.coreDown = true;
    this.extractionTimer = 0;
    this.exitPointerLock();
    this.container.classList.remove('is-breach');
    this.audio.music(this.levelTrack());
    this.audio.boom();
    this.addScore(4000);
    this.flash = 1;
    this.emit();
  }

  private updateExtraction(dt: number): void {
    this.extractionTimer += dt;
    const t = this.extractionTimer;
    this.camera.position.z -= (24 + t * 52) * dt;
    this.camera.rotation.x = -0.06 + t * 0.05;
    this.flash = Math.min(1, t / 1.4);
    if (t >= 1.8) this.startFinale();
  }

  /** Back in the starfighter: open the arena with the three final bosses. */
  private startFinale(): void {
    if (this.phase === 'finale') return;
    this.tearDownBreach();
    this.phase = 'finale';
    this.mode = 'boss';
    this.bossIndex = 0;
    // Put the skull arena well beyond the level's rail geometry. The old fixed
    // z=-1600 landed inside the ice tunnel, so the dome and tunnel overlapped.
    this.arenaCenter.set(0, this.arenaBaseY() + 2, this.arenaCenter.z - 900);
    for (const ring of this.healRings) this.world.remove(ring.mesh);
    this.healRings = [];
    this.healTimer = 0;
    // Boarding reward: a partly repaired hull for the three-phase skull.
    this.shields = Math.min(this.maxShields, this.shields + this.maxShields * 0.35);
    this.applyPalette();
    this.buildArena();
    this.audio.music(this.levelTrack());
    this.addScore(2000);
    this.flash = 1;
    this.emit();
  }

  /** Remove the FPS scene and restore the space view, ship and HUD. */
  private tearDownBreach(): void {
    this.breach?.dispose();
    this.breach = null;
    this.world.visible = true;
    this.ship.visible = !this.firstPerson;
    this.shipLight.visible = true;
    this.nebulaGroup.visible = true;
    if (this.dust) this.dust.visible = true;
    if (this.snow) this.snow.visible = true;
    if (this.speedLines) this.speedLines.visible = true;
    this.reticleEl.style.display = '';
    this.tetherEl.style.display = '';
    this.container.classList.remove('is-breach');
    this.camera.fov = BASE_FOV;
    this.camera.updateProjectionMatrix();
    this.deltaPointer.x = 0;
    this.deltaPointer.y = 0;
  }

  /**
   * Long rail surfaces are built with rings ordered from near to far, and this
   * plane variant reverses three.js' default triangle order to match. That lets
   * drawRange trim the already-flown part without touching the visible ahead.
   */
  private makeTrailPlane(width: number, height: number, segments: number): THREE.PlaneGeometry {
    const geo = new THREE.PlaneGeometry(width, height, 1, segments);
    const index = geo.getIndex();
    if (index) {
      const array = index.array;
      const triangles = Math.floor(array.length / 3);
      for (let tri = 0; tri < Math.floor(triangles / 2); tri++) {
        const a = tri * 3;
        const b = (triangles - 1 - tri) * 3;
        for (let k = 0; k < 3; k++) {
          const swap = array[a + k];
          array[a + k] = array[b + k];
          array[b + k] = swap;
        }
      }
      index.needsUpdate = true;
      geo.computeBoundingSphere();
    }
    return geo;
  }

  /**
   * Rail-only fluidity pass: geometry the fighter has already flown past is
   * quietly dropped. The chase camera never looks backwards, so nothing pops;
   * boss arenas and the first-person breach never call this path at all.
   */
  private trimRailTrail(dt: number): void {
    if (this.mode !== 'rail' || this.phase !== 'flight') return;
    this.trailTimer -= dt;
    if (this.trailTimer > 0) return;
    this.trailTimer = 0.2;
    const shipZ = this.ship.position.z;

    for (const trim of this.trailTrims) {
      const index = trim.mesh.geometry.getIndex();
      if (!index) continue;
      const span = Math.max(1, trim.fromZ - trim.toZ);
      const passed = THREE.MathUtils.clamp((trim.fromZ - shipZ) / span, 0, 1);
      // Keep a few rings behind the fighter: the chase camera sits ~10 units
      // back, and the cut must always stay behind its near plane.
      const rings = Math.min(trim.rings, Math.max(0, Math.floor(passed * trim.rings) - 4));
      const start = Math.min(index.count, rings * trim.perRing);
      if (start > trim.mesh.geometry.drawRange.start) {
        trim.mesh.geometry.setDrawRange(start, index.count - start);
      }
    }

    // Whole instanced chunks and props far behind the camera can leave the
    // scene entirely; their shared geometry and materials stay cached.
    const chunkCutoff = shipZ + 320;
    for (let i = this.cullGroups.length - 1; i >= 0; i--) {
      const cull = this.cullGroups[i];
      if (cull.z <= chunkCutoff) continue;
      cull.group.traverse((obj) => {
        const instanced = obj as THREE.InstancedMesh;
        if (instanced.isInstancedMesh) instanced.dispose();
      });
      this.world.remove(cull.group);
      this.cullGroups.splice(i, 1);
    }
    const propCutoff = shipZ + 220;
    for (let i = this.rocks.length - 1; i >= 0; i--) {
      const rock = this.rocks[i];
      if (rock.mesh.position.z > propCutoff) {
        this.world.remove(rock.mesh);
        this.rocks.splice(i, 1);
      }
    }
    for (let i = this.rings.length - 1; i >= 0; i--) {
      const ring = this.rings[i];
      if (ring.mesh.position.z > propCutoff) {
        this.world.remove(ring.mesh);
        this.rings.splice(i, 1);
      }
    }
    for (let i = this.drones.length - 1; i >= 0; i--) {
      const drone = this.drones[i];
      if (drone.group.position.z > propCutoff) {
        this.world.remove(drone.group);
        this.drones.splice(i, 1);
      }
    }
  }

  private updateCameraRail(dt: number): void {
    // El rail siempre mira con el horizonte del mundo, nunca con el "up"
    // inclinado que deja la cámara del combate contra el jefe.
    this.camera.up.set(0, 1, 0);
    const ship = this.ship;
    if (this.firstPerson) {
      // Nose-mounted camera: no chase lag behind the lateral input, only a
      // short smoothing so the mouse aim still feels like a heavy fighter.
      this.tmpA.set(ship.position.x, ship.position.y + 1.0, ship.position.z - 1.3);
      this.camera.position.lerp(this.tmpA, 1 - Math.exp(-24 * dt));
      this.tmpB.set(ship.position.x, ship.position.y + 0.7, ship.position.z - 70);
      this.camLook.lerp(this.tmpB, 1 - Math.exp(-24 * dt));
      this.camera.lookAt(this.camLook);
      if (!this.reducedMotion) this.camera.rotateZ(-this.vel.x * 0.0021);
      this.applyShake(dt);
      return;
    }
    const back = 9.5 + (this.boosting ? 1.9 : 0);
    this.camera.position.lerp(
      this.tmpA.set(ship.position.x * 0.85, ship.position.y + 3.6, ship.position.z + back),
      1 - Math.exp(-6 * dt),
    );
    this.camera.lookAt(ship.position.x * 0.9, ship.position.y + 0.4, ship.position.z - 14);
    // Bank the camera with the fighter: cheap, strong sense of inertia.
    if (!this.reducedMotion) this.camera.rotateZ(-this.vel.x * 0.0034);
    this.applyShake(dt);
  }

  private updateRailWorld(dt: number): void {
    this.updateBossGate(dt);
    const ship = this.ship;
    for (const rock of this.rocks) {
      if (!rock.alive) continue;
      if (!rock.drift.equals(ZERO_VEC)) {
        rock.mesh.position.addScaledVector(rock.drift, dt);
        if (Math.abs(rock.mesh.position.x) > BOUND_X + 8) rock.drift.x *= -1;
        if (rock.mesh.position.y > BOUND_Y_MAX + 8 || rock.mesh.position.y < BOUND_Y_MIN - 8) rock.drift.y *= -1;
      }
      rock.mesh.rotation.x += dt * 0.25;
      rock.mesh.rotation.y += dt * 0.18;
      rock.mesh.visible = rock.mesh.position.z > ship.position.z - 400 && rock.mesh.position.z < ship.position.z + 40;
    }

    for (const ring of this.rings) {
      ring.mesh.rotation.z += dt * 0.4;
      ring.mesh.visible = !ring.passed && ring.mesh.position.z > ship.position.z - 400 && ring.mesh.position.z < ship.position.z + 30;
      if (!ring.passed && this.prevShipZ > ring.mesh.position.z && ship.position.z <= ring.mesh.position.z) {
        ring.passed = true;
        const dx = ship.position.x - ring.mesh.position.x;
        const dy = ship.position.y - ring.mesh.position.y;
        if (Math.hypot(dx, dy) < 3.7) {
          const before = this.score;
          this.addScore(50);
          this.bumpCombo();
          this.ringsPassed += 1;
          this.audio.ring();
          this.explode(ring.mesh.position, 'cyan', 8, 0.8);
          this.spawnShockwave(ring.mesh.position, 0x67e8f9, 0.8);
          this.spawnPopup(ring.mesh.position, `+${this.score - before}`, 'ring');
        }
      }
    }

    for (const drone of this.drones) {
      if (!drone.alive) continue;
      const dz = ship.position.z - drone.group.position.z;
      if (dz < -25) {
        drone.active = false;
        drone.group.visible = false;
        continue;
      }
      if (dz > 320) {
        drone.group.visible = false;
        continue;
      }
      drone.active = true;
      drone.group.visible = true;
      drone.bob += dt;
      // Sector handling: city patrols track the fighter tightly, ice drones
      // fly heavy and slow, and the toxic basin's drones wallow erratically.
      const chase = this.level.theme === 'city' ? 0.9 : this.level.theme === 'ice' ? 0.38 : this.level.theme === 'acid' ? 0.6 : 0.55;
      const wobble = this.level.theme === 'acid' ? 2.6 : this.level.theme === 'ice' ? 0.9 : 1.5;
      drone.group.position.x += (ship.position.x - drone.group.position.x) * Math.min(1, dt * chase);
      drone.group.position.y +=
        (ship.position.y - drone.group.position.y) * Math.min(1, dt * (chase * 0.82)) +
        Math.sin(drone.bob * 1.7) * dt * wobble;
      drone.group.rotation.y += dt * 1.6;
      drone.group.rotation.z = Math.sin(drone.bob * 1.2) * 0.35;

      drone.fireTimer -= dt;
      if (drone.fireTimer <= 0 && dz < 280 && dz > 25) {
        drone.fireTimer = this.droneFireGap();
        const dir = this.tmpA.copy(ship.position).sub(drone.group.position).normalize();
        this.spawnBolt(drone.group.position, dir, 46);
      }
    }

    // Terrain hazards fall through the corridor on their own cadence. The
    // training range stays clear so no lesson is interrupted by falling ice.
    if (!this.level.tutorial) {
      this.updateHazards(dt);
      this.hazardTimer -= dt;
      if (this.hazardTimer <= 0) {
        const profile = this.hazardProfile();
        // El reto diario escala la cadencia de peligros con su dificultad.
        this.hazardTimer =
          (profile.minGap + Math.random() * (profile.maxGap - profile.minGap)) /
          (this.level.hazardScale ?? 1);
        this.spawnHazard(profile.damage);
      }
    }

    this.trimRailTrail(dt);
  }

  /** Boss-only free aim: an unlocked crosshair and boosted steering, never rail flight. */
  private isBossAimActive(): boolean {
    return (
      this.status === 'playing' &&
      (this.mp !== null || (this.mode === 'boss' && this.bossAlive && !this.bossDying))
    );
  }

  /**
   * Arcade "mouse aim" flight: the cursor marks where the nose should go (hold it away
   * from the centre to keep turning), W/S is throttle and A/D rolls the hull. The three
   * axes turn around the hull itself, so loops, the vertical pass and inverted flight
   * stay controllable. Used by the boss arena.
   */
  private updateFlight(dt: number, bossFight: boolean): void {
    const ship = this.ship;
    const w = this.container.clientWidth || 1;
    const h = this.container.clientHeight || 1;
    // The unlocked boss reticle covers the whole screen, so compensate with a
    // more responsive turn and a snappier bank while the encounter is active.
    const bossAim = this.isBossAimActive();

    const dead = (v: number, zone: number): number => {
      const a = Math.abs(v);
      if (a <= zone) return 0;
      return Math.sign(v) * Math.min(1, (a - zone) / (1 - zone));
    };

    const aimGain = this.aimSensitivity * (bossAim ? 1.42 : 1);
    // Boss arena: the cursor steers the hull in both cameras. In the cockpit
    // the view follows the turn, while the chase camera keeps the joystick cue.
    const mouseSteer = this.pointerSet;
    const sx = mouseSteer ? dead((this.pointer.x - w / 2) / (w * 0.5), 0.05) * aimGain : 0;
    const sy = mouseSteer ? dead((this.pointer.y - h / 2) / (h * 0.5), 0.06) * aimGain : 0;
    const steerEase = bossAim ? 17 : 12;
    this.steerX += (sx - this.steerX) * Math.min(1, dt * steerEase);
    this.steerY += (sy - this.steerY) * Math.min(1, dt * steerEase);

    const rollInput = THREE.MathUtils.clamp(
      (this.key('KeyD') || this.key('ArrowRight') ? 1 : 0) -
        (this.key('KeyA') || this.key('ArrowLeft') ? 1 : 0) -
        this.stick.x,
      -1,
      1,
    );

    // Vuelo 6DOF sobre el marco del casco: el morro gira sobre el ala derecha,
    // el rumbo sobre el "arriba" del casco y el alabeo sobre el morro. Así el
    // avión cruza la vertical sin bloquearse y aguanta boca abajo, y como la
    // cámara cuelga del propio casco los controles coinciden siempre con lo
    // que se ve en pantalla.
    const hull = quatFromEulerYXZ(this.flightPitch, this.flightYaw, this.flightBank);
    const hullUp = quatRotate(hull, 0, 1, 0);
    const hullRight = quatRotate(hull, 1, 0, 0);
    const pitchRate = -this.steerY * (bossAim ? 1.32 : 1.05) + this.stick.y * 0.9;
    const yawRate = -this.steerX * (bossAim ? 1.7 : 1.35) - this.stick.x * 1.2;
    let rollRate = -rollInput * 2.5 - this.steerX * (bossAim ? 0.9 : 0.72);
    // Nivelado automático solo con el casco derecho y sin alabeo pedido: boca
    // abajo no se endereza solo (para poder volar invertido) y en la vertical
    // no pelea con el piloto.
    if (hullUp.y > 0.05 && Math.abs(rollInput) < 0.1) rollRate -= hullRight.y * 1.8;
    const hullNext = quatMultiply(hull, quatFromEulerYXZ(pitchRate * dt, yawRate * dt, rollRate * dt));
    const hullEuler = quatToEulerYXZ(hullNext, this.flightPitch, this.flightYaw, this.flightBank);
    this.flightPitch = hullEuler.pitch;
    this.flightYaw = hullEuler.yaw;
    this.flightBank = hullEuler.roll;

    // In boss mode, use joystick Y for throttle (back/forward) on touch devices
    const isBoss = this.mode === 'boss' && this.bossAlive;
    const throttleFromStick = isBoss && this.isTouch ? this.stick.y * 0.8 : 0;

    const maxSpeed = 58 * this.shipDef.speed * (this.boosting ? 1.45 : 1);
    const throttleIn =
      (this.key('KeyW') || this.key('ArrowUp') ? 1 : 0) - (this.key('KeyS') || this.key('ArrowDown') ? 1 : 0) +
      throttleFromStick;
    // Keep the fighter cruising so mouse aim always has momentum to turn against;
    // S brakes, W opens the throttle all the way.
    // On touch in boss mode, joystick Y controls throttle.
    const targetSpeed =
      throttleIn > 0 ? maxSpeed : throttleIn < 0 ? -maxSpeed * 0.3 : maxSpeed * (this.isTouch ? 0.55 : 0.5);
    this.flightSpeed += (targetSpeed - this.flightSpeed) * Math.min(1, dt * (targetSpeed > this.flightSpeed ? 2 : 3));

    this.tmpEuler.set(this.flightPitch, this.flightYaw, 0);
    this.tmpA.set(0, 0, -1).applyEuler(this.tmpEuler);
    this.vel.copy(this.tmpA).multiplyScalar(this.flightSpeed);
    ship.position.addScaledVector(this.tmpA, this.flightSpeed * dt);

    if (bossFight && this.bossGroup) {
      const bounds = this.arenaRadius();
      const offset = this.tmpB.copy(ship.position).sub(this.bossGroup.position);
      const dist = THREE.MathUtils.clamp(offset.length(), 28, bounds - 14);
      offset.setLength(dist);
      ship.position.copy(this.bossGroup.position).add(offset);
      const fromCenter = this.tmpB.copy(ship.position).sub(this.arenaCenter);
      if (fromCenter.length() > bounds - 6) {
        ship.position.copy(this.arenaCenter).add(fromCenter.setLength(bounds - 6));
      }
      if (
        this.level.theme === 'ice' ||
        this.level.theme === 'lava' ||
        this.level.theme === 'acid'
      ) {
        ship.position.y = Math.max(ship.position.y, this.arenaCenter.y - 52);
      }
    }

    ship.quaternion.set(hullNext.x, hullNext.y, hullNext.z, hullNext.w);
    this.tilt.rotation.set(0, 0, 0);

    this.updateFlightCamera(dt, bossFight);
  }

  private updateFlightCamera(dt: number, bossFight: boolean): void {
    // La cámara cuelga del casco completo, alabeo incluido: en la vertical y
    // boca abajo el horizonte sigue a la nave, así la vista no pelea con el
    // avión y se puede volar invertido con los controles alineados a pantalla.
    const hull = quatFromEulerYXZ(this.flightPitch, this.flightYaw, this.flightBank);
    this.tmpHull.set(hull.x, hull.y, hull.z, hull.w);
    this.tmpUp.set(0, 1, 0).applyQuaternion(this.tmpHull);
    this.camera.up.copy(this.tmpUp);

    if (this.firstPerson) {
      this.tmpA.set(0, 0, -1).applyQuaternion(this.tmpHull);
      this.tmpB
        .copy(this.ship.position)
        .addScaledVector(this.tmpA, 2.1)
        .addScaledVector(this.tmpUp, 0.85);
      this.camera.position.lerp(this.tmpB, 1 - Math.exp(-18 * dt));
      this.tmpD.copy(this.ship.position).addScaledVector(this.tmpA, 90);
      this.camLook.lerp(this.tmpD, 1 - Math.exp(-18 * dt));
      this.camera.lookAt(this.camLook);
      this.camera.updateMatrixWorld(true);
      this.applyShake(dt);
      return;
    }
    const back = bossFight ? 21 : 13.5;
    const up = bossFight ? 7.5 : 3.8;

    this.tmpA.set(0, 0, 1).applyQuaternion(this.tmpHull);
    this.tmpB.copy(this.tmpUp).multiplyScalar(up);
    const targetPos = this.tmpC.copy(this.ship.position).addScaledVector(this.tmpA, back).add(this.tmpB);
    this.camera.position.lerp(targetPos, 1 - Math.exp(-(bossFight ? 4.6 : 6.4) * dt));

    this.tmpD.set(0, 0, -1).applyQuaternion(this.tmpHull).multiplyScalar(52).add(this.ship.position);
    this.camLook.lerp(this.tmpD, 1 - Math.exp(-7 * dt));
    this.camera.lookAt(this.camLook);
    this.camera.updateMatrixWorld(true);
    this.applyShake(dt);
  }

  private spawnBossDrones(count: number): void {
    const rng = mulberry32(this.seed ^ 0x51ee7);
    for (let i = 0; i < count; i++) {
      this.addDrone(rng, this.arenaCenter.z);
      const drone = this.drones[this.drones.length - 1];
      const angle = (i / count) * Math.PI * 2 + rng();
      drone.group.position.copy(this.arenaCenter).add(
        new THREE.Vector3(Math.cos(angle) * 52, (rng() - 0.5) * 30, Math.sin(angle) * 52),
      );
      drone.active = true;
      drone.group.visible = true;
      drone.hp = 4;
    }
  }

  private updateBossDrones(dt: number): void {
    const ship = this.ship;
    for (const drone of this.drones) {
      if (!drone.alive) continue;
      drone.active = true;
      drone.group.visible = true;
      drone.bob += dt;
      const toShip = this.tmpA.copy(ship.position).sub(drone.group.position);
      const dist = toShip.length();
      if (dist > 30) {
        drone.group.position.addScaledVector(toShip.normalize(), Math.min(20 * dt, dist - 26));
      }
      drone.group.position.y += Math.sin(drone.bob * 1.5) * dt * 3;
      drone.group.rotation.y += dt * 2;
      drone.fireTimer -= dt;
      if (drone.fireTimer <= 0 && dist < 280) {
        drone.fireTimer = this.droneFireGap(0.8);
        const dir = this.tmpB.copy(ship.position).sub(drone.group.position).normalize();
        this.spawnBolt(drone.group.position, dir, 50);
      }
    }
  }

  private updateBossFight(dt: number): void {
    const ship = this.ship;
    const boss = this.bossGroup;
    if (!boss) return;

    this.updateFlight(dt, true);

    // Keep the camera inside the active dome while the ship circles the boss.
    const bounds = this.arenaRadius();
    const fromCenter = this.tmpA.copy(this.camera.position).sub(this.arenaCenter);
    if (fromCenter.length() > bounds - 4) {
      this.camera.position.copy(this.arenaCenter).add(fromCenter.setLength(bounds - 4));
      this.camera.updateMatrixWorld(true);
    }

    if (this.bossDying) {
      this.updateBossDeath(dt);
      this.updateCombo(dt);
      return;
    }

    const t = this.time;
    const def = this.currentBoss();
    let target: THREE.Vector3;
    if (def.pattern === 'retro') {
      // Skull: hunts across the arena and always turns its face to the player.
      const reach = 26 + this.bossPhase * 12;
      target = this.tmpA.copy(this.arenaCenter).add(
        this.tmpB.set(
          Math.sin(t * (0.3 + this.bossPhase * 0.1)) * reach,
          8 + Math.cos(t * 0.44) * (10 + this.bossPhase * 4),
          Math.sin(t * 0.26) * (reach * 0.6) - 8,
        ),
      );
      boss.position.lerp(target, Math.min(1, dt * (1.1 + this.bossPhase * 0.35)));
      boss.lookAt(this.ship.position);
    } else {
      target = this.tmpA
        .copy(this.arenaCenter)
        .add(this.tmpB.set(Math.sin(t * 0.5) * 22, 8 + Math.cos(t * 0.42) * 12, -8 + Math.sin(t * 0.33) * 12));
      boss.position.lerp(target, Math.min(1, dt * 1.4));
      boss.rotation.y += dt * 0.6;
      boss.rotation.x = Math.sin(t * 0.4) * 0.4;
    }
    if (this.bossLight) {
      this.bossLight.position.copy(boss.position);
      this.bossLight.intensity = 3.5 + Math.sin(t * 4) * 1.2;
    }

    if (this.bossAlive) {
      this.updateBossAttacks(dt);
      this.updateBossDrones(dt);
      this.updateHealRings(dt);
    }

    const core = boss.getObjectByName('core') as THREE.Mesh | undefined;
    if (core) {
      const mat = core.material as THREE.MeshStandardMaterial;
      const pulse = this.bossTelegraph > 0 ? 1.4 + Math.sin(this.time * 34) * 1.3 : 1.6;
      mat.emissiveIntensity = pulse + (this.bossExposed > 0 ? 1.3 : 0);
      core.scale.setScalar(this.bossExposed > 0 ? 1.12 + Math.sin(this.time * 10) * 0.05 : 1);
    }
    this.updateCombo(dt);
  }

  private updateBossAttacks(dt: number): void {
    const boss = this.bossGroup!;
    const ship = this.ship;
    const phase2 = this.bossPhase >= 2;
    const def = this.currentBoss();
    const warden = def.kind === 'warden';
    const skull = def.kind === 'skull';

    if (this.bossExposed > 0) this.bossExposed -= dt;

    this.bossTelegraph = Math.max(0, this.bossTelegraph - dt);
    if (this.bossPendingRadial && this.bossTelegraph <= 0) {
      this.bossPendingRadial = false;
      this.bossExposed = 2.2;
      const count = skull ? 12 + this.bossPhase * 4 : warden ? 14 : 12;
      const base = this.tmpA.copy(ship.position).sub(boss.position).normalize();
      const perp = this.tmpB.crossVectors(base, UP).normalize();
      const gap = Math.floor(Math.random() * count);
      for (let i = 0; i < count; i++) {
        if (i === gap || i === (gap + 1) % count) continue;
        const dir = this.tmpC.copy(base).applyAxisAngle(perp, (i / count) * Math.PI * 2);
        this.spawnBolt(boss.position, dir, 42);
      }
      this.audio.explosion();
    }

    this.bossBurst -= dt;
    if (this.bossBurst <= 0) {
      const baseGap = skull
        ? this.bossPhase >= 3
          ? 0.55
          : this.bossPhase === 2
            ? 0.78
            : 0.98
        : (phase2 ? 1.1 : 1.75) * (1 - this.bossIndex * 0.07);
      this.bossBurst = baseGap;
      const dir = this.tmpA.copy(ship.position).sub(boss.position).normalize();
      const shots = skull ? 3 + this.bossPhase * 2 : (warden ? 5 : 3) + (this.bossIndex >= 3 ? 1 : 0);
      const spread = skull ? 0.085 : 0.055;
      const speed = skull ? 62 + this.bossPhase * 9 : 54 + this.bossIndex * 3;
      for (let i = 0; i < shots; i++) {
        const offset = (i - (shots - 1) / 2) * spread;
        const bolt = this.tmpB.copy(dir).applyAxisAngle(UP, offset);
        this.spawnBolt(boss.position, bolt, speed);
      }
    }

    if (phase2 && this.bossSpawned < 2 && this.bossHp < this.bossMax * (skull ? 0.25 : 0.28)) {
      this.bossSpawned = 2;
      this.spawnBossDrones(warden ? 3 : 2);
      this.audio.warn();
    }

    this.bossRadial -= dt;
    if (this.bossRadial <= 0) {
      this.bossRadial = skull ? (this.bossPhase >= 3 ? 1.9 : this.bossPhase === 2 ? 2.7 : 3.6) : phase2 ? 3.4 : 5.2;
      this.bossTelegraph = skull ? 0.8 : 0.95;
      this.bossPendingRadial = true;
      this.audio.warn();
    }

    // Warden keeps its sweeping beam; the skull fights with volleys and radials.
    if (this.bossPhase >= 2 && warden && this.beamPivot && this.beamMesh) {
      this.beamPivot.position.copy(boss.position);
      this.beamPivot.rotation.y += dt * 0.95;
      this.beamPivot.rotation.x = Math.sin(this.time * 0.6) * 0.6;
      this.beamMesh.visible = true;
      this.beamPivot.updateMatrixWorld(true);
      // The beam is a cylinder rotated onto local +Z: its real direction is the
      // pivot's forward axis, not the mesh's local +Z after the tilt.
      this.tmpD.set(0, 0, 1).applyQuaternion(this.beamPivot.quaternion).normalize();
      const toP = this.tmpA.copy(ship.position).sub(boss.position);
      const along = toP.dot(this.tmpD);
      const perp = this.tmpB.copy(toP).addScaledVector(this.tmpD, -along).length();
      if (along > 0 && along < 150 && perp < 3.6) {
        this.hurt(26 * dt, 0.35);
      }
    }
  }

  // ------------------------------------------------------------- projectiles

  private handleFiring(dt: number): void {
    this.heat = Math.max(0, this.heat - this.shipDef.cooling * dt);
    if (this.overheated && this.heat <= 0.24) {
      this.overheated = false;
      this.audio.ready();
    }

    // El clic rápido puede soltarse antes del siguiente frame: `burst` guarda
    // ese disparo pendiente para que un tap siempre cuente.
    if (this.overheated) this.burst = 0;
    this.laserTimer -= dt;
    const wantsFire = this.laserHeld || this.touchFiring || this.burst > 0;
    if (wantsFire && !this.overheated && this.laserTimer <= 0) {
      this.burst = 0;
      this.laserTimer = this.shipDef.fireInterval;
      this.fireLaser();
      this.heat = Math.min(1, this.heat + this.shipDef.heatPerShot);
      if (this.heat >= 1) {
        this.overheated = true;
        this.audio.overheat();
        this.spawnPopup(this.ship.position.clone(), 'OVERHEATED', 'warn');
      }
    }
    if (!wantsFire && this.laserTimer < 0) this.laserTimer = 0;

    if (this.mp) {
      // PvP has no AI targets, but remote hulls can be locked for homing
      // missiles; the host still validates every hit.
      this.hover = false;
      this.lockTarget = this.findLockTarget();
      this.locked = !!this.lockTarget;
      return;
    }
    this.hover = !!this.hitscan(this.ship.position, this.aimDir());
    this.lockTarget = this.findLockTarget();
    this.locked = !!this.lockTarget;
  }

  private fireLaser(): void {
    const dir = this.aimDir();
    const wingSide = Math.random() > 0.5 ? 1 : -1;
    const origin = this.tmpA.set(wingSide * 3.2, 0.05, -0.4);
    this.ship.localToWorld(origin);

    this.shotsFired += 1;
    if (this.mp) {
      // Local prediction: the tracer and the muzzle sound fire immediately, the
      // host decides the real hit and reports it back over the data channel.
      this.mp.shoot(
        { x: origin.x, y: origin.y, z: origin.z },
        { x: dir.x, y: dir.y, z: dir.z },
        this.shipDef.laserDamage,
      );
      const end = this.tmpB.copy(origin).addScaledVector(dir, 190);
      this.spawnTracer(origin, end);
      this.audio.laser();
      return;
    }
    const hit = this.hitscan(origin, dir);
    const end = hit ? hit.point : this.tmpB.copy(origin).addScaledVector(dir, 190);
    this.spawnTracer(origin, end);
    this.audio.laser();
    if (hit) {
      this.shotsHit += 1;
      hit.damage(this.shipDef.laserDamage);
      if (this.time - this.lastHitSound > 0.045) {
        this.lastHitSound = this.time;
        this.audio.hit();
      }
      this.pulseHitmarker();
      this.explode(hit.point, 'cyan', 2, 0.4);
    }
  }

  private hitscan(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
  ): { point: THREE.Vector3; depth: number; damage: (amount: number) => void } | null {
    let best: { point: THREE.Vector3; depth: number; damage: (amount: number) => void } | null = null;
    const check = (pos: THREE.Vector3, radius: number, apply: (amount: number) => void): void => {
      const to = this.tmpC.copy(pos).sub(origin);
      const depth = to.dot(dir);
      if (depth < 4 || depth > LASER_RANGE) return;
      const perp = this.tmpD.copy(to).addScaledVector(dir, -depth).length();
      if (perp > radius) return;
      if (!best || depth < best.depth) {
        best = { point: pos.clone(), depth, damage: apply };
      }
    };

    for (const target of this.enemyTargets()) {
      // tmpE en lugar de un Vector3 nuevo por objetivo y disparo.
      target.getPosition(this.tmpE);
      check(this.tmpE, target.radius * 1.6 + 1.2, (n) => target.damage(n));
    }
    for (const rock of this.rocks) {
      if (!rock.alive) continue;
      check(rock.mesh.position, rock.radius * 1.2 + 0.9, (n) => this.damageRock(rock, n));
    }
    return best;
  }

  private spawnBolt(origin: THREE.Vector3, dir: THREE.Vector3, speed: number): void {
    // Pool: a drone volley no longer allocates a mesh and a vector per shot.
    const mesh = this.boltPool.pop() ?? new THREE.Mesh(this.geoBolt, this.matEnemyBolt);
    mesh.visible = true;
    mesh.position.copy(origin);
    mesh.position.addScaledVector(dir, 6);
    if (!mesh.parent) this.world.add(mesh);
    const vel = dir.clone().normalize().multiplyScalar(speed);
    this.bolts.push({ mesh, vel, life: 7 });
  }

  private spawnTracer(from: THREE.Vector3, to: THREE.Vector3): void {
    // tmpC está libre aquí: no se solapa con los temporales de hitscan/aim.
    const delta = this.tmpC.subVectors(to, from);
    const len = delta.length();
    if (len < 0.1) return;
    // Pool: reutiliza la malla en lugar de crear y liberar una por disparo.
    const mesh = this.tracerPool.pop() ?? new THREE.Mesh(this.geoTracer, this.matTracer);
    mesh.visible = true;
    mesh.position.copy(from).addScaledVector(delta, 0.5);
    mesh.scale.set(1, len, 1);
    mesh.quaternion.setFromUnitVectors(UP, delta.normalize());
    if (!mesh.parent) this.world.add(mesh);
    this.tracers.push({ mesh, life: 0.09 });
  }

  private updateProjectiles(dt: number): void {
    this.missileTimer = Math.max(0, this.missileTimer - dt);
    if (this.missilesLeft <= 0) {
      this.missileReload = Math.max(0, this.missileReload - dt);
      if (this.missileReload <= 0) {
        this.missilesLeft = this.missileMax;
        this.audio.ready();
        this.spawnPopup(this.ship.position.clone(), 'MISSILES READY', 'ready');
      }
    }
    for (let i = this.bolts.length - 1; i >= 0; i--) {
      const bolt = this.bolts[i];
      bolt.life -= dt;
      bolt.mesh.position.addScaledVector(bolt.vel, dt);
      const hitPlayer =
        this.status === 'playing' && bolt.mesh.position.distanceTo(this.ship.position) < 2.7;
      if (hitPlayer) {
        this.hurt(10);
        this.audio.explosion();
        this.explode(bolt.mesh.position, 'red', 6, 0.7);
      }
      if (hitPlayer || bolt.life <= 0) {
        bolt.mesh.removeFromParent();
        bolt.mesh.visible = false;
        if (this.boltPool.length < BOLT_POOL_MAX) this.boltPool.push(bolt.mesh);
        this.bolts.splice(i, 1);
      }
    }

    for (let i = this.tracers.length - 1; i >= 0; i--) {
      const tracer = this.tracers[i];
      tracer.life -= dt;
      if (tracer.life <= 0) {
        tracer.mesh.visible = false;
        tracer.mesh.removeFromParent();
        if (this.tracerPool.length < TRACER_POOL_MAX) this.tracerPool.push(tracer.mesh);
        this.tracers.splice(i, 1);
      }
    }

    const playing = this.status === 'playing';
    for (let i = this.missiles.length - 1; i >= 0; i--) {
      const missile = this.missiles[i];
      missile.life -= dt;
      if (missile.target && !missile.target.alive) missile.target = null;
      // Re-enganche: si el objetivo cae, el misil busca otro cercano por su cuenta.
      if (!missile.target) missile.target = this.nearestTargetTo(missile.mesh.position, 260);
      if (missile.target) {
        missile.target.getPosition(this.tmpA);
        const targetPos = this.tmpA;
        const desired = this.tmpB.copy(targetPos).sub(missile.mesh.position);
        const dist = desired.length();
        if (dist < missile.target.radius + 3.2) {
          const hit = missile.target;
          const hitPos = targetPos.clone();
          if (playing) {
            hit.damage(MISSILE_DAMAGE);
            this.pulseHitmarker();
            this.spawnPopup(hitPos, 'HIT', 'hit');
          }
          this.detonateMissile(hitPos, hit);
          this.audio.explosion();
          this.world.remove(missile.mesh);
          this.missiles.splice(i, 1);
          continue;
        }
        desired.normalize().multiplyScalar(MISSILE_SPEED);
        missile.vel.lerp(desired, Math.min(1, dt * MISSILE_TURN));
      }
      // Velocidad de crucero constante aunque el giro la frene.
      if (missile.vel.lengthSq() > 0.0001) missile.vel.setLength(MISSILE_SPEED);
      missile.mesh.position.addScaledVector(missile.vel, dt);
      if (missile.vel.lengthSq() > 0.0001) {
        this.tmpC.copy(missile.vel).normalize();
        missile.mesh.quaternion.setFromUnitVectors(UP, this.tmpC);
      }
      missile.trail -= dt;
      if (missile.trail <= 0) {
        missile.trail = 0.022;
        this.tmpD.copy(missile.mesh.position).addScaledVector(this.tmpC, -1.0);
        this.spawnMissileTrail(this.tmpD, missile.vel);
      }
      if (missile.life <= 0) {
        this.detonateMissile(missile.mesh.position, null);
        this.world.remove(missile.mesh);
        this.missiles.splice(i, 1);
      }
    }
  }

  // ------------------------------------------------------------------ damage

  private checkRailCollisions(): void {
    const ship = this.ship;
    for (const rock of this.rocks) {
      if (!rock.alive) continue;
      if (rock.mesh.position.distanceTo(ship.position) < rock.radius + 1.7) {
        this.explode(rock.mesh.position, rock.ice ? 'cyan' : this.sparkColor(), rock.ice ? 16 : 10, rock.ice ? 1.4 : 1.2);
        this.audio.explosion(true);
        this.destroyRock(rock);
        this.hurt(rock.ice ? 30 : 24);
      }
    }
  }

  private damageDrone(drone: Drone, amount: number): void {
    if (!drone.alive) return;
    drone.hp -= amount;
    this.score += Math.round(amount * 2);
    if (drone.hp <= 0) {
      drone.alive = false;
      drone.group.visible = false;
      this.explode(drone.group.position, this.sparkColor(), 12, 1.1);
      this.spawnShockwave(
        drone.group.position,
        this.level.theme === 'acid' ? 0x9dff4d : 0xffa94d,
        0.65,
      );
      this.audio.explosion();
      this.addScore(120);
      this.bumpCombo();
      this.kills += 1;
      this.spawnPopup(drone.group.position, 'DRONE +120', 'kill');
    }
  }

  private damageRock(rock: Rock, amount: number): void {
    if (!rock.alive) return;
    rock.hp -= amount;
    if (rock.hp <= 0) {
      this.explode(
        rock.mesh.position,
        rock.ice ? 'cyan' : this.level.theme === 'acid' ? 'acid' : 'cyan',
        rock.ice ? 16 : 8,
        rock.ice ? 1.3 : 0.9,
      );
      this.audio.explosion();
      this.destroyRock(rock);
      this.addScore(rock.ice ? 90 : 40);
      this.bumpCombo();
      if (rock.ice) {
        this.spawnShockwave(rock.mesh.position, 0x9be7ff, 0.9);
        this.spawnPopup(rock.mesh.position, 'CRYSTAL +90', 'ring');
      }
    }
  }

  private destroyRock(rock: Rock): void {
    rock.alive = false;
    rock.mesh.visible = false;
    this.world.remove(rock.mesh);
  }

  private damageBoss(amount: number): void {
    if (!this.bossAlive || this.bossDying || this.status !== 'playing') return;
    const scaled = amount * (this.bossExposed > 0 ? 1.7 : 1);
    this.bossHp = Math.max(0, this.bossHp - scaled);
    this.score += Math.round(scaled * 3);
    if (this.bossGroup && Math.random() < 0.35) {
      this.explode(this.bossGroup.position, this.sparkColor(), 2, 0.55);
    }
    if (this.phase === 'finale') {
      if (this.bossPhase === 1 && this.bossHp <= this.bossMax * 0.66) this.enterFinalePhase(2);
      else if (this.bossPhase === 2 && this.bossHp <= this.bossMax * 0.33) this.enterFinalePhase(3);
    } else if (this.bossPhase === 1 && this.bossHp <= this.bossMax * 0.55) {
      this.enterBossPhaseTwo();
    }
    if (this.bossHp <= 0) this.beginBossDeath();
  }

  private enterBossPhaseTwo(): void {
    this.bossPhase = 2;
    this.bossSpawned = 1;
    const acid = this.level.theme === 'acid';
    this.matBossCore.emissive.set(acid ? 0x39ff14 : 0xff2200);
    this.matDome.emissive.set(acid ? 0x06230c : 0x220508);
    (this.scene.fog as THREE.FogExp2).color.set(acid ? 0x04160a : 0x1a0508);
    this.sun.color.set(acid ? 0xc8ff9a : 0xff8f7a);
    this.ambient.color.set(acid ? 0x3f7a3a : 0x7a3a3a);
    this.flash = 0.9;
    this.shake = 1;
    this.audio.boom();
    if (this.bossGroup) this.spawnShockwave(this.bossGroup.position, acid ? 0x39ff14 : 0xff4d4d, 1.6);
    this.spawnBossDrones(this.currentBoss().kind === 'warden' ? 3 : 2);
  }

  /**
   * Skull arc: phase 2 shatters the dome and fights in the open, phase 3 seals
   * the arena inside a much bigger dome with periodically spawned healing rings.
   */
  private enterFinalePhase(stage: 2 | 3): void {
    if (this.bossPhase === stage) return;
    this.bossPhase = stage;
    this.bossBurst = 1.1;
    this.bossRadial = 2.6;
    this.flash = 0.9;
    this.shake = 1.1;
    this.audio.boom();
    // Ice and lava keep their cavern shell for all three phases.
    const themed = this.finaleDomes.length === 0;
    if (this.bossGroup) {
      this.spawnShockwave(
        this.bossGroup.position,
        stage === 2 ? this.impactColorAlt() : 0x4ade80,
        stage === 2 ? 2 : 2.6,
      );
    }
    if (stage === 2) {
      if (!themed) {
        for (const dome of this.finaleDomes) dome.visible = false;
        this.matDome.emissive.set(this.level.theme === 'acid' ? 0x04180a : 0x1a0805);
      }
      this.spawnPopup(
        this.ship.position.clone(),
        themed
          ? this.level.theme === 'ice'
            ? 'GLACIER SHELL CRACKED · PHASE 2/3'
            : 'CAVERN SHELL CRACKED · PHASE 2/3'
          : 'DOME SHATTERED · PHASE 2/3',
        'warn',
      );
      this.spawnBossDrones(2);
      this.audio.warn();
      return;
    }
    if (!themed) {
      for (const dome of this.finaleDomes) {
        dome.visible = true;
        dome.position.copy(this.arenaCenter);
        dome.scale.setScalar(2.05);
      }
      this.matDome.emissive.set(0x052e16);
      this.matDomeWire.color.set(0x4ade80);
    }
    this.healTimer = 4;
    this.spawnPopup(
      this.ship.position.clone(),
      themed
        ? this.level.theme === 'ice'
          ? 'GLACIER HEART · PHASE 3/3 · GREEN RINGS HEAL'
          : 'MAGMA HEART · PHASE 3/3 · GREEN RINGS HEAL'
        : 'GREATER DOME · PHASE 3/3 · GREEN RINGS HEAL',
      'warn',
    );
    this.audio.ready();
  }

  /** Flight bounds: the finale phases open up as the domes break and grow. */
  private arenaRadius(): number {
    if (this.phase !== 'finale') return ARENA_RADIUS;
    return ARENA_RADIUS * (this.bossPhase >= 3 ? 2 : this.bossPhase === 2 ? 1.5 : 1.2);
  }

  /** Green ring of the last phase: fly through it to recover shields. */
  private spawnHealRing(): void {
    const mesh = new THREE.Mesh(this.geoHealRing, this.matHealRing);
    const angle = Math.random() * Math.PI * 2;
    const radius = ARENA_RADIUS * (0.3 + Math.random() * 0.55);
    mesh.position.copy(this.arenaCenter).add(
      new THREE.Vector3(Math.cos(angle) * radius, (Math.random() - 0.35) * 46, Math.sin(angle) * radius),
    );
    mesh.rotation.set(Math.random() * Math.PI, Math.random() * Math.PI, Math.random() * Math.PI);
    this.world.add(mesh);
    this.healRings.push({ mesh, life: 16 });
    this.spawnShockwave(mesh.position, 0x4ade80, 0.7);
  }

  private updateHealRings(dt: number): void {
    if (this.phase !== 'finale' || this.bossPhase < 3) return;
    for (let i = this.healRings.length - 1; i >= 0; i--) {
      const ring = this.healRings[i];
      ring.life -= dt;
      ring.mesh.rotation.z += dt * 1.6;
      ring.mesh.rotation.y += dt * 0.7;
      ring.mesh.scale.setScalar(1 + Math.sin(this.time * 4) * 0.09);
      if (ring.mesh.position.distanceTo(this.ship.position) < 9.5) {
        this.shields = Math.min(this.maxShields, this.shields + 22);
        this.spawnPopup(ring.mesh.position.clone(), '+22 SHIELDS', 'ring');
        this.explode(ring.mesh.position, 'cyan', 12, 0.9);
        this.audio.ring();
        this.world.remove(ring.mesh);
        this.healRings.splice(i, 1);
        continue;
      }
      if (ring.life <= 0) {
        this.world.remove(ring.mesh);
        this.healRings.splice(i, 1);
      }
    }
    this.healTimer -= dt;
    if (this.healTimer <= 0) {
      this.healTimer = 9;
      if (this.healRings.length < 3) this.spawnHealRing();
    }
  }

  private hurt(amount: number, flash = 0.85): void {
    if (this.status !== 'playing') return;
    // The barrel roll is a short dodge window, not just a visual spin.
    if (this.rollTime > 0) return;
    if (this.time - this.lastHurtSound > 0.3) {
      this.lastHurtSound = this.time;
      this.audio.damage();
    }
    this.lastDamageAt = this.time;
    this.shields = Math.max(0, this.shields - amount);
    this.flash = Math.max(this.flash, flash);
    this.shake = Math.min(1.2, this.shake + 0.3);
    // A hit costs one combo step instead of wiping the whole chain; chip damage
    // from the boss beam does not touch it at all.
    if (amount > 4) {
      this.combo = Math.max(1, this.combo - 1);
      this.comboTimer = this.combo > 1 ? 4 : 0;
    }
    if (this.shields <= 0) this.gameOver();
  }

  private gameOver(): void {
    if (this.status !== 'playing') return;
    this.status = 'dead';
    // A wrong trivia answer can be lethal. Drop the console before emitting so
    // the Reddit card cannot sit on top of the result screen on the next frame.
    if (this.phase === 'trivia') {
      this.phase = 'breach';
      this.trivia = null;
    }
    this.exitPointerLock();
    this.explode(this.ship.position, 'orange', 22, 1.6);
    this.spawnShockwave(this.ship.position, 0xff4d4d, 1.4);
    this.audio.boom();
    this.audio.engine(false);
    this.audio.music(null);
    // roll removed
    this.laserHeld = false;
    this.touchFiring = false;
    this.burst = 0;
    this.boosting = false;
    this.boostHeld = false;
    this.finalizeBest();
    this.emit();
  }

  /**
   * Mission complete: the core is gone, so the fighter levels out and punches
   * out of the arena toward the horizon, leaving a neon wake. The results are
   * held back until the cinematic ends in `finishVictoryFlight`.
   */
  private win(): void {
    if (this.status !== 'playing' || this.victoryStarted) return;
    // Flag the win before leaving pointer lock: the lock-change handler pauses
    // boss runs, and it must never freeze the victory fly-out.
    this.victoryStarted = true;
    this.exitPointerLock();
    this.bossAlive = false;
    this.bossHp = 0;
    this.kills += 1;
    if (this.bossGroup) {
      this.explode(this.bossGroup.position, this.sparkColor(), 40, 2.4);
      this.spawnShockwave(this.bossGroup.position, this.impactColor(), 2.2);
      this.bossGroup.visible = false;
    }
    if (this.beamMesh) this.beamMesh.visible = false;
    this.addScore(10000 + Math.round(this.shields) * 50);
    // Bank the run now so a mid-cinematic exit can never lose the record.
    this.finalizeBest();
    this.audio.boom();
    this.audio.music(null);

    // LOCK THE RUN: no shooting, no steering, just the escape burn.
    this.laserHeld = false;
    this.touchFiring = false;
    this.burst = 0;
    this.boosting = true;
    this.boostHeld = true;
    this.victoryStarted = true;
    this.victoryTimer = 0;
    this.victoryTrailTimer = 0;
    this.victorySpeed = 26;

    // Head straight out of the arena, level with the horizon.
    this.victoryDir.copy(this.ship.position).sub(this.arenaCenter);
    this.victoryDir.y = 0;
    if (this.victoryDir.lengthSq() < 1) this.victoryDir.set(0, 0, -1);
    this.victoryDir.normalize();
    this.flightYaw = Math.atan2(-this.victoryDir.x, -this.victoryDir.z);
    this.flightPitch = 0;
    this.flightBank = 0;
    this.flightSpeed = this.victorySpeed;
    this.steerX = 0;
    this.steerY = 0;
    this.vel.copy(this.victoryDir).multiplyScalar(this.victorySpeed);
    this.rollTime = 0;
    this.rollCooldown = 0;
    this.rollGroup.rotation.set(0, 0, 0);
    this.tilt.rotation.set(0, 0, 0);
    this.ship.rotation.set(0, this.flightYaw, 0, 'YXZ');
    // The cockpit hides the hull; the fly-out is third person, so show it.
    this.ship.visible = true;
    // Clear the combat UI for the cinematic; start()/menu() restore it.
    this.reticleEl.style.display = 'none';
    this.tetherEl.style.display = 'none';
    this.victoryCam.copy(this.camera.position);
    // La huida se filma con el horizonte del mundo, sin el balanceo del jefe.
    this.camera.up.set(0, 1, 0);
    this.camera.updateMatrixWorld(true);
    this.emit();
  }

  /** Frame-by-frame escape burn: accelerate away and let the camera fall behind. */
  private updateVictoryFlight(dt: number): void {
    this.victoryTimer += dt;
    const t = Math.min(1, this.victoryTimer / this.victoryDuration);
    // Slow burn first, then a hard punch out toward the horizon.
    const ease = t * t * (3 - 2 * t);
    this.victorySpeed = 26 + ease * ease * 320;
    this.flightSpeed = this.victorySpeed;
    // Re-assert the burn: a pause/resume mid-cinematic must not cut the exhaust.
    this.boosting = true;

    this.ship.position.addScaledVector(this.victoryDir, this.victorySpeed * dt);
    // Gentle climb into the horizon line.
    this.ship.position.y += (2 + ease * 12) * dt;
    this.ship.rotation.set(-0.03 - ease * 0.05, this.flightYaw, 0, 'YXZ');
    this.flightBank = Math.sin(this.victoryTimer * 1.1) * 0.16 * (1 - ease);
    this.tilt.rotation.set(0, 0, this.flightBank);
    this.vel.copy(this.victoryDir).multiplyScalar(this.victorySpeed);

    // Camera trails behind and pulls back so the hull visibly shrinks away.
    // Follow with some lag on purpose: the gap grows as the burn accelerates.
    const back = 18 + ease * 118;
    const up = 4 + ease * 24;
    this.tmpB.copy(this.ship.position).addScaledVector(this.victoryDir, -back);
    this.tmpB.y += up;
    this.victoryCam.lerp(this.tmpB, 1 - Math.exp(-4.5 * dt));
    this.camera.position.copy(this.victoryCam);
    this.tmpC.copy(this.ship.position).addScaledVector(this.victoryDir, 70);
    this.camLook.lerp(this.tmpC, 1 - Math.exp(-6 * dt));
    this.camera.lookAt(this.camLook);
    this.camera.updateMatrixWorld(true);
    // Keep the hull lights travelling with the fighter during the escape.
    this.updateAtmosphere(dt);

    this.updateVictoryTrail(dt, ease);
    if (t >= 1) this.finishVictoryFlight();
  }

  /** Neon wake: pooled additive puffs dropped where the engines just were. */
  private updateVictoryTrail(dt: number, ease: number): void {
    this.victoryTrailTimer -= dt;
    const interval = 0.02 - ease * 0.008;
    let guard = 0;
    while (this.victoryTrailTimer <= 0 && guard++ < 8) {
      this.victoryTrailTimer += interval;
      this.emitVictoryPuff(ease);
    }
    for (let i = this.victoryTrail.length - 1; i >= 0; i--) {
      const puff = this.victoryTrail[i];
      puff.life -= dt;
      const k = Math.max(0, puff.life / puff.maxLife);
      const mat = puff.sprite.material as THREE.SpriteMaterial;
      mat.opacity = k * 0.8;
      puff.sprite.scale.setScalar(puff.base * (1.7 - k * 0.8));
      if (puff.life <= 0) {
        puff.sprite.visible = false;
        this.victoryTrail.splice(i, 1);
        this.victoryTrailPool.push(puff.sprite);
      }
    }
  }

  private emitVictoryPuff(ease: number): void {
    const sprite = this.victoryTrailPool.pop() ?? this.createVictoryPuff();
    const mat = sprite.material as THREE.SpriteMaterial;
    mat.color.setHex(Math.random() < 0.3 ? 0xffffff : this.shipDef.accent);
    mat.opacity = 0.8;
    const right = this.tmpE.set(1, 0, 0).applyAxisAngle(UP, this.flightYaw);
    const scale = this.shipDef.scale;
    const side = (Math.random() * 2 - 1) * 1.6 * scale;
    sprite.position
      .copy(this.ship.position)
      .addScaledVector(right, side)
      .addScaledVector(this.victoryDir, -(2.2 + Math.random() * 1.8) * scale);
    sprite.position.y += (Math.random() - 0.5) * 1.3;
    const base = (1.1 + Math.random() * 1.1) * (1 + ease * 0.7);
    sprite.scale.setScalar(base);
    sprite.visible = true;
    const life = 0.7 + Math.random() * 0.7;
    this.victoryTrail.push({ sprite, life, maxLife: life, base });
  }

  private createVictoryPuff(): THREE.Sprite {
    const mat = new THREE.SpriteMaterial({
      map: this.glowTexture ?? undefined,
      color: this.shipDef.accent,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const sprite = new THREE.Sprite(mat);
    sprite.visible = false;
    this.scene.add(sprite);
    return sprite;
  }

  private clearVictoryTrail(): void {
    for (const puff of this.victoryTrail) {
      puff.sprite.visible = false;
      this.victoryTrailPool.push(puff.sprite);
    }
    this.victoryTrail = [];
  }

  /** Cinematic over: now the result screen is allowed to take the stage. */
  private finishVictoryFlight(): void {
    if (!this.victoryStarted) return;
    this.victoryStarted = false;
    this.victoryTimer = 0;
    this.victorySpeed = 0;
    this.boosting = false;
    this.boostHeld = false;
    this.status = 'won';
    // The result card takes over; do not leave frozen puffs behind it.
    this.clearVictoryTrail();
    this.audio.engine(false);
    this.audio.music(null);
    this.finalizeBest();
    this.emit();
  }

  private finalizeBest(): void {
    this.newBest = this.score > this.bestBefore;
    if (this.score > this.best) {
      this.best = this.score;
      try {
        localStorage.setItem(`aerobreaker.best.${this.level.id}`, String(this.best));
        localStorage.setItem('aerobreaker.best', String(this.best));
      } catch {
        /* storage unavailable */
      }
    }
  }

  // ------------------------------------------------------------------ misc

  private updateRoll(dt: number): void {
    if (this.rollCooldown > 0) this.rollCooldown = Math.max(0, this.rollCooldown - dt);
    if (this.rollTime > 0) {
      this.rollTime = Math.max(0, this.rollTime - dt);
      const t = 1 - this.rollTime / ROLL_DURATION;
      // Ease-out so the heavy hull snaps into the roll and settles flat again.
      const eased = 1 - Math.pow(1 - t, 3);
      this.rollGroup.rotation.z = this.rollDir * eased * Math.PI * 2;
      if (this.rollTime === 0) this.rollGroup.rotation.z = 0;
    }
  }

  private updateCombo(dt: number): void {
    if (this.combo > 1) {
      this.comboTimer -= dt;
      if (this.comboTimer <= 0) this.combo = 1;
    }
  }

  private bumpCombo(): void {
    this.combo = Math.min(this.combo + 1, 9);
    this.maxCombo = Math.max(this.maxCombo, this.combo);
    this.comboTimer = 6;
  }

  private addScore(base: number): void {
    this.score += Math.round(base * this.combo * (this.level.scoreScale ?? 1));
  }

  /**
   * Array reutilizado: antes se creaba uno nuevo en cada llamada y
   * handleFiring la invoca dos veces por frame (hover + lock).
   */
  private enemyTargets(): Target[] {
    const list = this.targetScratch;
    list.length = 0;
    if (this.mp) {
      // Every other pilot is fair game in Deathmatch; Teams leaves wingmen out
      // of the lock list, so a missile can never chase a teammate.
      const teams = this.mp.settings.mode === 'teams';
      const myTeam = this.mp.myTeam();
      for (const target of this.mpTargets.values()) {
        if (!target.alive) continue;
        if (teams && target.team === myTeam) continue;
        list.push(target);
      }
      return list;
    }
    for (const drone of this.drones) {
      if (drone.alive && drone.active) list.push(drone.target);
    }
    if (this.bossAlive && this.bossTarget) list.push(this.bossTarget);
    return list;
  }

  /** Vector reutilizado: se evalúa al menos dos veces por frame. */
  private aimDir(): THREE.Vector3 {
    const w = this.container.clientWidth || 1;
    const h = this.container.clientHeight || 1;
    return this.aimDirVec
      .set((this.reticle.x / w) * 2 - 1, -(this.reticle.y / h) * 2 + 1, 0.5)
      .unproject(this.camera)
      .sub(this.camera.position)
      .normalize();
  }

  private inputX(): number {
    return THREE.MathUtils.clamp(
      (this.key('KeyD') || this.key('ArrowRight') ? 1 : 0) -
        (this.key('KeyA') || this.key('ArrowLeft') ? 1 : 0) +
        this.stick.x,
      -1,
      1,
    );
  }

  private inputY(): number {
    return THREE.MathUtils.clamp(
      (this.key('KeyW') || this.key('ArrowUp') ? 1 : 0) -
        (this.key('KeyS') || this.key('ArrowDown') ? 1 : 0) +
        this.stick.y,
      -1,
      1,
    );
  }

  private key(code: string): boolean {
    return this.keys.has(code);
  }

  private applyShake(dt: number): void {
    if (this.reducedMotion || this.shake <= 0.001) return;
    const s = this.shake * 0.9 * Math.min(2, dt * 60);
    this.camera.position.x += (Math.random() * 2 - 1) * s;
    this.camera.position.y += (Math.random() * 2 - 1) * s;
    this.shake = Math.max(0, this.shake * Math.exp(-7 * dt));
  }

  /** Spark palette that matches the sector being played. */
  private sparkColor(): 'cyan' | 'orange' | 'acid' {
    if (this.level.theme === 'ice' || this.level.theme === 'city') return 'cyan';
    if (this.level.theme === 'acid') return 'acid';
    return 'orange';
  }

  private explode(pos: THREE.Vector3, color: 'cyan' | 'orange' | 'red' | 'acid', count: number, scale: number): void {
    const mat = this.sparkMats[color];
    for (let i = 0; i < count; i++) {
      // Pool de partículas completas (malla + vectores): cero basura por impacto.
      const p = this.particlePool.pop() ?? {
        mesh: new THREE.Mesh(this.geoSpark, mat),
        vel: new THREE.Vector3(),
        spin: new THREE.Vector3(),
        life: 0,
        maxLife: 1,
      };
      const mesh = p.mesh;
      // El material es compartido por color; el pool puede devolver otro color.
      if (mesh.material !== mat) mesh.material = mat;
      const life = 0.35 + Math.random() * 0.4;
      p.life = life;
      p.maxLife = life;
      mesh.visible = true;
      mesh.position.copy(pos);
      p.vel
        .set(Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1)
        .normalize()
        .multiplyScalar((8 + Math.random() * 16) * scale);
      p.spin.set(
        (Math.random() * 2 - 1) * 9,
        (Math.random() * 2 - 1) * 9,
        (Math.random() * 2 - 1) * 9,
      );
      mesh.scale.setScalar((0.55 + Math.random() * 0.8) * scale);
      mesh.rotation.set(Math.random() * Math.PI, Math.random() * Math.PI, Math.random() * Math.PI);
      if (!mesh.parent) this.world.add(mesh);
      this.particles.push(p);
    }
  }

  private updateParticles(dt: number): void {
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      p.mesh.position.addScaledVector(p.vel, dt);
      p.mesh.rotation.x += p.spin.x * dt;
      p.mesh.rotation.y += p.spin.y * dt;
      p.mesh.rotation.z += p.spin.z * dt;
      p.vel.multiplyScalar(1 - Math.min(1, dt * 2.2));
      p.mesh.scale.multiplyScalar(1 - Math.min(1, dt * 1.7));
      if (p.life <= 0 || p.mesh.scale.x < 0.02) {
        p.mesh.visible = false;
        p.mesh.removeFromParent();
        if (this.particlePool.length < PARTICLE_POOL_MAX) this.particlePool.push(p);
        this.particles.splice(i, 1);
      }
    }
  }

  private updateReticleDom(dt: number): void {
    const w = this.container.clientWidth || 1;
    const h = this.container.clientHeight || 1;
    if (!this.firstPerson) {
      const projected = this.tmpA.copy(this.ship.position).project(this.camera);
      this.shipScreen.x = (projected.x * 0.5 + 0.5) * w;
      this.shipScreen.y = (-projected.y * 0.5 + 0.5) * h;
    }

    const bossMode = this.mode === 'boss';
    const bossAim = this.isBossAimActive();
    const maxR = Math.min(w, h) * (bossMode ? 0.3 : 0.28);
    this.tetherMaxR = maxR;

    // Relative look under pointer lock: the aim is a virtual cursor inside the
    // stage. Pushing against the bound discards the surplus motion, so the
    // first pixel back responds instantly instead of the aim staying pinned.
    if (this.pointerLocked) {
      const lookGain = bossAim ? 1 : this.mp ? 0.8 : 0.6;
      this.tutorialInputs.aim += Math.abs(this.deltaPointer.x) + Math.abs(this.deltaPointer.y);
      this.pointer.x += this.deltaPointer.x * lookGain;
      this.pointer.y += this.deltaPointer.y * lookGain;
      this.pointerSet = true;
    }
    this.deltaPointer.x = 0;
    this.deltaPointer.y = 0;

    if (!this.pointerSet) {
      this.pointer.x = w / 2;
      this.pointer.y = h / 2;
    }

    this.pointer.x = THREE.MathUtils.clamp(this.pointer.x, 8, Math.max(9, w - 8));
    this.pointer.y = THREE.MathUtils.clamp(this.pointer.y, 8, Math.max(9, h - 8));

    // Bound the virtual cursor to a screen-centred disc: it cannot drift past
    // the area it is allowed to draw in, which is what used to feel stuck.
    // El domo online usa toda la pantalla como joystick (deflexión completa en
    // los bordes); el raíl y el jefe inactivo se quedan dentro del disco.
    if (this.pointerLocked && !bossAim && !this.mp) {
      const cdx = this.pointer.x - w / 2;
      const cdy = this.pointer.y - h / 2;
      const cdist = Math.hypot(cdx, cdy);
      if (cdist > maxR) {
        this.pointer.x = w / 2 + (cdx / cdist) * maxR;
        this.pointer.y = h / 2 + (cdy / cdist) * maxR;
      }
    }

    // Rail and inactive boss states keep the classic tether. Active boss fights
    // use the whole screen and hide the bounding circle entirely. In the cockpit
    // the gunsight circles the nose (screen centre), not the hull.
    const originX = this.firstPerson || bossMode ? w / 2 : this.shipScreen.x;
    const originY = this.firstPerson || bossMode ? h / 2 : this.shipScreen.y;
    let tx = THREE.MathUtils.clamp(this.pointer.x, 6, w - 6);
    let ty = THREE.MathUtils.clamp(this.pointer.y, 6, h - 6);
    // En el domo online la mira sigue al cursor por toda la pantalla; en raíl y
    // jefe se queda dentro del disco de la tether.
    if (!bossAim && !this.mp) {
      const dx = tx - originX;
      const dy = ty - originY;
      const dist = Math.hypot(dx, dy);
      if (dist > maxR) {
        tx = originX + (dx / dist) * maxR;
        ty = originY + (dy / dist) * maxR;
      }
    }
    this.reticleTarget.x = tx;
    this.reticleTarget.y = ty;

    // Smooth very lightly: enough to hide frame jitter, not enough to lag the aim.
    const k = 1 - Math.exp(-(bossAim ? 38 : bossMode ? 34 : 26) * dt);
    this.reticle.x += (tx - this.reticle.x) * k;
    this.reticle.y += (ty - this.reticle.y) * k;

    // One stable crosshair for every mode. No shape or anchor swaps.
    if (this.firstPerson) {
      // Cockpit hides both the tether ring and the boost halo: skip their writes.
      if (this.tetherEl.style.display !== 'none') this.tetherEl.style.display = 'none';
    } else {
      this.tetherEl.style.display = bossAim ? 'none' : '';
      this.tetherEl.style.width = `${maxR * 2}px`;
      this.tetherEl.style.height = `${maxR * 2}px`;
      this.tetherEl.style.transform = `translate(${originX}px, ${originY}px) translate(-50%, -50%)`;
      this.tetherEl.classList.toggle('is-boosting', this.boosting);
    }
    const transform = `translate(${this.reticle.x}px, ${this.reticle.y}px) translate(-50%, -50%)`;
    if (transform !== this.reticleTransform) {
      this.reticleTransform = transform;
      this.reticleEl.style.transform = transform;
      this.hitMarkerEl.style.transform = transform;
    }
    this.reticleEl.classList.toggle('is-hot', this.hover && this.status === 'playing');
    this.reticleEl.classList.toggle('is-locked', this.locked && this.status === 'playing');

    // The tapered joystick cue belongs to the chase camera during boss fights.
    // In first person the hull itself turns with the cursor, without a trail.
    if (bossAim && !this.firstPerson) {
      this.updateAimTrail(this.shipScreen.x, this.shipScreen.y, this.reticle.x, this.reticle.y);
    } else if (this.aimTrailEl.style.display !== 'none') {
      this.aimTrailEl.style.display = 'none';
    }
  }

  /** Tapered joystick-style trail from the fighter to the free boss reticle. */
  private updateAimTrail(originX: number, originY: number, headX: number, headY: number): void {
    const dx = headX - originX;
    const dy = headY - originY;
    const distance = Math.hypot(dx, dy);
    if (distance < 26) {
      if (this.aimTrailEl.style.display !== 'none') this.aimTrailEl.style.display = 'none';
      return;
    }
    this.aimTrailEl.style.display = 'block';
    const count = this.aimTrailDots.length;
    const from = 0.14;
    const to = 0.8;
    for (let i = 0; i < count; i++) {
      const p = count === 1 ? 1 : i / (count - 1);
      const t = from + (to - from) * p;
      const dot = this.aimTrailDots[i];
      const size = 2.2 + 6.2 * p;
      dot.style.width = `${size.toFixed(1)}px`;
      dot.style.height = `${size.toFixed(1)}px`;
      dot.style.opacity = (0.2 + 0.7 * p).toFixed(2);
      dot.style.transform = `translate(${(originX + dx * t).toFixed(1)}px, ${(originY + dy * t).toFixed(1)}px) translate(-50%, -50%)`;
    }
  }

  private emit(): void {
    const now = performance.now();
    this.lastEmit = now;
    this.container.dataset.state = this.status;
    this.container.classList.toggle('is-boosting', this.boosting);
    const shieldRatio = this.maxShields > 0 ? this.shields / this.maxShields : 0;
    this.vignetteEl.style.opacity =
      this.status === 'playing' ? String(Math.min(0.8, 0.12 + (1 - shieldRatio) * 0.6)) : '0';
    const totalStages = Math.max(1, this.bossCount());
    const segmentProgress =
      this.railEnd < this.stageStartZ
        ? THREE.MathUtils.clamp(
            (this.stageStartZ - this.ship.position.z) / (this.stageStartZ - this.railEnd),
            0,
            1,
          )
        : 0;
    const progress =
      this.level.kind !== 'rail'
        ? 0
        : this.mode === 'boss'
          ? (this.bossIndex + 1) / totalStages
          : (this.bossIndex + segmentProgress) / totalStages;
    this.container.dataset.phase = this.phase;
    const breachHud: BreachHud | null =
      this.phase === 'breach' || this.phase === 'trivia' ? (this.breach?.getHud() ?? null) : null;
    const trivia: TriviaPrompt | null = this.trivia
      ? {
          door: this.trivia.door,
          question: this.trivia.question.prompt,
          options: this.trivia.question.options,
          source: this.trivia.question.source,
          error: this.trivia.error,
          strikes: this.trivia.strikes,
        }
      : null;
    this.onState({
      status: this.status,
      mode: this.mode,
      firstPerson: this.firstPerson,
      score: this.score,
      combo: this.combo,
      comboTimer: this.comboTimer,
      maxCombo: this.maxCombo,
      shields: Math.max(0, Math.round(this.shields * 10) / 10),
      maxShields: this.maxShields,
      bossActive: this.bossAlive || this.bossDying,
      bossHp: this.bossHp,
      bossMax: this.bossMax,
      bossPhase: this.bossPhase,
      bossExposed: Math.max(0, this.bossExposed),
      bossIndex: this.phase === 'finale' ? 0 : this.bossIndex,
      bossCount: this.phase === 'finale' ? 1 : this.bossCount(),
      bossName: this.bossCount() > 0 ? this.currentBoss().name : '',
      heat: Math.round(this.heat * 100) / 100,
      overheated: this.overheated,
      boost: Math.round(this.boost * 100) / 100,
      boosting: this.boosting,
      rollCooldown: Math.round(this.rollCooldown * 100) / 100,
      rollCooldownMax: this.shipDef.rollCooldown,
      rolling: this.rollTime > 0,
      missiles: this.missilesLeft,
      missileMax: this.missileMax,
      missileReload: Math.max(0, this.missileReload),
      locked: this.locked,
      timeMs: this.time * 1000,
      rank: rankFor(this.score),
      seed: this.seed,
      dateKey: this.dateKey,
      best: this.best,
      newBest: this.newBest,
      // roll removed for rail mode only
      touching: this.isTouch,
      railProgress: progress,
      rings: this.ringsPassed,
      tutorial: { ...this.tutorialInputs },
      kills: this.kills,
      accuracy: this.shotsFired > 0 ? this.shotsHit / this.shotsFired : 0,
      shotsFired: this.shotsFired,
      boosts: this.boostsUsed,
      rolls: this.rollsUsed,
      missilesFired: this.missilesFired,
      levelId: this.level.id,
      levelName: this.level.name,
      levelKind: this.level.kind,
      shipId: this.shipDef.id,
      shipName: this.shipDef.name,
      phase: this.phase,
      victory: this.victoryStarted,
      intro: this.breachIntro
        ? {
            stage: this.breachIntro.timer < this.introFreeze ? 'freeze' : 'door',
            progress: Math.min(
              1,
              Math.max(0, (this.breachIntro.timer - this.introFreeze) / this.introDoor),
            ),
            theme: this.level.theme,
            levelName: this.level.name,
          }
        : null,
      breach: breachHud,
      trivia,
    });
  }

  // ---------------------------------------------------------------- listeners

  private resize = (): void => {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    if (w <= 0 || h <= 0) return;
    // El presupuesto depende del tamaño del canvas: al rotar el móvil o
    // redimensionar la ventana hay que recalcular el DPR.
    const ratio = this.renderRatio();
    if (Math.abs(this.renderer.getPixelRatio() - ratio) > 0.01) {
      this.renderer.setPixelRatio(ratio);
      this.composer?.setPixelRatio(ratio);
    }
    // Un ResizeObserver se dispara también cuando el tamaño no cambia; volver a
    // fijar el tamaño reasigna los buffers y el frame siguiente sale en negro.
    if (w !== this.viewWidth || h !== this.viewHeight) {
      this.viewWidth = w;
      this.viewHeight = h;
      this.camera.aspect = w / Math.max(1, h);
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h, false);
      this.composer?.setSize(w, h);
    }
    this.refreshPointerRect();
  };

  /** Detiene el bucle con la pestaña oculta: no se simula ni se renderiza. */
  private suspendLoop(): void {
    if (!this.raf) return;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  private resumeLoop(): void {
    if (this.disposed || this.raf) return;
    // Descarta el tiempo acumulado en segundo plano para evitar un salto.
    this.clock.getDelta();
    this.lastTickAt = 0;
    this.raf = requestAnimationFrame(this.tick);
  }

  private onKeyDown = (event: KeyboardEvent): void => {
    const target = event.target as HTMLElement | null;
    // Never steal keys from settings fields.
    if (
      target &&
      (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
    ) {
      return;
    }
    // Un botón con foco se queda el Espacio (lo re-activa en vez de hacer el
    // roll). Le quitamos el foco para que la nave reciba siempre el input.
    if (target && target.tagName === 'BUTTON') target.blur();
    if (
      event.code === 'Space' ||
      event.code === 'ArrowUp' ||
      event.code === 'ArrowDown' ||
      event.code === 'ArrowLeft' ||
      event.code === 'ArrowRight'
    ) {
      event.preventDefault();
    }
    if (event.repeat) return;
    this.keys.add(event.code);
    if (
      event.code === 'KeyW' ||
      event.code === 'KeyA' ||
      event.code === 'KeyS' ||
      event.code === 'KeyD' ||
      event.code === 'ArrowUp' ||
      event.code === 'ArrowDown' ||
      event.code === 'ArrowLeft' ||
      event.code === 'ArrowRight'
    ) {
      this.tutorialInputs.steer += 1;
    }
    if (
      event.code === 'KeyC' &&
      this.status === 'playing' &&
      (this.phase === 'flight' || this.phase === 'finale')
    ) {
      this.toggleFirstPerson();
      return;
    }
    if (event.code === 'Space' || event.code === 'KeyQ') this.barrelRoll();
    if (event.code === 'KeyR' || event.code === 'KeyF') this.fireMissile();
  };

  private onKeyUp = (event: KeyboardEvent): void => {
    this.keys.delete(event.code);
  };

  /** Cache the stage offset; reading it per pointer event forces a layout. */
  private refreshPointerRect(): void {
    const rect = this.container.getBoundingClientRect();
    this.pointerRect.left = rect.left;
    this.pointerRect.top = rect.top;
  }

  private updatePointer(event: PointerEvent): void {
    const rect = this.pointerRect;
    const nextX = event.clientX - rect.left;
    const nextY = event.clientY - rect.top;
    // Sin pointer lock (iframe de Reddit) la mira sigue al cursor absoluto: el
    // recorrido también cuenta para la lección de puntería del tutorial.
    if (this.pointerSet) {
      this.tutorialInputs.aim += Math.abs(nextX - this.pointer.x) + Math.abs(nextY - this.pointer.y);
    }
    this.pointerSet = true;
    this.pointer.x = nextX;
    this.pointer.y = nextY;
    this.reticleTarget.x = this.pointer.x;
    this.reticleTarget.y = this.pointer.y;
  }

  private lastPointer = { x: 0, y: 0 };

  private onPointerMove = (event: PointerEvent): void => {
    // Self-heal a lost pointerup (window blur, context menu, tab switch): a
    // pointer moving with no buttons pressed cannot still be holding fire.
    if (event.buttons === 0 && this.laserHeld) this.laserHeld = false;
    if (event.pointerType === 'touch') return;
    if (this.status !== 'playing') return;
    // One listener for every aim mode: the old mousemove pair doubled the
    // work per frame and could interleave half-updated aim values.
    if (this.pointerLocked) {
      this.deltaPointer.x += event.movementX * this.aimSensitivity;
      this.deltaPointer.y += event.movementY * this.aimSensitivity;
      return;
    }
    if (this.phase === 'breach' && !this.isTouch) {
      // Pointer lock is not always granted (Reddit embeds the game in an
      // iframe), so the first-person camera also reads relative movement from
      // ordinary pointer moves. Listening on the window keeps it working when
      // the cursor crosses HUD chips.
      const dx = event.movementX || event.clientX - this.lastPointer.x;
      const dy = event.movementY || event.clientY - this.lastPointer.y;
      this.lastPointer.x = event.clientX;
      this.lastPointer.y = event.clientY;
      // A warp (cursor entering the window, focus jump) is not an aim input.
      if (Math.abs(dx) < 160 && Math.abs(dy) < 160) {
        this.deltaPointer.x += dx * this.aimSensitivity;
        this.deltaPointer.y += dy * this.aimSensitivity;
      }
      return;
    }
    this.updatePointer(event);
  };

  private onPointerLeave = (): void => {
    // Without this the last cursor offset would keep the ship turning forever.
    this.pointerSet = false;
    this.laserHeld = false;
  };

  private onPointerLockChange = (): void => {
    this.pointerLocked = document.pointerLockElement === this.renderer.domElement;
    // The click that grants pointer lock is swallowed by the browser, so its
    // pointerup never arrives. Drop the trigger instead of holding fire forever.
    if (this.pointerLocked) this.laserHeld = false;
    else this.releaseFire();
    if (this.pointerLocked) {
      // Start relative aiming from the centre instead of wherever the rail cursor was.
      this.recenterAim();
    } else {
      this.deltaPointer = { x: 0, y: 0 };
      // Al salir del lock en online el cursor queda libre: la nave no debe
      // seguir girando con la última posición del joystick virtual.
      if (this.mp) this.pointerSet = false;
      // Esc leaves pointer lock without reaching the page: treat it as pause.
      // Trivia and extraction hand the mouse back to the UI on purpose.
      if (
        this.status === 'playing' &&
        !this.mp &&
        !this.victoryStarted &&
        !this.breachIntro &&
        (this.phase === 'flight' || this.phase === 'finale' || this.phase === 'breach')
      ) {
        this.pause();
      }
    }
  };

  private onPointerLockError = (): void => {
    this.pointerLocked = false;
    // The browser blocked the capture (iframe policy or exit cooldown): give it
    // a moment before trying again so the aim never spins on failures.
    this.lockRetryAt = performance.now() + 1200;
  };

  private onPointerDown = (event: PointerEvent): void => {
    this.refreshPointerRect();
    if (event.pointerType === 'touch') {
      this.isTouch = true;
      return;
    }
    // Re-lock on click if the player left pointer lock without pausing. Also in
    // online matches: the cursor stays on screen, never on the browser chrome.
    if (this.status === 'playing' && !this.pointerLocked) {
      this.requestPointerLock();
    }
    if (event.button === 2) {
      this.fireMissile();
      if (!this.pointerLocked) this.updatePointer(event);
      return;
    }
    if (event.button === 0) {
      this.laserHeld = true;
      this.burst = 1;
      // El tutorial cuenta el gatillo del ratón, no solo el botón táctil.
      this.tutorialInputs.fire += 1;
      this.emit();
    }
    if (!this.pointerLocked) this.updatePointer(event);
  };

  /** Hard release used by blur, cancel and pointer-lock changes. */
  private releaseFire(): void {
    this.laserHeld = false;
    this.touchFiring = false;
    this.burst = 0;
  }

  private onPointerUp = (event: PointerEvent): void => {
    if (event.pointerType === 'touch') return;
    if (event.button === 0) this.laserHeld = false;
    if (event.buttons === 0) this.laserHeld = false;
  };

  private onPointerCancel = (): void => {
    this.releaseFire();
  };

  private onBlur = (): void => {
    this.keys.clear();
    this.laserHeld = false;
    this.touchFiring = false;
    this.resetTouchMove();
    this.burst = 0;
    this.stick.x = 0;
    this.stick.y = 0;
    this.boostHeld = false;
    this.boosting = false;
    this.pointerSet = false;
    if (this.status === 'playing') this.pause();
    // Con la pestaña oculta se detiene el rAF (batería y calor); al volver,
    // el juego queda en pausa y el overlay pide reanudar.
    if (document.hidden) this.suspendLoop();
    else this.resumeLoop();
  };

  private onContextMenu = (event: Event): void => {
    event.preventDefault();
  };

  /**
   * Un móvil puede perder el contexto WebGL al calentarse o al cambiar de app.
   * Sin esto el canvas se queda en negro y el jugador cree que el juego murió:
   * se pausa y el bucle se reanuda cuando el driver devuelve el contexto.
   */
  private onContextLost = (event: Event): void => {
    event.preventDefault();
    this.suspendLoop();
    if (this.status === 'playing') this.pause();
  };

  private onContextRestored = (): void => {
    this.perfTime = 0;
    this.perfFrames = 0;
    this.adaptiveScale = 1;
    this.resumeLoop();
  };

  private bindEvents(): void {
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
    document.addEventListener('visibilitychange', this.onBlur);
    document.addEventListener('pointerlockchange', this.onPointerLockChange);
    document.addEventListener('pointerlockerror', this.onPointerLockError);
    // Listen on the window: HUD chips sit above the canvas, and a canvas-only
    // pointermove stopped the rail reticle whenever the cursor crossed them.
    window.addEventListener('pointermove', this.onPointerMove);
    this.renderer.domElement.addEventListener('pointerdown', this.onPointerDown);
    this.renderer.domElement.addEventListener('pointerleave', this.onPointerLeave);
    window.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('pointercancel', this.onPointerCancel);
    this.renderer.domElement.addEventListener('contextmenu', this.onContextMenu);
    this.renderer.domElement.addEventListener('webglcontextlost', this.onContextLost);
    this.renderer.domElement.addEventListener('webglcontextrestored', this.onContextRestored);
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.resize());
      this.resizeObserver.observe(this.container);
    }
    window.addEventListener('resize', this.resize);
  }

  private unbindEvents(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    document.removeEventListener('visibilitychange', this.onBlur);
    document.removeEventListener('pointerlockchange', this.onPointerLockChange);
    document.removeEventListener('pointerlockerror', this.onPointerLockError);
    window.removeEventListener('pointermove', this.onPointerMove);
    this.renderer.domElement.removeEventListener('pointerdown', this.onPointerDown);
    this.renderer.domElement.removeEventListener('pointerleave', this.onPointerLeave);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('pointercancel', this.onPointerCancel);
    this.renderer.domElement.removeEventListener('contextmenu', this.onContextMenu);
    this.renderer.domElement.removeEventListener('webglcontextlost', this.onContextLost);
    this.renderer.domElement.removeEventListener('webglcontextrestored', this.onContextRestored);
    window.removeEventListener('resize', this.resize);
  }
}

const ZERO_VEC = new THREE.Vector3(0, 0, 0);
