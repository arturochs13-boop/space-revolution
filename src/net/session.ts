import {
  HIT_RADIUS,
  INTERP_DELAY_MS,
  MAX_PLAYERS,
  NET_INPUT_INTERVAL_MS,
  NET_SNAPSHOT_INTERVAL_MS,
  RESPAWN_MS,
  type MatchSettings,
  type NetMessage,
  type NetPlayer,
  type PlayerId,
  type SnapshotPlayer,
  type TeamId,
  type Vec3Tuple,
} from './protocol';
import {
  clamp,
  clonePose,
  emptyPose,
  flightParamsFor,
  lerp,
  lerpAngle,
  rayHitsSphere,
  stepFlight,
  type FlightInput,
  type FlightParams,
  type FlightPose,
  type Vec3,
} from './flightModel';
import { mpMapById, mpObstacles, type MpBounds, type MpMapId, type MpObstacle } from '../game/mpMaps';
import type { DataConnection } from 'peerjs';
import { PeerLink, RoomClient, RoomHost, formatRoomCode, normalizeRoomCode } from './transport';

export type SessionRole = 'host' | 'guest';
export type SessionPhase = 'idle' | 'signaling' | 'connecting' | 'lobby' | 'battle' | 'closed' | 'error';

export interface SessionConfig {
  role: SessionRole;
  name: string;
  shipId: string;
  hullLabel: string;
  maxShield: number;
  shipSpeed: number;
}

export interface PlayerRow {
  id: PlayerId;
  name: string;
  shipId: string;
  shield: number;
  maxShield: number;
  alive: boolean;
  self: boolean;
  ping: number;
  team: TeamId;
  kills: number;
  host: boolean;
}

export interface SessionView {
  phase: SessionPhase;
  role: SessionRole;
  selfId: PlayerId | null;
  ping: number;
  error: string | null;
  players: PlayerRow[];
  /** The single code guests type. Null until the host creates a room. */
  roomCode: string | null;
  settings: MatchSettings;
  maxPlayers: number;
}

export interface RemoteShip {
  id: PlayerId;
  name: string;
  shipId: string;
  pose: FlightPose;
  shield: number;
  maxShield: number;
  alive: boolean;
  team: TeamId;
}

export interface SessionHandlers {
  onView: (view: SessionView) => void;
  /** Authoritative damage applied to the local ship. */
  onDamage: (amount: number, from: PlayerId) => void;
  /** A resolved shot worth drawing (remote tracers and impacts). */
  onShot: (shot: { from: PlayerId; origin: Vec3; end: Vec3; hit: PlayerId | null }) => void;
  onNotice: (message: string) => void;
}

interface GuestState {
  player: NetPlayer;
  pose: FlightPose;
  input: FlightInput;
  shield: number;
  alive: boolean;
  respawnAt: number;
  ping: number;
  /** True while the hull is pressed against a surface, so one crash bills once. */
  touchingWall: boolean;
  /** Clock time of the last wall hit, so one crash only bills once. */
  lastCrashAt: number;
}

interface SnapshotSample {
  recvAt: number;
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

interface LinkEntry {
  id: string;
  link: PeerLink;
  playerId: PlayerId | null;
}

const NEUTRAL_INPUT: FlightInput = { ax: 0, ay: 0, throttle: 0, roll: 0, boost: false };
const LASER_RANGE = 320;
/** El domo es enorme: las naves online vuelan bastante más rápido. */
const MP_SPEED_FACTOR = 1.6;
/** PvP boost is stronger than the single-player boss boost (1.45x). */
const MP_BOOST_FACTOR = 2.15;
const SHIELD_REGEN_PER_S = 2.2;
const SHIELD_REGEN_DELAY_S = 5;
/** Wall hits below this speed just scrape paint; above it they cost shields. */
const CRASH_MIN_SPEED = 15;
const CRASH_COOLDOWN_S = 0.8;

/** Damage from one impact, scaled by how hard the wall was hit. */
function crashDamage(impact: number): number {
  return Math.min(42, 5 + (impact - CRASH_MIN_SPEED) * 0.62);
}

/**
 * One multiplayer match: the host owns critical state, every peer predicts its
 * own ship. The game loop calls `stepLocal` once per frame and reads
 * `localPose` / `remotes()` for rendering.
 */
export class MultiplayerSession {
  readonly role: SessionRole;
  private config: SessionConfig;
  private handlers: SessionHandlers;

  phase: SessionPhase = 'idle';
  selfId: PlayerId | null = null;
  error: string | null = null;

  localPose: FlightPose = emptyPose();
  localShield: number;
  localAlive = true;
  /** Outward speed of the wall hit this frame (0 when flying free). */
  localImpact = 0;
  private lastCrashAt = -99;
  /** Enfriamiento de los peligros temáticos (rocas, flechas, aros de hielo). */
  private lastHazardAt = -99;
  private touchingWall = false;
  private localParams: FlightParams;
  private lastDamageAt = -99;
  private clock = 0;

  private links: LinkEntry[] = [];
  private roomCode: string | null = null;
  private guestLink: PeerLink | null = null;
  private host: RoomHost | null = null;
  private client: RoomClient | null = null;
  private hostId: PlayerId | null = null;
  /** Read by the renderer to pick the arena; changed only by the host. */
  settings: MatchSettings = { mapId: 'colosseum', mode: 'deathmatch' };
  private hostTeam: TeamId = 'blue';
  private hostKills = 0;

