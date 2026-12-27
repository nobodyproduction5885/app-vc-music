import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const loopbackHost = '127.0.0.1';

const contentTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
};

const securityHeaders = {
  'cache-control': 'no-store',
  'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  'cross-origin-opener-policy': 'same-origin',
  'permissions-policy': 'microphone=(self)',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
};

function respond(res, status, headers, body, headOnly = false) {
  res.writeHead(status, { ...securityHeaders, ...headers });
  res.end(headOnly ? undefined : body);
}

function resolvePublicFile(rawUrl) {
  const rawPath = String(rawUrl || '/').split(/[?#]/, 1)[0] || '/';
  if (/%(?:2e|2f|5c|25)/i.test(rawPath)) throw Object.assign(new Error('Encoded traversal rejected.'), { status: 403 });
  const parsed = new URL(rawUrl || '/', 'http://127.0.0.1');
  let pathname;
  try {
    pathname = decodeURIComponent(parsed.pathname);
  } catch {
    throw Object.assign(new Error('Malformed URL encoding.'), { status: 400 });
  }
  if (pathname.includes('\0') || pathname.includes('\\')) throw Object.assign(new Error('Invalid path.'), { status: 403 });
  const segments = pathname.split('/');
  if (segments.includes('..') || segments.includes('.')) throw Object.assign(new Error('Traversal rejected.'), { status: 403 });
  if (pathname === '/') pathname = '/index.html';
  const allowed = pathname === '/index.html'
    || pathname === '/favicon.svg'
    || pathname === '/styles.css'
    || pathname === '/version-lab.css'
    || /^\/src\/[a-zA-Z0-9._/-]+\.js$/.test(pathname);
  if (!allowed) throw Object.assign(new Error('Not found.'), { status: 404 });
  const filePath = resolve(root, `.${pathname}`);
  const relativePath = relative(root, filePath);
  const insideRoot = filePath === root || !relativePath.startsWith(`..${sep}`) && relativePath !== '..';
  if (!insideRoot) throw Object.assign(new Error('Traversal rejected.'), { status: 403 });
  return filePath;
}

export function createAppServer() {
  return createServer(async (req, res) => {
    const method = String(req.method || 'GET').toUpperCase();
    const headOnly = method === 'HEAD';
    if (method !== 'GET' && !headOnly) {
      respond(res, 405, { allow: 'GET, HEAD', 'content-type': 'text/plain; charset=utf-8' }, 'Method not allowed');
      return;
    }
    try {
      const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
      if (pathname === '/favicon.ico') {
        // Legacy/default favicon requests should resolve to the same explicit
        // allowlisted SVG instead of filling the browser console with 404s.
        respond(res, 302, { location: '/favicon.svg', 'content-type': 'text/plain; charset=utf-8' }, '', headOnly);
        return;
      }
      if (pathname === '/healthz') {
        respond(
          res,
          200,
          { 'content-type': 'application/json; charset=utf-8' },
          JSON.stringify({ status: 'ok', service: 'app-vc-music' }),
          headOnly,
        );
        return;
      }
      const filePath = resolvePublicFile(req.url);
      const info = await stat(filePath);
      if (!info.isFile()) throw Object.assign(new Error('Not found.'), { status: 404 });
      const body = headOnly ? undefined : await readFile(filePath);
      respond(
        res,
        200,
        {
          'content-type': contentTypes[extname(filePath)] || 'application/octet-stream',
          'content-length': String(info.size),
        },
        body,
        headOnly,
      );
    } catch (error) {
      const status = error.status || 404;
      respond(
        res,
        status,
        { 'content-type': 'text/plain; charset=utf-8' },
        status === 403 ? 'Forbidden' : status === 400 ? 'Bad request' : 'Not found',
        headOnly,
      );
    }
  });
}

export async function startServer({ port = Number(process.env.PORT || 5173), host = loopbackHost } = {}) {
  if (host !== loopbackHost) throw new Error('The development server may only bind to 127.0.0.1.');
  const server = createAppServer();
  await new Promise((resolvePromise, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolvePromise);
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const server = await startServer();
  const address = server.address();
  console.log(`app-vc-music running at http://${address.address}:${address.port}`);
}
