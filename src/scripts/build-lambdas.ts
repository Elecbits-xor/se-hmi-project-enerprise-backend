import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

/**
 * CLI: bundle each Lambda handler under `src/lambdas/` into a deployable zip.
 *   npm run build:lambdas
 *
 * One self-contained ESM file per function — `dist-lambda/<name>/index.mjs`, zipped to
 * `dist-lambda/<name>.zip` — so the Lambda runs `index.handler` with no node_modules. Upload with
 *   aws lambda update-function-code --function-name <fn> --zip-file fileb://dist-lambda/<name>.zip
 *
 * Deliberately imports nothing from the app, so it runs without any environment variables.
 */

// Directory under src/lambdas/ → its handler. Add a line per new Lambda.
const LAMBDAS = ['notification-processor', 'notification-email'];

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const outRoot = resolve(root, 'dist-lambda');

rmSync(outRoot, { recursive: true, force: true });

for (const name of LAMBDAS) {
  const outDir = resolve(outRoot, name);
  await build({
    entryPoints: [resolve(root, 'src/lambdas', name, 'handler.ts')],
    outfile: resolve(outDir, 'index.mjs'),
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    sourcemap: 'inline',
    // pg's optional native binding is never installed; leave its require unresolved.
    external: ['pg-native'],
    // Bundled CommonJS dependencies call `require`, which an ESM file lacks — provide one.
    banner: {
      js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
    },
    logLevel: 'warning',
  });
  execFileSync('zip', [
    '-qj',
    resolve(outRoot, `${name}.zip`),
    resolve(outDir, 'index.mjs'),
  ]);
  console.log(`built dist-lambda/${name}.zip`);
}
