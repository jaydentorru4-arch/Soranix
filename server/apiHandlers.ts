import type { IncomingMessage, ServerResponse } from 'node:http';
import { AVAILABLE_PROVIDERS, extractEpisodeStream } from './streamService.ts';
import { handleProxyRequest } from './proxyService.ts';
import { verifyStreamAccess, recordEpisodePlaybackUsage } from './accessControl.ts';
import { handleShopCatalogRequest, handleShopMutationRequest } from './shopService.ts';

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

export function healthHandler(_req: IncomingMessage, res: ServerResponse): void {
  sendJson(res, 200, { ok: true, providers: AVAILABLE_PROVIDERS });
}

export async function proxyHandler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  await handleProxyRequest(req, res);
}

export async function shopCatalogHandler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  await handleShopCatalogRequest(req, res);
}

export async function shopPurchaseHandler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  await handleShopMutationRequest(req, res, 'purchase');
}

export async function shopEquipHandler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  await handleShopMutationRequest(req, res, 'equip');
}

export async function streamHandler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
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
    const access = await verifyStreamAccess(req, { title, anilistId, episode });
    if (!access.allowed) {
      sendJson(res, access.statusCode || 403, {
        error: access.error || 'Access denied.',
        code: access.code || 'ACCESS_DENIED',
        availableProviders: AVAILABLE_PROVIDERS,
      });
      return;
    }

    const payload = await extractEpisodeStream({
      title,
      anilistId,
      episode,
      provider,
      subOrDub: rawTrack === 'dub' ? 'dub' : 'sub',
    });
    const dailyUsage = await recordEpisodePlaybackUsage(access);
    sendJson(res, 200, dailyUsage ? { ...payload, dailyUsage } : payload);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to extract stream';
    const code = (error as Error & { code?: string }).code;
    sendJson(res, code === 'DAILY_LIMIT_REACHED' ? 403 : 502, {
      error: message,
      ...(code ? { code } : {}),
      availableProviders: AVAILABLE_PROVIDERS,
    });
  }
}
