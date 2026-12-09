import http from 'node:http';
import https from 'node:https';

const hopByHop = ['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade'];
function endToEndHeaders(headers) {
  const result = {...headers};
  const connectionHeaders = String(headers.connection || '').toLowerCase().split(',').map(name => name.trim());
  for (const name of [...hopByHop, ...connectionHeaders]) delete result[name];
  return result;
}

export function createBackendProxy({backendUrl = process.env.POSTFAX_BACKEND_URL, allowLocalBackend = false, timeoutMs = 25000} = {}) {
  let backend;
  try {
    if (backendUrl) {
      backend = new URL(backendUrl);
      const localHttp = allowLocalBackend && backend.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(backend.hostname);
      if ((!localHttp && backend.protocol !== 'https:') || backend.username || backend.password || backend.pathname !== '/' || backend.search || backend.hash) backend = undefined;
    }
  } catch { backend = undefined; }

  return (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!backend) {
      res.status(503).json({error: 'De PostFax-service is nog niet aangesloten. Probeer het later opnieuw.', code: 'BACKEND_NOT_CONFIGURED'});
      return;
    }
    if (req.get('x-postfax-gateway') || req.get('host')?.toLowerCase() === backend.host.toLowerCase()) {
      res.status(503).json({error: 'De PostFax-service is niet beschikbaar.', code: 'BACKEND_PROXY_LOOP'});
      return;
    }
    const headers = endToEndHeaders(req.headers);
    delete headers['x-postfax-operator'];
    delete headers.forwarded;
    delete headers['x-forwarded-port'];
    headers.host = backend.host;
    headers['x-forwarded-for'] = req.ip;
    headers['x-forwarded-host'] = req.get('host');
    headers['x-forwarded-proto'] = 'https';
    headers['x-postfax-gateway'] = '1';
    if (!req.originalUrl.startsWith('/')) {
      res.status(400).json({error: 'Ongeldige aanvraag.'});
      return;
    }
    // Keep the configured origin fixed, including for paths starting with //.
    const target = new URL(backend.origin + req.originalUrl);
    const transport = backend.protocol === 'https:' ? https : http;
    const upstream = transport.request(target, {method: req.method, headers}, response => {
      const responseHeaders = endToEndHeaders(response.headers);
      responseHeaders['cache-control'] = 'no-store';
      res.status(response.statusCode).set(responseHeaders);
      response.on('error', () => res.destroy());
      response.pipe(res);
    });
    upstream.setTimeout(timeoutMs, () => upstream.destroy(new Error('Backend timeout')));
    upstream.on('error', () => {
      if (res.destroyed) return;
      if (res.headersSent) { res.destroy(); return; }
      res.status(502).json({error: 'De PostFax-service is tijdelijk niet bereikbaar. Probeer het opnieuw.', code: 'BACKEND_UNAVAILABLE'});
    });
    req.on('aborted', () => upstream.destroy());
    req.on('error', () => upstream.destroy());
    res.on('close', () => { if (!res.writableFinished) upstream.destroy(); });
    req.pipe(upstream);
  };
}
