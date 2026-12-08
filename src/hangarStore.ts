import type { HangarBlueprint, HangarState } from './shared/hangar';
import { HANGAR_MAX_SHIPS, isHangarState, validateBlueprint } from './shared/hangar';

/**
 * Custom ships live on the player's Reddit account when the game runs inside
 * Reddit (Devvit Redis keyed by username) and fall back to localStorage on the
 * plain web build, where there is no account to attach them to.
 */

const LOCAL_KEY = 'aerobreaker.hangar.v1';

export type HangarSource = 'reddit' | 'local';

export function emptyHangarState(): HangarState {
  return { ships: [], activeId: null };
}

export function readLocalHangar(): HangarState {
  try {
    const raw = localStorage.getItem(LOCAL_KEY);
    if (!raw) return emptyHangarState();
    const parsed: unknown = JSON.parse(raw);
    return isHangarState(parsed) ? parsed : emptyHangarState();
  } catch {
    return emptyHangarState();
  }
}

function writeLocalHangar(state: HangarState): void {
  try {
    localStorage.setItem(LOCAL_KEY, JSON.stringify(state));
  } catch {
    /* Storage may be full or blocked: the in-memory state still works. */
  }
}

async function requestAccountHangar(init?: RequestInit): Promise<HangarState | null> {
  try {
    const response = await fetch('/api/hangar', {
      headers: { accept: 'application/json', ...(init?.body ? { 'content-type': 'application/json' } : {}) },
      credentials: 'same-origin',
      ...init,
    });
    const type = response.headers.get('content-type') ?? '';
    if (!response.ok || !type.includes('application/json')) return null;
    const payload = (await response.json()) as { status?: string; state?: unknown };
    if (payload.status !== 'ok') return null;
    const state = payload.state ?? emptyHangarState();
    return isHangarState(state) ? state : emptyHangarState();
  } catch {
    return null;
  }
}

/**
 * Loads the account hangar first. When the server answers, its copy wins; a
 * local draft is still merged in so offline builds are never lost.
 */
export async function loadHangar(): Promise<{ state: HangarState; source: HangarSource }> {
  const local = readLocalHangar();
  const account = await requestAccountHangar();
  if (!account) return { state: local, source: 'local' };

  const byId = new Map<string, HangarBlueprint>();
  for (const ship of account.ships) byId.set(ship.id, ship);
  for (const ship of local.ships) {
    if (!byId.has(ship.id) && byId.size < HANGAR_MAX_SHIPS) byId.set(ship.id, ship);
  }
  const ships = [...byId.values()].slice(0, HANGAR_MAX_SHIPS);
  const activeId =
    account.activeId && ships.some((ship) => ship.id === account.activeId)
      ? account.activeId
      : ships[0]?.id ?? null;
  return { state: { ships, activeId }, source: 'reddit' };
}

/** Saves to the Reddit account when possible, always keeping a local mirror. */
export async function persistHangar(state: HangarState): Promise<HangarSource> {
  writeLocalHangar(state);
  const valid = state.ships
    .map((ship) => validateBlueprint(ship))
    .filter((result): result is { ok: true; blueprint: HangarBlueprint } => result.ok)
    .map((result) => result.blueprint);
  const payload: HangarState = {
    ships: valid.slice(0, HANGAR_MAX_SHIPS),
    activeId: state.activeId && valid.some((ship) => ship.id === state.activeId) ? state.activeId : null,
  };
  const account = await requestAccountHangar({ method: 'POST', body: JSON.stringify(payload) });
  return account ? 'reddit' : 'local';
}

export function newBlueprintDraft(template: HangarBlueprint['template'], name: string): HangarBlueprint {
  const id =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `ship-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return {
    version: 1,
    id,
    name,
    template,
    parts: [],
    paint: { hull: 0xb7c6da, accent: 0x67e8f9 },
    updatedAt: Date.now(),
  };
}
