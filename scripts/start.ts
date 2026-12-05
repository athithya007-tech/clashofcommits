/**
 * npm start — production launcher for a single-port host (Render, Railway, a VPS).
 *
 *   1. Resets engine.db / mock.db so every boot starts from a clean demo.
 *   2. Starts scripts/guardian.ts, which runs the game (:4010) and the server (:4000) and restarts either
 *      with backoff; the server spawns the worker exactly as it does under `npm run demo`.
 *   3. Serves the built Studio (web/dist) on $PORT and proxies /api/* to the API,
 *      so the browser sees one origin, just like the Vite dev proxy.
 *
 * This port is public, so the proxy is the trust boundary:
 *   - a state-changing /api request whose Origin is not this host is refused (cross-site request forgery);
 *   - routes that kill processes, wipe data or inject faults answer 403 unless DEMO_CONTROLS=public,
 *     which a hosted demo opts into on purpose; the API still rate-limits them;
 *   - every static response carries a strict Content-Security-Policy.
 *
 * Uses Node built-ins only. Build the Studio first: `npm run build -w web`.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createReadStream, existsSync, readdirSync } from 'node:fs';
import { createServer, request, type IncomingHttpHeaders } from 'node:http';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = join(ROOT, 'web', 'dist');
const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
/** Same sensitive route list as server/src/security.ts plus alert webhook configuration. */
export const DESTRUCTIVE_ROUTE = /^\/api\/(server\/kill|worker\/(kill|stop)|demo\/reset|game\/(reset|restart-app|chaos)|judge|chaos\/|settings\/alerts)/;
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  // React Flow sets node positioning (transform, width, height) inline on DOM nodes at runtime.
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');
export const SECURITY_HEADERS = {
  'content-security-policy': CSP,
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
} as const;

/** Returns an error code when the public proxy must not forward this /api request. */
export function refuseApi(
  method: string,
  path: string,
  origin: string | undefined,
  host: string | undefined,
  demoControlsPublic = process.env.DEMO_CONTROLS === 'public',
): string | null {
  if (!MUTATING.has(method)) return null;
  if (origin !== undefined) {
    let originHost: string;
    try {
      originHost = new URL(origin).host;
    } catch {
      return 'FORBIDDEN_ORIGIN';
    }
    if (originHost !== host) return 'FORBIDDEN_ORIGIN';
  }
  if (!demoControlsPublic && DESTRUCTIVE_ROUTE.test(path)) return 'DEMO_CONTROLS_DISABLED';
  return null;
}

/** Build upstream loopback proxy headers: strip browser Origin and forward client IP. */
export function buildProxyHeaders(
  incomingHeaders: IncomingHttpHeaders,
  remoteAddress: string | undefined,
  apiPort: number,
): IncomingHttpHeaders {
  const { origin: _origin, ...headers } = incomingHeaders;
  const existingXff = typeof headers['x-forwarded-for'] === 'string' ? headers['x-forwarded-for'] : undefined;
  const xff = remoteAddress ? (existingXff ? `${existingXff}, ${remoteAddress}` : remoteAddress) : existingXff;
  return {
    ...headers,
    ...(xff ? { 'x-forwarded-for': xff } : {}),
    host: `127.0.0.1:${apiPort}`,
  };
}

/** Every file in web/dist keyed by its URL path, built once at boot: the bundle is immutable while serving. */
function indexStatic(dir: string, prefix = ''): Map<string, string> {
  const files = new Map<string, string>();
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, e.name);
    const urlPath = `${prefix}/${e.name}`;
    if (e.isDirectory()) for (const [k, v] of indexStatic(abs, urlPath)) files.set(k, v);
    else if (e.isFile()) files.set(urlPath, abs);
  }
  return files;
}

