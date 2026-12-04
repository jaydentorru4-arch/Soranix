import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AVAILABLE_PROVIDERS, extractEpisodeStream } from './server/streamService.ts';
import { handleProxyRequest } from './server/proxyService.ts';
import { verifyStreamAccess } from './server/accessControl.ts';
import { handleShopCatalogRequest, handleShopMutationRequest } from './server/shopService.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT) || 3000;

async function startServer() {
  const app = express();
  app.disable('x-powered-by');

  app.use(express.json({ limit: '16kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, providers: AVAILABLE_PROVIDERS });
  });


  app.post('/api/watch-progress', async (req, res) => {
    try {
      const { recordPlaybackHeartbeat } = await import('./server/accessControl.ts');
      const episode = Number.parseInt(String(req.body?.episode || ''), 10);
      if (!Number.isFinite(episode) || episode < 1 || episode > 5000) {
        res.status(400).json({ error: 'Invalid episode number.' });
        return;
      }
      const result = await recordPlaybackHeartbeat(req, {
        title: typeof req.body?.title === 'string' ? req.body.title : undefined,
        anilistId: req.body?.anilistId == null ? undefined : String(req.body.anilistId),
        episode,
        playedSeconds: Number(req.body?.playedSeconds || 0),
      });
      res.status(result.allowed ? 200 : (result.code === 'DAILY_LIMIT_REACHED' ? 403 : 401)).json(result);
    } catch (error) {
      res.status(500).json({ error: error instanceof Error ? error.message : 'Playback progress failed.' });
    }
  });

  app.get('/api/stream', async (req, res) => {
    const title = typeof req.query.title === 'string' ? req.query.title : undefined;
    const anilistId = typeof req.query.anilistId === 'string' ? req.query.anilistId : undefined;
    const provider = typeof req.query.provider === 'string' ? req.query.provider : undefined;
    const rawEpisode = typeof req.query.episode === 'string' ? req.query.episode : '1';
    const rawTrack = typeof req.query.track === 'string' ? req.query.track.toLowerCase() : 'sub';

    const episode = Number.parseInt(rawEpisode, 10);
    if (!Number.isFinite(episode) || episode < 1 || episode > 5000) {
      res.status(400).json({
        error: 'Invalid episode number',
        availableProviders: AVAILABLE_PROVIDERS,
      });
      return;
    }

    if ((!title || !title.trim()) && (!anilistId || !anilistId.trim())) {
      res.status(400).json({
        error: 'Missing required query parameter: title or anilistId',
        availableProviders: AVAILABLE_PROVIDERS,
      });
      return;
    }

    try {
      const access = await verifyStreamAccess(req, { title, anilistId, episode });
      if (!access.allowed) {
        res.status(access.statusCode || 403).json({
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
      res.json(payload);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to extract stream';
      const code = (error as Error & { code?: string }).code;
      res.status(code === 'DAILY_LIMIT_REACHED' ? 403 : 502).json({
        error: message,
        ...(code ? { code } : {}),
        availableProviders: AVAILABLE_PROVIDERS,
      });
    }
  });

  app.options('/api/proxy', (req, res) => {
    void handleProxyRequest(req, res);
  });
  app.get('/api/proxy', (req, res) => {
    void handleProxyRequest(req, res);
  });

  app.options('/api/shop/catalog', (req, res) => {
    void handleShopCatalogRequest(req, res);
  });
  app.get('/api/shop/catalog', (req, res) => {
    void handleShopCatalogRequest(req, res);
  });

  app.options('/api/shop/purchase', (req, res) => {
    void handleShopMutationRequest(req, res, 'purchase');
  });
  app.post('/api/shop/purchase', (req, res) => {
    void handleShopMutationRequest(req, res, 'purchase');
  });

  app.options('/api/shop/equip', (req, res) => {
    void handleShopMutationRequest(req, res, 'equip');
  });
  app.post('/api/shop/equip', (req, res) => {
    void handleShopMutationRequest(req, res, 'equip');
  });

  const isProd = process.env.NODE_ENV === 'production';
  const distDir = path.resolve(__dirname, 'dist');

  if (!isProd || !fs.existsSync(distDir)) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const indexHtmlPath = path.join(distDir, 'index.html');
    app.use(express.static(distDir, {
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('.html')) {
          res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
          res.setHeader('Pragma', 'no-cache');
          res.setHeader('Expires', '0');
        } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
      },
    }));
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
      res.sendFile(indexHtmlPath);
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[Soranix] Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('[Soranix] Failed to start server:', err);
  process.exit(1);
});
