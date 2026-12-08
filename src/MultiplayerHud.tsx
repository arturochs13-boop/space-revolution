import { mpMapById } from './game/mpMaps';
import type { SessionView } from './net/session';

/**
 * Live scoreboard for an online match. Read-only and click-through, so it never
 * fights the pointer lock or the crosshair while the pilot is flying.
 */
export function MultiplayerHud({ view }: { view: SessionView }) {
  const map = mpMapById(view.settings.mapId);
  const teams = view.settings.mode === 'teams';
  const myTeam = view.players.find((p) => p.self)?.team;
  const players = [...view.players].sort((a, b) => b.kills - a.kills);
  const blue = view.players.filter((p) => p.team === 'blue').reduce((sum, p) => sum + p.kills, 0);
  const red = view.players.filter((p) => p.team === 'red').reduce((sum, p) => sum + p.kills, 0);

  return (
    <div className="mp-hud" aria-hidden>
      <div className="mp-hud-head">
        <span className="mp-hud-map">{map.name}</span>
        <em>{teams ? 'Teams' : 'Deathmatch'}</em>
      </div>
      {teams && (
        <div className="mp-hud-teams">
          <span className="team-blue">
            Blue <b>{blue}</b>
          </span>
          <span className="team-red">
            Red <b>{red}</b>
          </span>
        </div>
      )}
      <ul className="mp-hud-list">
        {players.map((player) => (
          <li
            key={player.id}
            className={[
              player.self ? 'is-self' : '',
              teams && !player.self && player.team === myTeam ? 'is-ally' : '',
            ]
              .filter(Boolean)
              .join(' ')}
          >
            <span className={`mp-hud-dot team-${teams ? player.team : 'solo'}`} />
            <span className="mp-hud-name">u/{player.name}</span>
            <b>{player.kills}</b>
            {!player.alive && <i>down</i>}
          </li>
        ))}
      </ul>
    </div>
  );
}
