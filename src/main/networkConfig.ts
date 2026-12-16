import {validate} from '../shared/validateNetwork';
export {validate} from '../shared/validateNetwork';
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
