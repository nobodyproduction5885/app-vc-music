import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';

import { startServer } from '../scripts/dev-server.mjs';

function rawGet(base, path) {
  const url = new URL(base);
  return new Promise((resolve, reject) => {
    const client = request({ hostname: url.hostname, port: url.port, method: 'GET', path }, (response) => {
      response.resume();
      response.once('end', () => resolve(response.statusCode));
    });
    client.once('error', reject);
    client.end();
  });
}

test('loopback server enforces endpoint and security contract', async (t) => {
  const server = await startServer({ port: 0 });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const address = server.address();
  assert.equal(address.address, '127.0.0.1');
  const base = `http://127.0.0.1:${address.port}`;

  const root = await fetch(`${base}/`);
  assert.equal(root.status, 200);
  assert.match(root.headers.get('content-type'), /text\/html/);
  assert.match(root.headers.get('content-security-policy'), /default-src/);
  assert.match(root.headers.get('content-security-policy'), /style-src-attr 'unsafe-inline'/);

  const script = await fetch(`${base}/src/ui/app.js`);
  assert.equal(script.status, 200);
  assert.match(script.headers.get('content-type'), /javascript/);

  const versionLabScript = await fetch(`${base}/src/ui/versionLab.js`);
  assert.equal(versionLabScript.status, 200);
  assert.match(versionLabScript.headers.get('content-type'), /javascript/);

  for (const moduleName of ['actionCatalog', 'iconRegistry', 'iconControls', 'tooltipController']) {
    const moduleResponse = await fetch(`${base}/src/ui/${moduleName}.js`);
    assert.equal(moduleResponse.status, 200);
    assert.match(moduleResponse.headers.get('content-type'), /javascript/);
  }

  const versionLabStyles = await fetch(`${base}/version-lab.css`);
  assert.equal(versionLabStyles.status, 200);
  assert.match(versionLabStyles.headers.get('content-type'), /text\/css/);

  const head = await fetch(`${base}/`, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');

  const health = await fetch(`${base}/healthz`);
  assert.deepEqual(await health.json(), { status: 'ok', service: 'app-vc-music' });

  const icon = await fetch(`${base}/favicon.svg`);
  assert.equal(icon.status, 200);
  assert.match(icon.headers.get('content-type'), /image\/svg\+xml/);
  assert.match(await icon.text(), /<svg\b/);
  assert.match(root.headers.get('content-security-policy'), /img-src 'self'/);
  const legacyIcon = await fetch(`${base}/favicon.ico`, { redirect: 'manual' });
  assert.equal(legacyIcon.status, 302);
  assert.equal(legacyIcon.headers.get('location'), '/favicon.svg');
  const followedIcon = await fetch(`${base}/favicon.ico`);
  assert.equal(followedIcon.status, 200);
  assert.match(followedIcon.headers.get('content-type'), /image\/svg\+xml/);
  const headIcon = await fetch(`${base}/favicon.svg`, { method: 'HEAD' });
  assert.equal(headIcon.status, 200);
  assert.equal(await headIcon.text(), '');

  const unsupported = await fetch(`${base}/`, { method: 'POST' });
  assert.equal(unsupported.status, 405);
  assert.equal(unsupported.headers.get('allow'), 'GET, HEAD');

  for (const path of ['/%2e%2e/package.json', '/%252e%252e/package.json']) {
    assert.equal(await rawGet(base, path), 403);
  }

  const privateFile = await fetch(`${base}/package.json`);
  assert.equal(privateFile.status, 404);
});

test('server rejects non-loopback binding', async () => {
  await assert.rejects(() => startServer({ port: 0, host: '0.0.0.0' }), /only bind/);
});
