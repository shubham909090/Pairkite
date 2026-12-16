// App updates, kept apart from Electron so every decision is testable.
//
// Two modes, chosen once at startup from facts about the packaged app:
//   signed  release builds marked windowHarborSignedUpdates in their packaged package.json, with a
//           matching app-update.yml (and a publisherName on Windows). electron-updater fetches the
//           stable GitHub release in the background; the person restarts into it with one click.
//           Signatures are enforced by electron-updater (Windows publisher) and Squirrel.Mac.
//   manual  every other packaged build. A newer GitHub release (previews included) is announced,
//           and the click opens the fixed Releases page. Nothing is ever downloaded or run.
// No network at all in development, with a custom network.json, or while a session is in progress.
import type { UpdateStatus } from '../shared/updates';

export const UPDATE_OWNER = 'shubham909090';
export const UPDATE_REPO = 'Pairkite';
// The pre-rename repository name. GitHub redirects it to UPDATE_REPO, so a signed build whose
// app-update.yml still names it stays in signed mode; the feed itself always uses UPDATE_REPO.
export const LEGACY_UPDATE_REPO = 'WindowHarbor';
export const RELEASES_URL = `https://github.com/${UPDATE_OWNER}/${UPDATE_REPO}/releases`;
export const RELEASES_API = `https://api.github.com/repos/${UPDATE_OWNER}/${UPDATE_REPO}/releases?per_page=20`;

export type UpdateMode = { kind: 'disabled'; reason: string } | { kind: 'signed' } | { kind: 'manual' };

export interface ModeFacts {
  packaged: boolean;
  platform: NodeJS.Platform;
  /** network.json exists with any setting, or is broken. */
  customNetwork: boolean;
  /** The packaged app's package.json text, if readable. */
  packageJson?: string;
  /** resources/app-update.yml text, if present. */
  appUpdateYml?: string;
}

export function decideMode(facts: ModeFacts): UpdateMode {
  if (!facts.packaged) return { kind: 'disabled', reason: 'Updates are off in development builds.' };
  if (facts.platform !== 'darwin' && facts.platform !== 'win32') return { kind: 'disabled', reason: 'Updates are not available on this system.' };
  if (facts.customNetwork) return { kind: 'disabled', reason: 'Update checks are off while a custom network.json is in use.' };
  return signedReleaseBuild(facts) ? { kind: 'signed' } : { kind: 'manual' };
}

function signedReleaseBuild(facts: ModeFacts): boolean {
  try {
    if (JSON.parse(facts.packageJson ?? 'null')?.windowHarborSignedUpdates !== true) return false;
  } catch {
    return false;
  }
  const yml = parseAppUpdateYml(facts.appUpdateYml);
  if (!yml || yml.provider !== 'github' || yml.owner !== UPDATE_OWNER) return false;
  if (yml.repo !== UPDATE_REPO && yml.repo !== LEGACY_UPDATE_REPO) return false;
  // Without publisherName electron-updater skips the Windows signature check: never auto-install then.
  return facts.platform !== 'win32' || yml.publisherName.length > 0;
}

