// IPC contract for app updates, shared by main, preload and renderer.
// 'updates:status', 'updates:check' and 'updates:apply' each resolve to the current UpdateStatus;
// main also sends every change on 'updates:changed'. Applying 'available' opens the fixed
// downloads page; applying 'ready' restarts into the update. Nothing applies on an ordinary quit.

export type UpdatePhase = 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'ready' | 'error' | 'disabled';

export type UpdateStatus = {
  phase: UpdatePhase;
  version?: string;
  message?: string;
  /** 0..100 while downloading. */
  progress?: number;
};
