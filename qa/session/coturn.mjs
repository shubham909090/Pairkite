import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import { makeRelay } from '../../scripts/relay/config.mjs';

export async function localRelay(root, port, transport, cleanup) {
  if (!['udp', 'tcp', 'direct'].includes(transport)) throw Error('Choose udp, tcp or direct');
  const { config, network } = makeRelay({ address: '127.0.0.1', port, localTest: true });
  const file = join(root, 'coturn.conf');
  writeFileSync(file, config + 'userdb=' + join(root, 'turn.db') + '\n', { mode: 0o600 });
  const child = spawn('turnserver', ['-c', file], { cwd: root, stdio: 'ignore' });
  await once(child, 'spawn');
  const closed = once(child, 'exit');
  cleanup.push(async () => {
    if (child.exitCode !== null || child.signalCode) return;
    child.kill();
    const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
    await closed;
    clearTimeout(timer);
  });
  await delay(500);
  if (child.exitCode !== null || child.signalCode) throw Error('Coturn did not start');
  const server = network.iceServers[0];
  if (transport !== 'direct') server.urls = server.urls.filter(u => u.endsWith('=' + transport));
  return network.iceServers;
}