/** The flat subset of app-update.yml that electron-builder writes: `key: value` and `key:` + `- item` lists. */
export function parseAppUpdateYml(text: string | undefined): { provider?: string; owner?: string; repo?: string; publisherName: string[] } | undefined {
  if (!text) return undefined;
  const out: Record<string, string> = {};
  const publisherName: string[] = [];
  let list: string | undefined;
  const unquote = (v: string) => v.trim().replace(/^(['"])(.*)\1$/, '$2').trim();
  for (const line of text.split(/\r?\n/)) {
    const item = /^\s+-\s+(.+)$/.exec(line);
    if (item && list === 'publisherName') {
      const name = unquote(item[1]);
      if (name) publisherName.push(name);
      continue;
    }
    const pair = /^([A-Za-z][\w]*):\s*(.*)$/.exec(line);
    if (!pair) continue;
    list = pair[2].trim() ? undefined : pair[1];
    if (pair[1] === 'publisherName' && pair[2].trim()) publisherName.push(unquote(pair[2]));
    else out[pair[1]] = unquote(pair[2]);
  }
  return { provider: out.provider, owner: out.owner, repo: out.repo, publisherName };
}

// ---------------------------------------------------------------- versions

type Version = { core: [number, number, number]; pre: string[] };

export function parseVersion(text: unknown): Version | undefined {
  if (typeof text !== 'string') return undefined;
  const m = /^v?(\d{1,9})\.(\d{1,9})\.(\d{1,9})(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/.exec(text.trim());
  if (!m) return undefined;
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split('.') : [] };
}

/** Semver precedence: negative when a < b. */
export function compareVersions(a: Version, b: Version): number {
  for (let i = 0; i < 3; i++) if (a.core[i] !== b.core[i]) return a.core[i] - b.core[i];
  if (!a.pre.length || !b.pre.length) return b.pre.length - a.pre.length;
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i];
    const y = b.pre[i];
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    if (x === y) continue;
    const xn = /^\d+$/.test(x);
    const yn = /^\d+$/.test(y);
    if (xn && yn) return Number(x) - Number(y);
    if (xn !== yn) return xn ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

/** The newest published (non-draft) release above `current`, previews included. Only the version is used. */
export function newestRelease(current: string, releases: unknown): string | undefined {
  const base = parseVersion(current);
  if (!base || !Array.isArray(releases)) return undefined;
  let best: { text: string; v: Version } | undefined;
  for (const r of releases) {
    if (!r || typeof r !== 'object' || (r as { draft?: unknown }).draft === true) continue;
    const tag = (r as { tag_name?: unknown }).tag_name;
    const v = parseVersion(tag);
    if (!v || compareVersions(v, base) <= 0) continue;
    if (!best || compareVersions(v, best.v) > 0) best = { text: (tag as string).trim().replace(/^v/, ''), v };
  }
  return best?.text;
}

// ---------------------------------------------------------------- controller

/** What the signed mode needs from electron-updater (see updateElectron.ts). */
export interface SignedUpdater {
  /** Resolves to the newer stable version, or undefined when up to date. */
  check(): Promise<string | undefined>;
  /** Downloads and verifies the version found by check(). */
  download(onProgress: (percent: number) => void): { done: Promise<void>; cancel(): void };
  /** Quits and installs the downloaded update, then relaunches. */
  install(): void;
}

export class CancelledError extends Error {}

export interface UpdateDeps {
  mode: UpdateMode;
  currentVersion: string;
  busy(): boolean;
  emit(status: UpdateStatus): void;
  /** Opens RELEASES_URL. No other URL is ever opened. */
  openReleases(): Promise<void> | void;
  /** GET RELEASES_API, parsed JSON (manual mode). */
  fetchReleases(): Promise<unknown>;
  /** Created lazily, on the first signed check. */
  createSigned(): Promise<SignedUpdater>;
  log?(message: string, error?: unknown): void;
  setTimer?(fn: () => void, ms: number): unknown;
  clearTimer?(handle: unknown): void;
  startupDelayMs?: number;
  intervalMs?: number;
  busyRetryMs?: number;
}

const HOUR = 60 * 60 * 1000;
const BUSY_MESSAGE = 'Updates pause while a session is in progress.';

export class UpdateController {
  private state: UpdateStatus;
  private timer: unknown;
  private inFlight: Promise<void> | undefined;
  private download: { cancel(): void } | undefined;
  private signed: Promise<SignedUpdater> | undefined;
  private wasBusy = false;
  private stopped = false;
  private lastEmitted = '';

  constructor(private readonly deps: UpdateDeps) {
    this.state = deps.mode.kind === 'disabled' ? { phase: 'disabled', message: deps.mode.reason } : { phase: 'idle' };
  }

  /** The status shown to the person: busy reads as disabled, without forgetting what was found. */
  status(): UpdateStatus {
    if (this.deps.mode.kind === 'disabled') return { ...this.state };
    if (this.deps.busy()) return { phase: 'disabled', version: this.state.version, message: BUSY_MESSAGE };
    return { ...this.state };
  }

  /** Arms the one startup check. Idempotent. */
  start(): void {
    if (this.deps.mode.kind === 'disabled' || this.stopped || this.timer !== undefined) return;
    this.schedule(this.deps.startupDelayMs ?? 30_000);
  }

  stop(): void {
    this.stopped = true;
    this.clear();
    this.download?.cancel();
  }

  /** Call whenever a session may have started or ended. Cancels a running download when one starts. */
  busyChanged(): void {
    const busy = this.deps.busy();
    if (busy === this.wasBusy) return;
    this.wasBusy = busy;
    if (busy) this.download?.cancel();
    this.publish();
  }

  /** A person asked to check now. */
  async check(): Promise<UpdateStatus> {
    if (this.deps.mode.kind === 'disabled' || this.deps.busy()) return this.status();
    if (this.state.phase === 'ready') return this.status();
    await this.run();
    return this.status();
  }

  /** 'available' opens the fixed Releases page; 'ready' restarts into the update. Nothing else. */
  async apply(): Promise<UpdateStatus> {
    if (this.deps.mode.kind === 'disabled' || this.deps.busy()) return this.status();
    if (this.state.phase === 'available') {
      await this.deps.openReleases();
    } else if (this.state.phase === 'ready' && this.signed) {
      const updater = await this.signed;
      if (this.deps.busy()) return this.status();
      this.set({ phase: 'ready', version: this.state.version, message: 'Restarting to update…' });
      this.clear();
      updater.install();
    }
    return this.status();
  }

  // ---- internals

  private run(): Promise<void> {
    if (!this.inFlight) {
      this.inFlight = this.checkOnce().finally(() => {
        this.inFlight = undefined;
      });
    }
    return this.inFlight;
  }

  private async checkOnce(): Promise<void> {
    const { mode } = this.deps;
    this.set({ phase: 'checking', version: this.state.version });
    try {
      if (mode.kind === 'manual') {
        const version = newestRelease(this.deps.currentVersion, await this.deps.fetchReleases());
        this.set(
          version
            ? { phase: 'available', version, message: `Pairkite ${version} is out. Download it from GitHub Releases.` }
            : { phase: 'current', message: 'Pairkite is up to date.' },
        );
        return;
      }
      this.signed ??= this.deps.createSigned();
      const updater = await this.signed;
      const version = await updater.check();
      if (!version) {
        this.set({ phase: 'current', message: 'Pairkite is up to date.' });
        return;
      }
      if (this.deps.busy() || this.stopped) {
        this.set({ phase: 'available', version, message: `Pairkite ${version} is available.` });
        return;
      }
      await this.fetchSigned(updater, version);
    } catch (error) {
      this.deps.log?.('Pairkite: update check failed:', error);
      this.set({ phase: 'error', version: this.state.version, message: describeError(error) });
    }
  }

  private async fetchSigned(updater: SignedUpdater, version: string): Promise<void> {
    this.set({ phase: 'downloading', version, progress: 0, message: `Downloading Pairkite ${version}…` });
    const job = updater.download((percent) => {
      const progress = Math.max(0, Math.min(100, Math.floor(percent)));
      if (this.state.phase === 'downloading' && progress !== this.state.progress) this.set({ ...this.state, progress });
    });
    this.download = job;
    try {
      await job.done;
      this.set({ phase: 'ready', version, message: `Pairkite ${version} is ready. Restart to update.` });
    } catch (error) {
      if (!(error instanceof CancelledError)) throw error;
      this.set({ phase: 'available', version, message: 'Download paused for the session. It resumes later.' });
    } finally {
      this.download = undefined;
    }
  }

  private schedule(ms: number): void {
    this.clear();
    if (this.stopped) return;
    const setTimer = this.deps.setTimer ?? ((fn, delay) => setTimeout(fn, delay).unref());
    this.timer = setTimer(() => {
      this.timer = undefined;
      void this.tick();
    }, ms);
  }

  private clear(): void {
    if (this.timer === undefined) return;
    (this.deps.clearTimer ?? ((h) => clearTimeout(h as NodeJS.Timeout)))(this.timer);
    this.timer = undefined;
  }

  private async tick(): Promise<void> {
    if (this.stopped || this.state.phase === 'ready') return;
    if (this.deps.busy()) {
      this.schedule(this.deps.busyRetryMs ?? 10 * 60 * 1000);
      return;
    }
    await this.run();
    // An interrupted download retries soon after the session; otherwise check a few times a day.
    this.schedule(this.state.phase === 'available' && this.deps.mode.kind === 'signed' ? (this.deps.busyRetryMs ?? 10 * 60 * 1000) : (this.deps.intervalMs ?? 6 * HOUR));
  }

  private set(next: UpdateStatus): void {
    this.state = next;
    this.publish();
  }

  private publish(): void {
    const status = this.status();
    const key = JSON.stringify(status);
    if (key === this.lastEmitted) return;
    this.lastEmitted = key;
    this.deps.emit(status);
  }
}

/** Short, person-facing reasons; the full error goes to the log. */
export function describeError(error: unknown): string {
  const text = error instanceof Error ? `${(error as NodeJS.ErrnoException).code ?? ''} ${error.message}` : String(error);
  if (/sign|publisher|code ?signature/i.test(text)) return 'An update was refused because its signature did not match.';
  if (/ENOTFOUND|ECONN|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|net::ERR_|timed? ?out|abort|fetch failed|offline/i.test(text))
    return 'Could not reach GitHub. Will try again later.';
  if (/\b(403|429)\b|rate limit/i.test(text)) return 'GitHub is busy. Will try again later.';
  return 'Could not check for updates. Will try again later.';
}
