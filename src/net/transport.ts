import { Peer, type DataConnection } from 'peerjs';
import type { NetMessage } from './protocol';
import { isNetMessage } from './protocol';

/**
 * WebRTC transport for one host↔peer link.
 *
 * Signalling rides on PeerJS's public broker, so a match is opened with a single
 * short room code: the host creates `SR-4K7QP`, a friend pastes that code and is
 * inside the room. No answer code ever travels back to the host.
 *
 * The code is just a PeerJS id prefix (`srev-4k7qp`). PeerJS runs the SDP/ICE
 * handshake and hands us a data connection; the game protocol rides on top of it.
 */

export type LinkState = 'idle' | 'gathering' | 'waiting' | 'connecting' | 'open' | 'closed' | 'error';

export interface PeerLinkHandlers {
  onOpen: () => void;
  onClose: (reason: string) => void;
  onMessage: (message: NetMessage) => void;
  onState: (state: LinkState, detail?: string) => void;
}

const ROOM_PREFIX = 'srev-';
/** No 0/O/1/I: codes get read out loud and typed by hand. */
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 5;
const CODE_DISPLAY_PREFIX = 'SR-';
const OPEN_TIMEOUT_MS = 14000;

function randomCode(): string {
  let out = '';
  for (let i = 0; i < CODE_LENGTH; i += 1) {
    out += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  }
  return out;
}

/** Accepts `SR-4K7QP`, `sr4k7qp` or `4K7QP` and returns the bare code. */
export function normalizeRoomCode(input: string): string {
  const raw = input.trim().toUpperCase().replace(/^SR[-\s]?/, '');
  return raw.replace(/[^A-Z0-9]/g, '').slice(0, CODE_LENGTH);
}

/** The code as it is shown and shared. */
export function formatRoomCode(code: string): string {
  return `${CODE_DISPLAY_PREFIX}${code}`;
}

function peerId(code: string): string {
  return `${ROOM_PREFIX}${code.toLowerCase()}`;
}

function describeError(type: string | undefined, code?: string): string {
  switch (type) {
    case 'peer-unavailable':
      return code
        ? `No room is open with code ${formatRoomCode(code)}. Check the code, or ask the host to create a new room.`
        : 'That room is no longer open.';
    case 'network':
    case 'server-error':
    case 'socket-error':
    case 'socket-closed':
      return 'Lost contact with the matchmaking service. Check your connection and try again.';
    case 'unavailable-id':
      return 'That room code is already taken. Try creating the room again.';
    case 'webrtc':
      return 'The peer connection could not start. A strict or symmetric NAT may block it.';
    case 'browser-incompatible':
      return 'This browser cannot open peer-to-peer connections. Open the game in a full browser tab.';
    case 'ssl-unavailable':
      return 'This page is not on HTTPS, so peer connections are blocked.';
    default:
      return 'Peer-to-peer connection failed. Try again, or open the game in a full browser tab.';
  }
}

function peerOptions(): { debug: 0 } {
  return { debug: 0 };
}

function assertRtcAvailable(): void {
  if (typeof RTCPeerConnection === 'undefined') {
    throw new Error('This view blocks peer-to-peer connections. Open the game in a full browser tab to play online.');
  }
}

/** One live link to another pilot, wrapping a PeerJS data connection. */
export class PeerLink {
  private connection: DataConnection;
  private handlers: PeerLinkHandlers;
  private closed = false;

  constructor(connection: DataConnection, handlers: PeerLinkHandlers) {
    this.connection = connection;
    this.handlers = handlers;

    connection.on('data', (data: unknown) => {
      try {
        const parsed = typeof data === 'string' ? (JSON.parse(data) as unknown) : data;
        if (isNetMessage(parsed)) this.handlers.onMessage(parsed);
      } catch {
        /* Drop malformed frames instead of tearing the match down. */
      }
    });
    connection.on('close', () => {
      if (!this.closed) this.handlers.onClose('The other pilot left the match.');
    });
    connection.on('error', () => {
      /* Errors are followed by a close event; nothing to do here. */
    });

    if (connection.open) {
      // Never call back synchronously: the caller still has to store the link.
      queueMicrotask(() => {
        if (!this.closed) this.handlers.onOpen();
      });
    } else {
      connection.on('open', () => {
        if (!this.closed) this.handlers.onOpen();
      });
    }
  }

  send(message: NetMessage, _channel: 'ctl' | 'fast' = 'ctl'): void {
    if (this.closed || !this.connection.open) return;
    try {
      this.connection.send(message);
    } catch {
      /* A message lost during teardown is not worth reporting. */
    }
  }

