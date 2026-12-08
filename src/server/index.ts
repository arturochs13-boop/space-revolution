import { serve } from '@hono/node-server';
import { createServer, getServerPort, context, media, reddit } from '@devvit/web/server';
import { redis } from '@devvit/redis';
import { Hono } from 'hono';
import { HANGAR_MAX_SHIPS, isHangarState, validateBlueprint } from '../shared/hangar';
import {
  TROPHY_TEMPLATES,
  TROPHY_VICTORY_COPY,
  isTrophyLevelId,
} from '../shared/trophy';

type ErrorResponse = { status: 'error'; message: string };

const MAX_IMAGE_BYTES = 18 * 1024 * 1024;
const DATA_URL = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;

const app = new Hono();

app.get('/api/identity', async (c) => {
  const { postId, subredditName } = context;
  if (!postId) {
    return c.json<ErrorResponse>(
      { status: 'error', message: 'This Space Revolution trophy needs an active Reddit post.' },
      400,
    );
  }

  const username = await reddit.getCurrentUsername();
  if (!username) {
    return c.json<ErrorResponse>(
      { status: 'error', message: 'Reddit did not return a signed-in account.' },
      401,
    );
  }

  return c.json({
    status: 'ok',
    username,
    postId,
    subredditName: subredditName ?? null,
  });
});

app.post('/api/trophy', async (c) => {
  const { postId } = context;
  if (!postId) {
    return c.json<ErrorResponse>(
      { status: 'error', message: 'No Reddit post is attached to this game session.' },
      400,
    );
  }

  let body: { levelId?: unknown; image?: unknown; username?: unknown };
  try {
    body = await c.req.json();
  } catch {
    return c.json<ErrorResponse>({ status: 'error', message: 'Invalid trophy payload.' }, 400);
  }

  const levelId = typeof body.levelId === 'string' ? body.levelId : '';
  const image = typeof body.image === 'string' ? body.image : '';
  if (!isTrophyLevelId(levelId)) {
    return c.json<ErrorResponse>({ status: 'error', message: 'Unknown sector for trophy.' }, 400);
  }
  if (!DATA_URL.test(image)) {
    return c.json<ErrorResponse>(
      { status: 'error', message: 'Trophy must be a PNG, JPEG or WEBP data URL.' },
      400,
    );
  }
  if (image.length > MAX_IMAGE_BYTES) {
    return c.json<ErrorResponse>({ status: 'error', message: 'Trophy image is too large.' }, 413);
  }

  const username = await reddit.getCurrentUsername();
  if (!username) {
    return c.json<ErrorResponse>({ status: 'error', message: 'Reddit session expired. Try again.' }, 401);
  }

  try {
    const uploaded = await media.upload({ url: image, type: 'image' });
    const level = TROPHY_TEMPLATES[levelId];
    const comment = await reddit.submitComment({
      id: postId,
      richtext: {
        document: [
          {
            e: 'par',
            c: [{ e: 'text', t: `${TROPHY_VICTORY_COPY} — ${level.label}` }],
          },
          {
            e: 'par',
            c: [{ e: 'text', t: `u/${username}` }],
          },
          {
            e: 'par',
            c: [{ e: 'img', mediaUrl: uploaded.mediaUrl, c: 'Space Revolution trophy' }],
          },
        ],
      },
    });

    return c.json({
      status: 'ok',
      commentId: comment.id,
      permalink: comment.permalink,
      mediaUrl: uploaded.mediaUrl,
    });
  } catch (error) {
    console.error('Trophy publish failed', error);
    return c.json<ErrorResponse>(
      { status: 'error', message: 'Reddit could not publish the trophy. Please retry.' },
      502,
    );
  }
});

/**
 * Custom hangar ships are stored per Reddit account, so a player finds the same
 * hull on every device. Keyed by username, never by a client-supplied id.
 */
function hangarKey(username: string): string {
  return `hangar:${username.toLowerCase()}`;
}

app.get('/api/hangar', async (c) => {
  const username = await reddit.getCurrentUsername();
  if (!username) {
    return c.json<ErrorResponse>({ status: 'error', message: 'Sign in to Reddit to load your hangar.' }, 401);
  }
  try {
    const raw = await redis.get(hangarKey(username));
    const state: unknown = raw ? JSON.parse(raw) : { ships: [], activeId: null };
    return c.json({
      status: 'ok',
      username,
      state: isHangarState(state) ? state : { ships: [], activeId: null },
    });
  } catch (error) {
    console.error('Hangar load failed', error);
    return c.json<ErrorResponse>({ status: 'error', message: 'Could not read your hangar.' }, 502);
  }
});

app.post('/api/hangar', async (c) => {
  const username = await reddit.getCurrentUsername();
  if (!username) {
    return c.json<ErrorResponse>({ status: 'error', message: 'Sign in to Reddit to save your hangar.' }, 401);
  }

  let body: { ships?: unknown; activeId?: unknown };
  try {
    body = await c.req.json();
  } catch {
    return c.json<ErrorResponse>({ status: 'error', message: 'Invalid hangar payload.' }, 400);
  }

  if (!Array.isArray(body.ships) || body.ships.length > HANGAR_MAX_SHIPS) {
    return c.json<ErrorResponse>({ status: 'error', message: 'Too many ships.' }, 400);
  }

  const ships = [];
  for (const candidate of body.ships) {
    const result = validateBlueprint(candidate);
    if (!result.ok) return c.json<ErrorResponse>({ status: 'error', message: result.error }, 400);
    ships.push({ ...result.blueprint, updatedAt: Date.now() });
  }

  const activeId =
    typeof body.activeId === 'string' && ships.some((ship) => ship.id === body.activeId)
      ? body.activeId
      : ships[0]?.id ?? null;

  const state = { ships, activeId };
  try {
    await redis.set(hangarKey(username), JSON.stringify(state));
    return c.json({ status: 'ok', state });
  } catch (error) {
    console.error('Hangar save failed', error);
    return c.json<ErrorResponse>({ status: 'error', message: 'Could not save your hangar.' }, 502);
  }
});

