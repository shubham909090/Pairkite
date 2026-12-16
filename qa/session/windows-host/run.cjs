// The Windows runner closes child processes between steps. Keep this action alive
// through both transfers. Only the pinned artifact uploader gets the runner token.
const { spawn, execFileSync } = require('node:child_process');
const { mkdirSync, existsSync } = require('node:fs');
const { setTimeout: delay } = require('node:timers/promises');
const assert = require('node:assert/strict');

async function main() {
  assert.equal(process.platform, 'win32');
  assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
  assert.equal(process.env.GITHUB_EVENT_NAME, 'workflow_dispatch');
  mkdirSync('qa-output');
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(ACTIONS_|GITHUB_TOKEN|GH_TOKEN|INPUT_)/.test(k)) delete env[k];
  const host = spawn(process.execPath, ['qa/session/cross-machine.mjs', 'host', 'qa-output'], { env, stdio: 'inherit' });
  const done = new Promise(resolve => host.once('exit', code => resolve(code)));
  async function upload(name, file, seconds) {
    const path = 'qa-output/' + file;
    const limit = Date.now() + seconds * 1000;
    while (!existsSync(path)) {
      if (host.exitCode !== null || Date.now() > limit) throw Error('Host did not produce ' + name);
      await delay(500);
    }
    execFileSync(process.execPath, ['qa-uploader/dist/upload/index.js'], {
      stdio: 'inherit', timeout: 30000,
      env: { ...process.env, INPUT_NAME: name, INPUT_PATH: path, 'INPUT_IF-NO-FILES-FOUND': 'error',
        'INPUT_RETENTION-DAYS': '1', 'INPUT_COMPRESSION-LEVEL': '0', INPUT_OVERWRITE: 'false',
        'INPUT_INCLUDE-HIDDEN-FILES': 'false' },
    });
  }
  try {
    await upload('encrypted-invitation', 'invitation.bin', 75);
    await upload('code-authenticator', 'comparison.txt', 190);
    assert.equal(await done, 0, 'Windows host checks did not finish');
  } finally {
    if (host.exitCode === null) host.kill();
  }
}
main().catch(e => { console.error(e.message); process.exitCode = 1; });