  private guests = new Map<PlayerId, GuestState>();
  private roster = new Map<PlayerId, NetPlayer>();
  private buffers = new Map<PlayerId, SnapshotSample[]>();

  private inputAccum = 0;
  private snapshotAccum = 0;
  private pingAccum = 0;
  private pingSeq = 0;
  private shotSeq = 0;
  private lastPing = 0;
  private viewAccum = 0;
  private respawnAt = 0;
  private viewEnabled = true;

  constructor(config: SessionConfig, handlers: SessionHandlers) {
    this.config = config;
    this.role = config.role;
    this.handlers = handlers;
    this.localShield = config.maxShield;
    this.localParams = flightParamsFor(config.shipSpeed * MP_SPEED_FACTOR, MP_BOOST_FACTOR);
    this.selfId = config.role === 'host' ? 'host' : null;
    this.localPose = this.spawn(0);
  }

  /** Real wall/floor/ceiling of the selected arena, shared with netcode. */
  bounds(): MpBounds {
    return mpMapById(this.settings.mapId).bounds;
  }

  /** Solid scenery of the arena, identical for host, guest and renderer. */
  obstacles(): readonly MpObstacle[] {
    return mpObstacles(this.settings.mapId as MpMapId);
  }

  /** A start slot just inside the wall, facing the centre. */
  private spawn(slot: number): FlightPose {
    return spawnPose(slot, this.bounds().radius * mpMapById(this.settings.mapId).spawnRadius);
  }

  // ------------------------------------------------------------- host side

  /**
   * Opens a room and returns its one and only code. Guests paste it and walk
   * straight in; there is no answer code to send back to the host.
   */
  async createRoom(): Promise<string | null> {
    if (this.role !== 'host') return null;
    this.closeRoom();
    this.error = null;
    const host = new RoomHost(
      (connection) => this.attachHostLink(connection),
      (message) => this.handlers.onNotice(message),
    );
    this.host = host;
    this.setPhase('signaling');
    try {
      const code = await host.open();
      this.roomCode = code;
      this.setPhase('signaling');
      return code;
    } catch (err) {
      this.host = null;
      this.fail(err instanceof Error ? err.message : 'Could not create the room.');
      return null;
    }
  }

  /** Host lobby controls: the arena and the ruleset everyone will fly. */
  setSettings(next: Partial<MatchSettings>): void {
    if (this.role !== 'host') return;
    this.settings = { ...this.settings, ...next };
    for (const entry of this.links) entry.link.send({ m: 'settings', settings: this.settings });
    this.emitView(true);
  }

