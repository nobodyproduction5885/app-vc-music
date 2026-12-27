import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Selected implementation assets must match the checked-out candidate bytes.
// This is not a substitute for verifying the entire Git HEAD or Edge behavior.
const sourceFiles = Object.freeze([
  { path: '/src/ui/app.js', file: new URL('../src/ui/app.js', import.meta.url) },
  { path: '/src/audio/waveformEnvelope.js', file: new URL('../src/audio/waveformEnvelope.js', import.meta.url) },
  { path: '/src/ui/timelineViewport.js', file: new URL('../src/ui/timelineViewport.js', import.meta.url) },
]);

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

export function parsePortArguments(args) {
  if (args.length !== 2 || args[0] !== '--port' || !/^\d+$/.test(args[1])) {
    throw new Error('Specify one explicit loopback port: --port <port>');
  }
  const port = Number(args[1]);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error('Port must be an integer from 1 through 65535.');
  }
  return port;
}

export async function checkLocalServer(port, request = fetch) {
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error('A valid explicit loopback port is required.');
  }
  const base = 'http://127.0.0.1:' + port;
  const options = { signal: AbortSignal.timeout(5000), cache: 'no-store' };
  const health = await request(base + '/healthz', options);
  if (health.status !== 200 || !/application\/json/.test(health.headers.get('content-type') || '')) {
    throw new Error('The loopback server did not return the expected health response.');
  }
  const payload = await health.json();
  if (payload?.status !== 'ok' || payload?.service !== 'app-vc-music') {
    throw new Error('The loopback health service identity was unexpected.');
  }
  const page = await request(base + '/', options);
  if (page.status !== 200 || !/text\/html/.test(page.headers.get('content-type') || '')
      || !/default-src 'self'/.test(page.headers.get('content-security-policy') || '')) {
    throw new Error('The loopback application shell or CSP failed the smoke check.');
  }
  if (!(await page.text()).includes('id="app"')) {
    throw new Error('The expected VC Music application root is missing.');
  }
  const icon = await request(base + '/favicon.ico', options);
  if (icon.status !== 200 || !/image\/svg\+xml/.test(icon.headers.get('content-type') || '')
      || !(await icon.text()).includes('<svg')) {
    throw new Error('The VC Music favicon did not resolve successfully.');
  }

  for (const item of sourceFiles) {
    const expected = await readFile(item.file);
    const response = await request(base + item.path, options);
    if (response.status !== 200 || !/javascript/.test(response.headers.get('content-type') || '')) {
      throw new Error('Required editor source could not be fetched from the loopback service.');
    }
    const actual = Buffer.from(await response.arrayBuffer());
    if (actual.length !== expected.length || sha256(actual) !== sha256(expected)) {
      throw new Error('Loopback server source differs from the selected local checkout.');
    }
  }

  return Object.freeze({
    status: 'PASS', service: payload.service, port, origin: base, sourceFilesVerified: sourceFiles.length,
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const result = await checkLocalServer(parsePortArguments(process.argv.slice(2)));
    console.log('VCMUSIC_LOOPBACK_HEALTH=' + result.status + ' port=' + result.port
      + ' service=' + result.service + ' sourceFiles=' + result.sourceFilesVerified);
  } catch (error) {
    console.error('VCMUSIC_LOOPBACK_HEALTH=FAIL reason=' + error.message);
    process.exitCode = 1;
  }
}
