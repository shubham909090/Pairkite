// Run from the repository root. Only renderer assets enter the WebView.
import { build } from 'esbuild';
import { mkdirSync, readFileSync, copyFileSync, writeFileSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
const out = 'rust/web';
rmSync(out, { recursive: true, force: true });
mkdirSync(out);
mkdirSync('rust/bin', { recursive: true });
for (const name of ['index', 'banner']) {
  const html = readFileSync('src/renderer/' + name + '.html', 'utf8')
    .replace(
      "default-src 'none';",
      "default-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none';",
    )
    .replace("media-src 'self'", "media-src 'self' blob:")
    .replace("connect-src 'self'", "connect-src 'self' ipc: http://ipc.localhost")
    .replace("style-src 'self'\"", "style-src 'self'; connect-src ipc: http://ipc.localhost 'self'\"")
    .replace('<script src=', '<script src="bridge.js"></script><script src=');
  writeFileSync(out + '/' + name + '.html', html);
}
for (const f of ['styles.css', 'banner.css']) copyFileSync('src/renderer/' + f, out + '/' + f);
copyFileSync('build/icon.png', out + '/icon.png');
await build({
  bundle: true,
  minify: true,
  target: ['safari16', 'chrome110'],
  outdir: out,
  alias: { electron: resolve('rust/webview.ts') },
  entryPoints: {
    bridge: 'src/preload/preload.ts',
    renderer: 'src/renderer/renderer.ts',
    banner: 'src/renderer/banner.ts',
  },
});
const {
  outputFiles: [bundle],
} = await build({
  bundle: true,
  write: false,
  format: 'esm',
  stdin: {
    contents: "export * from './src/agent/tools';export * from './src/agent/cli'",
    resolveDir: process.cwd(),
  },
});
const { TOOLS, SERVER_INSTRUCTIONS, CLI_USAGE } = await import(
  'data:text/javascript;base64,' + Buffer.from(bundle.contents).toString('base64')
);
const tools = TOOLS.map((t) => ({ ...t, template: t.toRequest({}) }));
writeFileSync(
  'rust/bin/protocol.json',
  JSON.stringify({ tools, instructions: SERVER_INSTRUCTIONS, usage: CLI_USAGE }),
);
const pins = JSON.parse(readFileSync('scripts/agent-desktop-checksums.json'));
for (const [file, hash] of Object.entries(pins.sha256)) {
  if (!/darwin-arm64|win32-x64/.test(file)) continue;
  const src = 'node_modules/agent-desktop/bin/' + file;
  if (createHash('sha256').update(readFileSync(src)).digest('hex') !== hash) throw Error('Invalid ' + file);
  copyFileSync(src, 'rust/bin/' + file);
}
import { appendFileSync } from 'node:fs';
appendFileSync(
  out + '/styles.css',
  `
.native-review { color:CanvasText; background:Canvas; border:1px solid GrayText; border-radius:16px; max-width:88vw; padding:24px }
.native-review pre {white-space:pre-wrap; overflow-wrap:anywhere; max-height:50vh; overflow:auto; margin:18px 0}
.native-review button {margin-right:10px; padding:10px; border:1px solid GrayText; border-radius:8px}
.native-review::backdrop {background:rgba(0,0,0,.48)}
`,
);
await build({entryPoints:['rust/webWorker.ts'],outfile:'rust/bin/web.mjs',platform:'node',bundle:true,
  format:'esm',minify:true,define:{'process.env.WS_NO_BUFFER_UTIL':'true','process.env.WS_NO_UTF_8_VALIDATE':'true'},banner:{js:"import {createRequire as zoopRequire} from 'node:module';const require=zoopRequire(import.meta.url);"}});
