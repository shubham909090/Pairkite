import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {writeFileSync} from 'node:fs';
// Bundles main, preload and renderer with esbuild and copies static files into dist/.
import { build } from 'esbuild';
import { cpSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { isBuiltin } from 'node:module';

const production = process.env.NODE_ENV === 'production' || process.argv.includes('--production');
rmSync('dist', { recursive: true, force: true });
mkdirSync('dist/renderer', { recursive: true });
mkdirSync('dist/command', { recursive: true });

// The agent guide has one source, skills/pairkite/SKILL.md. It is inlined into the main
// bundle (served by `--cli guide` and MCP pairkite://guide without any file lookup) and
// shipped beside app.asar by electron-builder.yml for direct reading.
const guide = readFileSync('skills/pairkite/SKILL.md', 'utf8');
if (!/^---\r?\nname: pairkite\r?\n/.test(guide)) throw new Error('skills/pairkite/SKILL.md must start with its frontmatter');

let jobHash = '';
if (process.platform === 'win32' && production) {
  const cs = readFileSync('src/engine.ts','utf8').split("Add-Type -ErrorAction Stop -TypeDefinition @'")[1].split("'@")[0];
  writeFileSync('dist/Pairkite.Job.cs',cs);
  execFileSync(join(process.env.SystemRoot, 'Microsoft.NET','Framework64','v4.0.30319','csc.exe'),
    ['/nologo','/target:library','/optimize+','/out:'+join('dist','Pairkite.Job.dll'),join('dist','Pairkite.Job.cs')], {stdio:'inherit'});
  rmSync('dist/Pairkite.Job.cs');
  jobHash = createHash('sha256').update(readFileSync('dist/Pairkite.Job.dll')).digest('hex');
}

const common = { bundle: true, sourcemap: !production, minify: production, logLevel: 'info', target: 'es2023' };

await Promise.all([
  build({
    ...common,
    entryPoints: ['src/main/main.ts'],
    outfile: 'dist/main.js',
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
    define: { WINDOWS_JOB_HASH: JSON.stringify(jobHash), PAIRKITE_GUIDE: JSON.stringify(guide) },
  }),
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

// No node_modules ship in app.asar, so the Node-side bundles may load only Electron and Node
// built-ins at run time. Fails the build if, say, electron-updater was left unbundled.
for (const file of ['dist/main.js', 'dist/preload.js', 'dist/commandPreload.js']) {
  const loose = [...readFileSync(file, 'utf8').matchAll(/\brequire\(\s*["'`]([^"'`]+)["'`]\s*\)|\bimport\(\s*["'`]([^"'`]+)["'`]\s*\)/g)]
    .map((m) => m[1] ?? m[2])
    .filter((name) => name !== 'electron' && !isBuiltin(name));
  if (loose.length) throw new Error(`${file} loads modules that are not bundled: ${[...new Set(loose)].join(', ')}`);
}

for (const file of ['index.html', 'styles.css', 'banner.html', 'banner.css']) {
  cpSync(`src/renderer/${file}`, `dist/renderer/${file}`);
}
// The app icon doubles as the home screen's centerpiece.
cpSync('build/icon.png', 'dist/renderer/icon.png');
for (const file of ['command.html', 'command.css']) {
  cpSync(`src/command/${file}`, `dist/command/${file}`);
}
