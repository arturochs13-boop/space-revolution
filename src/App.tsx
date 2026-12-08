import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';
import type { AeroBreakerGame } from './game/game';
import { LEVELS, levelById } from './game/levels';
import { bestFor, medalFor, rankFor, shareMessage, type GameSnapshot } from './game/meta';
import { shipById, SHIPS, type ShipDef } from './game/ships';
import { ShipPreview } from './ShipPreview';
import { TrophyClaim } from './TrophyClaim';
import { TutorialGuide } from './TutorialGuide';
import { DailyGamePanel } from './DailyGamePanel';
import { TrophyCanvasModal } from './TrophyCanvasModal';
import { buildDailyChallenge } from './game/daily';
import { MultiplayerPanel } from './MultiplayerPanel';
import { MultiplayerHud } from './MultiplayerHud';
import { HangarBuilder } from './HangarBuilder';
import { MissionTransition } from './MissionTransition';
import { MultiplayerSession, type SessionView } from './net/session';
import type { MatchSettings } from './net/protocol';
import { blueprintShipDef } from './game/customHull';
import { loadHangar, persistHangar } from './hangarStore';
import { claimRedditIdentity } from './reddit';
import type { HangarBlueprint, HangarState } from './shared/hangar';
import { templateSpec } from './shared/hangar';
import { blueprintThumbnail } from './partPreview';

const INITIAL: GameSnapshot = {
  status: 'menu',
  mode: 'rail',
  firstPerson: false,
  score: 0,
  combo: 1,
  comboTimer: 0,
  maxCombo: 1,
  shields: 100,
  maxShields: 100,
  heat: 0,
  overheated: false,
  boost: 1,
  boosting: false,
  rollCooldown: 0,
  rollCooldownMax: 1.35,
  rolling: false,
  missiles: 3,
  missileMax: 3,
  missileReload: 0,
  locked: false,
  bossActive: false,
  bossHp: 0,
  bossMax: 1200,
  bossPhase: 1,
  bossExposed: 0,
  bossIndex: 0,
  bossCount: 0,
  bossName: '',
  timeMs: 0,
  rank: rankFor(0),
  seed: 0,
  dateKey: '',
  best: 0,
  newBest: false,
  touching: false,
  railProgress: 0,
  rings: 0,
  kills: 0,
  accuracy: 0,
  shotsFired: 0,
  boosts: 0,
  rolls: 0,
  missilesFired: 0,
  tutorial: { aim: 0, steer: 0, fire: 0, boost: 0, roll: 0, missile: 0, camera: 0 },
  levelId: 'tutorial',
  levelName: 'Tutorial',
  levelKind: 'rail',
  shipId: 'vanguard',
  shipName: 'Vanguard',
  phase: 'flight',
  victory: false,
  intro: null,
  breach: null,
  trivia: null,
};

type Quality = 'auto' | 'high' | 'low';
type MenuTab = 'sector' | 'hangar';

/** Topes de fotogramas ofrecidos en ajustes; 0 pide el máximo del monitor. */
const FPS_CAPS = [0, 30, 60, 90, 120, 144];

/** Vendor-prefixed fullscreen members still needed by older mobile browsers. */
type FullscreenDocument = Document & {
  webkitFullscreenElement?: Element | null;
  webkitFullscreenEnabled?: boolean;
  webkitExitFullscreen?: () => Promise<void> | void;
  mozFullScreenElement?: Element | null;
  mozCancelFullScreen?: () => Promise<void> | void;
  msFullscreenElement?: Element | null;
  msExitFullscreen?: () => Promise<void> | void;
};

type FullscreenElement = HTMLElement & {
  webkitRequestFullscreen?: () => Promise<void> | void;
  mozRequestFullScreen?: () => Promise<void> | void;
  msRequestFullscreen?: () => Promise<void> | void;
};

function activeFullscreenElement(): Element | null {
  const doc = document as FullscreenDocument;
  return (
    doc.fullscreenElement ??
    doc.webkitFullscreenElement ??
    doc.msFullscreenElement ??
    doc.mozFullScreenElement ??
    null
  );
}

interface Settings {
  music: number;
  sfx: number;
  quality: Quality;
  reducedMotion: boolean;
  sensitivity: number;
  bloom: number;
  /** Multiplicador extra del apuntado táctil. */
  touchAim: number;
  /** Tope de FPS; 0 = máximo del monitor. */
  fpsCap: number;
}

const DEFAULT_SETTINGS: Settings = {
  music: 0.7,
  sfx: 0.85,
  quality: 'auto',
  reducedMotion: false,
  sensitivity: 1,
  bloom: 0.6,
  touchAim: 1,
  fpsCap: 0,
};

const DIFFICULTY = ['', 'Accessible', 'Veteran', 'Elite', 'Overdrive'];

