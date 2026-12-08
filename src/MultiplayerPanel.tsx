import { useEffect, useRef, useState } from 'react';
import { MP_MAPS, mpMapById } from './game/mpMaps';
import type { MatchMode, MatchSettings } from './net/protocol';
import type { PlayerRow, SessionView } from './net/session';
import { formatRoomCode } from './net/transport';

/**
 * Multiplayer lobby. Creating a room hands you a single short code: friends paste
 * it, they are in, and nothing comes back to you. The host then picks the arena
 * and the ruleset while everyone watches the roster fill up.
 */
interface MultiplayerPanelProps {
  open: boolean;
  onClose: () => void;
  view: SessionView | null;
  pilotName: string;
  busy: boolean;
  notice: string | null;
  onHost: () => void;
  onJoin: (code: string) => void;
  onSettings: (next: Partial<MatchSettings>) => void;
  onStart: () => void;
  onDeploy: () => void;
  onLeave: () => void;
}

const STATUS_LABEL: Record<string, string> = {
  idle: 'Offline',
  signaling: 'Waiting',
  connecting: 'Connecting',
  lobby: 'In lobby',
  battle: 'In battle',
  closed: 'Disconnected',
  error: 'Problem',
};

const MODES: { id: MatchMode; name: string; blurb: string }[] = [
  { id: 'deathmatch', name: 'Deathmatch', blurb: 'Every pilot for themselves. Last hull standing.' },
  { id: 'teams', name: 'Teams', blurb: 'Red vs Blue. Friendly fire is off; score for your flight.' },
];

/** Copies a code, selecting it by hand when the embed blocks the clipboard. */
function CopyCode({ value }: { value: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'manual'>('idle');
  const codeRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (state === 'idle') return;
    const timer = window.setTimeout(() => setState('idle'), 2600);
    return () => window.clearTimeout(timer);
  }, [state]);

  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(value);
      setState('copied');
      return;
    } catch {
      /* Clipboard permission denied: fall back to a manual selection. */
    }
    const node = codeRef.current;
    if (node) {
      const range = document.createRange();
      range.selectNodeContents(node);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      let ok = false;
      try {
        ok = document.execCommand('copy');
      } catch {
        ok = false;
      }
      if (ok) {
        setState('copied');
        return;
      }
    }
    setState('manual');
  };

  return (
    <div className="mp-code-actions">
      <button className="btn-launch mp-copy-btn" type="button" onClick={() => void copy()}>
        <b>{state === 'copied' ? 'Copied to clipboard' : 'Copy room code'}</b>
        <em>{state === 'manual' ? 'Select the code above and press Ctrl/⌘+C' : 'Send it in chat or a Reddit comment'}</em>
      </button>
      <span className="mp-code-spoken" ref={codeRef}>
        {value}
      </span>
    </div>
  );
}

function teamLabel(team: PlayerRow['team']): string {
  return team === 'blue' ? 'Blue flight' : 'Red flight';
}

