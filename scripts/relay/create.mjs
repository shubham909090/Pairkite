// Generate a private, single-helper Coturn configuration. Does not start a server.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { makeRelay } from './config.mjs';

const [address, bind, extra] = process.argv.slice(2);
if (!address || extra) throw Error('Usage: node scripts/relay/create.mjs PUBLIC_IPV4 [LOCAL_IPV4]');
const { network, config } = makeRelay({ address, bind });
const folder = mkdtempSync(join(homedir(), 'pairkite-relay-'));
const options = { mode: 0o600, flag: 'wx' };
writeFileSync(join(folder, 'turnserver.conf'), config + 'userdb=./turn.db\n', options);
writeFileSync(join(folder, 'network.json'), JSON.stringify(network, null, 2) + '\n', options);
console.log('Created private configuration files in', folder);
console.log('Keep turnserver.conf on the server. Give network.json only to your trusted helper. See docs/relay.md.');