function stored(key: string, fallback: string): string {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

function storedSettings(): Settings {
  try {
    const raw = localStorage.getItem('aerobreaker.settings');
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<Settings>;
    return {
      music: typeof parsed.music === 'number' ? clamp(parsed.music, 0, 1) : DEFAULT_SETTINGS.music,
      sfx: typeof parsed.sfx === 'number' ? clamp(parsed.sfx, 0, 1) : DEFAULT_SETTINGS.sfx,
      quality:
        parsed.quality === 'high' || parsed.quality === 'low' || parsed.quality === 'auto'
          ? parsed.quality
          : 'auto',
      reducedMotion: parsed.reducedMotion === true,
      sensitivity:
        typeof parsed.sensitivity === 'number' ? clamp(parsed.sensitivity, 0.4, 1.8) : 1,
      bloom: typeof parsed.bloom === 'number' ? clamp(parsed.bloom, 0, 1) : DEFAULT_SETTINGS.bloom,
      touchAim:
        typeof parsed.touchAim === 'number' ? clamp(parsed.touchAim, 0.4, 2.5) : DEFAULT_SETTINGS.touchAim,
      fpsCap:
        typeof parsed.fpsCap === 'number' && FPS_CAPS.includes(parsed.fpsCap) ? parsed.fpsCap : 0,
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function formatTime(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatSeed(seed: number): string {
  return seed.toString(16).toUpperCase().padStart(8, '0');
}

function cssColor(hex: number): string {
  return `#${hex.toString(16).padStart(6, '0')}`;
}

function pct(value: number): string {
  return `${Math.round(clamp(value, 0, 1) * 100)}%`;
}

function modeLabel(kind: 'rail'): string {
  return 'Rail + boss';
}

export default function App() {
  const appRef = useRef<HTMLDivElement | null>(null);
  const shellRef = useRef<HTMLDivElement | null>(null);
  const gameRef = useRef<AeroBreakerGame | null>(null);
  const [snap, setSnap] = useState<GameSnapshot>(INITIAL);
  const [copied, setCopied] = useState(false);
  const [ready, setReady] = useState(false);
  const [bootError, setBootError] = useState<string | null>(null);
  const [levelId, setLevelId] = useState(() => stored('aerobreaker.level', 'tutorial'));
  const [shipId, setShipId] = useState(() => stored('aerobreaker.ship', 'vanguard'));
  const [muted, setMuted] = useState(() => stored('aerobreaker.muted', '0') === '1');
  const [settings, setSettings] = useState<Settings>(storedSettings);
  const [menuTab, setMenuTab] = useState<MenuTab>('sector');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [howToOpen, setHowToOpen] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [fsHint, setFsHint] = useState(false);
  const [fpsCrouch, setFpsCrouch] = useState(false);
  const devvitApi = useRef<typeof import('@devvit/web/client') | null>(null);

  // ---- Multiplayer + custom hangar -----------------------------------------
  const [pilotName, setPilotName] = useState('Pilot');
  const [mpOpen, setMpOpen] = useState(false);
  const [hangarOpen, setHangarOpen] = useState(false);
  const [mpView, setMpView] = useState<SessionView | null>(null);
  const [mpBusy, setMpBusy] = useState(false);
  const [mpNotice, setMpNotice] = useState<string | null>(null);
  const [hangar, setHangar] = useState<HangarState>({ ships: [], activeId: null });
  const [hangarSource, setHangarSource] = useState<'reddit' | 'local'>('local');
  const [hangarBusy, setHangarBusy] = useState(false);
  const sessionRef = useRef<MultiplayerSession | null>(null);
  // Reto diario: el nivel se genera una vez por carga desde la fecha UTC.
  const daily = useMemo(() => buildDailyChallenge(), []);
  const [dailyOpen, setDailyOpen] = useState(false);
  const [dailyTrophyOpen, setDailyTrophyOpen] = useState(false);

  // El tutorial congela la simulación en cada lección. useCallback mantiene el
  // callback estable para no reejecutar su efecto en cada render.
  const holdTutorial = useCallback((hold: boolean) => {
    gameRef.current?.setTutorialHold(hold);
  }, []);

  const customBlueprint = useMemo<HangarBlueprint | null>(
    () => hangar.ships.find((item) => item.id === hangar.activeId) ?? null,
    [hangar],
  );

  // Retratos reales de los cascos custom para las tarjetas del inicio.
  const [hangarArt, setHangarArt] = useState<Record<string, string>>({});

  useEffect(() => {
    if (menuTab !== 'hangar' || hangar.ships.length === 0) return;
    // Tras el primer pintado: el menú abre al instante y los retratos llegan después.
    const timer = window.setTimeout(() => {
      const next: Record<string, string> = {};
      for (const ship of hangar.ships) {
        const url = blueprintThumbnail(ship);
        if (url) next[ship.id] = url;
      }
      setHangarArt(next);
    }, 60);
    return () => window.clearTimeout(timer);
  }, [menuTab, hangar.ships]);

  const coarse = useMemo(
    () =>
      typeof window !== 'undefined' &&
      window.matchMedia('(pointer: coarse)').matches &&
      window.matchMedia('(hover: none)').matches,
    [],
  );

  const level = levelId === 'daily' ? daily.level : levelById(levelId);
  // A saved custom hull takes over the hangar showcase while it is equipped.
  const ship = customBlueprint ? blueprintShipDef(customBlueprint) : shipById(shipId);
  const activeLevel = snap.levelId === 'daily' ? daily.level : levelById(snap.levelId);
  const activeShip = shipById(snap.shipId);
  const totalBosses = useMemo(() => LEVELS.reduce((sum, item) => sum + item.bosses.length, 0), []);

  useEffect(() => {
    let cancelled = false;
    let game: AeroBreakerGame | null = null;

    void import('./game/game').then(({ AeroBreakerGame }) => {
      if (cancelled || !shellRef.current) return;
      try {
        const initial = storedSettings();
        game = new AeroBreakerGame(shellRef.current, setSnap);
        gameRef.current = game;
        game.setMuted(stored('aerobreaker.muted', '0') === '1');
        game.setLevels(initial.music, initial.sfx);
        game.setQuality(initial.quality);
        game.setBloom(initial.bloom);
        game.setReducedMotion(initial.reducedMotion);
        game.setAimSensitivity(initial.sensitivity);
        game.setTouchAimSensitivity(initial.touchAim);
        game.setFpsCap(initial.fpsCap);
        game.menu();
        setReady(true);
      } catch (error) {
        console.error(error);
        setBootError(
          'Your browser could not start WebGL. Try enabling hardware acceleration or opening the game in another browser.',
        );
      }
    }).catch((error) => {
      console.error(error);
      setBootError('The game engine could not be loaded. Reload the page to try again.');
    });

    return () => {
      cancelled = true;
      game?.dispose();
      gameRef.current = null;
    };
  }, []);

  useEffect(() => {
    gameRef.current?.setMuted(muted);
    try {
      localStorage.setItem('aerobreaker.muted', muted ? '1' : '0');
    } catch {
      /* storage unavailable */
    }
  }, [muted, ready]);

  useEffect(() => {
    const game = gameRef.current;
    if (!game || !ready) return;
    game.setLevels(settings.music, settings.sfx);
    game.setQuality(settings.quality);
    game.setBloom(settings.bloom);
    game.setReducedMotion(settings.reducedMotion);
    game.setAimSensitivity(settings.sensitivity);
    game.setTouchAimSensitivity(settings.touchAim);
    game.setFpsCap(settings.fpsCap);
    try {
      localStorage.setItem('aerobreaker.settings', JSON.stringify(settings));
    } catch {
      /* storage unavailable */
    }
  }, [settings, ready]);

  useEffect(() => {
    if (!ready) return;
    gameRef.current?.previewLevel(levelId, levelId === 'daily' ? daily.level : undefined);
    gameRef.current?.previewShip(shipId);
  }, [levelId, shipId, ready, daily]);

  useEffect(() => {
    if (!ready) return;
    if (snap.status === 'menu') {
      gameRef.current?.previewShip(shipId);
      gameRef.current?.setCustomShip(customBlueprint);
    }
  }, [snap.status, shipId, ready, customBlueprint]);

  // The Reddit account is the pilot identity and the owner of the saved hangar.
  useEffect(() => {
    let cancelled = false;
    void claimRedditIdentity()
      .then((identity) => {
        if (!cancelled) setPilotName(identity.username);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void loadHangar().then(({ state, source }) => {
      if (cancelled) return;
      setHangar(state);
      setHangarSource(source);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!ready) return;
    gameRef.current?.setCustomShip(customBlueprint);
  }, [customBlueprint, ready]);

  useEffect(
    () => () => {
      sessionRef.current?.leave('Leaving the page.');
      sessionRef.current = null;
    },
    [],
  );

  const startWith = (id: string, levelDef?: typeof daily.level) => {
    if (!ready) return;
    // Una partida nueva no hereda una lección congelada.
    gameRef.current?.setTutorialHold(false);
    if (sessionRef.current) leaveMatch();
    setCopied(false);
    setSettingsOpen(false);
    setHowToOpen(false);
    try {
      localStorage.setItem('aerobreaker.level', id);
      localStorage.setItem('aerobreaker.ship', shipId);
    } catch {
      /* storage unavailable */
    }
    if (coarse) gameRef.current?.enableTouchInput();
    gameRef.current?.setFiring(false);
    gameRef.current?.start({ levelId: id, shipId, levelDef });
  };

  const start = () =>
    startWith(levelId, levelId === 'daily' ? daily.level : undefined);

  const launchDaily = () => {
    setLevelId('daily');
    setDailyOpen(false);
    startWith('daily', daily.level);
  };

  const backToMenu = () => {
    setCopied(false);
    setSettingsOpen(false);
    setHowToOpen(false);
    gameRef.current?.setFiring(false);
    if (sessionRef.current) {
      sessionRef.current.leave('Back to the menu.');
      sessionRef.current = null;
      setMpView(null);
      gameRef.current?.leaveMultiplayer();
      return;
    }
    gameRef.current?.menu();
  };

  // ------------------------------------------------------------- multiplayer

  const localDef = () => (customBlueprint ? blueprintShipDef(customBlueprint) : shipById(shipId));

  const ensureSession = (role: 'host' | 'guest'): MultiplayerSession => {
    sessionRef.current?.leave('Replaced by a new match.');
    const def = localDef();
    const session = new MultiplayerSession(
      {
        role,
        name: pilotName || 'Pilot',
        shipId: customBlueprint ? customBlueprint.template : shipId,
        hullLabel: def.name,
        maxShield: def.maxShields,
        shipSpeed: def.speed,
      },
      {
        onView: (view) => setMpView(view),
        onDamage: (amount) => gameRef.current?.multiplayerDamage(amount),
        onShot: (shot) => gameRef.current?.multiplayerShot(shot.origin, shot.end, Boolean(shot.hit)),
        onNotice: (message) => setMpNotice(message),
      },
    );
    sessionRef.current = session;
    setMpView(session.view());
    return session;
  };

  const hostMatch = async () => {
    setMpBusy(true);
    setMpNotice(null);
    try {
      const session = ensureSession('host');
      await session.createRoom();
    } catch (error) {
      setMpNotice(error instanceof Error ? error.message : 'Could not create the room.');
    } finally {
      setMpBusy(false);
    }
  };

  const joinMatch = async (code: string) => {
    setMpBusy(true);
    setMpNotice(null);
    try {
      const session = ensureSession('guest');
      await session.joinRoom(code);
    } catch (error) {
      setMpNotice(error instanceof Error ? error.message : 'Could not join that room.');
    } finally {
      setMpBusy(false);
    }
  };

  /** Host lobby: pick the arena or the ruleset for the whole room. */
  const updateMatchSettings = (next: Partial<MatchSettings>) => {
    sessionRef.current?.setSettings(next);
  };

  /** Host only: the go-ahead. Guests receive it as a phase change. */
  const startMatch = () => {
    const session = sessionRef.current;
    if (!session || !gameRef.current) return;
    gameRef.current.setCustomShip(customBlueprint);
    session.startBattle();
  };

  // The host's go-ahead reaches every pilot as a phase change: drop into the arena.
  useEffect(() => {
    const session = sessionRef.current;
    if (!session || !gameRef.current) return;
    if (mpView?.phase !== 'battle') return;
    gameRef.current.setCustomShip(customBlueprint);
    gameRef.current.startMultiplayer(session);
    setMpOpen(false);
  }, [mpView?.phase, customBlueprint]);

  const deployMatch = () => setMpOpen(false);

  const leaveMatch = () => {
    sessionRef.current?.leave();
    sessionRef.current = null;
    setMpView(null);
    setMpNotice(null);
    gameRef.current?.leaveMultiplayer();
  };

  const saveHangar = async (next: HangarState) => {
    setHangarBusy(true);
    try {
      const source = await persistHangar(next);
      setHangar(next);
      setHangarSource(source);
    } finally {
      setHangarBusy(false);
    }
  };

  const equipHull = (blueprint: HangarBlueprint | null) => {
    const next: HangarState = { ...hangar, activeId: blueprint?.id ?? null };
    setHangar(next);
    void persistHangar(next);
    gameRef.current?.setCustomShip(blueprint);
  };

  const pause = () => gameRef.current?.pause();
  const resume = () => gameRef.current?.resume();

  useEffect(() => {
    const onChange = () => setIsFullscreen(Boolean(activeFullscreenElement()));
    const events = ['fullscreenchange', 'webkitfullscreenchange', 'mozfullscreenchange', 'MSFullscreenChange'];
    for (const name of events) document.addEventListener(name, onChange);
    onChange();
    return () => {
      for (const name of events) document.removeEventListener(name, onChange);
    };
  }, []);

  // Devvit shows posts inside an iframe: native fullscreen is usually blocked,
  // so the supported fallback is the webview's expanded (immersive) mode.
  useEffect(() => {
    if (!('devvit' in window)) return;
    let active = true;
    const sync = () => {
      const api = devvitApi.current;
      if (active && api) setExpanded(api.getWebViewMode() === 'expanded');
    };
    void import('@devvit/web/client')
      .then((api) => {
        if (!active) return;
        devvitApi.current = api;
        setExpanded(api.getWebViewMode() === 'expanded');
      })
      .catch(() => undefined);
    window.addEventListener('focus', sync);
    return () => {
      active = false;
      window.removeEventListener('focus', sync);
    };
  }, []);

  // Keep the fixed game shell matched to the visible viewport. Without this,
  // iOS/Android browser bars can cover the bottom HUD and the touch controls.
  useEffect(() => {
    const root = document.documentElement;
    const viewport = window.visualViewport;
    const update = () => {
      const height = Math.round(viewport?.height ?? window.innerHeight);
      const width = Math.round(viewport?.width ?? window.innerWidth);
      root.style.setProperty('--app-height', `${height}px`);
      root.style.setProperty('--app-width', `${width}px`);
    };
    update();
    viewport?.addEventListener('resize', update);
    viewport?.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    return () => {
      viewport?.removeEventListener('resize', update);
      viewport?.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
    };
  }, []);

  useEffect(() => {
    if (!fsHint) return;
    const timer = window.setTimeout(() => setFsHint(false), 5200);
    return () => window.clearTimeout(timer);
  }, [fsHint]);

  const toggleFullscreen = (event: ReactMouseEvent<HTMLButtonElement>) => {
    const doc = document as FullscreenDocument;
    if (activeFullscreenElement()) {
      const exit = doc.exitFullscreen ?? doc.webkitExitFullscreen ?? doc.msExitFullscreen ?? doc.mozCancelFullScreen;
      try {
        const result = exit?.call(doc);
        if (result && typeof (result as Promise<void>).catch === 'function') {
          void (result as Promise<void>).catch(() => undefined);
        }
      } catch {
        /* exiting fullscreen is best effort */
      }
      return;
    }

    // Devvit requires this to run synchronously inside the trusted click.
    const api = devvitApi.current;
    if (api) {
      try {
        if (api.getWebViewMode() === 'expanded') {
          api.exitExpandedMode(event.nativeEvent);
          setExpanded(false);
        } else {
          api.requestExpandedMode(event.nativeEvent, 'game', { title: 'Space Revolution' });
          setExpanded(true);
        }
        return;
      } catch (error) {
        console.error('Could not toggle Devvit expanded mode', error);
      }
    }

    const el = appRef.current as FullscreenElement | null;
    const request = el?.requestFullscreen ?? el?.webkitRequestFullscreen ?? el?.msRequestFullscreen ?? el?.mozRequestFullScreen;
    if (el && request) {
      try {
        const result = request.call(el);
        if (result && typeof (result as Promise<void>).catch === 'function') {
          void (result as Promise<void>).catch(() => setFsHint(true));
        }
        return;
      } catch {
        /* fall through to the hint */
      }
    }

    setFsHint(true);
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // The door console is modal: Escape cannot dismiss or pause it.
      if (snap.trivia) return;
      if (event.code === 'Escape') {
        if (howToOpen) {
          setHowToOpen(false);
          return;
        }
        if (settingsOpen) {
          setSettingsOpen(false);
          return;
        }
        if (snap.status === 'playing') {
          gameRef.current?.pause();
        } else if (snap.status === 'paused') {
          gameRef.current?.resume();
        }
        return;
      }
      if (event.code === 'KeyP' && !settingsOpen && !howToOpen) {
        if (snap.status === 'playing') gameRef.current?.pause();
        else if (snap.status === 'paused') gameRef.current?.resume();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [snap.status, settingsOpen, howToOpen, snap.trivia]);

  useEffect(() => {
    if (!snap.trivia) return;
    const onKey = (event: KeyboardEvent) => {
      const index = Number(event.key) - 1;
      if (!Number.isInteger(index) || index < 0 || index >= snap.trivia!.options.length) return;
      event.preventDefault();
      gameRef.current?.answerTrivia(index);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [snap.trivia]);

  const copyResult = async () => {
    const text = shareMessage(snap.score, snap.rank, snap.dateKey, snap.levelName);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      const area = document.createElement('textarea');
      area.value = text;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      try {
        document.execCommand('copy');
        setCopied(true);
      } finally {
        document.body.removeChild(area);
      }
    }
  };

  const playing = snap.status === 'playing';
  const onFoot = snap.phase === 'breach' || snap.phase === 'trivia';
  const showTouch =
    (coarse || snap.touching) && playing && !onFoot && snap.phase !== 'extraction';
  // First-person breach keeps its own pad set: walk, look, fire, jump, crouch.
  const showFpsTouch = (coarse || snap.touching) && playing && snap.phase === 'breach';
  const touchDevice = coarse || snap.touching;

  useEffect(() => {
    if (snap.phase !== 'breach') setFpsCrouch(false);
  }, [snap.phase]);

  // Completar el reto diario abre directamente el editor de trofeo.
  useEffect(() => {
    if (snap.status === 'won' && snap.levelId === 'daily') setDailyTrophyOpen(true);
    if (snap.status === 'menu' || snap.status === 'playing') setDailyTrophyOpen(false);
  }, [snap.status, snap.levelId]);
  const shieldPct = Math.max(0, Math.min(1, snap.shields / Math.max(1, snap.maxShields)));
  const heatPct = Math.max(0, Math.min(1, snap.heat));
  const rollReady = snap.rollCooldown <= 0.01 && !snap.rolling;
  const rollPct = snap.rolling
    ? 1
    : 1 - snap.rollCooldown / Math.max(0.01, snap.rollCooldownMax);
  const bossPct = snap.bossMax > 0 ? Math.max(0, snap.bossHp / snap.bossMax) : 0;
  const medal = medalFor(snap);
  const bossName = snap.bossName || activeLevel.bosses[0]?.name || 'Sector core';
  const fullscreenActive = isFullscreen || expanded;

  return (
    <div
      ref={appRef}
      className={[
        'app',
        `is-${snap.status}`,
        settings.reducedMotion ? 'is-reduced-motion' : '',
      ].join(' ')}
    >
      <div className="stage" ref={shellRef} />
      <div className="screen-vignette" aria-hidden />
      {snap.intro && <MissionTransition intro={snap.intro} />}
      {mpView?.phase === 'battle' && !snap.intro && !mpOpen && <MultiplayerHud view={mpView} />}
      {fsHint && (
        <div className="fs-note" role="status">
          Fullscreen is unavailable in this view. If you're in Reddit, use the post's expand option; on iPhone, add this page to your Home Screen via Share → Add to Home Screen.
        </div>
      )}

      {snap.levelId === 'tutorial' && !snap.victory && (
        <TutorialGuide snap={snap} coarse={touchDevice} onHold={holdTutorial} />
      )}

      {(playing || snap.status === 'paused') &&
        !onFoot &&
        !snap.victory &&
        !snap.intro &&
        snap.phase !== 'extraction' && (
        <div className={`hud ${snap.status === 'paused' ? 'is-paused' : ''}`}>
          <div className="hud-top">
            <div className="hud-shields">
              <div className="hud-kicker">
                <span>Shields</span>
                <b>{Math.ceil(snap.shields)}</b>
              </div>
              <div className={`meter ${shieldPct < 0.25 ? 'is-critical' : ''}`}>
                <i className="meter-fill shield" style={{ width: pct(shieldPct) }} />
              </div>
              <div className="hud-heat">
                <span>Cannon</span>
                <div className={`meter meter-small ${snap.overheated ? 'is-overheated' : ''}`}>
                  <i className="meter-fill heat" style={{ width: pct(heatPct) }} />
                </div>
                <b>{snap.overheated ? 'Cooling' : `${Math.round(heatPct * 100)}%`}</b>
              </div>
            </div>

            <div className="hud-center">
              {snap.mode === 'boss' && snap.bossActive ? (
                <div className="boss-hud">
                  <div className="boss-hud-top">
                    <span>
                      {bossName}
                    </span>
                    <b className={snap.bossPhase === 2 ? 'is-rage' : ''}>
                      Boss {snap.bossIndex + 1}/{snap.bossCount} · Phase {snap.bossPhase}
                    </b>
                  </div>
                  <div className="meter meter-boss">
                    <i className="meter-fill boss" style={{ width: pct(bossPct) }} />
                  </div>
                  <div className="boss-hud-foot">
                    <span>{Math.ceil(snap.bossHp).toLocaleString('en-US')} / {snap.bossMax.toLocaleString('en-US')}</span>
                    {snap.bossExposed > 0 && <b className="exposed">Core exposed · damage x1.7</b>}
                  </div>
                </div>
              ) : snap.mode === 'rail' ? (
                <div className="rail-hud">
                  <div className="rail-hud-top">
                    <span>Sector progress</span>
                    <b>{Math.round(snap.railProgress * 100)}%</b>
                  </div>
                  <div className="rail-track">
                    <i style={{ width: pct(snap.railProgress) }} />
                    <span className="rail-tick t1" />
                    <span className="rail-tick t2" />
                    <span className="rail-ship" style={{ left: pct(snap.railProgress) }} />
                  </div>
                  <div className="rail-hud-foot">
                    <span>{snap.levelName}</span>
                    <span>
                      {snap.bossCount > 0 ? `Boss ${snap.bossIndex + 1}/${snap.bossCount} · ` : ''}
                      {snap.rings} rings
                    </span>
                  </div>
                </div>
              ) : null}
            </div>

            <div className="hud-right">
              <div className="hud-actions">
                <button
                  className="icon-btn is-neon"
                  onClick={toggleFullscreen}
                  aria-label={fullscreenActive ? 'Exit fullscreen' : 'Fullscreen'}
                  title={fullscreenActive ? 'Exit fullscreen' : 'Fullscreen'}
                >
                  <Icon name={fullscreenActive ? 'compress' : 'expand'} />
                </button>
                <button
                  className={`icon-btn ${snap.firstPerson ? 'is-active' : ''}`}
                  onClick={() => gameRef.current?.toggleFirstPerson()}
                  aria-pressed={snap.firstPerson}
                  aria-label={snap.firstPerson ? 'Chase camera' : 'Cockpit camera'}
                  title={`${snap.firstPerson ? 'Chase' : 'Cockpit'} camera (C)`}
                >
                  <Icon name="camera" />
                </button>
                <button className="icon-btn" onClick={pause} aria-label="Pause" title="Pause (Esc)">
                  <Icon name="pause" />
                </button>
                <button
                  className="icon-btn"
                  onClick={() => setMuted((m) => !m)}
                  aria-label={muted ? 'Unmute' : 'Mute'}
                  title={muted ? 'Unmute' : 'Mute'}
                >
                  <Icon name={muted ? 'mute' : 'sound'} />
                </button>
              </div>
              <div className="score-block">
                <span>Score</span>
                <b>{snap.score.toLocaleString('en-US')}</b>
                <div className={`combo-chip ${snap.combo > 1 ? 'is-hot' : ''}`}>
                  <span>Combo x{snap.combo}</span>
                  {snap.combo > 1 && <i style={{ width: pct(snap.comboTimer / 6) }} />}
                </div>
              </div>
            </div>
          </div>

          <div className="hud-bottom">
            <div className="ability-bar">
              <div className={`ability ${snap.boosting ? 'is-active' : ''}`}>
                <div className="ability-head">
                  <span>Boost</span>
                  <kbd>Shift</kbd>
                </div>
                <div className="ability-meter">
                  <i style={{ width: pct(snap.boost) }} />
                </div>
              </div>

              <div className={`ability ${snap.missiles === 0 ? 'is-empty' : ''}`}>
                <div className="ability-head">
                  <span>Missiles</span>
                  <kbd>R</kbd>
                </div>
                <div className="pips">
                  {Array.from({ length: snap.missileMax }, (_, i) => (
                    <i key={i} className={i < snap.missiles ? 'is-on' : ''} />
                  ))}
                </div>
                {snap.missiles === 0 && (
                  <div className="ability-reload">
                    <i style={{ width: pct(1 - snap.missileReload / 7) }} />
                  </div>
                )}
              </div>

              <div
                className={`ability ${
                  snap.rolling ? 'is-active' : rollReady ? 'is-ready' : 'is-empty'
                }`}
              >
                <div className="ability-head">
                  <span>Barrel roll</span>
                  <kbd>Space</kbd>
                </div>
                <div className="ability-meter roll">
                  <i style={{ width: pct(Math.max(0, Math.min(1, rollPct))) }} />
                </div>
                <em>
                  {snap.rolling
                    ? 'Rolling'
                    : rollReady
                      ? 'Ready'
                      : `${snap.rollCooldown.toFixed(1)}s`}
                </em>
              </div>
            </div>

            <div className="hud-hint">
              {snap.locked ? (
                <span className="lock-hint is-on">
                  <Icon name="target" /> Target locked · <b>R</b> missile
                </span>
              ) : (
                <span>
                  {snap.mode === 'rail'
                    ? 'Mouse aims · hold click to fire · Shift boost · Space barrel roll'
                    : 'W/S throttle · A/D roll · mouse steers · Shift boost · R missile'}
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      {playing && snap.phase === 'breach' && snap.breach && (
        <div className="hud breach-hud">
          <div className="hud-top">
            <div className="hud-shields">
              <div className="hud-kicker">
                <span>Shields</span>
                <b>{Math.ceil(snap.shields)}</b>
              </div>
              <div className={`meter ${shieldPct < 0.25 ? 'is-critical' : ''}`}>
                <i className="meter-fill shield" style={{ width: pct(shieldPct) }} />
              </div>
              <div className="breach-enemies">
                <span>Guards</span>
                <b>{snap.breach.enemies}</b>
              </div>
            </div>

            <div className="hud-center">
              <div className="breach-objective">
                <div className="breach-objective-top">
                  <span>Breach · Capital ship</span>
                  <b>{snap.breach.door === 0 ? 'Core' : `Bulkhead ${snap.breach.door}`}</b>
                </div>
                <p>{snap.breach.objective}</p>
                <div className="breach-steps">
                  <span className={snap.breach.door !== 1 ? 'is-done' : ''}>01 · Reddit challenge</span>
                  <span className={snap.breach.door === 0 ? 'is-done' : ''}>02 · Reddit challenge</span>
                  <span className={snap.breach.coreHp <= 0 ? 'is-done' : ''}>03 · Core</span>
                </div>
                {snap.breach.door === 0 && (
                  <div className="meter meter-boss breach-core-meter">
                    <i
                      className="meter-fill boss"
                      style={{ width: pct(snap.breach.coreHp / Math.max(1, snap.breach.coreMax)) }}
                    />
                  </div>
                )}
              </div>
            </div>

            <div className="hud-right">
              <div className="hud-actions">
                <button
                  className="icon-btn is-neon"
                  onClick={toggleFullscreen}
                  aria-label={fullscreenActive ? 'Exit fullscreen' : 'Fullscreen'}
                  title={fullscreenActive ? 'Exit fullscreen' : 'Fullscreen'}
                >
                  <Icon name={fullscreenActive ? 'compress' : 'expand'} />
                </button>
                <button
                  className={`icon-btn ${snap.firstPerson ? 'is-active' : ''}`}
                  onClick={() => gameRef.current?.toggleFirstPerson()}
                  aria-pressed={snap.firstPerson}
                  aria-label={snap.firstPerson ? 'Chase camera' : 'Cockpit camera'}
                  title={`${snap.firstPerson ? 'Chase' : 'Cockpit'} camera (C)`}
                >
                  <Icon name="camera" />
                </button>
                <button className="icon-btn" onClick={pause} aria-label="Pause" title="Pause (Esc)">
                  <Icon name="pause" />
                </button>
                <button
                  className="icon-btn"
                  onClick={() => setMuted((m) => !m)}
                  aria-label={muted ? 'Unmute' : 'Mute'}
                  title={muted ? 'Unmute' : 'Mute'}
                >
                  <Icon name={muted ? 'mute' : 'sound'} />
                </button>
              </div>
              <div className="score-block">
                <span>Score</span>
                <b>{snap.score.toLocaleString('en-US')}</b>
                <div className={`combo-chip ${snap.combo > 1 ? 'is-hot' : ''}`}>
                  <span>Combo x{snap.combo}</span>
                </div>
              </div>
            </div>
          </div>

          <div className="hud-bottom">
            <div className="breach-controls">
              {touchDevice ? (
                <>
                  <span><kbd>Stick</kbd> move</span>
                  <span><kbd>Drag</kbd> look</span>
                  <span><kbd>Fire</kbd> shoot</span>
                  <span><kbd>Jump</kbd> hop</span>
                  <span><kbd>Crouch</kbd> low</span>
                </>
              ) : (
                <>
                  <span><kbd>WASD</kbd> move</span>
                  <span><kbd>Shift</kbd> crouch</span>
                  <span><kbd>Space</kbd> jump</span>
                  <span><kbd>Mouse</kbd> look</span>
                  <span><kbd>Click</kbd> fire</span>
                </>
              )}
            </div>
            <div className="hud-hint">
              <span>
                {snap.breach.door > 0
                  ? `Get close to bulkhead ${snap.breach.door} to open the Reddit panel.`
                  : snap.breach.coreHp > 0
                    ? 'Aim at the core and keep firing.'
                    : 'Core critical · prepare to extract.'}
              </span>
            </div>
          </div>
        </div>
      )}

      {snap.trivia && (
        <div className="modal-overlay trivia-overlay">
          <div className="modal trivia-card" role="dialog" aria-modal="true" aria-labelledby="trivia-title">
            <div className="trivia-head">
              <p className="eyebrow">
                Bulkhead {snap.trivia.door} · Reddit security
              </p>
              <span className={`trivia-seal ${snap.trivia.strikes > 0 ? 'is-alarm' : ''}`}>
                <Icon name="target" size={16} />
              </span>
            </div>
            {snap.trivia.strikes > 0 && (
              <div className="trivia-protocol" role="status">
                <i />
                <span>Security protocol {snap.trivia.strikes}</span>
                <b>Drones deployed · new question loaded</b>
              </div>
            )}
            <h2 id="trivia-title">{snap.trivia.question}</h2>
            <p className="modal-sub">The panel demands an answer before it releases the bulkhead.</p>
            <div className="trivia-options">
              {snap.trivia.options.map((option, index) => (
                <button
                  key={option}
                  className="trivia-option"
                  onClick={() => gameRef.current?.answerTrivia(index)}
                >
                  <kbd>{index + 1}</kbd>
                  <span>{option}</span>
                </button>
              ))}
            </div>
            {snap.trivia.error && (
              <p className="trivia-error" role="status">
                {snap.trivia.error}
              </p>
            )}
            <p className="modal-foot">
              Source: {snap.trivia.source} · a wrong answer costs 15 shields and deploys drones.
            </p>
          </div>
        </div>
      )}

      {showTouch && (
        <div className="touch-ui">
          <AimPad onDelta={(dx, dy) => gameRef.current?.nudgeReticle(dx, dy)} />
          <Joystick onMove={(x, y) => gameRef.current?.setVirtualStick(x, y)} />
          <div className="touch-actions">
            <AimStickButton
              className={`touch-btn touch-fire ${snap.overheated ? 'is-disabled' : ''}`}
              ariaLabel="Fire"
              onPress={() => gameRef.current?.setFiring(true)}
              onRelease={() => gameRef.current?.setFiring(false)}
              onAim={(dx, dy) => gameRef.current?.nudgeReticle(dx, dy)}
            >
              <Icon name="bolt" />
              <span>Fire</span>
            </AimStickButton>
            <button
              className="touch-btn touch-missile"
              onPointerDown={(event) => {
                event.stopPropagation();
                gameRef.current?.fireMissile();
              }}
              onContextMenu={(event) => event.preventDefault()}
              aria-label="Launch missiles"
            >
              <b>{snap.missiles}</b>
              <span>Missile</span>
            </button>
            <button
              className="touch-btn touch-roll"
              disabled={!rollReady}
              onPointerDown={(event) => {
                event.stopPropagation();
                gameRef.current?.enableTouchInput();
                gameRef.current?.barrelRoll();
              }}
              aria-label="Barrel roll"
            >
              <Icon name="roll" />
              <span>{snap.rolling ? 'Rolling' : rollReady ? 'Roll' : `${snap.rollCooldown.toFixed(1)}s`}</span>
            </button>
            <AimStickButton
              className={`touch-btn touch-boost ${snap.boosting ? 'is-on' : ''}`}
              ariaLabel="Boost"
              onPress={() => gameRef.current?.setBoosting(true)}
              onRelease={() => gameRef.current?.setBoosting(false)}
              onAim={(dx, dy) => gameRef.current?.nudgeReticle(dx, dy)}
            >
              <Icon name="boost" />
              <span>Boost</span>
            </AimStickButton>
          </div>
        </div>
      )}

      {showFpsTouch && (
        <div className="touch-ui is-fps">
          <AimPad onDelta={(dx, dy) => gameRef.current?.nudgeReticle(dx, dy)} />
          <Joystick
            onMove={(x, y) => gameRef.current?.setTouchMove(x, y)}
            label="Move"
          />
          <div className="touch-actions is-fps">
            <AimStickButton
              className="touch-btn touch-fire"
              ariaLabel="Fire"
              onPress={() => {
                gameRef.current?.enableTouchInput();
                gameRef.current?.setFiring(true);
              }}
              onRelease={() => gameRef.current?.setFiring(false)}
              onAim={(dx, dy) => gameRef.current?.nudgeReticle(dx, dy)}
            >
              <Icon name="bolt" />
              <span>Fire</span>
            </AimStickButton>
            <button
              className="touch-btn touch-jump"
              onPointerDown={(event) => {
                event.stopPropagation();
                event.currentTarget.setPointerCapture(event.pointerId);
                gameRef.current?.setTouchJump(true);
              }}
              onPointerUp={(event) => {
                event.stopPropagation();
                gameRef.current?.setTouchJump(false);
              }}
              onPointerCancel={() => gameRef.current?.setTouchJump(false)}
              onLostPointerCapture={() => gameRef.current?.setTouchJump(false)}
              onContextMenu={(event) => event.preventDefault()}
              aria-label="Jump"
            >
              <Icon name="boost" />
              <span>Jump</span>
            </button>
            <button
              className={`touch-btn touch-crouch ${fpsCrouch ? 'is-on' : ''}`}
              onClick={() => {
                const next = !fpsCrouch;
                setFpsCrouch(next);
                gameRef.current?.setTouchCrouch(next);
              }}
              aria-pressed={fpsCrouch}
              aria-label="Crouch"
            >
              <Icon name="roll" />
              <span>{fpsCrouch ? 'Low' : 'Crouch'}</span>
            </button>
          </div>
        </div>
      )}

      {snap.status === 'menu' && (
        <div className="menu-overlay">
          <div
            className="menu-bg"
            style={{ backgroundImage: `url(${level.image})` }}
            aria-hidden
          />
          <header className="menu-topbar">
            <div className="brand-lockup">
              <span className="brand-mark"><img src="/logo.png" alt="Space Revolution" /></span>
              <span className="brand-text">
                <b>SPACE</b>
                <em>REVOLUTION</em>
              </span>
            </div>
            <div className="menu-top-actions">
              <span className="seed-chip">
                <span className="seed-label">Daily seed</span>
                <b>#{formatSeed(snap.seed)}</b>
                <em>{snap.dateKey || 'today'}</em>
              </span>
              <button
                className="icon-btn"
                onClick={() => setSettingsOpen(true)}
                aria-label="Settings"
                title="Settings"
              >
                <Icon name="settings" />
              </button>
              <button
                className="icon-btn is-neon"
                onClick={toggleFullscreen}
                aria-label={fullscreenActive ? 'Exit fullscreen' : 'Fullscreen'}
                title={fullscreenActive ? 'Exit fullscreen' : 'Fullscreen'}
              >
                <Icon name={fullscreenActive ? 'compress' : 'expand'} />
              </button>
            </div>
          </header>

          <div className="menu-layout">
            <section className="menu-hero">
              <p className="eyebrow">3D arcade · daily run</p>
              <h1 className="logo" aria-label="Space Revolution">
                <span className="logo-fallback">SPACE&nbsp;REVOLUTION</span>
              </h1>
              <p className="tagline">
                One sector. One ship. <b>Zero margin for error.</b>
              </p>
              <p className="lede">
                Cross the belt, chain rings, shoot down drones and defeat the five bosses of the sector.
                The seed changes every 24 h: same sky, same glory.
              </p>

              <div className="hero-badges">
                <span><Icon name="map" size={13} /> {LEVELS.length} sectors</span>
                <span><Icon name="target" size={13} /> {totalBosses} guardians</span>
                <span><Icon name="ship" size={13} /> {SHIPS.length} hulls</span>
              </div>

              <div className="hero-actions">
                <button className="btn-launch" onClick={start} disabled={!ready}>
                  <span className="launch-icon"><Icon name="play" /></span>
                  <span className="launch-copy">
                    <b>{ready ? 'Launch' : 'Loading sector…'}</b>
                    <em>{modeLabel(level.kind)} · {ship.name}</em>
                  </span>
                  <Icon name="arrow" />
                </button>
                <button className="btn-outline" onClick={() => setHowToOpen(true)}>
                  <Icon name="help" /> How to play
                </button>
                <button
                  className={`btn-outline daily-toggle ${levelId === 'daily' ? 'is-on' : ''}`}
                  onClick={() => setDailyOpen(true)}
                  aria-pressed={levelId === 'daily'}
                >
                  <Icon name="trophy" /> <span className="shine-text">Daily game</span>
                </button>
                <button
                  className={`btn-outline mp-toggle ${
                    mpView && mpView.phase !== 'closed' && mpView.phase !== 'error' ? 'is-on' : ''
                  }`}
                  onClick={() => setMpOpen(true)}
                  aria-pressed={Boolean(mpView)}
                >
                  <span className="shine-text">Multiplayer</span>
                </button>
              </div>

              <div className="hero-meta">
                <div>
                  <span>Best</span>
                  <b>{bestFor(levelId).toLocaleString('en-US')}</b>
                </div>
                <div>
                  <span>Difficulty</span>
                  <b className={`diff d${level.difficulty}`}>
                    {'▮'.repeat(level.difficulty)} <em>{DIFFICULTY[level.difficulty]}</em>
                  </b>
                </div>
                <div>
                  <span>Seed</span>
                  <b className="mono">#{formatSeed(snap.seed)}</b>
                </div>
              </div>
            </section>

            <aside className="ship-callout">
              <ShipPreview ship={ship} blueprint={customBlueprint} />
              <span className="ship-callout-tag">Hangar open</span>
              <div className="ship-callout-copy">
                <em>{ship.role}</em>
                <b>{ship.name}</b>
                <span>{ship.blurb}</span>
              </div>
              <div className="ship-callout-stats">
                <Stat label="Speed" value={(ship.speed - 0.78) / 0.46} />
                <Stat label="Shields" value={(ship.maxShields - 70) / 74} />
                <Stat label="Fire rate" value={(0.12 - ship.fireInterval) / 0.055} />
                <Stat label="Cooling" value={(ship.cooling - 0.2) / 0.12} />
              </div>
            </aside>
          </div>

          <section className="menu-dock">
            <div className="dock-head">
              <div className="dock-tabs">
                <button
                  className={menuTab === 'sector' ? 'is-active' : ''}
                  onClick={() => setMenuTab('sector')}
                >
                  <Icon name="map" /> Sectors <span>{LEVELS.length}</span>
                </button>
                <button
                  className={menuTab === 'hangar' ? 'is-active' : ''}
                  onClick={() => setMenuTab('hangar')}
                >
                  <Icon name="ship" /> <span className="shine-text">Hangar</span>{' '}
                  <span>{SHIPS.length + hangar.ships.length}</span>
                </button>
              </div>
              <span className="dock-hint">
                {menuTab === 'sector' ? 'Choose where to break the sky' : 'Choose your hull'}
              </span>
            </div>

            {menuTab === 'sector' ? (
              <div className="sector-strip">
                {LEVELS.map((item) => (
                  <button
                    key={item.id}
                    className={`sector-card ${item.id === levelId ? 'is-active' : ''}`}
                    onClick={() => setLevelId(item.id)}
                    aria-pressed={item.id === levelId}
                  >
                    <span className="sector-thumb">
                      <img src={item.image} alt="" loading="lazy" />
                    </span>
                    <span className="sector-info">
                      <b>{item.name}</b>
                      <em>{item.subtitle}</em>
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="ship-strip">
                {SHIPS.map((item) => (
                  <button
                    key={item.id}
                    className={`ship-card ${item.id === shipId && !customBlueprint ? 'is-active' : ''}`}
                    onClick={() => {
                      if (customBlueprint) equipHull(null);
                      setShipId(item.id);
                    }}
                    aria-pressed={item.id === shipId && !customBlueprint}
                  >
                    <span className="ship-card-head">
                      <span className="ship-swatch" style={{ background: cssColor(item.accent) }}>
                        <Icon name="ship" />
                      </span>
                      <span className="ship-card-copy">
                        <span>{item.role}</span>
                        <b>{item.name}</b>
                      </span>
                    </span>
                    <em>{item.blurb}</em>
                    <span className="ship-card-stats">
                      <Stat label="Spd." value={(item.speed - 0.78) / 0.46} />
                      <Stat label="Shl." value={(item.maxShields - 70) / 74} />
                      <Stat label="Rate" value={(0.12 - item.fireInterval) / 0.055} />
                      <Stat label="Cool" value={(item.cooling - 0.2) / 0.12} />
                    </span>
                  </button>
                ))}

                {hangar.ships.map((blueprint) => {
                  const def = blueprintShipDef(blueprint);
                  const art = hangarArt[blueprint.id];
                  const isActive = customBlueprint?.id === blueprint.id;
                  return (
                    <button
                      key={blueprint.id}
                      className={`ship-card ship-card--custom ${isActive ? 'is-active' : ''}`}
                      onClick={() => equipHull(blueprint)}
                      aria-pressed={isActive}
                    >
                      <span className="ship-card-head">
                        <span className="ship-swatch ship-swatch--art">
                          {art ? <img src={art} alt="" draggable={false} /> : <Icon name="ship" />}
                        </span>
                        <span className="ship-card-copy">
                          <span>Custom · {templateSpec(blueprint.template).role}</span>
                          <b>{blueprint.name}</b>
                        </span>
                      </span>
                      <em>
                        {templateSpec(blueprint.template).label} · {blueprint.parts.length} modules · saved
                      </em>
                      <span className="ship-card-stats">
                        <Stat label="Spd." value={(def.speed - 0.78) / 0.46} />
                        <Stat label="Shl." value={(def.maxShields - 70) / 74} />
                        <Stat label="Rate" value={(0.12 - def.fireInterval) / 0.055} />
                        <Stat label="Cool" value={(def.cooling - 0.2) / 0.12} />
                      </span>
                    </button>
                  );
                })}

                <button className="ship-card ship-card--new" onClick={() => setHangarOpen(true)}>
                  <span className="ship-card-head">
                    <span className="ship-swatch ship-swatch--plus">
                      <span aria-hidden>+</span>
                    </span>
                    <span className="ship-card-copy">
                      <span>Custom hangar</span>
                      <b>Create ship</b>
                    </span>
                  </span>
                  <em>
                    {hangar.ships.length > 0
                      ? `${hangar.ships.length} hull${hangar.ships.length === 1 ? '' : 's'} saved ${
                          hangarSource === 'reddit' ? 'to your Reddit account' : 'on this device'
                        }`
                      : 'Pick a template, bolt on modules and save it'}
                  </em>
                </button>
              </div>
            )}

            <div className="dock-foot">
              <div className="dock-selection">
                <span>{menuTab === 'sector' ? 'Selected sector' : 'Selected hull'}</span>
                <b>{menuTab === 'sector' ? level.name : ship.name}</b>
                <em>{menuTab === 'sector' ? level.subtitle : `${ship.role} · ${ship.maxShields} shields`}</em>
              </div>
              <p className="dock-controls">
                {coarse ? (
                  <>Joystick to fly · drag to aim · action buttons</>
                ) : (
                  <>
                    <kbd>WASD</kbd> fly <kbd>Mouse</kbd> aim <kbd>Click</kbd> fire{' '}
                    <kbd>Shift</kbd> boost <kbd>Space</kbd> roll <kbd>R</kbd> missile <kbd>C</kbd> view
                  </>
                )}
              </p>
              <button className="btn-launch btn-launch--compact dock-cta" onClick={start} disabled={!ready}>
                <Icon name="play" />
                <span>{ready ? 'Launch' : 'Loading…'}</span>
              </button>
            </div>
          </section>

          <p className="menu-footnote">
            Same seed for everyone every 24 h (UTC) · ESC pauses · Progress and records saved in this browser
          </p>
        </div>
      )}

      {snap.status === 'paused' && (
        <div className="modal-overlay pause-overlay">
          <div className="modal pause-card" role="dialog" aria-modal="true" aria-label="Pause">
            <p className="eyebrow">Tactical pause</p>
            <p className="modal-sub">
              The sector is still out there. Resume whenever you want.
            </p>

            <div className="pause-stats">
              <div>                <span>Score</span><b>{snap.score.toLocaleString('en-US')}</b></div>
              <div><span>Time</span><b>{formatTime(snap.timeMs)}</b></div>
              <div><span>{snap.mode === 'boss' ? 'Boss' : 'Route'}</span><b>{snap.mode === 'boss' ? `${Math.round(bossPct * 100)}%` : `${Math.round(snap.railProgress * 100)}%`}</b></div>
              <div><span>Rings</span><b>{snap.rings}</b></div>
            </div>

            <div className="modal-actions">
              <button className="btn primary" onClick={resume}>
                <Icon name="play" /> Resume
              </button>
              <button className="btn ghost" onClick={start}>
                <Icon name="restart" /> Restart
              </button>
              <button className="btn ghost" onClick={() => setSettingsOpen(true)}>
                <Icon name="settings" /> Settings
              </button>
              <button className="btn ghost" onClick={backToMenu}>
                <Icon name="exit" /> Exit to hangar
              </button>
            </div>
            <p className="modal-foot">ESC or P resumes · the game auto-pauses when you leave the tab</p>
          </div>
        </div>
      )}

      {(snap.status === 'dead' || snap.status === 'won') && (
        <div className="modal-overlay result-overlay">
          <div className={`modal result-card ${snap.status === 'won' ? 'is-win' : 'is-loss'}`}>
            <div className="result-head">
              <span className={`medal ${medal !== '—' ? `medal-${medal.toLowerCase()}` : 'is-empty'}`}>
                {medal}
              </span>
              <div>
                <p className="eyebrow">
                  {snap.status === 'won'
                    ? snap.levelId === 'tutorial'
                      ? 'Training complete'
                      : snap.levelId === 'daily'
                        ? 'Daily cleared'
                        : 'Sector cleared'
                    : 'Signal lost'}{' '}
                  · {snap.levelName}
                </p>
                <h2 className="result-title">
                  {snap.status === 'won'
                    ? snap.levelId === 'tutorial'
                      ? 'Tutorial Completed'
                      : snap.levelId === 'daily'
                        ? 'Daily challenge cleared'
                        : 'You broke the sky'
                    : 'The ship did not make it'}
                </h2>
                <div className="result-rank">
                  <span>{snap.rank}</span>
                  <em>{snap.shipName}</em>
                </div>
              </div>
            </div>

            {snap.newBest && (
              <div className="new-best">
                <Icon name="trophy" /> New personal best! <b>{snap.score.toLocaleString('en-US')}</b>
              </div>
            )}

            <div className="result-score">
              <span>Final score</span>
              <b>{snap.score.toLocaleString('en-US')}</b>
              <em>Sector best · {snap.best.toLocaleString('en-US')}</em>
            </div>

            <div className="result-grid">
              <div><span>Time</span><b>{formatTime(snap.timeMs)}</b></div>
              <div><span>Accuracy</span><b>{Math.round(snap.accuracy * 100)}%</b></div>
              <div><span>Rings</span><b>{snap.rings}</b></div>
              <div><span>Kills</span><b>{snap.kills}</b></div>
              <div><span>Max combo</span><b>x{snap.maxCombo}</b></div>
              {snap.bossCount > 0 ? (
                <div>
                  <span>Bosses</span>
                  <b>{snap.status === 'won' ? snap.bossCount : snap.bossIndex}/{snap.bossCount}</b>
                </div>
              ) : (
                <div><span>Progress</span><b>{Math.round(snap.railProgress * 100)}%</b></div>
              )}
            </div>

            {snap.status === 'won' && snap.levelId !== 'tutorial' && snap.levelId !== 'daily' && (
              <TrophyClaim
                levelId={snap.levelId}
                levelName={snap.levelName}
                shipName={snap.shipName}
                seed={snap.seed}
                score={snap.score}
              />
            )}

            <div className="modal-actions">
              <button className="btn primary" onClick={start}>
                <Icon name="restart" /> Retry
              </button>
              <button className="btn ghost" onClick={copyResult}>
                <Icon name={copied ? 'check' : 'copy'} /> {copied ? 'Copied' : 'Copy result'}
              </button>
              <button className="btn ghost" onClick={backToMenu}>
                <Icon name="exit" /> Choose sector
              </button>
            </div>
            <p className="modal-foot">Paste your result in the daily post and challenge the other pilots.</p>
          </div>
        </div>
      )}

      <MultiplayerPanel
        open={mpOpen}
        onClose={() => setMpOpen(false)}
        view={mpView}
        pilotName={pilotName}
        busy={mpBusy}
        notice={mpNotice}
        onHost={() => void hostMatch()}
        onJoin={(code) => void joinMatch(code)}
        onSettings={updateMatchSettings}
        onStart={startMatch}
        onDeploy={deployMatch}
        onLeave={leaveMatch}
      />

      <DailyGamePanel
        open={dailyOpen}
        challenge={daily}
        best={bestFor('daily')}
        onClose={() => setDailyOpen(false)}
        onLaunch={launchDaily}
      />

      <TrophyCanvasModal
        open={dailyTrophyOpen && snap.levelId === 'daily'}
        challenge={daily}
        score={snap.score}
        pilotName={pilotName}
        onClose={() => setDailyTrophyOpen(false)}
      />

      <HangarBuilder
        open={hangarOpen}
        onClose={() => setHangarOpen(false)}
        state={hangar}
        pilotName={pilotName}
        source={hangarSource}
        onSave={saveHangar}
        onEquip={equipHull}
        busy={hangarBusy}
      />

      {settingsOpen && (
        <div className="modal-overlay" onClick={() => setSettingsOpen(false)}>
          <div
            className="modal settings-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="settings-title"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-head">
              <div>
                <p className="eyebrow">System</p>
                <h2 id="settings-title">Settings</h2>
              </div>
              <button className="icon-btn" onClick={() => setSettingsOpen(false)} aria-label="Close">
                <Icon name="close" />
              </button>
            </div>

            <label className="setting-row">
              <span>Music <b>{Math.round(settings.music * 100)}%</b></span>
              <input
                type="range"
                min="0"
                max="100"
                value={Math.round(settings.music * 100)}
                onChange={(event) =>
                  setSettings((current) => ({ ...current, music: Number(event.target.value) / 100 }))
                }
              />
            </label>

            <label className="setting-row">
              <span>Effects <b>{Math.round(settings.sfx * 100)}%</b></span>
              <input
                type="range"
                min="0"
                max="100"
                value={Math.round(settings.sfx * 100)}
                onChange={(event) =>
                  setSettings((current) => ({ ...current, sfx: Number(event.target.value) / 100 }))
                }
              />
            </label>

            <label className="setting-row">
              <span>Aim sensitivity <b>{Math.round(settings.sensitivity * 100)}%</b></span>
              <input
                type="range"
                min="40"
                max="180"
                value={Math.round(settings.sensitivity * 100)}
                onChange={(event) =>
                  setSettings((current) => ({
                    ...current,
                    sensitivity: Number(event.target.value) / 100,
                  }))
                }
              />
            </label>

            <label className="setting-row">
              <span>
                Touch aim sensitivity <b>{Math.round(settings.touchAim * 100)}%</b>
              </span>
              <input
                type="range"
                min="40"
                max="250"
                value={Math.round(settings.touchAim * 100)}
                onChange={(event) =>
                  setSettings((current) => ({
                    ...current,
                    touchAim: Number(event.target.value) / 100,
                  }))
                }
              />
              <em className="setting-hint">
                How far the reticle travels per finger movement on the joystick and action buttons.
              </em>
            </label>

            <div className="setting-row">
              <span>Frame rate cap</span>
              <div className="segmented">
                {FPS_CAPS.map((cap) => (
                  <button
                    key={cap}
                    className={settings.fpsCap === cap ? 'is-active' : ''}
                    onClick={() => setSettings((current) => ({ ...current, fpsCap: cap }))}
                  >
                    {cap === 0 ? 'Max' : cap}
                  </button>
                ))}
              </div>
              <em className="setting-hint">
                {settings.fpsCap === 0
                  ? 'Max uses the full refresh rate of your screen.'
                  : `Renders at most ${settings.fpsCap} frames per second.`}
              </em>
            </div>

            <div className="setting-row">
              <span>Graphics quality</span>
              <div className="segmented">
                {(['auto', 'high', 'low'] as Quality[]).map((quality) => (
                  <button
                    key={quality}
                    className={settings.quality === quality ? 'is-active' : ''}
                    onClick={() => setSettings((current) => ({ ...current, quality }))}
                  >
                    {quality === 'auto' ? 'Auto' : quality === 'high' ? 'High' : 'Low'}
                  </button>
                ))}
              </div>
            </div>

            <label className={`setting-row ${settings.quality === 'low' ? 'is-disabled' : ''}`}>
              <span>
                Neon intensity <b>{Math.round(settings.bloom * 100)}%</b>
              </span>
              <input
                type="range"
                min="0"
                max="100"
                value={Math.round(settings.bloom * 100)}
                disabled={settings.quality === 'low'}
                onChange={(event) =>
                  setSettings((current) => ({ ...current, bloom: Number(event.target.value) / 100 }))
                }
              />
              <em className="setting-hint">
                {settings.quality === 'low'
                  ? 'Bloom is disabled on low quality.'
                  : 'Glow on engines, neon and lasers.'}
              </em>
            </label>

            <label className="setting-toggle">
              <span>
                Reduce motion
                <em>Disables shake, popups and camera particles.</em>
              </span>
              <input
                type="checkbox"
                checked={settings.reducedMotion}
                onChange={(event) =>
                  setSettings((current) => ({ ...current, reducedMotion: event.target.checked }))
                }
              />
              <i />
            </label>

            <div className="modal-foot">
              <button
                className="btn ghost"
                onClick={() => setSettings(DEFAULT_SETTINGS)}
              >
                Reset
              </button>
              <button className="btn primary" onClick={() => setSettingsOpen(false)}>
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {howToOpen && (
        <div className="modal-overlay" onClick={() => setHowToOpen(false)}>
          <div
            className="modal howto-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="howto-title"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-head">
              <div>
                <p className="eyebrow">Flight manual</p>
                <h2 id="howto-title">How to play</h2>
              </div>
              <button className="icon-btn" onClick={() => setHowToOpen(false)} aria-label="Close">
                <Icon name="close" />
              </button>
            </div>

            <div className="howto-grid">
              <section>
                <h3>The objective</h3>
                <p>
                  Cross the sector dodging asteroids, fly through the energy rings and reach the
                  boss dome. Every ring and every kill raises the combo: chain them to multiply
                  your score.
                </p>
              </section>
              <section>
                <h3>Survival</h3>
                <p>
                  Shields regenerate after a few seconds without taking damage. The barrel roll
                  makes you invulnerable for half a second; use it to cut through volleys.
                </p>
              </section>
            </div>

            <div className="key-grid">
              <div><kbd>Mouse</kbd><span>Aim and set your heading</span></div>
              <div><kbd>Click</kbd><span>Hold to fire (watch the heat)</span></div>
              <div><kbd>WASD</kbd><span>Fly / throttle and roll</span></div>
              <div><kbd>Shift</kbd><span>Boost: more speed and FOV</span></div>
              <div><kbd>Space</kbd><span>Barrel roll: evade and go invulnerable</span></div>
              <div><kbd>R</kbd><span>Homing missiles</span></div>
              <div><kbd>C</kbd><span>Cockpit camera: toggle first person in flight</span></div>
              <div><kbd>Esc / P</kbd><span>Pause the game</span></div>
              <div><kbd>Mobile</kbd><span>Joystick + drag + buttons</span></div>
            </div>

            <div className="howto-tips">
              <span><i className="tip-cyan" /> Ring: +50 and combo</span>
              <span><i className="tip-orange" /> Drone: +120 and combo</span>
              <span><i className="tip-red" /> Core exposed: damage x1.7</span>
            </div>

            <div className="modal-actions">
              <button className="btn primary" onClick={() => { setHowToOpen(false); start(); }} disabled={!ready}>
                <Icon name="play" /> Got it, launch
              </button>
            </div>
          </div>
        </div>
      )}

      {!ready && !bootError && (
        <div className="boot">
          <span className="boot-ring" />
          <p>Calibrating engines…</p>
        </div>
      )}

      {bootError && (
        <div className="modal-overlay boot-error">
          <div className="modal" role="alertdialog" aria-modal="true" aria-labelledby="boot-error-title">
            <p className="eyebrow">System</p>
            <h2 id="boot-error-title">Engine unavailable</h2>
            <p className="modal-sub">{bootError}</p>
            <div className="modal-actions">
              <button className="btn primary" onClick={() => window.location.reload()}>
                <Icon name="restart" /> Reload
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  const width = Math.round(Math.max(0.08, Math.min(1, value)) * 100);
  return (
    <span className="stat">
      <span className="stat-label">{label}</span>
      <span className="stat-bar"><i style={{ width: `${width}%` }} /></span>
    </span>
  );
}

function AimPad({ onDelta }: { onDelta: (dx: number, dy: number) => void }) {
  const pointer = useRef<{ id: number; x: number; y: number } | null>(null);

  return (
    <div
      className="aim-pad"
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        pointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
      }}
      onPointerMove={(event) => {
        const active = pointer.current;
        if (!active || active.id !== event.pointerId) return;
        onDelta(event.clientX - active.x, event.clientY - active.y);
        active.x = event.clientX;
        active.y = event.clientY;
      }}
      onPointerUp={(event) => {
        if (pointer.current?.id === event.pointerId) pointer.current = null;
      }}
      onPointerCancel={() => {
        pointer.current = null;
      }}
    />
  );
}

function Joystick({ onMove, label = 'Steer' }: { onMove: (x: number, y: number) => void; label?: string }) {
  const padRef = useRef<HTMLDivElement | null>(null);
  const active = useRef<number | null>(null);
  const [knob, setKnob] = useState({ x: 0, y: 0 });

  const apply = (clientX: number, clientY: number) => {
    const pad = padRef.current;
    if (!pad) return;
    const rect = pad.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const radius = rect.width / 2 - 12;
    let dx = clientX - cx;
    let dy = clientY - cy;
    const dist = Math.hypot(dx, dy);
    if (dist > radius) {
      dx = (dx / dist) * radius;
      dy = (dy / dist) * radius;
    }
    setKnob({ x: dx, y: dy });
    onMove(dx / radius, -dy / radius);
  };

  const reset = () => {
    active.current = null;
    setKnob({ x: 0, y: 0 });
    onMove(0, 0);
  };

  return (
    <div
      ref={padRef}
      className="joystick"
      role="button"
      aria-label={label}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        active.current = event.pointerId;
        apply(event.clientX, event.clientY);
      }}
      onPointerMove={(event) => {
        if (active.current !== event.pointerId) return;
        apply(event.clientX, event.clientY);
      }}
      onPointerUp={(event) => {
        if (active.current === event.pointerId) reset();
      }}
      onPointerCancel={reset}
    >
      <span className="joystick-ring" aria-hidden />
      <span className="joystick-knob" style={{ transform: `translate(${knob.x}px, ${knob.y}px)` }} />
    </div>
  );
}

/**
 * Botón de acción que, mientras se mantiene pulsado, funciona además como
 * joystick secundario de puntería: el dedo se desplaza desde el punto de apoyo
 * y el cursor de disparo se mueve de forma continua en esa dirección.
 */
function AimStickButton({
  className,
  ariaLabel,
  onPress,
  onRelease,
  onAim,
  children,
}: {
  className: string;
  ariaLabel: string;
  onPress: () => void;
  onRelease: () => void;
  /** Desplazamiento del dedo en píxeles: mueve el cursor igual que el arrastre. */
  onAim: (dx: number, dy: number) => void;
  children: ReactNode;
}) {
  const knobRef = useRef<HTMLElement | null>(null);
  const drag = useRef<{
    id: number;
    x: number;
    y: number;
    radius: number;
    /** Zona muerta alrededor del punto de apoyo: allí el cursor no se mueve. */
    dead: number;
    sentX: number;
    sentY: number;
  } | null>(null);
  const [aiming, setAiming] = useState(false);

  const release = () => {
    if (!drag.current) return;
    drag.current = null;
    setAiming(false);
    if (knobRef.current) knobRef.current.style.transform = 'translate3d(0px, 0px, 0) scale(1)';
    onRelease();
  };

  return (
    <button
      className={`${className} ${aiming ? 'is-aiming' : ''}`}
      aria-label={ariaLabel}
      onPointerDown={(event) => {
        event.stopPropagation();
        // Un segundo dedo sobre el mismo botón no debe robar la pulsación.
        if (drag.current) return;
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          /* captura no disponible: los eventos del propio botón bastan */
        }
        const rect = event.currentTarget.getBoundingClientRect();
        const radius = Math.max(28, Math.min(rect.width, rect.height) / 2 - 10);
        drag.current = {
          id: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          radius,
          dead: radius * 0.16,
          sentX: 0,
          sentY: 0,
        };
        setAiming(true);
        onPress();
      }}
      onPointerMove={(event) => {
        const active = drag.current;
        if (!active || active.id !== event.pointerId) return;
        // El dedo manda sin recortar: el botón se ve pequeño, pero el recorrido
        // útil es toda la pantalla (joystick invisible grande). El eje visual sí
        // se limita al aro para no salirse del botón.
        const dx = event.clientX - active.x;
        const dy = event.clientY - active.y;
        const dist = Math.hypot(dx, dy);
        if (knobRef.current) {
          const pull = Math.min(1, dist / active.radius);
          knobRef.current.style.transform =
            `translate3d(${(dx * pull).toFixed(1)}px, ${(dy * pull).toFixed(1)}px, 0) scale(${(1 - pull * 0.1).toFixed(3)})`;
        }
        // Zona muerta mínima alrededor del punto de apoyo; fuera de ella cada
        // píxel del dedo mueve la mira, aunque esté lejísimos del botón.
        if (dist <= active.dead) {
          active.sentX = dx;
          active.sentY = dy;
        } else {
          const gain = 1.2;
          onAim((dx - active.sentX) * gain, (dy - active.sentY) * gain);
          active.sentX = dx;
          active.sentY = dy;
        }
      }}
      onPointerUp={(event) => {
        event.stopPropagation();
        if (drag.current?.id === event.pointerId) release();
      }}
      onPointerCancel={release}
      onLostPointerCapture={release}
      onContextMenu={(event) => event.preventDefault()}
    >
      <i className="touch-stick-ring" aria-hidden />
      <i className="touch-stick-knob" ref={knobRef} aria-hidden />
      {children}
    </button>
  );
}

type IconName =
  | 'play'
  | 'pause'
  | 'restart'
  | 'sound'
  | 'mute'
  | 'settings'
  | 'close'
  | 'arrow'
  | 'help'
  | 'bolt'
  | 'roll'
  | 'boost'
  | 'target'
  | 'ship'
  | 'map'
  | 'trophy'
  | 'copy'
  | 'check'
  | 'exit'
  | 'expand'
  | 'compress'
  | 'camera';

function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.7,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
  };
  switch (name) {
    case 'play':
      return <svg {...common}><path d="M8 5.5v13l11-6.5z" fill="currentColor" stroke="none" /></svg>;
    case 'pause':
      return <svg {...common}><path d="M9 5v14M15 5v14" /></svg>;
    case 'restart':
      return <svg {...common}><path d="M20 12a8 8 0 1 1-2.3-5.6" /><path d="M20 4v4h-4" /></svg>;
    case 'sound':
      return <svg {...common}><path d="M4 9v6h3l4 4V5L7 9z" /><path d="M15 9a4 4 0 0 1 0 6M17.5 6.5a8 8 0 0 1 0 11" /></svg>;
    case 'mute':
      return <svg {...common}><path d="M4 9v6h3l4 4V5L7 9z" /><path d="M16 9l5 5M21 9l-5 5" /></svg>;
    case 'settings':
      return <svg {...common}><circle cx="12" cy="12" r="3" /><path d="M12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21M5.6 5.6l1.8 1.8M16.6 16.6l1.8 1.8M18.4 5.6l-1.8 1.8M7.4 16.6l-1.8 1.8" /></svg>;
    case 'close':
      return <svg {...common}><path d="M6 6l12 12M18 6L6 18" /></svg>;
    case 'arrow':
      return <svg {...common}><path d="M4 12h15M13 6l6 6-6 6" /></svg>;
    case 'help':
      return <svg {...common}><circle cx="12" cy="12" r="9" /><path d="M9.6 9a2.5 2.5 0 1 1 3.7 2.2c-.8.5-1.3 1-1.3 1.8" /><path d="M12 17h.01" /></svg>;
    case 'bolt':
      return <svg {...common}><path d="M13 2 5 13h6l-1 9 8-11h-6z" fill="currentColor" stroke="none" /></svg>;
    case 'roll':
      return <svg {...common}><path d="M20 12a8 8 0 1 1-3-6.2" /><path d="M20 4v5h-5" /></svg>;
    case 'boost':
      return <svg {...common}><path d="M5 16l6-4 6 4M7 20l5-3 5 3" /><path d="M12 3v7M9.5 5.5 12 3l2.5 2.5" /></svg>;
    case 'target':
      return <svg {...common}><circle cx="12" cy="12" r="7" /><circle cx="12" cy="12" r="2.4" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3" /></svg>;
    case 'ship':
      return <svg {...common}><path d="M12 2.5 19 20l-7-3.5L5 20z" fill="currentColor" stroke="none" /></svg>;
    case 'map':
      return <svg {...common}><path d="M4 6.5 9 4l6 2.5L20 4v13.5L15 20l-6-2.5L4 20z" /><path d="M9 4v13.5M15 6.5V20" /></svg>;
    case 'trophy':
      return <svg {...common}><path d="M8 4h8v5a4 4 0 0 1-8 0z" /><path d="M8 5H5v3a3 3 0 0 0 3 3M16 5h3v3a3 3 0 0 1-3 3M12 13v4M9 20h6M10 17h4" /></svg>;
    case 'copy':
      return <svg {...common}><rect x="8" y="8" width="11" height="12" rx="2" /><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h3" /></svg>;
    case 'check':
      return <svg {...common}><path d="M4 12.5 9.5 18 20 6" /></svg>;
    case 'exit':
      return <svg {...common}><path d="M14 4h5a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-5" /><path d="M4 12h10M10 8l4 4-4 4" /></svg>;
    case 'expand':
      return <svg {...common}><path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5" /></svg>;
    case 'compress':
      return <svg {...common}><path d="M4 9h5V4M20 9h-5V4M4 15h5v5M20 15h-5v5" /></svg>;
    case 'camera':
      return (
        <svg {...common}>
          <path d="M4 8.5h3.2L8.8 6h6.4l1.6 2.5H20v10.5H4z" />
          <circle cx="12" cy="13.5" r="3.2" />
        </svg>
      );
    default:
      return null;
  }
}
