import type { CSSProperties } from 'react';
import type { MissionIntro } from './game/meta';

/**
 * Hand-off into the first-person breach. The fighter is held in a time-stop with
 * no text on screen, then two full-screen bulkheads part and the sector's own
 * element — lava, sand, frost, acid, neon or dust — floods the frame before the
 * cut to the corridor. Each world gets its own silhouette and motion so the
 * transition reads as a place, not a template.
 */
interface ThemeSpec {
  label: string;
  accent: string;
  deep: string;
}

const THEMES: Record<string, ThemeSpec> = {
  asteroids: { label: 'Kepler Belt', accent: '#ff8a3d', deep: '#1a0d05' },
  city: { label: 'Neon Prime', accent: '#ff2d78', deep: '#140616' },
  ice: { label: 'Ice Rings', accent: '#9be7ff', deep: '#04141d' },
  lava: { label: 'Lava Falls', accent: '#ff5a00', deep: '#180502' },
  acid: { label: 'Acid Rivers', accent: '#9dff4d', deep: '#04150a' },
  ruins: { label: 'Oasis', accent: '#ffc46b', deep: '#160f06' },
};

export function MissionTransition({ intro }: { intro: MissionIntro }) {
  const theme = THEMES[intro.theme] ?? THEMES.asteroids;
  const door = intro.stage === 'door';
  const open = Math.max(0, Math.min(1, intro.progress));
  const vars = {
    '--mx-accent': theme.accent,
    '--mx-deep': theme.deep,
    '--mx-p': open.toFixed(4),
  } as CSSProperties;

  return (
    <div
      className={`mission-transition is-${intro.stage} theme-${intro.theme}`}
      style={vars}
      aria-hidden
    >
      <div className="mt-sky" />
      <div className="mt-atmo" />

      {door ? (
        <>
          <div className="mt-flood" />
          <div className="mt-glow" style={{ opacity: 0.25 + open * 0.75 }} />
          <div className="mt-doors">
            <div
              className="mt-leaf is-left"
              style={{ transform: `translate3d(${(-open * 101).toFixed(2)}%, 0, 0)` }}
            >
              <span className="mt-leaf-seam" />
              <span className="mt-leaf-hazard" />
              <span className="mt-leaf-rib is-a" />
              <span className="mt-leaf-rib is-b" />
            </div>
            <div
              className="mt-leaf is-right"
              style={{ transform: `translate3d(${(open * 101).toFixed(2)}%, 0, 0)` }}
            >
              <span className="mt-leaf-seam" />
              <span className="mt-leaf-hazard" />
              <span className="mt-leaf-rib is-a" />
              <span className="mt-leaf-rib is-b" />
            </div>
          </div>
          <div className="mt-flash" style={{ opacity: Math.max(0, (open - 0.74) / 0.26) }} />
          <div className="mt-hud">
            <span className="mt-tag">
              <i />{theme.label}
            </span>
            <span className="mt-meter">
              <i style={{ width: `${(open * 100).toFixed(1)}%` }} />
            </span>
          </div>
        </>
      ) : (
        <div className="mt-hold">
          <span className="mt-ripple" />
          <span className="mt-ripple is-b" />
          <span className="mt-ripple is-c" />
        </div>
      )}
    </div>
  );
}
