import type { DailyChallenge } from './game/daily';

interface DailyGamePanelProps {
  open: boolean;
  challenge: DailyChallenge;
  best: number;
  onClose: () => void;
  onLaunch: () => void;
}

function signedPct(value: number): string {
  const pct = Math.round((value - 1) * 100);
  return `${pct >= 0 ? '+' : ''}${pct}%`;
}

/** Briefing del reto diario: fecha, semilla, mundos mezclados y dificultad. */
export function DailyGamePanel({ open, challenge, best, onClose, onLaunch }: DailyGamePanelProps) {
  if (!open) return null;
  const { difficulty, level } = challenge;

  return (
    <div className="modal-overlay daily-panel-overlay" onClick={onClose}>
      <div
        className="modal daily-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="daily-panel-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="modal-head">
          <div>
            <p className="eyebrow">Daily Game · resets 00:00 UTC</p>
            <h2 id="daily-panel-title">{challenge.title}</h2>
            <p className="daily-panel-sub">{challenge.subtitle}</p>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close daily briefing">
            ×
          </button>
        </div>

        <div className="daily-worlds">
          {challenge.worlds.map((world) => (
            <div className="daily-world" key={world.name}>
              <span className="daily-world-art" style={{ backgroundImage: `url(${world.image})` }} />
              <span className="daily-world-copy">
                <em>Hybrid biome</em>
                <b>{world.name}</b>
              </span>
            </div>
          ))}
          <span className="daily-world-mix" aria-hidden>
            ×
          </span>
        </div>

        <div className="daily-panel-grid">
          <div>
            <span>Date</span>
            <b className="mono">{challenge.dateKey}</b>
          </div>
          <div>
            <span>Seed code</span>
            <b className="mono">#{challenge.code}</b>
          </div>
          <div>
            <span>Difficulty</span>
            <b style={{ color: difficulty.accent }}>
              {'▮'.repeat(difficulty.bars)} <em>{difficulty.label}</em>
            </b>
          </div>
          <div>
            <span>Your daily best</span>
            <b>{best.toLocaleString('en-US')}</b>
          </div>
        </div>

        <p className="daily-panel-tagline">{difficulty.tagline}</p>

        <div className="daily-modifiers">
          <div>
            <span>Lane speed</span>
            <b>{signedPct(level.speedScale ?? 1)}</b>
          </div>
          <div>
            <span>Hazard rate</span>
            <b>{signedPct(level.hazardScale ?? 1)}</b>
          </div>
          <div>
            <span>Obstacle density</span>
            <b>{signedPct(level.densityScale ?? 1)}</b>
          </div>
          <div>
            <span>Score multiplier</span>
            <b>×{(level.scoreScale ?? 1).toFixed(2)}</b>
          </div>
        </div>

        <div className="daily-panel-detail">
          <span>
            <em>Route</em>
            <b>{Math.round(level.railLength).toLocaleString('en-US')} m · {level.bosses.length} guardians</b>
          </span>
          <span>
            <em>Palette</em>
            <b className="daily-palette">
              {challenge.swatches.slice(0, 5).map((swatch, index) => (
                <i key={`${swatch}-${index}`} style={{ background: swatch }} />
              ))}
            </b>
          </span>
        </div>

        <p className="daily-panel-foot">
          Everyone plays this exact level today — the seed rebuilds the sky, hazards, palette and
          guardians. Complete it to draw and post your own trophy.
        </p>

        <div className="modal-actions">
          <button className="btn ghost" onClick={onClose}>
            Not now
          </button>
          <button className="btn primary" onClick={onLaunch}>
            Launch daily
          </button>
        </div>
      </div>
    </div>
  );
}