export function MultiplayerPanel({
  open,
  onClose,
  view,
  pilotName,
  busy,
  notice,
  onHost,
  onJoin,
  onSettings,
  onStart,
  onDeploy,
  onLeave,
}: MultiplayerPanelProps) {
  const [joinCode, setJoinCode] = useState('');

  useEffect(() => {
    if (!open) setJoinCode('');
  }, [open]);

  if (!open) return null;

  const phase = view?.phase ?? 'idle';
  const status = STATUS_LABEL[phase] ?? 'Offline';
  const players = view?.players ?? [];
  const settings: MatchSettings = view?.settings ?? { mapId: 'colosseum', mode: 'deathmatch' };
  const map = mpMapById(settings.mapId);
  const isHost = view?.role === 'host';
  const inBattle = phase === 'battle';
  const connecting = phase === 'signaling' || phase === 'connecting';
  const maxPlayers = view?.maxPlayers ?? 4;
  const roomCode = view?.roomCode ?? null;
  const canEdit = isHost && !inBattle;

  const slots: (PlayerRow | null)[] = [...players];
  while (slots.length < maxPlayers) slots.push(null);

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div
        className="modal mp-card mp-shell"
        role="dialog"
        aria-modal="true"
        aria-label="Multiplayer"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="mp-head">
          <div className="mp-head-main">
            <span className="mp-head-icon" aria-hidden>
              ⇄
            </span>
            <div>
              <p className="mp-eyebrow">Direct link · one code · no server</p>
              <h2>Multiplayer</h2>
            </div>
          </div>
          <div className="mp-head-right">
            <span className={`mp-status is-${phase}`}>
              <i aria-hidden />
              {status}
              {view && view.ping > 0 ? <em>{view.ping} ms</em> : null}
            </span>
            <button className="modal-x" onClick={onClose} aria-label="Close">
              ×
            </button>
          </div>
        </header>

        <div className="mp-identity">
          <span className="mp-avatar" aria-hidden>
            {(pilotName || 'P').slice(0, 1).toUpperCase()}
          </span>
          <div>
            <span className="mp-identity-name">u/{pilotName || 'Pilot'}</span>
            <span className="mp-identity-role">
              {isHost
                ? 'Host · match authority'
                : view?.role === 'guest'
                  ? 'Guest · predicted locally'
                  : 'Not in a match'}
            </span>
          </div>
          <span className="mp-identity-hull">
            {roomCode ? formatRoomCode(roomCode) : 'Custom hull supported'}
          </span>
        </div>

        {notice && <p className="mp-notice">{notice}</p>}
        {view?.error && (
          <p className="hangar-error" role="alert">
            {view.error}
          </p>
        )}

        {/* ------------------------------------------------------------ idle */}
        {!roomCode && !inBattle && (
          <div className="mp-launch">
            <section className="mp-role is-host">
              <div className="mp-role-head">
                <span className="mp-role-badge">Host</span>
                <h3>Create a room</h3>
                <p>Pick the arena and the ruleset, then share one code.</p>
              </div>
              <ul className="mp-role-list">
                <li>
                  <b>One code, no reply</b>
                  <span>Friends paste it and join instantly — no answer code to send back.</span>
                </li>
                <li>
                  <b>Choose the field</b>
                  <span>Colosseum, asteroid belt or cryo ring, in Deathmatch or Teams.</span>
                </li>
              </ul>
              <button className="btn-launch mp-cta" onClick={onHost} disabled={busy}>
                <b>{busy ? 'Opening room…' : 'Create room'}</b>
                <em>Up to 4 pilots · peer to peer</em>
              </button>
            </section>

            <section className="mp-role">
              <div className="mp-role-head">
                <span className="mp-role-badge is-guest">Join</span>
                <h3>Join with a code</h3>
                <p>Paste the five-character code the host shared.</p>
              </div>
              <label className="mp-joincode">
                <span>Room code</span>
                <input
                  value={joinCode}
                  onChange={(event) => setJoinCode(event.target.value.toUpperCase())}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && joinCode.trim().length >= 5) onJoin(joinCode.trim());
                  }}
                  placeholder="SR-4K7QP"
                  spellCheck={false}
                  autoComplete="off"
                  inputMode="text"
                  maxLength={12}
                />
              </label>
              <button
                className="btn-outline mp-cta-outline"
                type="button"
                disabled={joinCode.trim().length < 5 || busy}
                onClick={() => onJoin(joinCode.trim())}
              >
                {busy ? 'Connecting…' : 'Join room'}
              </button>
              <p className="mp-role-foot">
                The host picks the map and mode; you drop into their lobby and fly when they start.
              </p>
            </section>
          </div>
        )}

        {/* -------------------------------------------------------- room/lobby */}
        {roomCode && !inBattle && (
          <div className="mp-room">
            <aside className="mp-room-aside">
              <div className="mp-code-hero">
                <span className="mp-code-label">Room code</span>
                <b className="mp-code-value">{formatRoomCode(roomCode)}</b>
                <p>One code for the whole room. Friends paste it and appear below.</p>
                <CopyCode value={formatRoomCode(roomCode)} />
              </div>

              <div className="mp-slots">
                <div className="mp-slots-head">
                  <span>Pilots</span>
                  <b>
                    {players.length}/{maxPlayers}
                  </b>
                </div>
                {slots.map((slot, index) => (
                  <div key={slot?.id ?? `empty-${index}`} className={`mp-slot ${slot ? 'is-filled' : ''}`}>
                    {slot ? (
                      <>
                        <span className={`mp-avatar is-small team-${settings.mode === 'teams' ? slot.team : 'solo'}`} aria-hidden>
                          {(slot.name || 'P').slice(0, 1).toUpperCase()}
                        </span>
                        <span className="mp-slot-name">
                          u/{slot.name}
                          {slot.self && <em>you</em>}
                          {slot.host && <em className="is-host">host</em>}
                        </span>
                        <span className={`mp-team-tag team-${settings.mode === 'teams' ? slot.team : 'solo'}`}>
                          {settings.mode === 'teams' ? teamLabel(slot.team) : 'FFA'}
                        </span>
                      </>
                    ) : (
                      <>
                        <span className="mp-avatar is-small is-empty" aria-hidden>
                          +
                        </span>
                        <span className="mp-slot-name is-empty">Open slot · share the code</span>
                      </>
                    )}
                  </div>
                ))}
              </div>

              <div className="mp-room-actions">
                {isHost ? (
                  <button className="btn-launch mp-cta" onClick={onStart} disabled={busy}>
                    <b>Start match</b>
                    <em>
                      {players.length < 2
                        ? 'Flying solo until someone joins'
                        : `${map.name} · ${settings.mode === 'teams' ? 'Teams' : 'Deathmatch'}`}
                    </em>
                  </button>
                ) : (
                  <p className="mp-waiting">
                    <span className="mp-waiting-dot" aria-hidden />
                    {connecting ? 'Connecting to the host…' : 'Waiting for the host to start the match…'}
                  </p>
                )}
                <button className="btn-outline mp-leave" type="button" onClick={onLeave}>
                  {isHost ? 'Close room' : 'Leave room'}
                </button>
              </div>
            </aside>

            <section className="mp-room-main">
              <div className="mp-block-title">
                <span>Arena</span>
                <em>{isHost ? 'Host picks' : 'Chosen by the host'}</em>
              </div>
              <div className="mp-mapgrid">
                {MP_MAPS.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    className={`mp-mapcard ${option.id === map.id ? 'is-selected' : ''}`}
                    style={{ ['--map-accent' as string]: option.accent, ['--map-glow' as string]: option.glow }}
                    onClick={() => canEdit && onSettings({ mapId: option.id })}
                    disabled={!canEdit}
                    aria-pressed={option.id === map.id}
                  >
                    <span className="mp-mapart" aria-hidden>
                      {option.image ? <img src={option.image} alt="" loading="lazy" /> : <i />}
                    </span>
                    <span className="mp-mapcopy">
                      <b>{option.name}</b>
                      <em>{option.subtitle}</em>
                      <small>{option.size}</small>
                    </span>
                  </button>
                ))}
              </div>
              <p className="mp-map-note">{map.description}</p>

              <div className="mp-block-title">
                <span>Rules</span>
                <em>{isHost ? 'Host picks' : 'Chosen by the host'}</em>
              </div>
              <div className="mp-modebar">
                {MODES.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    className={`mp-modebtn ${settings.mode === option.id ? 'is-selected' : ''}`}
                    onClick={() => canEdit && onSettings({ mode: option.id })}
                    disabled={!canEdit}
                    aria-pressed={settings.mode === option.id}
                  >
                    <b>{option.name}</b>
                    <span>{option.blurb}</span>
                  </button>
                ))}
              </div>

              <details className="mp-help">
                <summary>How the connection works</summary>
                <p>
                  The code reserves a peer id on a public signalling broker. Both browsers then open a
                  direct encrypted link — the host owns damage and collisions, everyone predicts their
                  own ship. Nothing is stored on a game server.
                </p>
                <p>
                  Playing inside Reddit? If the embed blocks the clipboard, tap the code and copy it by
                  hand. Strict or symmetric NATs may still need a TURN relay.
                </p>
              </details>
            </section>
          </div>
        )}

        {/* ------------------------------------------------------------ battle */}
        {inBattle && (
          <>
            <div className="mp-scoreboard">
              <div className="mp-score-head">
                <span>Live score · {map.name}</span>
                <b>{settings.mode === 'teams' ? 'Teams' : 'Deathmatch'}</b>
              </div>
              {[...players]
                .sort((a, b) => b.kills - a.kills)
                .map((player) => {
                  const pct = Math.max(0, Math.min(1, player.shield / Math.max(1, player.maxShield)));
                  return (
                    <div key={player.id} className={`mp-row ${player.self ? 'is-self' : ''}`}>
                      <span className={`mp-avatar is-small team-${settings.mode === 'teams' ? player.team : 'solo'}`} aria-hidden>
                        {(player.name || 'P').slice(0, 1).toUpperCase()}
                      </span>
                      <span className="mp-row-name">
                        u/{player.name}
                        {player.self && <em>you</em>}
                        {settings.mode === 'teams' && (
                          <em className={`team-${player.team}`}>{teamLabel(player.team)}</em>
                        )}
                        {!player.alive && <em className="is-down">down</em>}
                      </span>
                      <span className="mp-row-hp">
                        <span className="mp-hp-track">
                          <i style={{ width: `${pct * 100}%` }} className={player.alive ? '' : 'is-down'} />
                        </span>
                        <b className={player.alive ? '' : 'is-down'}>
                          {player.alive ? `${player.shield}/${player.maxShield}` : 'respawning'}
                        </b>
                      </span>
                      <span className="mp-kills">
                        <b>{player.kills}</b> kills
                      </span>
                      <span className="mp-ping">
                        {player.self ? 'local' : `${player.ping || view?.ping || 0} ms`}
                      </span>
                    </div>
                  );
                })}
            </div>

            <div className="modal-actions mp-actions">
              <button className="btn-outline" onClick={onLeave}>
                Leave match
              </button>
              <button className="btn-launch" onClick={onDeploy} disabled={busy}>
                <b>Return to battle</b>
                <em>{map.name} · {settings.mode === 'teams' ? 'Teams' : 'Deathmatch'}</em>
              </button>
            </div>
            <p className="modal-foot">
              Listen-server P2P: your ship is predicted locally and remote ships are interpolated
              110 ms back for smooth flight.
            </p>
          </>
        )}
      </div>
    </div>
  );
}
