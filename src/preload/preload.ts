// The only bridge between the sandboxed pages and the main process.
import { contextBridge, ipcRenderer } from 'electron';
import { type HelperStage, parseHelperStage } from '../shared/helperStage';
import type { UpdateStatus } from '../shared/updates';

const invoke = (channel: string, ...args: unknown[]) => ipcRenderer.invoke(channel, ...args);
const on = (channel: string, callback: (payload: any) => void) => {
  const listener = (_event: unknown, payload: unknown) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};

const api = {
  config: () => invoke('app:config'),
  copy: (text: string) => invoke('app:copy', text),
  accessibility: {
    /** Silent reading; never prompts. */
    status: () => invoke('app:accessibility') as Promise<boolean>,
    /** Click only: lists the app in Settings once and opens the Accessibility pane. */
    open: () => invoke('app:accessibility:open') as Promise<boolean>,
    /** Refused while a session or invite is in progress. */
    relaunch: () => invoke('app:relaunch') as Promise<boolean>,
  },
  setup: {
    status: () => invoke('app:setup', 'status'),
    register: (client: 'claude' | 'codex') => invoke('app:setup', 'register', client),
  },
  host: {
    createInvite: () => invoke('host:invite'),
    cancel: () => invoke('host:cancel'),
    check: (transcript: string, proof: unknown) => invoke('host:check', transcript, proof),
    approve: (transcript: string, helperName: string, grants: unknown) => invoke('host:approve', transcript, helperName, grants),
    setGrants: (grants: unknown) => invoke('host:grants', grants),
    end: () => invoke('host:end'),
    request: (request: unknown) => invoke('host:request', request),
    onActivity: (cb: (a: any) => void) => on('host:activity', cb),
    onForceEnd: (cb: () => void) => on('host:forceEnd', cb),
  },
  helper: {
    join: (invite: string) => invoke('helper:join', invite),
    proof: (transcript: string) => invoke('helper:proof', transcript),
    verifyHost: (transcript: string, proof: unknown, hostName: unknown, grants: unknown) =>
      invoke('helper:verifyHost', transcript, proof, hostName, grants),
    setGrants: (grants: unknown) => invoke('helper:grants', grants),
    respond: (id: number, response: unknown) => invoke('helper:respond', id, response),
    end: () => invoke('helper:end'),
    /** Advisory join progress for the local agent: an allowlisted code, or null to clear. */
    stage: (stage: HelperStage | null) => invoke('helper:stage', parseHelperStage(stage) ?? null),
    onRequest: (cb: (r: { id: number; request: unknown }) => void) => on('helper:request', cb),
    onActivity: (cb: (a: any) => void) => on('helper:activity', cb),
  },
  updates: {
    status: () => invoke('updates:status') as Promise<UpdateStatus>,
    /** Click only. */
    check: () => invoke('updates:check') as Promise<UpdateStatus>,
    /** Click only: 'available' opens the downloads page, 'ready' restarts into the update. */
    apply: () => invoke('updates:apply') as Promise<UpdateStatus>,
    onChanged: (cb: (s: UpdateStatus) => void) => on('updates:changed', cb),
  },
  banner: {
    end: () => invoke('banner:end'),
    focus: () => invoke('banner:focus'),
    onState: (cb: (s: any) => void) => on('banner:state', cb),
  },
};

contextBridge.exposeInMainWorld('harbor', api);

export type HarborApi = typeof api;
