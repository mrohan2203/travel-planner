/**
 * Lays out the finished app the way Vercel takes it: web pages as static files
 * and the server as one function. Run after `vite build`, or both with
 * `npm run build:vercel`. https://vercel.com/docs/build-output-api
 */
import { cpSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { build } from 'esbuild';

const out = '.vercel/output';
const fn = `${out}/functions/api.func`;
rmSync(out, { recursive: true, force: true });
mkdirSync(fn, { recursive: true });
cpSync('dist', `${out}/static`, { recursive: true });

await build({
  entryPoints: ['server/src/vercel.ts'], outfile: `${fn}/index.mjs`,
  bundle: true, platform: 'node', target: 'node24', format: 'esm', minifySyntax: true, legalComments: 'linked',
  // Express and nodemailer are CommonJS, and ask for Node's own modules with require.
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
});
// The server reads its data files from beside its own code.
const data = 'server/src/data';
for (const name of readdirSync(data)) if (name.endsWith('.json')) cpSync(`${data}/${name}`, `${fn}/${name}`);

const json = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
json(`${fn}/.vc-config.json`, { runtime: 'nodejs24.x', handler: 'index.mjs', launcherType: 'Nodejs', shouldAddHelpers: false, maxDuration: 60, regions: ['iad1'] });
json(`${out}/config.json`, {
  version: 3,
  routes: [
    // The same headers as in server/src/app.ts, which does not see the web pages here.
    { src: '/.*', headers: { 'Content-Security-Policy': "frame-ancestors 'none'", 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin' }, continue: true },
    { src: '/assets/.*', headers: { 'Cache-Control': 'public, max-age=31536000, immutable' }, continue: true },
    { src: '/api(?:/.*)?', dest: '/api' },
    { handle: 'filesystem' },
  ],
  // Tracked flight prices, once a day. Vercel sends CRON_SECRET along, and without that setting nothing answers there.
  crons: [{ path: '/api/cron/prices', schedule: '0 9 * * *' }],
});
