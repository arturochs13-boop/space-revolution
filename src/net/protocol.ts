/**
 * Wire protocol for Space Revolution's listen-server P2P mode.
 *
 * Topology: one host (the player who creates the match) owns the critical
 * state — collisions, shots, damage, deaths — while every client simulates its
 * own flight locally and only ships lightweight telemetry to the host. Guests
 * connect to the host with a WebRTC DataChannel; the host relays snapshots, so
 * no game-logic server is involved.
 */

export type PlayerId = string;

/** Online match rules chosen by the host in the lobby. */
export type MatchMode = 'deathmatch' | 'teams';
export type TeamId = 'blue' | 'red';

export interface MatchSettings {
  /** Arena id from `game/mpMaps`. */
  mapId: string;
  mode: MatchMode;
}

export const TEAM_LABEL: Record<TeamId, string> = { blue: 'Blue flight', red: 'Red flight' };

export type NetShipRef =
  | { kind: 'stock'; id: string }
  | { kind: 'custom'; id: string; hull: string };

export interface NetPlayer {
  id: PlayerId;
  name: string;
  shipId: string;
  maxShield: number;
  team: TeamId;
  kills: number;
}

/** Authoritative per-player sample broadcast by the host. */
export interface SnapshotPlayer {
  id: PlayerId;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  bank: number;
  speed: number;
  shield: number;
  alive: boolean;
}

export interface Snapshot {
  /** Host clock in ms; clients use it to align interpolation buffers. */
  t: number;
  tick: number;
  players: SnapshotPlayer[];
}

export type Vec3Tuple = [number, number, number];

export type NetMessage =
  /** guest → host, sent once the channel opens */
  | { m: 'hello'; player: NetPlayer }
  /** host → guest: welcome + the current roster */
  | { m: 'welcome'; self: NetPlayer; roster: NetPlayer[]; settings: MatchSettings; tick: number }
  /** host → guests: the lobby map/mode changed */
  | { m: 'settings'; settings: MatchSettings }
  /** host → guests: the host pressed start */
  | { m: 'start'; settings: MatchSettings }
  /** host → guests: roster changed (join/leave) */
  | { m: 'roster'; roster: NetPlayer[] }
  /** guest → host: 30 Hz flight input, the host replays it on its own copy */
  | { m: 'input'; seq: number; ax: number; ay: number; throttle: number; roll: number; boost: boolean }
  /** host → guests: 20 Hz authoritative snapshot */
  | { m: 'snap'; snapshot: Snapshot }
  /** guest → host: a missile reached the pilot it locked onto */
  | { m: 'missile'; target: PlayerId; damage: number }
  /** shot request (guest) or broadcast (host) */
  | { m: 'fire'; shot: number; from: PlayerId; origin: Vec3Tuple; dir: Vec3Tuple; damage: number }
  /** host → all: resolved shot, used to draw the tracer and impact */
  | { m: 'shot'; from: PlayerId; origin: Vec3Tuple; end: Vec3Tuple; hit: PlayerId | null }
  /** host → victim: damage applied to the authoritative shield pool */
  | { m: 'hit'; target: PlayerId; amount: number; from: PlayerId; point: Vec3Tuple }
  | { m: 'ping'; id: number; at: number }
  | { m: 'pong'; id: number; at: number }
  | { m: 'bye'; id: PlayerId };

export const NET_TICK_HZ = 20;
export const NET_INPUT_HZ = 30;
export const NET_SNAPSHOT_INTERVAL_MS = 1000 / NET_TICK_HZ;
export const NET_INPUT_INTERVAL_MS = 1000 / NET_INPUT_HZ;

/**
 * Clients render remote ships this far in the past, which turns jittery packets
 * into smooth motion at 300+ m/s.
 */
export const INTERP_DELAY_MS = 110;
/** Beyond the interpolation window a ship is extrapolated, then frozen. */
export const EXTRAPOLATION_MAX_MS = 180;

/** Hit volume used for shot validation (a little generous for arcade feel). */
export const HIT_RADIUS = 3.4;
export const MAX_PLAYERS = 4;
export const RESPAWN_MS = 4000;

export function isNetMessage(value: unknown): value is NetMessage {
  return !!value && typeof value === 'object' && typeof (value as { m?: unknown }).m === 'string';
}
