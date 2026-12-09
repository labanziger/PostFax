import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import app, {createVercelApp} from '../app.js';

async function listen(t, handler) {
  const server = http.createServer(handler);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return `http://127.0.0.1:${server.address().port}`;
}

function rawRequest(url, options, body) {
  return new Promise((resolve, reject) => {
    const request = http.request(url, options, async response => {
      try {
        const chunks = [];
        for await (const chunk of response) chunks.push(chunk);
        resolve({status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks).toString()});
      } catch (error) { reject(error); }
    });
    request.on('error', reject);
    request.end(body);
  });
}

test('Vercel-export serveert website en diepe links; ontbrekende backend blijft expliciet ongezond', async t => {
  assert.equal(typeof app, 'function');
  const base = await listen(t, createVercelApp({backendUrl: ''}));
  for (const route of ['/', '/printing-room', '/friends', '/account']) {
    const response = await fetch(base + route);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /<title>POSTFAX/);
    assert.match(response.headers.get('content-security-policy'), /default-src 'self'/);
  }
  const script = await fetch(base + '/app.js');
  assert.equal(script.status, 200);
  assert.match(await script.text(), /\/api\/session/);
  for (const route of ['/api/session', '/health', '/files/test.bin', '/firmware/test.bin']) {
    const response = await fetch(base + route);
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal((await response.json()).code, 'BACKEND_NOT_CONFIGURED');
  }
  assert.equal((await fetch(base + '/internal/local-diagnostics')).status, 404);
  assert.equal((await fetch(base + '/missing')).status, 404);
});

test('Gateway behoudt methode, CSRF, cookies, query en bytes zonder cache of operatorheaders', async t => {
  const bytes = Buffer.from([0, 255, 13, 10, 128, 42]);
  const backend = await listen(t, async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (req.url.startsWith('/files/') || req.url.startsWith('/firmware/')) {
      res.writeHead(200, {'content-type': 'application/octet-stream', 'content-length': bytes.length});
      res.end(bytes);
      return;
    }
    if (req.url === '/health') {
      res.writeHead(503, {'content-type': 'application/json'});
      res.end(JSON.stringify({ok: false, mqtt: false}));
      return;
    }
    res.writeHead(201, {
      'content-type': 'application/json',
      'cache-control': 'public, max-age=3600',
      'set-cookie': ['postfax.sid=abc; Path=/; HttpOnly; Secure; SameSite=Lax', 'other=xyz; Path=/; Secure'],
      connection: 'close, x-backend-only',
      'x-backend-only': 'remove-me',
    });
    res.end(JSON.stringify({method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString('base64')}));
  });
  const base = await listen(t, createVercelApp({backendUrl: backend, allowLocalBackend: true}));
  const body = JSON.stringify({text: 'Lieve vriend, café & papier!'});
  const response = await rawRequest(base + '/api/messages?x=a%2Fb&x=c', {
    method: 'POST',
    headers: {
      'content-type': 'application/json', origin: 'https://postfax.example',
      cookie: 'postfax.sid=abc', 'x-csrf-token': 'csrf-value',
      'x-postfax-operator': 'must-not-forward',
      'x-forwarded-for': '203.0.113.1', 'x-forwarded-proto': 'http',
      'x-forwarded-host': 'spoofed.example',
      connection: 'close, x-client-only', 'x-client-only': 'remove-me',
    },
  }, body);
  assert.equal(response.status, 201);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.headers['set-cookie'].length, 2);
  assert.match(response.headers['set-cookie'][0], /HttpOnly; Secure; SameSite=Lax/);
  assert.equal(response.headers['x-backend-only'], undefined);
  const echo = JSON.parse(response.body);
  assert.equal(echo.method, 'POST');
  assert.equal(echo.url, '/api/messages?x=a%2Fb&x=c');
  assert.equal(echo.body, Buffer.from(body).toString('base64'));
  assert.equal(echo.headers.origin, 'https://postfax.example');
  assert.equal(echo.headers.cookie, 'postfax.sid=abc');
  assert.equal(echo.headers['x-csrf-token'], 'csrf-value');
  assert.equal(echo.headers['x-forwarded-proto'], 'https');
  assert.equal(echo.headers['x-forwarded-host'], new URL(base).host);
  assert.equal(echo.headers['x-forwarded-for'], '203.0.113.1');
  assert.equal(echo.headers['x-postfax-gateway'], '1');
  assert.equal(echo.headers.host, new URL(backend).host);
  assert.equal(echo.headers['x-postfax-operator'], undefined);
  assert.equal(echo.headers['x-client-only'], undefined);
  for (const route of ['/files/fixture.bin?e=123&s=signature', '/firmware/fixture.bin?e=123&s=signature']) {
    const download = await fetch(base + route);
    assert.equal(download.status, 200);
    assert.equal(download.headers.get('content-length'), String(bytes.length));
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), bytes);
  }
  const health = await fetch(base + '/health');
  assert.equal(health.status, 503);
  assert.deepEqual(await health.json(), {ok: false, mqtt: false});
});

test('Gateway weigert onveilige/ongeldige origins en een lus; onbereikbare backend geeft 502', async t => {
  for (const backendUrl of ['not-a-url', 'http://example.test', 'https://user:password@example.test', 'https://example.test/path', 'https://example.test?query=1']) {
    const base = await listen(t, createVercelApp({backendUrl}));
    assert.equal((await fetch(base + '/api/session')).status, 503);
  }
  const loopApp = createVercelApp({backendUrl: 'https://loop.example'});
  const base = await listen(t, loopApp);
  const loop = await rawRequest(base + '/health', {headers: {host: 'loop.example'}});
  assert.equal(loop.status, 503);
  assert.equal(JSON.parse(loop.body).code, 'BACKEND_PROXY_LOOP');
  const aliasLoop = await fetch(base + '/health', {headers: {'x-postfax-gateway': '1'}});
  assert.equal(aliasLoop.status, 503);
  assert.equal((await aliasLoop.json()).code, 'BACKEND_PROXY_LOOP');
  const absolutePath = await rawRequest(base, {path: 'http://other.example/api/session'});
  assert.equal(absolutePath.status, 400);

  const closed = http.createServer();
  await new Promise(resolve => closed.listen(0, '127.0.0.1', resolve));
  const port = closed.address().port;
  await new Promise(resolve => closed.close(resolve));
  const unavailable = await listen(t, createVercelApp({backendUrl: `http://127.0.0.1:${port}`, allowLocalBackend: true}));
  const response = await fetch(unavailable + '/api/session');
  assert.equal(response.status, 502);
  assert.equal((await response.json()).code, 'BACKEND_UNAVAILABLE');
});

test('Gateway breekt een vastgelopen backend af', async t => {
  const backend = await listen(t, () => {});
  const base = await listen(t, createVercelApp({backendUrl: backend, allowLocalBackend: true, timeoutMs: 40}));
  const response = await fetch(base + '/api/session');
  assert.equal(response.status, 502);
  assert.equal((await response.json()).code, 'BACKEND_UNAVAILABLE');
});
