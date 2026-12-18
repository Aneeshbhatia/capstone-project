const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const createApp = require('../src/app');

test('health endpoints distinguish liveness from database readiness and set security headers', async () => {
  const server = http.createServer(createApp());
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const nativeFetch = global.fetch;
  global.fetch = (url, options) => (
    String(url).endsWith('/health') && String(url).startsWith('http://127.0.0.1:8000')
      ? Promise.resolve({ ok: true })
      : nativeFetch(url, options)
  );
  try {
    const live = await fetch(`http://127.0.0.1:${port}/health/live`);
    assert.equal(live.status, 200);
    assert.equal(live.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(live.headers.has('ratelimit-policy'));

    const readiness = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(readiness.status, 503);
    assert.deepEqual(await readiness.json(), {
      status: 'unavailable',
      dependencies: { mongodb: 'unavailable', forecast: 'ok' },
    });
  } finally {
    global.fetch = nativeFetch;
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
