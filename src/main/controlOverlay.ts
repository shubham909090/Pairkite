import { BrowserWindow, screen } from 'electron';

// The strip is the control surface. This is a static, click-through tint only.
// No preload, remote data, keyboard input, or local bridge in this window.
const page = 'data:text/html;charset=utf-8,' + encodeURIComponent(`<!doctype html>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Pairkite · Remote control</title>
<style>
  html { background: rgba(24,32,42,.065); box-shadow: inset 0 0 0 3px rgba(228,59,66,.88);
         height:100%; pointer-events:none; }
  body { margin:0; }
</style>`);

export class ControlOverlay {
  private readonly frames = new Map<number, BrowserWindow>();

  /** Only refresh the display list on a change, never per agent request. */
  setActive(active: boolean, refresh = false) {
    if (!active) {
      for (const frame of this.frames.values()) if (!frame.isDestroyed()) frame.destroy();
      this.frames.clear();
      return;
    }
    if (this.frames.size && !refresh) return;
    const displays = screen.getAllDisplays();
    for (const [id, frame] of this.frames) {
      if (!displays.some(d => d.id === id) || frame.isDestroyed()) {
        if (!frame.isDestroyed()) frame.destroy();
        this.frames.delete(id);
      }
    }
    for (const { id, bounds } of displays) {
      const previous = this.frames.get(id);
      if (previous) {
        previous.setBounds(bounds);
        continue;
      }
      const frame = new BrowserWindow({
        ...bounds, show: false, frame: false, focusable: false, movable: false,
        resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
        skipTaskbar: true, transparent: true, backgroundColor: '#00000000',
        hasShadow: false, roundedCorners: false, enableLargerThanScreen: true,
        type: process.platform === 'darwin' ? 'panel' : undefined,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false,
          devTools: false, javascript: false, spellcheck: false },
      });
      this.frames.set(id, frame);
      frame.setIgnoreMouseEvents(true);
      frame.setAlwaysOnTop(true, 'floating');
      frame.setVisibleOnAllWorkspaces(true, {visibleOnFullScreen: true, skipTransformProcessType: true});
      const remove = () => {
        if (this.frames.get(id) === frame) this.frames.delete(id);
        if (!frame.isDestroyed()) frame.destroy();
      };
      frame.webContents.once('render-process-gone', remove);
      frame.once('closed', () => {
        if (this.frames.get(id) === frame) this.frames.delete(id);
      });
      frame.once('ready-to-show', () => {
        if (this.frames.get(id) === frame && !frame.isDestroyed()) frame.showInactive();
      });
      void frame.loadURL(page).catch(remove);
    }
  }
}
