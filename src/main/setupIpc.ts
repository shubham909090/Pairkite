// Electron side of agent setup: real file reads, a shell-free process runner and the
// native confirmation dialog. The renderer can only ask for "status" or "register <claude|codex>".

import { execFile } from 'node:child_process';
import { accessSync, constants, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import os from 'node:os';
import { BrowserWindow, dialog } from 'electron';
import { type AgentCommand, type SetupDeps, registerClient, setupStatus } from './setup';

export function setupDeps(getWindow: () => BrowserWindow | undefined): SetupDeps {
  return {
    platform: process.platform,
    arch: process.arch,
    env: { ...process.env },
    homedir: os.homedir(),
    isExecutable(file) {
      try {
        if (!statSync(file).isFile()) return false;
        if (process.platform !== 'win32') accessSync(file, constants.X_OK);
        return true;
      } catch {
        return false;
      }
    },
    readFile(file) {
      try {
        return readFileSync(file, 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw error;
      }
    },
    listDir(dir) {
      try {
        return readdirSync(dir);
      } catch {
        return [];
      }
    },
    realpath(file) {
      try {
        return realpathSync(file);
      } catch {
        return undefined;
      }
    },
    run(file, args, { env, timeoutMs }) {
      return new Promise((resolve) => {
        execFile(
          file,
          args,
          { env: env as NodeJS.ProcessEnv, timeout: timeoutMs, shell: false, windowsHide: true, maxBuffer: 1024 * 1024, cwd: os.homedir() },
          (error, stdout, stderr) => {
            const failure = error as (NodeJS.ErrnoException & { killed?: boolean; code?: number | string }) | null;
            resolve({
              code: failure ? (typeof failure.code === 'number' ? failure.code : null) : 0,
              stdout: String(stdout),
              stderr: String(stderr || failure?.message || ''),
              timedOut: !!failure?.killed,
            });
          },
        );
      });
    },
    async confirm(prompt) {
      const options: Electron.MessageBoxOptions = {
        type: 'question',
        title: prompt.title,
        message: prompt.message,
        detail: prompt.detail,
        buttons: ['Cancel', prompt.confirmLabel],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      };
      const parent = getWindow();
      const { response } = parent && !parent.isDestroyed() ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
      return response === 1;
    },
  };
}

/** Handler for the `app:setup` channel. */
export function setupHandler(getWindow: () => BrowserWindow | undefined, agentCommand: () => AgentCommand, allowRegister: boolean) {
  return (action: unknown, client: unknown) => {
    const deps = setupDeps(getWindow);
    if (action === 'status') return setupStatus(agentCommand(), deps, allowRegister);
    if (action === 'register') return registerClient(client, agentCommand(), deps, allowRegister);
    throw new Error('Unknown setup action');
  };
}
