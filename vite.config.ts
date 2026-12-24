/// <reference types="vitest/config" />
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv, type Plugin } from 'vite';

const root = path.dirname(fileURLToPath(import.meta.url));
const repoName = process.env.GITHUB_REPOSITORY?.split('/').pop();
const base = process.env.VITE_BASE_PATH ?? (process.env.GITHUB_ACTIONS && repoName ? `/${repoName}/` : '/');
const dictRepo = process.env.GITHUB_REPOSITORY || 'darknessest/scrabble-mobile';
const DEV_DICT_PATH = '/dev-dicts';
const DEV_DICT_DIR = path.join(root, '.dev-assets', 'dicts');
const DICT_FILES = ['en.json.gz', 'ru.json.gz', 'ru-strict.json.gz'];

/** YYYYMMDD-HHMMSS-<short hash> of the last commit (UTC), or 'dev' outside a git checkout. */
function buildVersion(): string {
  try {
    const [ts, hash] = execSync('git log -1 --format=%ct\\ %h', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split(' ');
    const stamp = new Date(Number(ts) * 1000).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    return `${stamp}-${hash}`;
  } catch {
    return 'dev';
  }
}

/** Dev server only (not vitest): downloads the real dictionaries into .dev-assets once and serves them at /dev-dicts. */
function devDictionaries(): Plugin {
  return {
    name: 'dev-dictionaries',
    apply: (_config, { command, mode }) => command === 'serve' && mode !== 'test',
    async configureServer(server) {
      await fs.promises.mkdir(DEV_DICT_DIR, { recursive: true });
      for (const file of DICT_FILES) {
        const dest = path.join(DEV_DICT_DIR, file);
        if (fs.existsSync(dest)) continue;
        try {
          const res = await fetch(`https://raw.githubusercontent.com/${dictRepo}/assets/dicts/${file}`);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          await fs.promises.writeFile(`${dest}.part`, Buffer.from(await res.arrayBuffer()));
          await fs.promises.rename(`${dest}.part`, dest);
        } catch (err) {
          server.config.logger.warn(`[dev-dicts] ${file}: ${String(err)}`);
        }
      }
      server.middlewares.use(DEV_DICT_PATH, (req, res, next) => {
        const name = (req.url ?? '').split('?')[0].replace(/^\//, '');
        const file = path.join(DEV_DICT_DIR, name);
        if (!DICT_FILES.includes(name) || !fs.existsSync(file)) return next();
        res.setHeader('Content-Type', 'application/gzip');
        res.setHeader('Content-Length', fs.statSync(file).size); // drives the download progress bar
        fs.createReadStream(file).pipe(res);
      });
    },
  };
}

/** Public files the app never shows and the system reads only while the app is added to the Home Screen: not precached. */
const INSTALL_ONLY = /^splash\/|-512\.png$/;

/**
 * Build only: writes every emitted file (bundle, worker chunks, CSS, HTML, public files) into dist/sw.js, so the whole
 * app is precached on first load. The cache version also hashes the file contents, so any change to the output (even
 * under an unchanged commit version) is a new service worker with its own cache. Also pins the manifest id to the base
 * path: installed copies keep their identity and do not collide with other apps on the same GitHub Pages origin.
 */
function swPrecache(appVersion: string): Plugin {
  let outDir = '';
  let publicDir = '';
  return {
    name: 'sw-precache',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
      publicDir = config.publicDir;
    },
    writeBundle(_options, bundle) {
      const manifestPath = path.join(outDir, 'manifest.webmanifest');
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      fs.writeFileSync(manifestPath, JSON.stringify({ ...manifest, id: base }, null, 2));

      const publicFiles = publicDir ? fs.readdirSync(publicDir, { recursive: true, encoding: 'utf8' }) : [];
      const files = [...Object.keys(bundle), ...publicFiles]
        .map((f) => f.split(path.sep).join('/'))
        .filter((f) => f !== 'sw.js' && !INSTALL_ONLY.test(f) && !f.endsWith('.map') && !f.split('/').some((part) => part.startsWith('.')))
        .filter((f) => fs.statSync(path.join(outDir, f)).isFile())
        .sort();
      const hash = createHash('sha256');
      for (const f of files) hash.update(f).update(fs.readFileSync(path.join(outDir, f)));
      const version = `${appVersion}-${hash.digest('hex').slice(0, 8)}`;

      const swPath = path.join(outDir, 'sw.js');
      const marker = "const BUILD = { version: 'dev', files: [] };";
      const sw = fs.readFileSync(swPath, 'utf8');
      if (!sw.includes(marker)) throw new Error('sw-precache: BUILD marker not found in public/sw.js');
      fs.writeFileSync(swPath, sw.replace(marker, `const BUILD = ${JSON.stringify({ version, files })};`));
    },
  };
}

export default defineConfig(({ command, mode }) => {
  const version = buildVersion();
  const env = loadEnv(mode, root);
  return {
    base,
    define: {
      __APP_VERSION__: JSON.stringify(version),
      ...(process.env.GITHUB_REPOSITORY && {
        'import.meta.env.VITE_GITHUB_REPO': JSON.stringify(process.env.GITHUB_REPOSITORY),
      }),
      ...(command === 'serve' &&
        !env.VITE_DICT_BASE && { 'import.meta.env.VITE_DICT_BASE': JSON.stringify(DEV_DICT_PATH) }),
    },
    worker: { format: 'es' },
    // The QR libraries share a helper of 100 bytes. As a file of its own it is one more request that can fail, and Safari never asks
    // again for a file that failed under another one.
    build: { rollupOptions: { output: { experimentalMinChunkSize: 2000 } } },
    plugins: [devDictionaries(), swPrecache(version)],
    test: {
      environment: 'node',
      include: ['src/**/*.test.ts'],
      testTimeout: 20000,
    },
  };
});