  private attachHostLink(connection: DataConnection): void {
    if (this.links.length + 1 >= MAX_PLAYERS) {
      try {
        connection.close();
      } catch {
        /* ignore */
      }
      this.handlers.onNotice(`A match holds ${MAX_PLAYERS} pilots.`);
      return;
    }
    const id = `link-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const link = new PeerLink(connection, {
      onOpen: () => {
        // The guest announces itself with `hello`; until then the slot is pending.
        this.setPhase('connecting');
        this.emitView(true);
      },
      onClose: (reason) => this.dropLink(id, reason),
      onMessage: (message) => this.handleMessage(message, id),
      onState: () => undefined,
    });
    this.links.push({ id, link, playerId: null });
    this.emitView(true);
  }

  // ------------------------------------------------------------ guest side

  /** Joins a room from its single code. Nothing is sent back to the host. */
  async joinRoom(code: string): Promise<boolean> {
    if (this.role !== 'guest') return false;
    this.closeRoom();
    this.error = null;
    const clean = normalizeRoomCode(code);
    if (clean.length !== 5) {
      this.fail('Room codes are five characters, like SR-4K7QP. Ask the host for theirs.');
      return false;
    }
    this.selfId = `guest-${Math.random().toString(36).slice(2, 8)}`;
    this.roomCode = clean;
    this.setPhase('signaling');
    const client = new RoomClient();
    this.client = client;
    try {
      const connection = await client.connect(clean, (message) => this.handlers.onNotice(message));
      const link = new PeerLink(connection, {
        onOpen: () => {
          this.setPhase('connecting');
          link.send({
            m: 'hello',
            player: {
              id: this.selfId ?? 'guest',
              name: this.config.name,
              shipId: this.config.shipId,
              maxShield: this.config.maxShield,
              team: 'red',
              kills: 0,
            },
          });
        },
        onClose: (reason) => this.dropGuest(reason),
        onMessage: (message) => this.handleMessage(message, 'host'),
        onState: () => undefined,
      });
      this.guestLink = link;
      return true;
    } catch (err) {
      this.client = null;
      client.destroy();
      this.fail(err instanceof Error ? err.message : `Could not join ${formatRoomCode(clean)}.`);
      return false;
    }
  }

  // -------------------------------------------------------------- lifecycle

  setPhase(phase: SessionPhase): void {
    this.phase = phase;
    this.emitView(true);
  }

  startBattle(): void {
    if (this.role === 'host') {
      for (const entry of this.links) entry.link.send({ m: 'start', settings: this.settings });
    }
    this.setPhase('battle');
    // Fresh spawn for everyone keeps the first frame fair.
    this.localPose = this.spawn(this.role === 'host' ? 0 : 2);
    this.localAlive = true;
    this.localShield = this.config.maxShield;
    if (this.role === 'host') this.broadcastSnapshot(true);
  }

  leave(reason = 'You left the match.'): void {
    for (const entry of this.links) {
      entry.link.send({ m: 'bye', id: this.selfId ?? 'host' });
      entry.link.close(reason);
    }
    this.guestLink?.send({ m: 'bye', id: this.selfId ?? 'guest' });
    this.guestLink?.close(reason);
    this.host?.close();
    this.client?.destroy();
    this.host = null;
    this.client = null;
    this.links = [];
    this.guestLink = null;
    this.guests.clear();
    this.buffers.clear();
    this.roster.clear();
    this.roomCode = null;
    this.phase = 'closed';
    this.emitView(true);
  }

  /** Drops the transport but keeps the session usable for the next room. */
  private closeRoom(): void {
    this.host?.close();
    this.client?.destroy();
    this.host = null;
    this.client = null;
    for (const entry of this.links) entry.link.close('Room closed.');
    this.links = [];
    this.guestLink?.close('Room closed.');
    this.guestLink = null;
    this.guests.clear();
    this.buffers.clear();
    this.roster.clear();
    this.roomCode = null;
  }

  setViewEnabled(enabled: boolean): void {
    this.viewEnabled = enabled;
  }

  fail(message: string): void {
    this.error = message;
    this.phase = 'error';
    this.emitView(true);
  }

  private dropLink(id: string, reason: string): void {
    const entry = this.links.find((item) => item.id === id);
    this.links = this.links.filter((item) => item.id !== id);
    if (entry?.playerId) {
      const guest = this.guests.get(entry.playerId);
      if (guest) {
        this.roster.delete(entry.playerId);
        this.guests.delete(entry.playerId);
        this.buffers.delete(entry.playerId);
        this.handlers.onNotice(`${guest.player.name} left the match.`);
        if (this.phase === 'battle') this.broadcastRoster();
      }
    } else if (reason && this.links.length === 0 && this.phase !== 'closed') {
      this.handlers.onNotice(reason);
    }
    if (this.links.length === 0 && this.role === 'host' && this.phase === 'battle' && this.guests.size === 0) {
      /* Host keeps flying solo instead of ending the match. */
    }
    this.emitView(true);
  }

  private dropGuest(reason: string): void {
    if (this.phase === 'closed') return;
    this.handlers.onNotice(reason || 'Disconnected from the host.');
    this.phase = 'error';
    this.error = reason;
    this.emitView(true);
  }

  // --------------------------------------------------------------- messages

  private handleMessage(message: NetMessage, linkId: string): void {
    switch (message.m) {
      case 'hello': {
        if (this.role !== 'host') return;
        const entry = this.links.find((item) => item.id === linkId);
        if (!entry) return;
        const player = message.player;
        const id = player.id || `guest-${Math.random().toString(36).slice(2, 8)}`;
        // Teams alternate red/blue so a fresh room lands 1v1, then 2v1, then 2v2.
        const team: TeamId = this.guests.size % 2 === 0 ? 'red' : 'blue';
        const guest: GuestState = {
          player: { ...player, id, team, kills: 0 },
          pose: this.spawn(this.guests.size + 1),
          input: { ...NEUTRAL_INPUT },
          shield: player.maxShield,
          alive: true,
          respawnAt: 0,
          ping: 0,
          lastCrashAt: -99,
          touchingWall: false,
        };
        entry.playerId = id;
        this.guests.set(id, guest);
        this.roster.set(id, guest.player);
        this.buffers.set(id, []);
        entry.link.send({
          m: 'welcome',
          self: guest.player,
          roster: this.hostRoster(),
          settings: this.settings,
          tick: Math.round(this.clock * 1000),
        });
        this.broadcastRoster();
        if (this.phase === 'battle') {
          // A pilot joining mid-match skips the lobby and drops straight in.
          entry.link.send({ m: 'start', settings: this.settings });
        } else {
          this.setPhase('lobby');
        }
        this.handlers.onNotice(`${player.name} joined.`);
        this.emitView(true);
        return;
      }
      case 'roster': {
        if (this.role !== 'guest') return;
        this.roster.clear();
        for (const player of message.roster) this.roster.set(player.id, player);
        this.emitView(true);
        return;
      }
      case 'welcome': {
        if (this.role !== 'guest') return;
        this.selfId = message.self.id;
        this.hostId = message.roster.find((player) => player.id !== message.self.id)?.id ?? 'host';
        this.settings = message.settings;
        this.roster.clear();
        for (const player of message.roster) this.roster.set(player.id, player);
        this.setPhase('lobby');
        return;
      }
      case 'settings': {
        if (this.role !== 'guest') return;
        this.settings = message.settings;
        this.emitView(true);
        return;
      }
      case 'start': {
        if (this.role !== 'guest') return;
        this.settings = message.settings;
        this.setPhase('battle');
        return;
      }
      case 'input': {
        if (this.role !== 'host') return;
        const guest = this.guestOwner(linkId);
        if (!guest) return;
        guest.input = {
          ax: clamp(message.ax, -1, 1),
          ay: clamp(message.ay, -1, 1),
          throttle: clamp(message.throttle, -1, 1),
          roll: clamp(message.roll, -1, 1),
          boost: !!message.boost,
        };
        return;
      }
      case 'snap': {
        if (this.role !== 'guest') return;
        this.ingestSnapshot(message.snapshot.players);
        return;
      }
      case 'fire': {
        if (this.role !== 'host') return;
        this.resolveShot(message.from, vec(message.origin), vec(message.dir), message.damage);
        return;
      }
      case 'missile': {
        if (this.role !== 'host' || this.phase !== 'battle') return;
        // The shooter is whoever owns this link, never the id in the packet.
        const shooter = this.guestOwner(linkId);
        if (!shooter || !shooter.alive) return;
        this.applyMissileHit(shooter.player.id, message.target, message.damage);
        return;
      }
      case 'shot': {
        if (message.from === this.selfId) return;
        this.handlers.onShot({ from: message.from, origin: vec(message.origin), end: vec(message.end), hit: message.hit });
        return;
      }
      case 'hit': {
        if (message.target !== this.selfId) return;
        this.applyLocalDamage(message.amount, message.from);
        return;
      }
      case 'ping': {
        this.replyPong(message.id, message.at, linkId);
        return;
      }
      case 'pong': {
        const rtt = Math.max(0, Math.round(performance.now() - message.at));
        this.lastPing = rtt;
        const guest = this.role === 'host' ? this.guestOwner(linkId) : null;
        if (guest) guest.ping = rtt;
        this.emitView(true);
        return;
      }
      case 'bye': {
        if (this.role === 'host') this.dropLink(linkId, 'The other pilot left.');
        else this.dropGuest('The host ended the match.');
        return;
      }
    }
  }

  private guestOwner(linkId: string): GuestState | null {
    const entry = this.links.find((item) => item.id === linkId);
    if (!entry?.playerId) return null;
    return this.guests.get(entry.playerId) ?? null;
  }

  private replyPong(id: number, at: number, linkId: string): void {
    if (this.role === 'guest') this.guestLink?.send({ m: 'pong', id, at });
    else this.links.find((entry) => entry.id === linkId)?.link.send({ m: 'pong', id, at });
  }

  private broadcastRoster(): void {
    const roster = this.hostRoster();
    for (const entry of this.links) entry.link.send({ m: 'roster', roster });
  }

  private hostRoster(): NetPlayer[] {
    return [
      {
        id: this.selfId ?? 'host',
        name: this.config.name,
        shipId: this.config.shipId,
        maxShield: this.config.maxShield,
        team: this.hostTeam,
        kills: this.hostKills,
      },
      ...this.guests.values(),
    ].map((entry) => ('player' in entry ? entry.player : entry));
  }

  // ------------------------------------------------------------- simulation

  /**
   * Advances the local ship and the match. The game calls this once per frame
   * with the local control axes; the host additionally replays every guest
   * input so its snapshot stays authoritative.
   */
  stepLocal(dt: number, input: FlightInput): FlightPose {
    this.clock += dt;
    if (this.phase === 'battle') {
      if (this.localAlive) {
        const steps = Math.max(1, Math.min(4, Math.ceil(dt / (1 / 60))));
        const sub = dt / steps;
        let impact = 0;
        for (let i = 0; i < steps; i += 1) {
          impact = Math.max(
            impact,
            stepFlight(this.localPose, input, sub, this.localParams, this.bounds(), this.obstacles()),
          );
        }
        this.localImpact = impact;
        // Damage is billed when the hull first reaches a surface, never on the
        // frames it keeps grinding along it.
        if (impact > CRASH_MIN_SPEED && !this.touchingWall) this.registerCrash(impact);
        this.touchingWall = impact > 0.5;
        if (this.clock - this.lastDamageAt > SHIELD_REGEN_DELAY_S) {
          this.localShield = Math.min(this.config.maxShield, this.localShield + SHIELD_REGEN_PER_S * dt);
        }
        // Guests stream their axes to the host, which replays them authoritatively.
        this.sendInput(input, dt);
      } else if (this.clock * 1000 >= this.respawnAt) {
        this.respawnLocal();
      }
    }

    if (this.role === 'host') {
      this.simulateGuests(dt);
      this.snapshotAccum += dt * 1000;
      if (this.snapshotAccum >= NET_SNAPSHOT_INTERVAL_MS) {
        this.snapshotAccum = 0;
        this.broadcastSnapshot(false);
      }
    }

    this.pingAccum += dt * 1000;
    if (this.pingAccum >= 1000) {
      this.pingAccum = 0;
      this.sendPing();
    }

    this.viewAccum += dt * 1000;
    if (this.viewAccum >= 250) {
      this.viewAccum = 0;
      this.emitView(false);
    }

    return this.localPose;
  }

  private sendInput(input: FlightInput, dt: number): void {
    if (this.role !== 'guest') return;
    this.inputAccum += dt * 1000;
    if (this.inputAccum < NET_INPUT_INTERVAL_MS) return;
    this.inputAccum = 0;
    this.guestLink?.send(
      {
        m: 'input',
        seq: ++this.shotSeq,
        ax: input.ax,
        ay: input.ay,
        throttle: input.throttle,
        roll: input.roll,
        boost: input.boost,
      },
      'fast',
    );
  }

  private simulateGuests(dt: number): void {
    for (const guest of this.guests.values()) {
      if (!guest.alive) {
        if (this.clock * 1000 >= guest.respawnAt) {
          guest.pose = this.spawn(Math.floor(Math.random() * 6));
          guest.shield = guest.player.maxShield;
          guest.alive = true;
          guest.input = { ...NEUTRAL_INPUT };
        }
        continue;
      }
      const steps = Math.max(1, Math.min(3, Math.ceil(dt / (1 / 40))));
      const sub = dt / steps;
      let impact = 0;
      for (let i = 0; i < steps; i += 1) {
        impact = Math.max(
          impact,
          stepFlight(
            guest.pose,
            guest.input,
            sub,
            flightParamsFor(1 * MP_SPEED_FACTOR, MP_BOOST_FACTOR),
            this.bounds(),
            this.obstacles(),
          ),
        );
      }
      if (impact > CRASH_MIN_SPEED && !guest.touchingWall) {
        guest.lastCrashAt = this.clock;
        this.damageGuest(guest, crashDamage(impact), 'wall');
      }
      guest.touchingWall = impact > 0.5;
      guest.shield = Math.min(guest.player.maxShield, guest.shield + SHIELD_REGEN_PER_S * dt * 0.5);
    }
  }

  /**
   * Peligro ambiental del domo (asteroide a la deriva, flecha del coliseo o aro
   * de hielo). Se predice en local con un enfriamiento corto para que un roce
   * cueste escudos una sola vez y no vacíe la nave en dos frames.
   * Devuelve true solo cuando el golpe se aplicó de verdad.
   */
  hazardStrike(amount: number): boolean {
    if (this.phase !== 'battle' || !this.localAlive) return false;
    if (this.clock - this.lastHazardAt < 1.2) return false;
    this.lastHazardAt = this.clock;
    this.applyLocalDamage(clamp(amount, 0, 30), 'hazard');
    return true;
  }

  /**
   * Local hull hit a wall. The host bills its own ship directly and asks the
   * host to bill a guest, so a crash can never be faked away by the client.
   */
  private registerCrash(impact: number): void {
    // Guests never bill themselves: the host replays their inputs and applies
    // the crash through the same authoritative path as a laser hit.
    if (this.role !== 'host') return;
    if (this.clock - this.lastCrashAt < CRASH_COOLDOWN_S) return;
    this.lastCrashAt = this.clock;
    this.applyLocalDamage(crashDamage(impact), 'wall');
  }

  /** Host-side application of a crash or shot to a guest hull. */
  private damageGuest(guest: GuestState, amount: number, from: PlayerId): void {
    if (!guest.alive) return;
    guest.shield = Math.max(0, guest.shield - amount);
    const link = this.links.find((entry) => entry.playerId === guest.player.id);
    link?.link.send({
      m: 'hit',
      target: guest.player.id,
      amount,
      from,
      point: toTuple(guest.pose.pos),
    });
    if (guest.shield <= 0) {
      guest.alive = false;
      guest.respawnAt = this.clock * 1000 + RESPAWN_MS;
      this.creditKill(from);
      this.broadcastRoster();
    }
  }

  // ---------------------------------------------------------------- shooting

  /**
   * Local trigger pull. The guest only asks the host; the host validates against
   * authoritative positions and broadcasts the resolved tracer.
   */
  shoot(origin: Vec3, dir: Vec3, damage: number): void {
    if (this.phase !== 'battle' || !this.localAlive) return;
    const shot = ++this.shotSeq;
    if (this.role === 'host') {
      this.resolveShot(this.selfId ?? 'host', origin, dir, damage);
      return;
    }
    this.guestLink?.send({
      m: 'fire',
      shot,
      from: this.selfId ?? 'guest',
      origin: toTuple(origin),
      dir: toTuple(dir),
      damage,
    });
  }

  /** The side this client flies for: ally tags, missile locks and friendly fire. */
  myTeam(): TeamId {
    if (this.role === 'host') return this.hostTeam;
    return (this.selfId ? this.roster.get(this.selfId)?.team : undefined) ?? 'red';
  }

  /**
   * A homing missile reached the pilot it locked onto. Guests only ask: the
   * host validates the target, refuses wingmen in Teams, and bills the hit.
   */
  missile(targetId: PlayerId, damage: number): boolean {
    if (this.phase !== 'battle' || !this.localAlive || targetId === this.selfId) return false;
    if (this.settings.mode === 'teams' && this.teamOf(targetId) === this.myTeam()) return false;
    if (this.role === 'host') {
      this.applyMissileHit(this.selfId ?? 'host', targetId, damage);
      return true;
    }
    this.guestLink?.send({ m: 'missile', target: targetId, damage: clamp(damage, 0, 80) });
    return true;
  }

  /** Host side: one missile impact on a guest hull or on the host itself. */
  private applyMissileHit(from: PlayerId, targetId: PlayerId, damage: number): void {
    if (this.phase !== 'battle' || targetId === from) return;
    if (this.settings.mode === 'teams' && this.teamOf(targetId) === this.teamOf(from)) return;
    const amount = clamp(damage, 0, 80);
    if (targetId === (this.selfId ?? 'host')) {
      if (this.localAlive) this.applyLocalDamage(amount, from);
      return;
    }
    const victim = this.guests.get(targetId);
    if (!victim || !victim.alive) return;
    victim.shield = Math.max(0, victim.shield - amount);
    const link = this.links.find((entry) => entry.playerId === targetId);
    link?.link.send({
      m: 'hit',
      target: targetId,
      amount,
      from,
      point: toTuple(victim.pose.pos),
    });
    if (victim.shield <= 0) {
      victim.alive = false;
      victim.respawnAt = this.clock * 1000 + RESPAWN_MS;
      this.creditKill(from);
      this.broadcastRoster();
    }
  }

  /** Host-authoritative hit resolution: the only place damage is decided. */
  private resolveShot(from: PlayerId, origin: Vec3, dir: Vec3, damage: number): void {
    const length = Math.hypot(dir.x, dir.y, dir.z) || 1;
    const unit: Vec3 = { x: dir.x / length, y: dir.y / length, z: dir.z / length };
    let best: { id: PlayerId; point: Vec3; distance: number } | null = null;

    // Teams mode: a wingman's hull eats the shot without taking damage.
    const shooterTeam = this.settings.mode === 'teams' ? this.teamOf(from) : null;

    for (const guest of this.guests.values()) {
      if (guest.player.id === from || !guest.alive) continue;
      if (shooterTeam && guest.player.team === shooterTeam) continue;
      const hit = rayHitsSphere(origin, unit, guest.pose.pos, HIT_RADIUS, LASER_RANGE);
      if (hit && (!best || hit.distance < best.distance)) {
        best = { id: guest.player.id, point: hit.point, distance: hit.distance };
      }
    }

    // The host's own hull is a valid target for guests.
    if (from !== this.selfId && this.localAlive && (!shooterTeam || this.hostTeam !== shooterTeam)) {
      const hit = rayHitsSphere(origin, unit, this.localPose.pos, HIT_RADIUS, LASER_RANGE);
      if (hit && (!best || hit.distance < best.distance)) {
        best = { id: this.selfId ?? 'host', point: hit.point, distance: hit.distance };
      }
    }

    const end = best ? best.point : { x: origin.x + unit.x * 240, y: origin.y + unit.y * 240, z: origin.z + unit.z * 240 };

    for (const entry of this.links) {
      entry.link.send({ m: 'shot', from, origin: toTuple(origin), end: toTuple(end), hit: best?.id ?? null });
    }
    if (from !== this.selfId) {
      this.handlers.onShot({ from, origin, end, hit: best?.id ?? null });
    }

    if (!best) return;
    const victimId = best.id;
    if (victimId === (this.selfId ?? 'host')) {
      this.applyLocalDamage(damage, from);
      return;
    }
    const victim = this.guests.get(victimId);
    if (!victim || !victim.alive) return;
    victim.shield = Math.max(0, victim.shield - damage);
    const link = this.links.find((entry) => entry.playerId === victimId);
    link?.link.send({
      m: 'hit',
      target: victimId,
      amount: damage,
      from,
      point: toTuple(best.point),
    });
    if (victim.shield <= 0) {
      victim.alive = false;
      victim.respawnAt = this.clock * 1000 + RESPAWN_MS;
      this.creditKill(from);
      this.broadcastRoster();
    }
  }

  /** Score credit for the pilot that finished a hull. */
  private creditKill(killerId: PlayerId): void {
    if (killerId === (this.selfId ?? 'host')) {
      this.hostKills += 1;
      return;
    }
    const guest = this.guests.get(killerId);
    if (guest) guest.player.kills += 1;
  }

  private teamOf(playerId: PlayerId): TeamId {
    if (playerId === (this.selfId ?? 'host')) return this.hostTeam;
    if (this.role === 'host') return this.guests.get(playerId)?.player.team ?? 'blue';
    return this.roster.get(playerId)?.team ?? 'blue';
  }

  private applyLocalDamage(amount: number, from: PlayerId): void {
    if (!this.localAlive) return;
    this.localShield = Math.max(0, this.localShield - amount);
    this.lastDamageAt = this.clock;
    this.handlers.onDamage(amount, from);
    if (this.localShield <= 0) {
      this.localAlive = false;
      this.respawnAt = this.clock * 1000 + RESPAWN_MS;
      this.creditKill(from);
      if (this.role === 'host') this.broadcastRoster();
    }
  }

  private respawnLocal(): void {
    this.localAlive = true;
    this.localShield = this.config.maxShield;
    this.localPose = this.spawn(Math.floor(Math.random() * 6));
    this.touchingWall = false;
  }

  // ------------------------------------------------------------- snapshots

  private broadcastSnapshot(force: boolean): void {
    if (this.role !== 'host' || this.links.length === 0) return;
    if (!force && this.phase !== 'battle') return;
    const tick = Math.round(this.clock * NET_SNAPSHOT_INTERVAL_MS);
    const players: SnapshotPlayer[] = [
      {
        id: this.selfId ?? 'host',
        x: this.localPose.pos.x,
        y: this.localPose.pos.y,
        z: this.localPose.pos.z,
        yaw: this.localPose.yaw,
        pitch: this.localPose.pitch,
        bank: this.localPose.bank,
        speed: this.localPose.speed,
        shield: this.localShield,
        alive: this.localAlive,
      },
    ];
    for (const guest of this.guests.values()) {
      players.push({
        id: guest.player.id,
        x: guest.pose.pos.x,
        y: guest.pose.pos.y,
        z: guest.pose.pos.z,
        yaw: guest.pose.yaw,
        pitch: guest.pose.pitch,
        bank: guest.pose.bank,
        speed: guest.pose.speed,
        shield: guest.shield,
        alive: guest.alive,
      });
    }
    const snapshot = { t: Math.round(this.clock * 1000), tick, players };
    for (const entry of this.links) entry.link.send({ m: 'snap', snapshot }, 'fast');
  }

  /**
   * Guest side: authoritative snapshots drive remote interpolation and a gentle
   * local reconciliation. Errors under 40 units are blended away over a few
   * snapshots so the predicted ship never pops.
   */
  private ingestSnapshot(players: SnapshotPlayer[]): void {
    const now = performance.now();
    for (const sample of players) {
      if (sample.id === this.selfId) {
        this.reconcile(sample);
        continue;
      }
      const buffer = this.buffers.get(sample.id) ?? [];
      buffer.push({
        recvAt: now,
        x: sample.x,
        y: sample.y,
        z: sample.z,
        yaw: sample.yaw,
        pitch: sample.pitch,
        bank: sample.bank,
        speed: sample.speed,
        shield: sample.shield,
        alive: sample.alive,
      });
      // ~1 s of history is plenty for a 110 ms interpolation window.
      while (buffer.length > 30) buffer.shift();
      this.buffers.set(sample.id, buffer);
    }
  }

  private reconcile(authority: SnapshotPlayer): void {
    if (!authority.alive && this.localAlive) {
      this.localAlive = false;
      this.localShield = 0;
      this.respawnAt = this.clock * 1000 + RESPAWN_MS;
      return;
    }
    if (authority.alive && !this.localAlive) {
      // Respawn is a deliberate teleport: accept it instantly.
      this.localAlive = true;
      this.localShield = authority.shield;
      this.localPose.pos = { x: authority.x, y: authority.y, z: authority.z };
      this.localPose.yaw = authority.yaw;
      this.localPose.pitch = authority.pitch;
      return;
    }
    if (!authority.alive) return;

    const dx = authority.x - this.localPose.pos.x;
    const dy = authority.y - this.localPose.pos.y;
    const dz = authority.z - this.localPose.pos.z;
    const error = Math.hypot(dx, dy, dz);

    if (error > 40) {
      // Way off (a big lag spike or a teleport): hard snap is safer than drift.
      this.localPose.pos = { x: authority.x, y: authority.y, z: authority.z };
      this.localPose.yaw = authority.yaw;
      this.localPose.pitch = authority.pitch;
      return;
    }
    if (error < 0.05) return;
    // Small, steady correction: the player feels nothing, the host stays right.
    const blend = error > 6 ? 0.5 : error > 1.5 ? 0.28 : 0.14;
    this.localPose.pos.x += dx * blend;
    this.localPose.pos.y += dy * blend;
    this.localPose.pos.z += dz * blend;
    this.localPose.yaw = lerpAngle(this.localPose.yaw, authority.yaw, blend);
    this.localPose.pitch = lerp(this.localPose.pitch, authority.pitch, blend);
    this.localShield = lerp(this.localShield, authority.shield, 0.3);
  }

  /** Remote ships for rendering: interpolated 110 ms in the past, then extrapolated. */
  remotes(): RemoteShip[] {
    if (this.role === 'host') {
      return [...this.guests.values()].map((guest) => ({
        id: guest.player.id,
        name: guest.player.name,
        shipId: guest.player.shipId,
        pose: guest.pose,
        shield: guest.shield,
        maxShield: guest.player.maxShield,
        alive: guest.alive,
        team: guest.player.team,
      }));
    }

    const now = performance.now();
    const result: RemoteShip[] = [];
    for (const [id, buffer] of this.buffers) {
      if (buffer.length === 0) continue;
      const info = this.roster.get(id);
      const sample = sampleBuffer(buffer, now - INTERP_DELAY_MS, now);
      if (!sample) continue;
      result.push({
        id,
        name: info?.name ?? 'Pilot',
        shipId: info?.shipId ?? 'vanguard',
        pose: {
          pos: { x: sample.x, y: sample.y, z: sample.z },
          yaw: sample.yaw,
          pitch: sample.pitch,
          bank: sample.bank,
          speed: sample.speed,
        },
        shield: sample.shield,
        maxShield: info?.maxShield ?? 100,
        alive: sample.alive,
        team: info?.team ?? 'blue',
      });
    }
    return result;
  }

  // ------------------------------------------------------------------ utils

  private sendPing(): void {
    const id = ++this.pingSeq;
    const at = performance.now();
    if (this.role === 'host') {
      for (const entry of this.links) entry.link.send({ m: 'ping', id, at });
    } else {
      this.guestLink?.send({ m: 'ping', id, at });
    }
  }

  view(): SessionView {
    const players: PlayerRow[] = [];
    const selfId = this.selfId ?? (this.role === 'host' ? 'host' : null);

    if (this.role === 'host') {
      players.push({
        id: selfId ?? 'host',
        name: this.config.name,
        shipId: this.config.shipId,
        shield: Math.round(this.localShield),
        maxShield: this.config.maxShield,
        alive: this.localAlive,
        self: true,
        ping: 0,
        team: this.hostTeam,
        kills: this.hostKills,
        host: true,
      });
      for (const guest of this.guests.values()) {
        players.push({
          id: guest.player.id,
          name: guest.player.name,
          shipId: guest.player.shipId,
          shield: Math.round(guest.shield),
          maxShield: guest.player.maxShield,
          alive: guest.alive,
          self: false,
          ping: guest.ping,
          team: guest.player.team,
          kills: guest.player.kills,
          host: false,
        });
      }
    } else {
      for (const [id, info] of this.roster) {
        const isSelf = id === selfId;
        players.push({
          id,
          name: info.name,
          shipId: info.shipId,
          shield: isSelf ? Math.round(this.localShield) : 0,
          maxShield: info.maxShield,
          alive: isSelf ? this.localAlive : true,
          self: isSelf,
          ping: isSelf ? 0 : this.lastPing,
          team: info.team,
          kills: info.kills,
          host: id === this.hostId,
        });
      }
      if (!players.some((row) => row.self) && selfId) {
        players.unshift({
          id: selfId,
          name: this.config.name,
          shipId: this.config.shipId,
          shield: Math.round(this.localShield),
          maxShield: this.config.maxShield,
          alive: this.localAlive,
          self: true,
          ping: 0,
          team: this.roster.get(selfId)?.team ?? 'red',
          kills: this.roster.get(selfId)?.kills ?? 0,
          host: false,
        });
      }
    }

    return {
      phase: this.phase,
      role: this.role,
      selfId,
      ping: this.lastPing,
      error: this.error,
      players,
      roomCode: this.roomCode,
      settings: this.settings,
      maxPlayers: MAX_PLAYERS,
    };
  }

  private emitView(force: boolean): void {
    if (!force && !this.viewEnabled) return;
    this.handlers.onView(this.view());
  }
}

/** Interpolates between buffered samples; extrapolates briefly, then freezes. */
function sampleBuffer(buffer: SnapshotSample[], targetRecvAt: number, now: number): SnapshotSample | null {
  if (buffer.length === 0) return null;
  const first = buffer[0];
  const last = buffer[buffer.length - 1];

  if (targetRecvAt <= first.recvAt) return first;

  if (targetRecvAt >= last.recvAt) {
    // Extrapolate along the last known heading, but never for long: a frozen
    // ship beats a ship that flies away on a bad guess.
    const ahead = Math.min(now - last.recvAt, now - first.recvAt, 1000);
    const guessMs = Math.min(Math.max(targetRecvAt - last.recvAt, 0), ahead + 60);
    if (guessMs <= 0) return last;
    const seconds = Math.min(guessMs, 180) / 1000;
    const cp = Math.cos(last.pitch);
    return {
      ...last,
      x: last.x - Math.sin(last.yaw) * cp * last.speed * seconds,
      y: last.y + Math.sin(last.pitch) * last.speed * seconds,
      z: last.z - Math.cos(last.yaw) * cp * last.speed * seconds,
    };
  }

  let previous = first;
  for (const sample of buffer) {
    if (sample.recvAt >= targetRecvAt) {
      const span = sample.recvAt - previous.recvAt;
      const t = span > 0 ? (targetRecvAt - previous.recvAt) / span : 1;
      return {
        ...sample,
        x: lerp(previous.x, sample.x, t),
        y: lerp(previous.y, sample.y, t),
        z: lerp(previous.z, sample.z, t),
        yaw: lerpAngle(previous.yaw, sample.yaw, t),
        pitch: lerpAngle(previous.pitch, sample.pitch, t),
        bank: lerp(previous.bank, sample.bank, t),
        speed: lerp(previous.speed, sample.speed, t),
        shield: lerp(previous.shield, sample.shield, t),
      };
    }
    previous = sample;
  }
  return last;
}

function spawnPose(slot: number, radius: number): FlightPose {
  const angle = (slot / 6) * Math.PI * 2;
  const pose = emptyPose();
  pose.pos = {
    x: Math.cos(angle) * radius,
    y: Math.sin(angle) * radius * 0.14 + 10,
    z: Math.sin(angle) * radius,
  };
  // Face the middle of the arena: spawning aimed at the wall made every match
  // start with a head-on collision.
  pose.yaw = Math.atan2(pose.pos.x, pose.pos.z);
  return clonePose(pose);
}

function vec(value: Vec3Tuple): Vec3 {
  return { x: value[0], y: value[1], z: value[2] };
}

function toTuple(value: Vec3): Vec3Tuple {
  return [round(value.x), round(value.y), round(value.z)];
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}
