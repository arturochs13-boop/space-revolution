import { isTrophyLevelId } from './shared/trophy';

export interface RedditIdentity {
  username: string;
  postId: string;
  subredditName: string | null;
}

export interface TrophyShareResult {
  commentId: string;
  permalink: string;
  mediaUrl: string;
  /** El reto ya estaba registrado para esta cuenta y fecha. */
  already?: boolean;
}

export interface DailyTrophyPayload {
  dateKey: string;
  seed: number;
  code: string;
  difficulty: string;
  score: number;
  image: string;
}

export class RedditIntegrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RedditIntegrationError';
  }
}

async function readJson<T>(response: Response): Promise<T> {
  const type = response.headers.get('content-type') ?? '';
  if (!type.includes('application/json')) {
    throw new RedditIntegrationError(
      'Reddit sign-in is only available when Space Revolution runs inside Reddit.',
    );
  }
  const payload = (await response.json()) as T & { message?: string };
  if (!response.ok) {
    throw new RedditIntegrationError(payload.message || 'Reddit request failed.');
  }
  return payload;
}

/** Authenticates through the Devvit session and returns the Reddit account. */
export async function claimRedditIdentity(): Promise<RedditIdentity> {
  const response = await fetch('/api/identity', {
    headers: { accept: 'application/json' },
    credentials: 'same-origin',
  });
  const data = await readJson<{ username?: string; postId?: string; subredditName?: string | null }>(
    response,
  );
  if (!data.username || !data.postId) {
    throw new RedditIntegrationError('Reddit did not return a complete session.');
  }
  return {
    username: data.username,
    postId: data.postId,
    subredditName: data.subredditName ?? null,
  };
}

/** Uploads the canvas trophy and comments it on the current Reddit post. */
export async function publishTrophy(
  levelId: string,
  image: string,
): Promise<TrophyShareResult> {
  if (!isTrophyLevelId(levelId)) {
    throw new RedditIntegrationError('Unknown sector for this trophy.');
  }
  if (!image.startsWith('data:image/')) {
    throw new RedditIntegrationError('The trophy image is not ready yet.');
  }
  const response = await fetch('/api/trophy', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({ levelId, image }),
  });
  const data = await readJson<{
    commentId?: string;
    permalink?: string;
    mediaUrl?: string;
  }>(response);
  if (!data.commentId || !data.permalink) {
    throw new RedditIntegrationError('Reddit posted the trophy without a comment reference.');
  }
  return {
    commentId: data.commentId,
    permalink: data.permalink,
    mediaUrl: data.mediaUrl ?? '',
  };
}

/**
 * Registra el reto diario en Devvit y publica el trofeo dibujado como
 * comentario. El servidor deduplica por cuenta + fecha, así que reintentar
 * tras un fallo de red devuelve el mismo comentario en vez de duplicarlo.
 */
export async function publishDailyTrophy(
  payload: DailyTrophyPayload,
): Promise<TrophyShareResult> {
  if (!payload.image.startsWith('data:image/')) {
    throw new RedditIntegrationError('The daily trophy image is not ready yet.');
  }
  // Una red colgada no debe dejar el modal bloqueado en "Posting…".
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 25_000);
  let response: Response;
  try {
    response = await fetch('/api/daily/trophy', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      credentials: 'same-origin',
      signal: controller.signal,
      body: JSON.stringify(payload),
    });
  } catch (error) {
    if (controller.signal.aborted) {
      throw new RedditIntegrationError('Reddit took too long to answer. Please retry.');
    }
    throw new RedditIntegrationError(
      error instanceof Error ? error.message : 'The daily trophy could not reach Reddit.',
    );
  } finally {
    clearTimeout(timeout);
  }
  const data = await readJson<{
    commentId?: string;
    permalink?: string;
    mediaUrl?: string;
    already?: boolean;
  }>(response);
  if (!data.commentId || !data.permalink) {
    throw new RedditIntegrationError('Reddit recorded the daily run without a comment reference.');
  }
  // Nota: el servidor deduplica por cuenta + fecha; reintentar es seguro.
  return {
    commentId: data.commentId,
    permalink: data.permalink,
    mediaUrl: data.mediaUrl ?? '',
    already: data.already === true,
  };
}