function startPublicServer(): void {
  const PORT = Number(process.env.PORT ?? 8080);
  const API_PORT = Number(process.env.API_PORT ?? 4000);
  const MOCK_PORT = Number(process.env.MOCK_PORT ?? 4010);
  const DEMO_CONTROLS_PUBLIC = process.env.DEMO_CONTROLS === 'public';

  if (!existsSync(join(DIST, 'index.html'))) {
    console.error('start: web/dist is missing. Run `npm run build -w web` first.');
    process.exit(1);
  }

  const tsx = (script: string) => [process.execPath, ['--import', 'tsx', join(ROOT, script)]] as const;
  const env = { ...process.env, API_PORT: String(API_PORT), MOCK_PORT: String(MOCK_PORT), MOCK_URL: `http://127.0.0.1:${MOCK_PORT}` };

  // 1. clean demo state on every boot
  const [node, resetArgs] = tsx('scripts/reset.ts');
  const reset = spawnSync(node, resetArgs, { stdio: 'inherit', env, cwd: ROOT });
  if (reset.status !== 0) process.exit(reset.status ?? 1);

  // 2. guardian (§7.10): spawns + restarts the game and the server; the server supervises the worker
  const children: ChildProcess[] = [];
  let stopping = false;
  function shutdown(code: number) {
    if (stopping) return;
    stopping = true;
    server.close();
    for (const c of children) if (c.exitCode === null) c.kill('SIGTERM');
    setTimeout(() => process.exit(code), 1500).unref();
  }

  function run(name: string, script: string) {
    const [cmd, args] = tsx(script);
    const child = spawn(cmd, args, { stdio: 'inherit', env, cwd: ROOT, shell: false });
    child.on('exit', (code, signal) => {
      console.error(JSON.stringify({ svc: 'start', msg: `${name} exited`, code, signal }));
      shutdown(1);
    });
    children.push(child);
  }
  run('guardian', 'scripts/guardian.ts');

  // 3. static Studio + /api proxy on one port
  const TYPES: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.woff2': 'font/woff2',
    '.json': 'application/json',
    '.ico': 'image/x-icon',
  };
  const STATIC_FILES = indexStatic(DIST);
  const INDEX_HTML = join(DIST, 'index.html');

  const server = createServer((req, res) => {
    const url = req.url ?? '/';

    if (url.startsWith('/api/') || url === '/api') {
      const refusal = refuseApi(
        req.method ?? 'GET',
        url.split('?')[0] ?? url,
        req.headers.origin,
        req.headers.host,
        DEMO_CONTROLS_PUBLIC,
      );
      if (refusal) {
        req.resume();
        res.writeHead(403, { 'content-type': 'application/json', ...SECURITY_HEADERS });
        res.end(JSON.stringify({ error: { code: refusal, message: 'request refused by the public proxy' } }));
        return;
      }
      const upstream = request(
        {
          host: '127.0.0.1',
          port: API_PORT,
          method: req.method,
          path: url,
          headers: buildProxyHeaders(req.headers, req.socket.remoteAddress, API_PORT),
        },
        (up) => {
          res.writeHead(up.statusCode ?? 502, up.headers);
          up.pipe(res);
        },
      );
      upstream.on('error', () => {
        if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json', ...SECURITY_HEADERS });
        res.end(JSON.stringify({ error: 'API_UNAVAILABLE' }));
      });
      res.on('close', () => {
        if (!res.writableFinished) upstream.destroy();
      });
      req.pipe(upstream);
      return;
    }

    let path: string;
    try {
      path = decodeURIComponent(url.split('?')[0] ?? '/');
    } catch {
      res.writeHead(400, { 'content-type': 'application/json', ...SECURITY_HEADERS });
      res.end(JSON.stringify({ error: 'INVALID_PATH' }));
      return;
    }
    const file = STATIC_FILES.get(path);
    const target = file ?? INDEX_HTML;
    const hashed = file !== undefined && path.startsWith('/assets/');
    res.writeHead(200, {
      'content-type': TYPES[extname(target)] ?? 'application/octet-stream',
      'cache-control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
      ...SECURITY_HEADERS,
    });
    createReadStream(target).pipe(res);
  });

  server.listen(PORT, '0.0.0.0', () => {
    console.log(JSON.stringify({ svc: 'start', pid: process.pid, port: PORT, api: API_PORT, mock: MOCK_PORT, msg: 'studio listening' }));
  });

  process.on('SIGTERM', () => shutdown(0));
  process.on('SIGINT', () => shutdown(0));
}

const isDirectRun = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isDirectRun) {
  startPublicServer();
}
