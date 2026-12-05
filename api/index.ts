import type { IncomingMessage, ServerResponse } from 'node:http';
import { createExpressApp } from '../server.js';

const appPromise = createExpressApp({ attachVite: false });

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const app = await appPromise;
  app(req as Parameters<typeof app>[0], res as Parameters<typeof app>[1]);
}
