// Short, attended interoperability tests only. Never persist test credentials in the app.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export function evaluationConfig(raw, ageSeconds) {
  if (!raw || !Array.isArray(raw.urls) || !Number.isFinite(raw.ttl) || raw.ttl < 1 ||
      !['username','credential'].every(k => typeof raw[k] === 'string' && raw[k].length > 0 && raw[k].length < 1024))
    throw Error('Expected the temporary TURN credentials JSON download.');
  if (!Number.isFinite(ageSeconds) || ageSeconds < -60 || ageSeconds >= Math.min(raw.ttl, 3600)) throw Error('Download a fresh one-hour test file.');
  // Only send the trial credential to the provider that issued it. Chromium
  // accepts TURN over UDP/TCP and TURNS over TCP, not TURNS over UDP.
  const urls = raw.urls.filter(url => typeof url === 'string' &&
    /^(?:turn:[a-z0-9.-]+\.rstream\.io:3478\?transport=(udp|tcp)|turns:[a-z0-9.-]+\.rstream\.io:5349\?transport=tcp)$/.test(url));
  if (!urls.length) throw Error('No supported rstream test servers in this file.');
  return { iceServers: [{urls, username: raw.username, credential: raw.credential}] };
}

async function main() {
  const [exe, input = join(homedir(), 'Downloads', 'turn-credentials.json')] = process.argv.slice(2);
  if (!exe || process.platform !== 'darwin') throw Error('Pass the local Mac Pairkite executable as the first argument.');
  const file = statSync(input);
  if (!file.isFile() || file.size > 16384) throw Error('Invalid evaluation file.');
  let raw;
  try { raw = JSON.parse(readFileSync(input, 'utf8')); } catch { throw Error('Invalid evaluation JSON.'); }
  const config = evaluationConfig(raw, (Date.now() - file.mtimeMs) / 1000);
  const profile = mkdtempSync('/tmp/pk-trial-');
  try {
    writeFileSync(join(profile,'network.json'), JSON.stringify(config), {mode:0o600,flag:'wx'});
    const env = {...process.env};
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.NODE_OPTIONS;
    const child = spawn(resolve(exe), ['--user-data-dir=' + profile], {env, stdio:'ignore'});
    const stop = () => child.kill('SIGTERM');
    for (const signal of ['SIGINT','SIGTERM','SIGHUP']) process.once(signal, stop);
    console.log('Temporary Pairkite test. Close the app to remove the test profile.');
    console.log('For a local status check use the same executable with --user-data-dir=' + profile + ' --cli session');
    const status = await new Promise((res, rej) => {
      child.once('error', rej);
      child.once('exit', res);
    });
    if (status) throw Error('Pairkite exited with status ' + status);
  } finally {
    rmSync(profile, {recursive:true,force:true,maxRetries:4});
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