/** Clave UTC del día: la misma que calcula el Daily Game en el cliente. */
function utcDayKey(date: Date = new Date()): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Registro del reto diario: deduplica por cuenta + fecha y publica el trofeo. */
app.post('/api/daily/trophy', async (c) => {
  const { postId } = context;
  if (!postId) {
    return c.json<ErrorResponse>(
      { status: 'error', message: 'No Reddit post is attached to this daily run.' },
      400,
    );
  }

  let body: {
    dateKey?: unknown;
    seed?: unknown;
    code?: unknown;
    difficulty?: unknown;
    score?: unknown;
    image?: unknown;
  };
  try {
    body = await c.req.json();
  } catch {
    return c.json<ErrorResponse>({ status: 'error', message: 'Invalid daily trophy payload.' }, 400);
  }

  const dateKey = typeof body.dateKey === 'string' ? body.dateKey : '';
  const image = typeof body.image === 'string' ? body.image : '';
  const difficulty = typeof body.difficulty === 'string' ? body.difficulty.slice(0, 48) : 'Daily';
  const code = typeof body.code === 'string' ? body.code.slice(0, 12) : '';
  const seed = typeof body.seed === 'number' && Number.isFinite(body.seed) ? body.seed >>> 0 : 0;
  const score =
    typeof body.score === 'number' && Number.isFinite(body.score)
      ? Math.max(0, Math.min(99_999_999, Math.round(body.score)))
      : 0;

  if (dateKey !== utcDayKey()) {
    return c.json<ErrorResponse>(
      {
        status: 'error',
        message: 'This daily challenge is closed. The next one opens at 00:00 UTC.',
      },
      409,
    );
  }
  if (!DATA_URL.test(image)) {
    return c.json<ErrorResponse>(
      { status: 'error', message: 'The daily trophy must be a PNG, JPEG or WEBP data URL.' },
      400,
    );
  }
  if (image.length > MAX_IMAGE_BYTES) {
    return c.json<ErrorResponse>({ status: 'error', message: 'The daily trophy image is too large.' }, 413);
  }

  const username = await reddit.getCurrentUsername();
  if (!username) {
    return c.json<ErrorResponse>({ status: 'error', message: 'Reddit session expired. Try again.' }, 401);
  }

  const dailyKey = `daily:${username.toLowerCase()}:${dateKey}`;
  try {
    const existing = await redis.get(dailyKey);
    if (existing) {
      const saved = JSON.parse(existing) as { commentId?: string; permalink?: string; mediaUrl?: string };
      if (saved.permalink) {
        return c.json({
          status: 'ok',
          already: true,
          commentId: saved.commentId ?? '',
          permalink: saved.permalink,
          mediaUrl: saved.mediaUrl ?? '',
        });
      }
    }

    const uploaded = await media.upload({ url: image, type: 'image' });
    const comment = await reddit.submitComment({
      id: postId,
      richtext: {
        document: [
          {
            e: 'par',
            c: [{ e: 'text', t: `Space Revolution daily cleared — ${difficulty}` }],
          },
          {
            e: 'par',
            c: [
              {
                e: 'text',
                t: `u/${username} · ${dateKey} · seed #${code} · score ${score.toLocaleString('en-US')}`,
              },
            ],
          },
          {
            e: 'par',
            c: [{ e: 'img', mediaUrl: uploaded.mediaUrl, c: 'Daily trophy drawn by the pilot' }],
          },
        ],
      },
    });

    const receipt = {
      commentId: comment.id,
      permalink: comment.permalink,
      mediaUrl: uploaded.mediaUrl,
      seed,
      score,
      at: Date.now(),
    };
    await redis.set(dailyKey, JSON.stringify(receipt));

    return c.json({ status: 'ok', already: false, ...receipt });
  } catch (error) {
    console.error('Daily trophy publish failed', error);
    return c.json<ErrorResponse>(
      { status: 'error', message: 'Reddit could not register the daily run. Please retry.' },
      502,
    );
  }
});

app.post('/internal/triggers/on-app-install', async (c) => {
  try {
    const post = await reddit.submitCustomPost({ title: 'Space Revolution: Sector-X' });
    console.log('Space Revolution install post created', post.id, post.permalink);
    return c.json({ status: 'success', postId: post.id }, 200);
  } catch (error) {
    console.error('Space Revolution install post failed', error);
    return c.json({ status: 'error', message: 'Failed to create post' }, 400);
  }
});

app.post('/internal/menu/post-create', async (c) => {
  try {
    const post = await reddit.submitCustomPost({ title: 'Space Revolution: Sector-X' });
    return c.json({
      navigateTo: `https://reddit.com/r/${context.subredditName}/comments/${post.id}`,
    });
  } catch (error) {
    console.error('Space Revolution menu post failed', error);
    return c.json({ showToast: 'Failed to create Space Revolution post' }, 400);
  }
});

serve({
  fetch: app.fetch,
  createServer,
  port: getServerPort(),
});
