// One private helper account per relay. Never put its password in a binary or the repository.
import { createHash, randomBytes } from 'node:crypto';
import { isIPv4 } from 'node:net';

const blocked = [
  '0.0.0.0-0.255.255.255', '10.0.0.0-10.255.255.255', '100.64.0.0-100.127.255.255',
  '127.0.0.0-127.255.255.255', '169.254.0.0-169.254.255.255', '172.16.0.0-172.31.255.255',
  '192.0.0.0-192.0.0.255', '192.0.2.0-192.0.2.255', '192.88.99.0-192.88.99.255',
  '192.168.0.0-192.168.255.255', '198.18.0.0-198.19.255.255', '198.51.100.0-198.51.100.255',
  '203.0.113.0-203.0.113.255', '224.0.0.0-255.255.255.255',
];

const number = ip => ip.split('.').reduce((n, part) => n * 256 + Number(part), 0);

export function makeRelay({ address, bind = address, port = 3478, localTest = false }) {
  if (typeof localTest !== 'boolean') throw Error('Expected a boolean test flag');
  if (!isIPv4(address) || !isIPv4(bind)) throw Error('Use literal IPv4 addresses');
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || (port >= 49160 && port <= 49223))
    throw Error('Invalid listener port');
  if (localTest) {
    if (address !== '127.0.0.1' || bind !== address) throw Error('Test relay must be loopback only');
  } else {
    for (const range of blocked) {
      const [lo, hi] = range.split('-').map(number);
      if (number(address) >= lo && number(address) <= hi) throw Error('Provide a public relay IP');
    }
    if (/^(0|127)\.|^169\.254\./.test(bind) || number(bind) >= number('224.0.0.0')) throw Error('Invalid bind address');
  }
  const realm = 'pairkite';
  const username = 'pk-' + randomBytes(12).toString('hex');
  const credential = randomBytes(32).toString('base64url');
  // Coturn long-term credential format. The digest is itself sensitive.
  const key = createHash('md5').update([username, realm, credential].join(':')).digest('hex');
  const url = 'turn:' + address + ':' + port;
  const iceServers = [
    { urls: ['?transport=udp', '?transport=tcp'].map(s => url + s), username, credential },
  ];
  if (!localTest) iceServers.unshift({ urls: 'stun:stun.l.google.com:19302' });
  const config = [
    'listening-ip=' + bind, 'relay-ip=' + bind, 'listening-port=' + port,
    ...(address === bind ? [] : ['external-ip=' + address + '/' + bind]),
    'min-port=49160', 'max-port=49223', 'realm=' + realm, 'fingerprint', 'lt-cred-mech',
    'user=' + username + ':0x' + key, 'user-quota=16', 'total-quota=32', 'max-bps=1048576',
    'bps-capacity=4194304', 'no-tcp-relay', 'no-multicast-peers', 'no-cli', 'no-tls', 'no-dtls',
    'no-software-attribute', 'no-stun', 'no-dynamic-ip-list', 'no-dynamic-realms',
    'relay-threads=1', 'log-file=stdout', 'pidfile=',
    ...(localTest ? ['allow-loopback-peers', 'denied-peer-ip=0.0.0.0-127.0.0.0', 'denied-peer-ip=127.0.0.2-255.255.255.255']
      : [...blocked, address, ...(bind === address ? [] : [bind])].map(r => 'denied-peer-ip=' + r)),
  ].join('\n') + '\n';
  return { config, network: { iceServers } };
}
