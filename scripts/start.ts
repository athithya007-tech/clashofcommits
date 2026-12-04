/**
 * npm start — production launcher for a single-port host (Render, Railway, a VPS).
 *
 *   1. Resets engine.db / mock.db so every boot starts from a clean demo.
 *   2. Starts scripts/guardian.ts, which runs the game (:4010) and the server (:4000) and restarts either
 *      with backoff; the server spawns the worker exactly as it does under `npm run demo`.
 *   3. Serves the built Studio (web/dist) on $PORT and proxies /api/* to the API,
 *      so the browser sees one origin, just like the Vite dev proxy.
 *
 * Uses Node built-ins only. Build the Studio first: `npm run build -w web`.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = join(ROOT, 'web', 'dist');
const PORT = Number(process.env.PORT ?? 8080);
const API_PORT = Number(process.env.API_PORT ?? 4000);
const MOCK_PORT = Number(process.env.MOCK_PORT ?? 4010);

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

const server = createServer((req, res) => {
  const url = req.url ?? '/';

  if (url.startsWith('/api/') || url === '/api') {
    const upstream = request(
      { host: '127.0.0.1', port: API_PORT, method: req.method, path: url, headers: { ...req.headers, host: `127.0.0.1:${API_PORT}` } },
      (up) => {
        res.writeHead(up.statusCode ?? 502, up.headers);
        up.pipe(res);
      },
    );
    upstream.on('error', () => {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'API_UNAVAILABLE' }));
    });
    req.on('close', () => {
      if (!res.writableEnded) upstream.destroy();
    });
    req.pipe(upstream);
    return;
  }

  // static file, else SPA fallback to index.html (client routes: /build, /runs, /runs/:id)
  let path: string;
  try {
    path = decodeURIComponent(url.split('?')[0] ?? '/');
  } catch {
    res.writeHead(400, { 'content-type': 'application/json', 'x-content-type-options': 'nosniff' });
    res.end(JSON.stringify({ error: 'INVALID_PATH' }));
    return;
  }
  const file = normalize(join(DIST, path));
  const inDist = file === DIST || file.startsWith(DIST + sep);
  const isFile = inDist && existsSync(file) && statSync(file).isFile();
  const target = isFile ? file : join(DIST, 'index.html');
  const hashed = isFile && path.startsWith('/assets/');
  res.writeHead(200, {
    'content-type': TYPES[extname(target)] ?? 'application/octet-stream',
    'cache-control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
  });
  createReadStream(target).pipe(res);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(JSON.stringify({ svc: 'start', pid: process.pid, port: PORT, api: API_PORT, mock: MOCK_PORT, msg: 'studio listening' }));
});

let stopping = false;
function shutdown(code: number) {
  if (stopping) return;
  stopping = true;
  server.close();
  for (const c of children) if (c.exitCode === null) c.kill('SIGTERM');
  setTimeout(() => process.exit(code), 1500).unref();
}
process.on('SIGTERM', () => shutdown(0));
process.on('SIGINT', () => shutdown(0));
