// Builds the Custom UI pages: static/<page>/src -> static/<page>/dist.
//   node scripts/build-ui.js            bundles for Forge
//   node scripts/build-ui.js --preview  bundles against a local stand-in for
//                                       @forge/bridge into .notes/preview/<page>,
//                                       so a page can be opened from disk.

import { build } from 'esbuild';
import { copyFile, mkdir, readdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const preview = process.argv.includes('--preview');
const pages = (await readdir(join(root, 'static'), { withFileTypes: true }))
  .filter((d) => d.isDirectory() && existsSync(join(root, 'static', d.name, 'src', 'main.js')))
  .map((d) => d.name);

const bridgeStub = {
  name: 'bridge-stub',
  setup(b) {
    b.onResolve({ filter: /^@forge\/bridge$/ }, () => ({ path: join(root, 'scripts', 'preview-bridge.js') }));
  },
};

for (const page of pages) {
  const src = join(root, 'static', page, 'src');
  const out = preview ? join(root, '.notes', 'preview', page) : join(root, 'static', page, 'dist');
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });
  await build({
    entryPoints: [join(src, 'main.js')],
    outfile: join(out, 'main.js'),
    bundle: true,
    format: 'iife',
    target: 'es2022',
    minify: !preview,
    legalComments: 'none',
    logLevel: 'warning',
    plugins: preview ? [bridgeStub] : [],
  });
  for (const f of await readdir(src)) {
    if (f.endsWith('.html') || f.endsWith('.css')) await copyFile(join(src, f), join(out, f));
  }
  console.log(`${page} -> ${out}`);
}
