// Remembered devices: a short list of previously paired computers, so a person can
// reconnect with one tap instead of copying a fresh invite. Each record holds a random
// 256-bit pairing secret. The whole list is encrypted at rest with the OS keychain
// (Electron safeStorage); with no secure storage nothing is read or saved (fail closed).
// Secrets never leave this module except to derive a one-shot reconnect key in main.

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import type { Grants } from '../shared/protocol';
import type { Role } from './auth';

export const MAX_DEVICES = 12;

export interface DeviceRecord {
  id: string;
  /** This computer's role when paired. */
  role: Role;
  /** Local name for the other computer, fixed at first pairing. */
  name: string;
  lastUsed: number;
  /** 64 lower hex chars. */
  secret: string;
  /** Host only: the access the person last approved for this helper. */
  grants?: Grants;
}

export interface DeviceSummary {
  id: string;
  role: Role;
  name: string;
  lastUsed: number;
}

export interface SecureCodec {
  available(): boolean;
  encrypt(text: string): Buffer;
  decrypt(data: Buffer): string;
}

const ID = /^[0-9a-f]{32}$/;
const SECRET = /^[0-9a-f]{64}$/;
const UNAVAILABLE = 'Secure storage is not available on this computer, so devices cannot be remembered.';

export function isDeviceId(input: unknown): input is string {
  return typeof input === 'string' && ID.test(input);
}

export function isPairSecret(input: unknown): input is string {
  return typeof input === 'string' && SECRET.test(input);
}

function validRecord(r: unknown): r is DeviceRecord {
  if (!r || typeof r !== 'object') return false;
  const d = r as Record<string, unknown>;
  return (
    isDeviceId(d.id) &&
    (d.role === 'host' || d.role === 'helper') &&
    typeof d.name === 'string' &&
    d.name.length > 0 &&
    typeof d.lastUsed === 'number' &&
    Number.isFinite(d.lastUsed) &&
    isPairSecret(d.secret) &&
    (d.grants === undefined || (typeof d.grants === 'object' && d.grants !== null))
  );
}

export class DeviceStore {
  private records: DeviceRecord[] | undefined;
  /** Set when the file exists but cannot be read; saving is then refused so it is never clobbered. */
  private broken = false;
  private lastError = '';

  constructor(
    private readonly file: string,
    private readonly codec: SecureCodec,
    private readonly now: () => number = Date.now,
  ) {}

  // macOS may prompt even on isEncryptionAvailable(). An automatic home
  // refresh must not touch the codec until the person opens saved devices.
  home(deferUnlock: boolean, unlock: boolean) {
    if (deferUnlock) {
      if (!unlock && (this.broken || (!this.records && fs.existsSync(this.file)))) {
        return { locked: true, devices: [], warning: this.lastError };
      }
      if (!unlock && !this.records) return { locked: false, devices: [], warning: '' };
      if (unlock && this.broken) {
        // Retry only on an explicit click. Never overwrite unreadable records.
        if (!fs.existsSync(this.file)) return { locked: true, devices: [], warning: this.lastError };
        this.records = undefined;
        this.broken = false;
        this.lastError = '';
      }
    }
    const devices = this.list();
    return { locked: deferUnlock && this.broken, devices, warning: this.lastError };
  }

  get error(): string {
    this.load();
    return this.lastError;
  }

  list(): DeviceSummary[] {
    return this.load().map(({ id, role, name, lastUsed }) => ({ id, role, name, lastUsed }));
  }

  get(id: unknown, role: Role): DeviceRecord | undefined {
    if (!isDeviceId(id)) return undefined;
    const found = this.load().find((r) => r.id === id && r.role === role);
    return found && { ...found, grants: found.grants && { ...found.grants } };
  }

  /** Adds a newly paired device. Throws when it cannot be saved securely. */
  add(record: Omit<DeviceRecord, 'id' | 'lastUsed'>): string {
    const id = randomBytes(16).toString('hex');
    const next = [{ ...record, id, lastUsed: this.now() }, ...this.load()].slice(0, MAX_DEVICES);
    this.save(next);
    return id;
  }

  /** Marks a device used now and, for a host record, stores its latest grants. Throws on save failure. */
  touch(id: string, grants?: Grants): void {
    const records = this.load();
    const found = records.find((r) => r.id === id);
    if (!found) return;
    const updated = { ...found, lastUsed: this.now(), ...(grants && found.role === 'host' ? { grants: { ...grants } } : {}) };
    this.save([updated, ...records.filter((r) => r.id !== id)]);
  }

  forget(id: unknown): boolean {
    if (!isDeviceId(id)) return false;
    const records = this.load();
    if (!records.some((r) => r.id === id)) return false;
    this.save(records.filter((r) => r.id !== id));
    return true;
  }

  private load(): DeviceRecord[] {
    if (this.records) return this.records;
    this.records = [];
    let data: Buffer;
    try {
      data = fs.readFileSync(this.file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.fail('Remembered devices could not be read.');
      return this.records;
    }
    if (!this.codec.available()) {
      this.fail(UNAVAILABLE);
      return this.records;
    }
    try {
      const parsed = JSON.parse(this.codec.decrypt(data)) as unknown;
      if (!Array.isArray(parsed)) throw new Error('not a list');
      this.records = parsed
        .filter(validRecord)
        .sort((a, b) => b.lastUsed - a.lastUsed)
        .slice(0, MAX_DEVICES);
    } catch {
      this.fail('Remembered devices could not be decrypted.');
    }
    return this.records;
  }

  private fail(message: string): void {
    this.broken = true;
    this.lastError = message;
  }

  private save(records: DeviceRecord[]): void {
    if (this.broken) throw new Error(this.lastError);
    if (!this.codec.available()) {
      this.lastError = UNAVAILABLE;
      throw new Error(UNAVAILABLE);
    }
    try {
      const sorted = [...records].sort((a, b) => b.lastUsed - a.lastUsed).slice(0, MAX_DEVICES);
      const encrypted = this.codec.encrypt(JSON.stringify(sorted));
      const tmp = `${this.file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, encrypted, { mode: 0o600 });
      fs.renameSync(tmp, this.file);
      this.records = sorted;
      this.lastError = '';
    } catch (error) {
      this.lastError = 'Remembered devices could not be saved.';
      throw error instanceof Error ? error : new Error(this.lastError);
    }
  }
}
