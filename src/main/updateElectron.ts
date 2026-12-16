// Electron glue for updates.ts: reads the packaged facts, wires electron-updater for signed
// release builds and Electron's net for the read-only GitHub Releases check.
import { app, net, shell } from 'electron';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { UpdateStatus } from '../shared/updates';
import {
  CancelledError,
  RELEASES_API,
  RELEASES_URL,
  type SignedUpdater,
  UPDATE_OWNER,
  UPDATE_REPO,
  UpdateController,
  decideMode,
} from './updates';

const readText = (file: string): string | undefined => {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
};

export function createAppUpdates(options: {
  busy(): boolean;
  emit(status: UpdateStatus): void;
  customNetwork(): boolean;
}): UpdateController {
  const mode = decideMode({
    packaged: app.isPackaged,
    platform: process.platform,
    // Only read for packaged builds, after which network.json is read anyway.
    customNetwork: app.isPackaged && options.customNetwork(),
    packageJson: app.isPackaged ? readText(path.join(app.getAppPath(), 'package.json')) : undefined,
    appUpdateYml: app.isPackaged ? readText(path.join(process.resourcesPath, 'app-update.yml')) : undefined,
  });
  return new UpdateController({
    mode,
    currentVersion: app.getVersion(),
    busy: options.busy,
    emit: options.emit,
    openReleases: () => shell.openExternal(RELEASES_URL),
    fetchReleases: async () => {
      const response = await net.fetch(RELEASES_API, {
        headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
        signal: AbortSignal.timeout(20_000),
        credentials: 'omit',
        cache: 'no-store',
      });
      if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
      return response.json();
    },
    createSigned,
    log: (message, error) => console.error(message, error),
  });
}

async function createSigned(): Promise<SignedUpdater> {
  // Loaded only in signed release builds (bundled by esbuild, no runtime node_modules).
  const { NsisUpdater, MacUpdater, CancellationToken } = await import('electron-updater');
  // The feed is fixed here, whatever app-update.yml says; app-update.yml still supplies the
  // Windows publisherName that electron-updater checks every downloaded installer against.
  const feed = { provider: 'github', owner: UPDATE_OWNER, repo: UPDATE_REPO, releaseType: 'release', private: false } as const;
  const updater = process.platform === 'win32' ? new NsisUpdater(feed) : new MacUpdater(feed);
  updater.logger = { info: () => {}, debug: () => {}, warn: (m: unknown) => console.warn('WindowHarbor updater:', m), error: (m: unknown) => console.error('WindowHarbor updater:', m) };
  updater.autoDownload = false; // downloaded by the controller so a session can cancel it
  updater.autoInstallOnAppQuit = false; // never on an ordinary quit, lock or suspend
  updater.autoRunAppAfterInstall = true;
  updater.allowPrerelease = false; // set after construction: the constructor derives these from the current version
  updater.allowDowngrade = false;
  updater.fullChangelog = false;
  updater.disableWebInstaller = true;
  // verifyUpdateCodeSignature is left as electron-updater's own Windows publisher check.

  let onProgress: ((percent: number) => void) | undefined;
  updater.on('download-progress', (info) => onProgress?.(info.percent));

  return {
    async check() {
      const result = await updater.checkForUpdates();
      return result?.isUpdateAvailable ? result.updateInfo.version : undefined;
    },
    download(progress) {
      const token = new CancellationToken();
      onProgress = progress;
      const done = updater.downloadUpdate(token).then(
        () => {
          onProgress = undefined;
        },
        (error: unknown) => {
          onProgress = undefined;
          throw token.cancelled ? new CancelledError('cancelled') : error;
        },
      );
      return { done, cancel: () => token.cancel() };
    },
    install() {
      // Silent on Windows (the one-click installer), then relaunch. On macOS Squirrel.Mac installs only
      // an update signed by the same developer as the running app.
      updater.quitAndInstall(true, true);
    },
  };
}
