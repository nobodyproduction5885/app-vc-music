import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { startServer } from '../scripts/dev-server.mjs';
import { checkLocalServer, parsePortArguments } from '../scripts/check-local-server.mjs';

test('loopback smoke CLI requires one explicit valid port', () => {
  assert.equal(parsePortArguments(['--port', '5174']), 5174);
  for (const invalid of [[], ['--port', '0'], ['--port', '65536'],
    ['--port', '-1'], ['--port', '5174', '--host', '0.0.0.0'], ['--url', 'https://example.org']]) {
    assert.throws(() => parsePortArguments(invalid), /port/i);
  }
});

test('server smoke checks an isolated real app and leaves cleanup to its owner', async (t) => {
  const server = await startServer({ port: 0 });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const result = await checkLocalServer(server.address().port);
  assert.equal(result.status, 'PASS');
  assert.equal(result.service, 'app-vc-music');
  assert.equal(result.sourceFilesVerified, 3);
});

test('server smoke rejects an unrelated service', async (t) => {
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"status":"ok","service":"different-service"}');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await assert.rejects(() => checkLocalServer(server.address().port), /service identity/);
});

test('health smoke rejects stale editor source despite matching service identity', async (t) => {
  const server = await startServer({ port: 0 });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const request = async (url, options) => {
    if (url.endsWith('/src/ui/app.js')) {
      return new Response('stale editor source', {
        status: 200,
        headers: { 'content-type': 'text/javascript; charset=utf-8' },
      });
    }
    return fetch(url, options);
  };
  await assert.rejects(() => checkLocalServer(server.address().port, request), /source differs/);
});

test('server smoke rejects favicon failures rather than claiming clean resources', async (t) => {
  const server = await startServer({ port: 0 });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const request = async (url, options) => {
    if (url.endsWith('/favicon.ico')) {
      return new Response('missing', { status: 404, headers: { 'content-type': 'text/plain' } });
    }
    return fetch(url, options);
  };
  await assert.rejects(() => checkLocalServer(server.address().port, request), /favicon/);
});
