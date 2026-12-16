// Bundles main, preload and renderer with esbuild and copies static files into dist/.
import { build } from 'esbuild';
import { cpSync, mkdirSync, rmSync } from 'node:fs';

const production = process.env.NODE_ENV === 'production' || process.argv.includes('--production');
rmSync('dist', { recursive: true, force: true });
mkdirSync('dist/renderer', { recursive: true });
mkdirSync('dist/command', { recursive: true });

const common = { bundle: true, sourcemap: !production, minify: production, logLevel: 'info', target: 'es2023' };

await Promise.all([
  build({ ...common, entryPoints: ['src/main/main.ts'], outfile: 'dist/main.js', platform: 'node', format: 'cjs', external: ['electron'] }),
  build({ ...common, entryPoints: ['src/preload/preload.ts'], outfile: 'dist/preload.js', platform: 'node', format: 'cjs', external: ['electron'] }),
  build({ ...common, entryPoints: ['src/command/preload.ts'], outfile: 'dist/commandPreload.js', platform: 'node', format: 'cjs', external: ['electron'] }),
  build({ ...common, entryPoints: ['src/command/command.ts'], outfile: 'dist/command/command.js', platform: 'browser', format: 'iife' }),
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
// The app icon doubles as the home screen's centerpiece.
cpSync('build/icon.png', 'dist/renderer/icon.png');
for (const file of ['command.html', 'command.css']) {
  cpSync(`src/command/${file}`, `dist/command/${file}`);
}
