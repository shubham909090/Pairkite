// `npm start [-- --cli status | --mcp]`: builds, then runs Electron for development.
// Some hosts (agent shells, IDE terminals) export ELECTRON_RUN_AS_NODE=1, which turns
// `electron .` into plain Node. It is removed for the child so the app always starts as
// Electron. Packaged builds ignore it anyway: the RunAsNode fuse is off there.
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const env = { ...process.env };
for (const key of Object.keys(env)) {
  if (key.toUpperCase() === 'ELECTRON_RUN_AS_NODE') delete env[key];
}

const build = spawnSync(process.execPath, ['scripts/build.mjs'], { stdio: 'inherit', env });
if (build.status !== 0) process.exit(build.status ?? 1);

const electron = createRequire(import.meta.url)('electron'); // path to the Electron binary
const child = spawn(electron, ['.', ...process.argv.slice(2)], { stdio: 'inherit', env, windowsHide: false });

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    if (!child.killed) child.kill(signal);
  });
}
child.on('error', (error) => {
  console.error(`Could not start Electron: ${error.message}`);
  process.exit(1);
});
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
