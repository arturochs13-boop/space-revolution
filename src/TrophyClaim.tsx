import { useEffect, useState } from 'react';
import {
  claimRedditIdentity,
  publishTrophy,
  RedditIntegrationError,
  type RedditIdentity,
  type TrophyShareResult,
} from './reddit';
import { TROPHY_VICTORY_COPY } from './shared/trophy';
import { renderTrophy } from './trophy';

type Phase = 'idle' | 'authorizing' | 'rendering' | 'ready' | 'sharing' | 'posted' | 'error';

interface TrophyClaimProps {
  levelId: string;
  levelName: string;
  shipName: string;
  seed: number;
  score: number;
}

function errorMessage(error: unknown): string {
  if (error instanceof RedditIntegrationError) return error.message;
  if (error instanceof Error) return error.message;
  return 'Something interrupted the trophy. Please retry.';
}

export function TrophyClaim({ levelId, levelName, shipName, seed, score }: TrophyClaimProps) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [identity, setIdentity] = useState<RedditIdentity | null>(null);
  const [trophy, setTrophy] = useState<string | null>(null);
  const [share, setShare] = useState<TrophyShareResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setPhase('idle');
    setIdentity(null);
    setTrophy(null);
    setShare(null);
    setError(null);
  }, [levelId]);

  const claim = async () => {
    setError(null);
    setShare(null);
    setPhase('authorizing');
    try {
      const session = await claimRedditIdentity();
      setIdentity(session);
      setPhase('rendering');
      const rendered = await renderTrophy(levelId, session.username, seed, score);
      setTrophy(rendered.dataUrl);
      setPhase('ready');
    } catch (cause) {
      setIdentity(null);
      setTrophy(null);
      setError(errorMessage(cause));
      setPhase('error');
    }
  };

  const publish = async () => {
    if (!trophy) return;
    setError(null);
    setPhase('sharing');
    try {
      const result = await publishTrophy(levelId, trophy);
      setShare(result);
      setPhase('posted');
    } catch (cause) {
      setError(errorMessage(cause));
      setPhase('error');
    }
  };

  const busy = phase === 'authorizing' || phase === 'rendering' || phase === 'sharing';
  const fileName = `Space-Revolution-${levelId}-${identity?.username ?? 'trophy'}.jpg`;

  return (
    <section className={`trophy-claim is-${phase}`} aria-live="polite">
      <div className="trophy-claim-head">
        <div>
          <p className="eyebrow">Reddit trophy · {levelName}</p>
          <p className="trophy-claim-copy">{TROPHY_VICTORY_COPY}</p>
          <span className="trophy-claim-sub">
            {identity
              ? `Signed in as u/${identity.username}`
              : `Stamp u/you on the ${levelName} trophy and post it below.`}
          </span>
        </div>
        {phase === 'idle' && (
          <button className="btn primary trophy-claim-cta" onClick={claim}>
            Claim trophy
          </button>
        )}
      </div>

      {busy && (
        <p className="trophy-claim-status">
          {phase === 'authorizing'
            ? 'Checking your Reddit session…'
            : phase === 'rendering'
              ? 'Painting your callsign on the trophy…'
              : 'Uploading the trophy and posting your comment…'}
        </p>
      )}

      {trophy && (
        <div className="trophy-preview">
          <img src={trophy} alt={`${levelName} trophy claimed by u/${identity?.username ?? 'pilot'}`} />
        </div>
      )}

      {phase === 'ready' && trophy && (
        <div className="trophy-claim-actions">
          <a className="btn ghost" href={trophy} download={fileName}>
            Download JPG
          </a>
          <button className="btn primary" onClick={publish}>
            Post to Reddit
          </button>
        </div>
      )}

      {phase === 'posted' && share && (
        <div className="trophy-claim-success">
          <b>Trophy posted.</b>{' '}
          <a
            href={`https://www.reddit.com${share.permalink}`}
            target="_blank"
            rel="noreferrer"
          >
            Open your comment
          </a>
        </div>
      )}

      {error && (
        <div className="trophy-claim-error" role="alert">
          <span>{error}</span>
          <button
            className="btn ghost"
            onClick={trophy ? publish : claim}
            disabled={busy}
          >
            {trophy ? 'Retry post' : 'Retry'}
          </button>
        </div>
      )}

      {phase === 'idle' && (
        <p className="trophy-claim-foot">
          Reddit verifies your account automatically · {shipName} · image hosted by Reddit
        </p>
      )}
    </section>
  );
}
