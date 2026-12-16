// Optional network.json overrides for people who run their own PeerJS server or TURN relay.
// A missing file means public defaults. A file that exists but cannot be used is reported, never
// silently replaced by the public services the user meant to avoid.
import { readFileSync } from 'node:fs';

export interface NetworkConfig {
  peerServer?: { host: string; port?: number; path?: string; secure?: boolean; key?: string };
  iceServers?: RTCIceServer[];
}

export type NetworkConfigResult = { config: NetworkConfig; error?: undefined } | { config?: undefined; error: string };

type Reader = (file: string) => string;

const defaultReader: Reader = (file) => readFileSync(file, 'utf8');

export function loadNetworkConfig(file: string, read: Reader = defaultReader): NetworkConfigResult {
  let text: string;
  try {
    text = read(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return { config: {} };
    return { error: `${file} could not be read (${(error as Error)?.message ?? String(error)}).` };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return { error: `${file} is not valid JSON (${(error as Error).message}).` };
  }
  const problem = validate(raw);
  return problem ? { error: `${file}: ${problem}.` } : { config: raw as NetworkConfig };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function unknownKey(obj: Record<string, unknown>, allowed: string[]): string | undefined {
  return Object.keys(obj).find((k) => !allowed.includes(k));
}

/** Returns a description of the first problem, or undefined when the config is usable. */
export function validate(raw: unknown): string | undefined {
  if (!isObject(raw)) return 'the top level must be a JSON object';
  const extra = unknownKey(raw, ['peerServer', 'iceServers']);
  if (extra) return `unknown setting "${extra}" (expected "peerServer" and/or "iceServers")`;

  if (raw.peerServer !== undefined) {
    const s = raw.peerServer;
    if (!isObject(s)) return '"peerServer" must be an object';
    const bad = unknownKey(s, ['host', 'port', 'path', 'secure', 'key']);
    if (bad) return `unknown setting "peerServer.${bad}"`;
    if (typeof s.host !== 'string' || !s.host.trim()) return '"peerServer.host" must be a non-empty string';
    if (s.port !== undefined && !(Number.isInteger(s.port) && (s.port as number) >= 1 && (s.port as number) <= 65535))
      return '"peerServer.port" must be a whole number from 1 to 65535';
    if (s.path !== undefined && typeof s.path !== 'string') return '"peerServer.path" must be a string';
    if (s.secure !== undefined && typeof s.secure !== 'boolean') return '"peerServer.secure" must be true or false';
    if (s.key !== undefined && typeof s.key !== 'string') return '"peerServer.key" must be a string';
  }

  if (raw.iceServers !== undefined) {
    const list = raw.iceServers;
    if (!Array.isArray(list) || list.length === 0) return '"iceServers" must be a non-empty array';
    for (const [i, entry] of list.entries()) {
      const where = `iceServers[${i}]`;
      if (!isObject(entry)) return `"${where}" must be an object`;
      const bad = unknownKey(entry, ['urls', 'username', 'credential']);
      if (bad) return `unknown setting "${where}.${bad}"`;
      const urls = Array.isArray(entry.urls) ? entry.urls : [entry.urls];
      if (urls.length === 0 || !urls.every((u) => typeof u === 'string' && /^(stun|turns?):\S+$/i.test(u)))
        return `"${where}.urls" must be a stun:, turn: or turns: URL, or a non-empty list of them`;
      if (entry.username !== undefined && typeof entry.username !== 'string') return `"${where}.username" must be a string`;
      if (entry.credential !== undefined && typeof entry.credential !== 'string') return `"${where}.credential" must be a string`;
    }
  }
  return undefined;
}