  close(reason = 'Match closed.'): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.connection.close();
    } catch {
      /* Already torn down. */
    }
    this.handlers.onState('closed', reason);
    this.handlers.onClose(reason);
  }
}

class TakenCode extends Error {}

/**
 * The host's room: one PeerJS id, as many incoming pilot connections as slots.
 * `onGuest` receives the raw connection; the session wraps it in a `PeerLink`.
 */
export class RoomHost {
  private peer: Peer | null = null;
  private code = '';
  private closed = false;
  private readonly onGuest: (connection: DataConnection) => void;
  private readonly onError: (message: string) => void;

  constructor(onGuest: (connection: DataConnection) => void, onError: (message: string) => void) {
    this.onGuest = onGuest;
    this.onError = onError;
  }

  get roomCode(): string {
    return this.code;
  }

  async open(): Promise<string> {
    assertRtcAvailable();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const code = randomCode();
      try {
        await this.bind(code);
        this.code = code;
        return code;
      } catch (error) {
        if (!(error instanceof TakenCode)) throw error;
      }
    }
    throw new Error('Could not reserve a room code. Try again in a moment.');
  }

  private bind(code: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const peer = new Peer(peerId(code), peerOptions());
      this.peer = peer;
      let settled = false;

      const timer = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        peer.destroy();
        reject(new Error('The matchmaking service did not answer. Check your connection and try again.'));
      }, OPEN_TIMEOUT_MS);

      peer.on('open', () => {
        if (settled) {
          // A late open after a timeout leaves an orphan id: drop it.
          peer.destroy();
          return;
        }
        settled = true;
        window.clearTimeout(timer);
        resolve();
      });

      peer.on('error', (error: Error) => {
        const type = (error as { type?: string }).type;
        if (!settled) {
          settled = true;
          window.clearTimeout(timer);
          peer.destroy();
          reject(type === 'unavailable-id' ? new TakenCode() : new Error(describeError(type)));
          return;
        }
        if (type === 'unavailable-id') return;
        if (!this.closed) this.onError(describeError(type));
      });

      peer.on('connection', (connection: DataConnection) => {
        if (this.closed) {
          try {
            connection.close();
          } catch {
            /* ignore */
          }
          return;
        }
        this.onGuest(connection);
      });

      peer.on('disconnected', () => {
        if (!this.closed && !settled) return;
        if (!this.closed) {
          try {
            peer.reconnect();
          } catch {
            /* The socket will surface an error if reconnecting is hopeless. */
          }
        }
      });
    });
  }

  close(): void {
    this.closed = true;
    try {
      this.peer?.destroy();
    } catch {
      /* ignore */
    }
    this.peer = null;
  }
}

/** A guest looking for a room by its short code. */
export class RoomClient {
  private peer: Peer | null = null;

  async connect(code: string, onError?: (message: string) => void): Promise<DataConnection> {
    assertRtcAvailable();
    this.destroy();
    const peer = new Peer(peerOptions());
    this.peer = peer;

    peer.on('error', (error: Error) => {
      const type = (error as { type?: string }).type;
      if (!peer.destroyed && !this.peer) return;
      if (type === 'peer-unavailable') return;
      if (onError) onError(describeError(type));
    });

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = window.setTimeout(() => {
        settled = true;
        reject(new Error('The matchmaking service did not answer. Check your connection and try again.'));
      }, OPEN_TIMEOUT_MS);
      peer.on('open', () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        resolve();
      });
      peer.on('error', (error: Error) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        reject(new Error(describeError((error as { type?: string }).type)));
      });
    });

    const connection = peer.connect(peerId(code), { reliable: true, serialization: 'json' });

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = window.setTimeout(() => {
        settle(() => reject(new Error(`The room did not answer. Is ${formatRoomCode(code)} still open?`)));
      }, OPEN_TIMEOUT_MS);
      const settle = (action: () => void): void => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        action();
      };
      connection.on('open', () => settle(resolve));
      connection.on('error', (error: Error) => {
        settle(() => reject(new Error(describeError((error as { type?: string }).type, code))));
      });
      peer.on('error', (error: Error) => {
        if ((error as { type?: string }).type !== 'peer-unavailable') return;
        settle(() => reject(new Error(describeError('peer-unavailable', code))));
      });
    });

    return connection;
  }

  destroy(): void {
    const peer = this.peer;
    this.peer = null;
    try {
      peer?.destroy();
    } catch {
      /* ignore */
    }
  }
}
