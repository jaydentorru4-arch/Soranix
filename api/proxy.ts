import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleProxyRequest } from '../server/proxyService.ts';

export const config = {
  maxDuration: 30,
};

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  await handleProxyRequest(req, res);
}
