import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type { DailyChallenge } from './game/daily';
import { canvasHasInk, composeDailyTrophy, type ComposedTrophy } from './dailyTrophy';
import {
  claimRedditIdentity,
  publishDailyTrophy,
  RedditIntegrationError,
  type TrophyShareResult,
} from './reddit';

type Phase = 'drawing' | 'ready' | 'sharing' | 'posted';
type Tool = 'brush' | 'eraser' | 'line';
type Stamp = 'star' | 'crown' | 'laurel' | 'orbit';

interface TrophyCanvasModalProps {
  open: boolean;
  challenge: DailyChallenge;
  score: number;
  pilotName: string;
  onClose: () => void;
}

const CANVAS_W = 960;
const CANVAS_H = 600;
const STAMPS: { id: Stamp; label: string }[] = [
  { id: 'star', label: 'Star' },
  { id: 'crown', label: 'Crown' },
  { id: 'laurel', label: 'Laurel' },
  { id: 'orbit', label: 'Orbit' },
];

/** Sello vectorial: los detalles del trofeo (estrella, corona, laurel, órbita). */
function drawStamp(
  ctx: CanvasRenderingContext2D,
  stamp: Stamp,
  x: number,
  y: number,
  size: number,
  color: string,
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = Math.max(2, size * 0.07);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  if (stamp === 'star') {
    ctx.beginPath();
    for (let i = 0; i < 10; i += 1) {
      const r = i % 2 === 0 ? size : size * 0.44;
      const a = -Math.PI / 2 + (i / 10) * Math.PI * 2;
      const px = Math.cos(a) * r;
      const py = Math.sin(a) * r;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
  } else if (stamp === 'crown') {
    ctx.beginPath();
    ctx.moveTo(-size, size * 0.55);
    ctx.lineTo(-size, -size * 0.15);
    ctx.lineTo(-size * 0.45, size * 0.22);
    ctx.lineTo(0, -size * 0.6);
    ctx.lineTo(size * 0.45, size * 0.22);
    ctx.lineTo(size, -size * 0.15);
    ctx.lineTo(size, size * 0.55);
    ctx.closePath();
    ctx.fill();
    ctx.fillRect(-size, size * 0.62, size * 2, size * 0.18);
  } else if (stamp === 'laurel') {
    ctx.beginPath();
    ctx.arc(0, size * 0.35, size, Math.PI * 1.12, Math.PI * 1.88);
    ctx.stroke();
    for (let i = 0; i < 5; i += 1) {
      const a = Math.PI * 1.12 + (i / 4) * Math.PI * 0.76;
      const px = Math.cos(a) * size;
      const py = size * 0.35 + Math.sin(a) * size;
      ctx.beginPath();
      ctx.ellipse(px, py, size * 0.19, size * 0.08, a + Math.PI / 2, 0, Math.PI * 2);
      ctx.fill();
    }
  } else {
    ctx.beginPath();
    ctx.ellipse(0, 0, size, size * 0.4, -0.35, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(size * 0.86, -size * 0.12, size * 0.12, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function errorMessage(error: unknown): string {
  if (error instanceof RedditIntegrationError) return error.message;
  if (error instanceof Error) return error.message;
  return 'Something interrupted the trophy. Please retry.';
}

/**
 * Editor de trofeo del Daily Game: canvas táctil/ratón, colores temáticos del
 * día, pincel, borrador, limpiar y composición final con el sello del jugador.
 */
export function TrophyCanvasModal({
  open,
  challenge,
  score,
  pilotName,
  onClose,
}: TrophyCanvasModalProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);
  const lastRef = useRef<{ x: number; y: number } | null>(null);
  /** Instantáneas para deshacer (máx. 16 pasos) y para previsualizar la línea. */
  const historyRef = useRef<ImageData[]>([]);
  const lineStartRef = useRef<{ x: number; y: number } | null>(null);
  const lineSnapshotRef = useRef<ImageData | null>(null);

  const [phase, setPhase] = useState<Phase>('drawing');
  const [tool, setTool] = useState<Tool>('brush');
  const [stamp, setStamp] = useState<Stamp | null>(null);
  const [color, setColor] = useState(challenge.accent);
  const [size, setSize] = useState(14);
  const [dirty, setDirty] = useState(false);
  const [composed, setComposed] = useState<ComposedTrophy | null>(null);
  const [share, setShare] = useState<TrophyShareResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [username, setUsername] = useState(pilotName || 'pilot');
  const [signedIn, setSignedIn] = useState(false);

  const resetCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    lineStartRef.current = null;
    lineSnapshotRef.current = null;
    setDirty(false);
  }, []);

  /** Guarda el lienzo antes de cada trazo: el deshacer es parte del kit básico. */
  const pushHistory = useCallback(() => {
    const ctx = canvasRef.current?.getContext('2d');
    if (!ctx) return;
    try {
      historyRef.current.push(ctx.getImageData(0, 0, CANVAS_W, CANVAS_H));
      if (historyRef.current.length > 16) historyRef.current.shift();
    } catch {
      /* sin espacio o canvas bloqueado: dibujar sigue funcionando */
    }
  }, []);

  const undo = useCallback(() => {
    const ctx = canvasRef.current?.getContext('2d');
    const previous = historyRef.current.pop();
    if (!ctx || !previous) return;
    ctx.putImageData(previous, 0, 0);
    setDirty(true);
  }, []);

  // Cada apertura empieza con un lienzo limpio y el usuario de Reddit al día.
  useEffect(() => {
    if (!open) return;
    setPhase('drawing');
    setTool('brush');
    setStamp(null);
    setColor(challenge.accent);
    setComposed(null);
    setShare(null);
    setError(null);
    setSignedIn(false);
    historyRef.current = [];
    resetCanvas();
  }, [open, challenge.accent, resetCanvas]);

  // La identidad se resuelve aparte: si llega después de abrir, nunca borra el dibujo.
  useEffect(() => {
    if (!open) return;
    setUsername(pilotName || 'pilot');
    let cancelled = false;
    void claimRedditIdentity()
      .then((identity) => {
        if (cancelled) return;
        setUsername(identity.username);
        setSignedIn(true);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [open, pilotName]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && phase !== 'sharing') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, phase, onClose]);

  if (!open) return null;

  const pointAt = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    return {
      x: ((event.clientX - rect.left) / rect.width) * canvas.width,
      y: ((event.clientY - rect.top) / rect.height) * canvas.height,
    };
  };

  const stroke = (from: { x: number; y: number }, to: { x: number; y: number }) => {
    const ctx = canvasRef.current?.getContext('2d');
    if (!ctx) return;
    ctx.save();
    ctx.globalCompositeOperation = tool === 'eraser' ? 'destination-out' : 'source-over';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = tool === 'eraser' ? size * 1.6 : size;
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
    ctx.restore();
    setDirty(true);
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (phase !== 'drawing') return;
    const point = pointAt(event);
    if (!point) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    pushHistory();
    const ctx = canvasRef.current?.getContext('2d');
    // Sello: una pulsación planta la figura y no encadena trazo.
    if (stamp && ctx) {
      drawStamp(ctx, stamp, point.x, point.y, size * 1.7, color);
      setDirty(true);
      return;
    }
    drawingRef.current = true;
    lastRef.current = point;
    lineStartRef.current = point;
    lineSnapshotRef.current = ctx
      ? ctx.getImageData(0, 0, CANVAS_W, CANVAS_H)
      : null;
    // Un clic sin arrastre también deja punto.
    stroke(point, point);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current || phase !== 'drawing') return;
    const point = pointAt(event);
    if (!point || !lastRef.current) return;
    event.preventDefault();
    const ctx = canvasRef.current?.getContext('2d');
    // Línea recta: cada movimiento repinta desde la instantánea del clic, así
    // se ve la línea final en vez de un rastro acumulado.
    if (tool === 'line' && ctx && lineStartRef.current && lineSnapshotRef.current) {
      ctx.putImageData(lineSnapshotRef.current, 0, 0);
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = size;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(lineStartRef.current.x, lineStartRef.current.y);
      ctx.lineTo(point.x, point.y);
      ctx.stroke();
      ctx.restore();
      setDirty(true);
      return;
    }
    stroke(lastRef.current, point);
    lastRef.current = point;
  };

  const endStroke = () => {
    drawingRef.current = false;
    lastRef.current = null;
    lineStartRef.current = null;
    lineSnapshotRef.current = null;
  };

  const compose = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    setError(null);
    if (!canvasHasInk(canvas)) {
      setError('Draw something first — the trophy cannot be empty.');
      return;
    }
    try {
      const result = composeDailyTrophy(canvas, {
        username,
        dateKey: challenge.dateKey,
        code: challenge.code,
        difficulty: challenge.difficulty.label,
        score,
        accent: challenge.accent,
        accent2: challenge.accent2,
        swatches: challenge.swatches,
      });
      setComposed(result);
      setPhase('ready');
    } catch (cause) {
      setError(errorMessage(cause));
    }
  };

  const post = async () => {
    if (!composed) return;
    setError(null);
    setPhase('sharing');
    try {
      const result = await publishDailyTrophy({
        dateKey: challenge.dateKey,
        seed: challenge.seed,
        code: challenge.code,
        difficulty: challenge.difficulty.label,
        score,
        image: composed.dataUrl,
      });
      setShare(result);
      setPhase('posted');
    } catch (cause) {
      setError(errorMessage(cause));
      setPhase('ready');
    }
  };

  const backToDrawing = () => {
    setComposed(null);
    setError(null);
    setPhase('drawing');
  };

  const fileName = `Space-Revolution-Daily-${challenge.dateKey}-${username}.png`;

  return (
    <div className="modal-overlay daily-trophy-overlay" onClick={() => phase !== 'sharing' && onClose()}>
      <div
        className="modal daily-trophy-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="daily-trophy-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="modal-head">
          <div>
            <p className="eyebrow">Daily trophy · {challenge.dateKey}</p>
            <h2 id="daily-trophy-title">Draw your trophy</h2>
            <p className="daily-trophy-sub">
              {challenge.difficulty.label} · seed #{challenge.code} · score {score.toLocaleString('en-US')}
            </p>
          </div>
          <button
            className="icon-btn"
            onClick={onClose}
            aria-label="Close trophy editor"
            disabled={phase === 'sharing'}
          >
            ×
          </button>
        </div>

        {phase === 'drawing' ? (
          <>
            <div className="daily-trophy-tools">
              <div className="daily-trophy-swatches" role="group" aria-label="Trophy colours">
                {challenge.swatches.map((swatch, index) => (
                  <button
                    key={`${swatch}-${index}`}
                    className={`daily-swatch ${color === swatch && tool === 'brush' ? 'is-active' : ''}`}
                    style={{ background: swatch }}
                    onClick={() => {
                      setColor(swatch);
                      setTool('brush');
                      setStamp(null);
                    }}
                    aria-label={`Colour ${swatch}`}
                    aria-pressed={color === swatch && tool === 'brush'}
                  />
                ))}
              </div>
              <div className="daily-trophy-brushes">
                <button
                  className={`daily-tool ${tool === 'brush' && !stamp ? 'is-active' : ''}`}
                  onClick={() => {
                    setTool('brush');
                    setStamp(null);
                  }}
                  aria-pressed={tool === 'brush' && !stamp}
                >
                  Brush
                </button>
                <button
                  className={`daily-tool ${tool === 'line' ? 'is-active' : ''}`}
                  onClick={() => {
                    setTool('line');
                    setStamp(null);
                  }}
                  aria-pressed={tool === 'line'}
                >
                  Line
                </button>
                <button
                  className={`daily-tool ${tool === 'eraser' ? 'is-active' : ''}`}
                  onClick={() => {
                    setTool('eraser');
                    setStamp(null);
                  }}
                  aria-pressed={tool === 'eraser'}
                >
                  Eraser
                </button>
                <label className="daily-brush-size">
                  <span>Size</span>
                  <input
                    type="range"
                    min="4"
                    max="48"
                    value={size}
                    onChange={(event) => setSize(Number(event.target.value))}
                  />
                  <b>{size}</b>
                </label>
                <button className="daily-tool" onClick={undo}>
                  Undo
                </button>
                <button
                  className="daily-tool"
                  onClick={() => {
                    pushHistory();
                    resetCanvas();
                  }}
                  disabled={!dirty}
                >
                  Clear
                </button>
              </div>
            </div>

            <div className="daily-trophy-stamps" role="group" aria-label="Trophy stamps">
              <span className="daily-stamps-label">Details</span>
              {STAMPS.map((item) => (
                <button
                  key={item.id}
                  className={`daily-tool ${stamp === item.id ? 'is-active' : ''}`}
                  onClick={() => setStamp((current) => (current === item.id ? null : item.id))}
                  aria-pressed={stamp === item.id}
                >
                  {item.label}
                </button>
              ))}
              <em className="daily-stamps-hint">Tap the canvas to place a detail</em>
            </div>

            <div className="daily-trophy-canvas-wrap">
              <canvas
                ref={canvasRef}
                className="daily-trophy-canvas"
                width={CANVAS_W}
                height={CANVAS_H}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={endStroke}
                onPointerCancel={endStroke}
                onPointerLeave={endStroke}
                onContextMenu={(event) => event.preventDefault()}
                aria-label="Draw your daily trophy"
              />
              <span className="daily-trophy-stamp">
                u/{username.replace(/^u\//i, '')} · {challenge.dateKey}
              </span>
            </div>

            <p className="daily-trophy-hint">
              {signedIn
                ? `Your callsign u/${username} and the daily stats are stamped when you compose.`
                : 'Reddit sign-in was not detected: the trophy will use your local callsign and can still be downloaded.'}
            </p>

            {error && (
              <div className="trophy-claim-error" role="alert">
                <span>{error}</span>
              </div>
            )}

            <div className="modal-actions">
              <button className="btn ghost" onClick={onClose}>
                Later
              </button>
              <button className="btn primary" onClick={compose}>
                Compose trophy
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="daily-trophy-preview">
              {composed && (
                <img src={composed.dataUrl} alt={`Daily trophy drawn by u/${username}`} />
              )}
            </div>

            {phase === 'posted' && share && (
              <div className="trophy-claim-success">
                {share.already ? (
                  <>
                    <b>This daily run was already registered.</b>{' '}
                  </>
                ) : (
                  <>
                    <b>Daily trophy posted.</b>{' '}
                  </>
                )}
                <a href={`https://www.reddit.com${share.permalink}`} target="_blank" rel="noreferrer">
                  Open your comment
                </a>
              </div>
            )}

            {error && (
              <div className="trophy-claim-error" role="alert">
                <span>{error}</span>
              </div>
            )}

            {phase !== 'posted' && (
              <p className="daily-trophy-hint">
                {phase === 'sharing'
                  ? 'Uploading the trophy and registering today’s run…'
                  : signedIn
                    ? 'Posting registers the run for today and shares your drawing on Reddit.'
                    : 'Posting needs the Reddit session; download the PNG and share it manually.'}
              </p>
            )}

            <div className="modal-actions">
              <button className="btn ghost" onClick={backToDrawing} disabled={phase === 'sharing'}>
                Edit
              </button>
              {composed && (
                <a className="btn ghost" href={composed.dataUrl} download={fileName}>
                  Download PNG
                </a>
              )}
              {phase !== 'posted' ? (
                <button className="btn primary" onClick={post} disabled={phase === 'sharing'}>
                  {phase === 'sharing' ? 'Posting…' : 'Post to Reddit'}
                </button>
              ) : (
                <button className="btn primary" onClick={onClose}>
                  Done
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
