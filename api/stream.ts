import type { IncomingMessage, ServerResponse } from 'node:http';
import { AVAILABLE_PROVIDERS, extractEpisodeStream } from '../server/streamService.ts';

export const config = {
  maxDuration: 30,
};

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.end();
    return;
  }

  const requestUrl = new URL(req.url || '/', 'http://localhost');
  const title = requestUrl.searchParams.get('title') || undefined;
  const anilistId = requestUrl.searchParams.get('anilistId') || undefined;
  const provider = requestUrl.searchParams.get('provider') || undefined;
  const rawEpisode = requestUrl.searchParams.get('episode') || '1';
  const rawTrack = (requestUrl.searchParams.get('track') || 'sub').toLowerCase();

  const episode = Number.parseInt(rawEpisode, 10);
  if (!Number.isFinite(episode) || episode < 1 || episode > 5000) {
    sendJson(res, 400, {
      error: 'Invalid episode number',
      availableProviders: AVAILABLE_PROVIDERS,
    });
    return;
  }

  if ((!title || !title.trim()) && (!anilistId || !anilistId.trim())) {
    sendJson(res, 400, {
      error: 'Missing required query parameter: title or anilistId',
      availableProviders: AVAILABLE_PROVIDERS,
    });
    return;
  }

  try {
    const payload = await extractEpisodeStream({
      title,
      anilistId,
      episode,
      provider,
      subOrDub: rawTrack === 'dub' ? 'dub' : 'sub',
    });
    sendJson(res, 200, payload);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to extract stream';
    sendJson(res, 502, {
      error: message,
      availableProviders: AVAILABLE_PROVIDERS,
    });
  }
}
