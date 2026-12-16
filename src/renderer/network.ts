// Connection settings and plain-language failure text for the WebRTC side.
import type { PeerOptions } from 'peerjs';

export interface NetworkSettings {
  peerServer?: Record<string, unknown>;
  iceServers?: RTCIceServer[];
}

/**
 * Used only when network.json gives no iceServers. PeerJS 1.5.5's built-in list also names
 * public TURN relays that have been retired (github.com/orgs/peers/discussions/1172), so the
 * list is always set explicitly: Google's public STUN server, no relay.
 */
export const DEFAULT_ICE_SERVERS: readonly RTCIceServer[] = Object.freeze([Object.freeze({ urls: 'stun:stun.l.google.com:19302' })]);

export function peerOptions(network: NetworkSettings): PeerOptions {
  const options: PeerOptions = { debug: 1, ...(network.peerServer as PeerOptions) };
  // A custom list is used exactly as given, with nothing public added to it.
  const iceServers = network.iceServers?.length ? network.iceServers : DEFAULT_ICE_SERVERS.map((s) => ({ ...s }));
  options.config = { iceServers };
  return options;
}

/** True when the custom ICE list names a TURN relay. */
export function usesRelay(network: NetworkSettings): boolean {
  return (network.iceServers ?? []).some((server) =>
    (Array.isArray(server.urls) ? server.urls : [server.urls]).some((url) => /^turns?:/i.test(String(url))),
  );
}

/** Shown when the two computers never got a working link. Names no servers or credentials. */
export function noConnectionText(network: NetworkSettings): { title: string; text: string } {
  if (usesRelay(network)) {
    return {
      title: 'Could not connect',
      text: 'The computers could not reach each other through your relay. Check that the relay is working, then try again.',
    };
  }
  return {
    title: 'Could not connect',
    text: "Both computers are online, but a direct connection couldn't be established. Try again on another network or a phone hotspot, or use a relay if needed.",
  };
}
