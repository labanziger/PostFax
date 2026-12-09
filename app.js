import express from 'express';
import helmet from 'helmet';
import { fileURLToPath } from 'node:url';
import { createBackendProxy } from './src/vercel-proxy.js';

// Vercel discovers this Express export. The persistent printer service keeps
// using src/server.js; it must not start inside a Vercel Function.
export function createVercelApp(options = {}) {
  const app = express();
  app.disable('x-powered-by');
  // Vercel overwrites X-Forwarded-For with the actual client address.
  app.set('trust proxy', 1);
  app.use(helmet({contentSecurityPolicy:{directives:{defaultSrc:["'self'"],scriptSrc:["'self'"],styleSrc:["'self'"],imgSrc:["'self'",'data:','blob:'],connectSrc:["'self'"],fontSrc:["'self'"]}}}));
  app.use(['/api', '/files', '/firmware', '/health'], createBackendProxy(options));

  // Vercel serves public/ from its CDN; these routes also support local checks.
  const publicDir = fileURLToPath(new URL('./public/', import.meta.url));
  app.use(express.static(publicDir));
  app.get(['/', '/printing-room', '/friends', '/dispatch', '/press', '/account', '/claim', '/simulator', '/admin'], (req, res) => {
    res.sendFile(fileURLToPath(new URL('./public/index.html', import.meta.url)));
  });
  app.use((req, res) => res.status(404).json({error: 'Pagina niet gevonden.'}));
  return app;
}

export default createVercelApp();
