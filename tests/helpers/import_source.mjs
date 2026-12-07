import { build } from 'esbuild';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const root = resolve(import.meta.dirname, '../..');
export async function importSource(name) {
  const out = resolve(root, 'test-results/unit-build', name.replace(/\W/g, '_') + '.mjs');
  await mkdir(resolve(root, 'test-results/unit-build'), { recursive: true });
  await build({ entryPoints: [resolve(root, 'src', name)], outfile: out, bundle: true, platform: 'node', format: 'esm', jsx: 'automatic', sourcemap: 'inline',
    external: ['react', 'react-dom/client', 'react-icons/fa', 'effect'],
    alias: { '@decky/api': resolve(root, 'tests/browser/decky-api.ts'), '@decky/ui': resolve(root, 'tests/browser/decky-ui.tsx') } });
  return import(pathToFileURL(out).href);
}
