import { randomBytes, randomInt } from 'node:crypto';
import { build } from 'esbuild';
import { execFileSync, spawn } from 'node:child_process';
import { strict as assert } from 'node:assert';
import { join, relative, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { writeFileSync, mkdtempSync, mkdirSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import electron from 'electron';

const modern = !!(process.env.ZOOP_BOTH_RUST || process.env.ZOOP_ELECTRON_SOURCE);
const audio = process.argv.includes('--audio');
if (audio && !modern) throw Error('For --audio set ZOOP_ELECTRON_SOURCE or ZOOP_BOTH_RUST.');
const tmp = mkdtempSync(join(tmpdir(), 'zoop-rtc-'));
try {
  const swift = join(tmp, 'wk');
  execFileSync('xcrun', ['swiftc', '-O', 'rust/qa-rtc.swift', '-o', swift]);
  for (const host of ['wk', 'electron']) {
    const root = join(tmp, host + '-host');
    mkdirSync(root);
    const env = { ...process.env, HOME: root, CFFIXED_USER_HOME: root, TMPDIR: root };
    delete env.ELECTRON_RUN_AS_NODE;
    const children = [];
    try {
      const relay = process.argv.includes('--relay');
      let config = { iceServers: [] };
      if (relay) {
        const port = randomInt(35000, 47000);
        const credential = randomBytes(24).toString('hex');
        // Isolated loopback only. Never read the system configuration or user DB.
        const options = [
          'listening-ip=127.0.0.1',
          'relay-ip=127.0.0.1',
          'listening-port=' + port,
          'min-port=50000',
          'max-port=50100',
          'realm=fixture.invalid',
          'lt-cred-mech',
          'user=fixture:' + credential,
          'no-cli',
          'no-tcp',
          'no-tls',
          'no-dtls',
          'no-tcp-relay',
          'no-multicast-peers',
          'allow-loopback-peers',
          'allowed-peer-ip=127.0.0.1',
          'denied-peer-ip=0.0.0.0-255.255.255.255',
          'denied-peer-ip=::-ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
          'log-file=stdout',
          'pidfile=' + join(root, 'relay.pid'),
          'userdb=' + join(root, 'relay.sqlite'),
        ];
        const file = join(root, 'turn.conf');
        writeFileSync(file, options.join('\n') + '\n', { mode: 0o600 });
        const server = spawn('turnserver', ['-c', file], { env, cwd: root, stdio: 'ignore' });
        await once(server, 'spawn');
        children.push(server);
        await delay(350);
        assert.equal(server.exitCode, null);
        config = {
          iceTransportPolicy: 'relay',
          iceServers: [
            { urls: 'turn:127.0.0.1:' + port + '?transport=udp', username: 'fixture', credential },
          ],
        };
      }
      const fixtureKey = randomBytes(32).toString('hex');
      for (const peer of ['wk', 'electron']) {
        await build({
          entryPoints: ['rust/qa-rtc.js'],
          bundle: true,
          outfile: join(root, peer + '.js'),
          banner: {
            js:
              'window.canListen=' + String(audio) + ';window.canWatch=' + String(modern || peer === 'wk') + ';window.fixtureKey=' + JSON.stringify(fixtureKey) + ';window.isHost=' + String(peer === host) + ';window.rtcConfig=' + JSON.stringify(config) + ';',
          },
          plugins:
            peer === 'wk' || process.env.ZOOP_BOTH_RUST
              ? []
              : [
                  {
                    name: 'original',
                    setup(b) {
                      b.onLoad({ filter: /\.ts$/ }, ({ path }) => ({
                        loader: 'ts',
                        resolveDir: resolve(path, '..'),
                        contents: process.env.ZOOP_ELECTRON_SOURCE
                          ? readFileSync(join(process.env.ZOOP_ELECTRON_SOURCE, relative(process.cwd(), path)), 'utf8')
                          : path.endsWith('/shared/watch.ts') ? 'export class WatchHost {} export const watchJPEG=()=>false'
                          : execFileSync('git', [
                          'show',
                          (process.env.ZOOP_062 ? 'efdfb1a:' : '3d3e76cb95b8e17ef6a9677dbb15405a9e6af3e3:') + relative(process.cwd(), path),
                        ]).toString(),
                      }));
                    },
                  },
                ],
        });
      }
      children.push(spawn(swift, [root], { env, stdio: 'ignore' }));
      children.push(spawn(electron, [resolve('rust/qa-rtc.cjs'), root], { env, stdio: 'ignore' }));
      const response = (name) =>
        existsSync(join(root, name)) ? JSON.parse(readFileSync(join(root, name), 'utf8')) : null;
      let interrupted = false;
      for (let i = 0; i < 300; i++) {
        if (relay && !interrupted && response('suspend')) {
          const server = children[0];
          assert.ok(server.kill('SIGSTOP'));
          try {
            await delay(2000);
            assert.ok(!response('wk.done') && !response('electron.done'));
          } finally {
            server.kill('SIGCONT');
          }
          interrupted = true;
        }
        const a = response('wk.done'),
          b = response('electron.done');
        if (a?.error || b?.error) throw Error('Peer error ' + (a?.error ?? b?.error));
        if (a && b) {
          assert.equal(interrupted, relay);
          assert.ok(a.transcript && a.transcript === b.transcript);
          assert.equal(a.pauses, 1);
          assert.equal(b.pauses, 1);
          assert.equal(a.actions + b.actions, 1);
          for (const result of [a,b]) assert.equal(result.frames, audio ? 2 : Number(modern));
          for (const side of ['wk', 'electron']) {
            const candidates = response(side + '.sdp')
              .description.sdp.split(/\r?\n/)
              .filter((s) => s.startsWith('a=candidate:'));
            assert.ok(candidates.length > 0);
            if (relay) assert.ok(candidates.every((s) => s.includes(' typ relay')));
          }
          console.log(
            host,
            'host passed', audio ? 'muted JPEG then live PCM + JPEG' : modern ? 'Watch JPEG' : 'legacy without Watch',
            relay ? 'relay-only with 2 s outage' : 'direct',
            'RTC, proof exchange, matching transcript, hold, handback, fresh read, 200 kB framing and single counted request across forced resync',
          );
          break;
        }
        if (children.some((c) => c.exitCode !== null) || i === 299) {
          for (const peer of ['wk', 'electron']) {
            const sdp = response(peer + '.sdp')?.description?.sdp;
            console.error(peer, sdp ? 'candidates ' + (sdp.match(/a=candidate:/g) ?? []).length : 'no SDP');
          }
          throw Error('Direct RTC incomplete');
        }
        await delay(100);
      }
    } finally {
      for (const c of children)
        if (c.exitCode === null && c.signalCode === null) {
          const closed = once(c, 'exit');
          c.kill();
          await closed;
        }
    }
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
