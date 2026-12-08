export type GameStatus = 'menu' | 'playing' | 'paused' | 'dead' | 'won';
export type Mode = 'rail' | 'boss';
/** Mission arc: spaceflight, on-foot breach, door trivia, escape, final bosses. */
export type MissionPhase = 'flight' | 'breach' | 'trivia' | 'extraction' | 'finale';

export interface BreachHud {
  /** Closed door waiting for an answer, or 0 when both are open. */
  door: 1 | 2 | 0;
  objective: string;
  coreHp: number;
  coreMax: number;
  enemies: number;
}

export interface MissionIntro {
  /** Time-stop orbit first, then the themed hangar door. */
  stage: 'freeze' | 'door';
  /** 0 → 1 opening progress of the door stage. */
  progress: number;
  theme: string;
  levelName: string;
}

export interface TriviaPrompt {
  door: 1 | 2;
  question: string;
  options: string[];
  source: string;
  /** Feedback after a wrong answer; null on first open. */
  error: string | null;
  /** Failed attempts on this console; each one deploys security drones. */
  strikes: number;
}

export interface GameSnapshot {
  status: GameStatus;
  mode: Mode;
  /** Cockpit camera active (ship hidden). */
  firstPerson: boolean;
  score: number;
  combo: number;
  comboTimer: number;
  maxCombo: number;
  shields: number;
  maxShields: number;
  heat: number;
  overheated: boolean;
  boost: number;
  boosting: boolean;
  /** Seconds left before the barrel roll is ready again. */
  rollCooldown: number;
  rollCooldownMax: number;
  rolling: boolean;
  missiles: number;
  missileMax: number;
  missileReload: number;
  locked: boolean;
  bossActive: boolean;
  bossHp: number;
  bossMax: number;
  bossPhase: number;
  bossExposed: number;
  /** 0-based index of the current boss within the level (0 when none). */
  bossIndex: number;
  /** Total bosses in the level (0 when none). */
  bossCount: number;
  bossName: string;
  timeMs: number;
  rank: string;
  seed: number;
  dateKey: string;
  best: number;
  newBest: boolean;
  touching: boolean;
  railProgress: number;
  rings: number;
  kills: number;
  accuracy: number;
  /** Monotonic counters since the run started. The tutorial tracks these so a
   *  quick tap or a single action is never lost between HUD snapshots. */
  shotsFired: number;
  boosts: number;
  rolls: number;
  missilesFired: number;
  /** Contadores de entrada del tutorial congelado (se registran al pulsar). */
  tutorial: {
    aim: number;
    steer: number;
    fire: number;
    boost: number;
    roll: number;
    missile: number;
    camera: number;
  };
  levelId: string;
  levelName: string;
  levelKind: 'rail';
  shipId: string;
  shipName: string;
  phase: MissionPhase;
  /** Escape cinematic running after the final core dies; results are pending. */
  victory: boolean;
  /** Cinematic hand-off into the breach; null when it is not playing. */
  intro: MissionIntro | null;
  /** On-foot HUD data; null outside the breach. */
  breach: BreachHud | null;
  /** Open security-door question; null when no trivia modal is active. */
  trivia: TriviaPrompt | null;
}

export function bestFor(levelId: string): number {
  try {
    return Number(localStorage.getItem(`aerobreaker.best.${levelId}`) ?? '0') || 0;
  } catch {
    return 0;
  }
}

export function rankFor(score: number): string {
  if (score < 3000) return 'Space Cadet';
  if (score < 8000) return 'Daredevil Pilot';
  if (score < 15000) return 'Squadron Captain';
  if (score < 25000) return 'Squadron Commander';
  if (score < 40000) return 'Galactic Ace';
  return 'Sector-X Legend';
}

/** A quick, readable performance badge for the result screen. */
export function medalFor(snapshot: GameSnapshot): 'S' | 'A' | 'B' | 'C' | '—' {
  if (snapshot.status === 'won') {
    if (snapshot.shields >= snapshot.maxShields * 0.65 && snapshot.accuracy >= 0.28) return 'S';
    if (snapshot.shields >= snapshot.maxShields * 0.3 || snapshot.accuracy >= 0.35) return 'A';
    return 'B';
  }
  if (snapshot.status === 'dead') {
    return snapshot.railProgress >= 0.9 ? 'B' : snapshot.score >= 2500 ? 'C' : '—';
  }
  return '—';
}

export function shareMessage(score: number, rank: string, dateKey: string, levelName = ''): string {
  const where = levelName ? ` in ${levelName}` : '';
  return `Space Revolution: Sector-X${where} — ${dateKey}\nScore: ${score.toLocaleString('en-US')} · Rank: ${rank}\nDaily seed: #${dateKey.replace(/-/g, '')} — can you beat me?`;
}
