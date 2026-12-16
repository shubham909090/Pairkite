// Bundles main, preload and renderer with esbuild and copies static files into dist/.
import { build } from 'esbuild';
import { cpSync, mkdirSync, rmSync } from 'node:fs';

const production = process.env.NODE_ENV === 'production' || process.argv.includes('--production');
rmSync('dist', { recursive: true, force: true });
mkdirSync('dist/renderer', { recursive: true });

const common = { bundle: true, sourcemap: !production, minify: production, logLevel: 'info', target: 'es2023' };

await Promise.all([
  build({ ...common, entryPoints: ['src/main/main.ts'], outfile: 'dist/main.js', platform: 'node', format: 'cjs', external: ['electron'] }),
  build({ ...common, entryPoints: ['src/preload/preload.ts'], outfile: 'dist/preload.js', platform: 'node', format: 'cjs', external: ['electron'] }),
  build({
    ...common,
    entryPoints: { renderer: 'src/renderer/renderer.ts', banner: 'src/renderer/banner.ts' },
    outdir: 'dist/renderer',
    platform: 'browser',
    format: 'iife',
  }),
]);

for (const file of ['index.html', 'styles.css', 'banner.html', 'banner.css']) {
  cpSync(`src/renderer/${file}`, `dist/renderer/${file}`);
}
