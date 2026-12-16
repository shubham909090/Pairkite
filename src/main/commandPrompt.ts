// Terminal consent window: a small, sandboxed local page that shows the exact command
// (scrollable, selectable, never interpreted as markup) and defaults to "Don't run".
// One prompt at a time (the engine allows one command at a time). Every way out other
// than an explicit "Run once" click resolves false, and cancel() closes it at once.

import { BrowserWindow, ipcMain } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

// Beyond these a person cannot reasonably read what they would approve: refuse without asking.
export const MAX_PROMPT_LINES = 400;
export const MAX_PROMPT_LINE_CHARS = 2000;

export function readableCommand(command: string): boolean {
  const lines = command.split('\n');
  return lines.length <= MAX_PROMPT_LINES && lines.every((line) => line.length <= MAX_PROMPT_LINE_CHARS);
}

interface Pending {
  id: string;
  helperName: string;
  command: string;
  window: BrowserWindow;
  resolve: (run: boolean) => void;
}

export interface CommandPromptOptions {
  preload: string;
  page: string;
  devTools: boolean;
  /** "Stop session" in the prompt. The caller ends the session, which cancels the prompt. */
  onEndSession: () => void;
}

export class CommandPrompt {
  private current: Pending | undefined;

  constructor(private readonly options: CommandPromptOptions) {
    // Each channel answers only the live prompt window, and only for its own prompt id.
    const own = (event: IpcMainInvokeEvent, id?: unknown): Pending => {
      const p = this.current;
      if (!p || p.window.isDestroyed() || event.sender !== p.window.webContents) throw new Error('Not allowed');
      if (id !== undefined && id !== p.id) throw new Error('Not allowed');
      return p;
    };
    ipcMain.handle('command:load', (event) => {
      const p = own(event);
      return { id: p.id, helperName: p.helperName, command: p.command };
    });
    ipcMain.handle('command:decide', (event, id: unknown, run: unknown) => {
      own(event, id);
      this.finish(run === true);
    });
    ipcMain.handle('command:endSession', (event, id: unknown) => {
      own(event, id);
      this.finish(false);
      this.options.onEndSession();
    });
  }

  get isOpen(): boolean {
    return this.current !== undefined;
  }

  ask(helperName: string, command: string): Promise<boolean> {
    if (this.current || !readableCommand(command)) return Promise.resolve(false);
    const window = new BrowserWindow({
      width: 640,
      height: 460,
      minWidth: 480,
      minHeight: 340,
      show: false,
      title: 'Run a command?',
      alwaysOnTop: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      autoHideMenuBar: true,
      webPreferences: {
        preload: this.options.preload,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webSecurity: true,
        spellcheck: false,
        devTools: this.options.devTools,
      },
    });
    window.setAlwaysOnTop(true, 'floating');
    return new Promise<boolean>((resolve) => {
      this.current = { id: randomUUID(), helperName, command, window, resolve };
      window.once('ready-to-show', () => {
        if (window.isDestroyed()) return;
        window.show();
        window.focus();
      });
      // Closing the window, or a crashed or failed page, means "Don't run".
      window.on('closed', () => this.finish(false, window));
      window.webContents.on('render-process-gone', () => this.finish(false, window));
      window.webContents.on('did-fail-load', () => this.finish(false, window));
      window.loadFile(this.options.page).catch(() => this.finish(false, window));
    });
  }

  /** Revoke, disconnect, session end or quit: decline and close any open prompt now. */
  cancel(): void {
    this.finish(false);
  }

  private finish(run: boolean, only?: BrowserWindow): void {
    const p = this.current;
    if (!p || (only && p.window !== only)) return;
    this.current = undefined;
    p.resolve(run);
    if (!p.window.isDestroyed()) p.window.destroy();
  }
}

export function commandPromptPaths(distDir: string): { preload: string; page: string } {
  return { preload: path.join(distDir, 'commandPreload.js'), page: path.join(distDir, 'command', 'command.html') };
}
