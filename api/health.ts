import type { IncomingMessage, ServerResponse } from 'node:http';
import { AVAILABLE_PROVIDERS } from '../server/streamService.ts';

export default function handler(_req: IncomingMessage, res: ServerResponse): void {
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.end(JSON.stringify({ ok: true, providers: AVAILABLE_PROVIDERS }));
}
