// The quiet update text beside the version on the home screen. Pure: status in, words out.
// Nothing here acts on its own; every action is a button the person clicks.
import type { UpdatePhase, UpdateStatus } from '../shared/updates';

export interface UpdateLine {
  phase: UpdatePhase;
  /** Short status words; empty when the action alone says enough. */
  text: string;
  /** Full text for a tooltip when the status may be cut short. */
  title?: string;
  /** The one action, if any: 'check' asks main to check, 'apply' downloads or restarts. */
  action?: { kind: 'check' | 'apply'; label: string };
  /** Whole percent, only while downloading. */
  progress?: number;
  busy: boolean;
}

const PHASES: readonly UpdatePhase[] = ['installing', 'idle', 'checking', 'current', 'available', 'downloading', 'ready', 'error', 'disabled'];

const clean = (value: unknown, max: number): string =>
  typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max) : '';

/** "v1.2.3" from "1.2.3" or "v1.2.3"; empty when the version is missing or not version-shaped. */
export function versionLabel(version: unknown): string {
  const v = clean(version, 40).replace(/^v/i, '');
  return /^\d+(\.\d+)*([-+][0-9A-Za-z.-]+)?$/.test(v) ? `v${v}` : '';
}

export function updateLine(status: UpdateStatus | undefined | null): UpdateLine {
  const phase: UpdatePhase = status && PHASES.includes(status.phase) ? status.phase : 'idle';
  const v = versionLabel(status?.version);
  const message = clean(status?.message, 160);
  const check = (label: string) => ({ kind: 'check' as const, label });
  switch (phase) {
    case 'installing':
      return {phase, text:'Installing update…',busy:true};
    case 'checking':
      return { phase, text: 'Checking for updates…', busy: true };
    case 'current':
      return { phase, text: 'Up to date', action: check('Check again'), busy: false };
    case 'available':
      return { phase, text: 'Update available', action: { kind: 'apply', label: v ? `Download ${v}` : 'Download update' }, busy: false };
    case 'downloading': {
      const raw = Number(status?.progress);
      const progress = Number.isFinite(raw) ? Math.round(Math.min(100, Math.max(0, raw))) : 0;
      return { phase, text: `Downloading${v ? ` ${v}` : ''} ${progress}%`, progress, busy: true };
    }
    case 'ready':
      return { phase, text: '', action: { kind: 'apply', label: v ? `Restart to update ${v}` : 'Restart to update' }, busy: false };
    case 'error': {
      const text = message || 'Couldn’t check for updates';
      return { phase, text, title: text, action: check('Try again'), busy: false };
    }
    case 'disabled': {
      const text = message || 'Updates are off';
      return { phase, text, title: text, busy: false };
    }
    default:
      return { phase: 'idle', text: '', action: check('Check for updates'), busy: false };
  }
}
