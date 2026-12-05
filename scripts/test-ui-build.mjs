import { build } from 'esbuild';
import { createInstrumenter } from 'istanbul-lib-instrument';
import { readFile, mkdir, copyFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
const root = resolve(import.meta.dirname, '..');
const out = resolve(root, 'test-results/ui-build');
await mkdir(out, { recursive: true });
const instrumenter = createInstrumenter({ esModules: true, parserPlugins: ['typescript', 'jsx'] });
await build({
  absWorkingDir: root, entryPoints: { app: 'tests/browser/app.tsx', suite: 'tests/browser/suite.ts' },
  outdir: out, bundle: true, format: 'esm', target: 'es2022', jsx: 'automatic',
  alias: { '@decky/api': resolve(root, 'tests/browser/decky-api.ts'), '@decky/ui': resolve(root, 'tests/browser/decky-ui.tsx') },
  plugins: [{ name: 'production-coverage', setup(builder) {
    builder.onLoad({ filter: /\/src\/.*\.tsx?$/ }, async args => {
      if (args.path.includes('/src/locales/') || args.path.endsWith('.d.ts')) return;
      let source = await readFile(args.path, 'utf8');
      if (args.path.endsWith('/QamHardwareStage.tsx')) {
        const endpoint = '"http://127.0.0.1:1337/plugins/Power%20Timeline/dist"';
        if (source.split(endpoint).length !== 2) throw new Error('Review the Decky asset boundary before updating this fixture');
        source = source.replace(endpoint, '`${globalThis.location.origin}/plugins/Power%20Timeline/dist`');
      }
      return { contents: instrumenter.instrumentSync(source, args.path), loader: args.path.endsWith('.tsx') ? 'tsx' : 'ts', resolveDir: dirname(args.path) };
    });
  } }],
});
for (const name of ['runner.html', 'host.html']) await copyFile(resolve(root, 'tests/browser', name), resolve(out, name));
console.log('Browser fixture built: test-results/ui-build');
