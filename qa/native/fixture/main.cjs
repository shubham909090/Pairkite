// Disposable Electron fixture for the Pairkite native smoke test.
// Opens a "support" window (labeled input + button) and a "decoy" window that
// holds focus. Talks to the test runner over stdin/stdout, one JSON per line.
'use strict';
const { app, BrowserWindow } = require('electron');
const path = require('node:path');
const readline = require('node:readline');

// Publish the web document before any renderer starts, including on Windows UIA.
app.commandLine.appendSwitch('force-renderer-accessibility', 'complete');

const nonceArg = process.argv.find((a) => a.startsWith('--qa-nonce='));
const nonce = nonceArg ? nonceArg.slice('--qa-nonce='.length) : 'manual';
const SUPPORT_TITLE = `Pairkite QA Fixture ${nonce}`;
const DECOY_TITLE = `Pairkite QA Decoy ${nonce}`;

const focusEvents = { support: 0, decoy: 0 };
let support;
let decoy;
let foreground;

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

function makeWindow(title, file, opts) {
  const win = new BrowserWindow({
    title,
    width: 420,
    height: 260,
    show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
    ...opts,
  });
  win.on('page-title-updated', (e) => e.preventDefault());
  win.loadFile(path.join(__dirname, file), { query: { title } });
  return win;
}

function whichFocused() {
  const w = BrowserWindow.getFocusedWindow();
  if (!w) return null;
  if (w === support) return 'support';
  if (w === decoy) return 'decoy';
  return 'other';
}

async function state() {
  const dom = await support.webContents.executeJavaScript(
    `({
      value: document.getElementById('qa-name').value,
      status: document.getElementById('qa-status').textContent,
      clicks: Number(document.body.dataset.clicks || 0),
      pageFocusEvents: Number(document.body.dataset.focusEvents || 0),
      hasFocus: document.hasFocus(),
    })`,
    true,
  );
  return { ...dom, focused: whichFocused(), focusEvents: { ...focusEvents } };
}

app.whenReady().then(async () => {
  // Make sure Chromium exposes its accessibility tree to agent-desktop.
  app.setAccessibilitySupportEnabled(true);

  support = makeWindow(SUPPORT_TITLE, 'support.html', { x: 80, y: 80 });
  decoy = makeWindow(DECOY_TITLE, 'decoy.html', { x: 540, y: 80 });
  support.on('focus', () => focusEvents.support++);
  decoy.on('focus', () => focusEvents.decoy++);

  await Promise.all([
    new Promise((r) => support.once('ready-to-show', r)),
    new Promise((r) => decoy.once('ready-to-show', r)),
  ]);
  // Start like an app that was already in use before the user switched windows.
  support.show();
  await new Promise((resolve) => setTimeout(resolve, 500));
  decoy.show();
  // The fixture puts its own decoy in front so focus has a known baseline.
  if (process.platform === 'darwin') app.focus({ steal: true });
  decoy.focus();
  await new Promise((r) => setTimeout(r, 500));
  // Showing the target first focuses its document during setup. Start both DOM
  // and BrowserWindow counters after switching to the decoy. No test action
  // can run before we report ready.
  const initial = await state();
  if (initial.hasFocus || initial.focused !== 'decoy') {
    throw new Error('The decoy must hold focus before the test begins.');
  }
  await support.webContents.executeJavaScript("document.body.dataset.focusEvents = '0'");
  focusEvents.support = 0;
  focusEvents.decoy = 0;

  send({ type: 'ready', pid: process.pid, supportTitle: SUPPORT_TITLE, decoyTitle: DECOY_TITLE });

  // Electron stubs process.stdin on Windows. Read only the test parent's inherited pipe.
  const input = process.platform === 'win32'
    ? new (require('node:net').Socket)({ fd: 0, readable: true, writable: false })
    : process.stdin;
  const rl = readline.createInterface({ input });
  rl.on('line', async (line) => {
    let req;
    try {
      req = JSON.parse(line);
    } catch {
      return;
    }
    if(req.type==='focusDecoy'){
      decoy.center();
      decoy.show();
      decoy.focus();
      send({type:'focused'});
    }else if(req.type==='moveFocus'){
      // Leave the background fixture untouched so its zero-focus invariant
      // still covers the whole session. A third window takes the keyboard.
      foreground = makeWindow('Pairkite QA Foreground', 'decoy.html', {x:540,y:80});
      await new Promise(resolve=>foreground.once('ready-to-show',resolve));
      foreground.show();
      foreground.focus();
      await foreground.webContents.executeJavaScript("document.querySelector('input').focus()");
      send({type:'frontChanged',value:foreground.isFocused()});
    }else if(req.type==='frontText'){
      send({type:'frontText',value:await foreground.webContents.executeJavaScript("document.querySelector('input').value")});
    }else if(req.type==='pointText'){
      send({type:'pointText',value:await decoy.webContents.executeJavaScript("document.querySelector('input').value")});
    }else if(req.type==='pointCount'){
      send({type:'pointCount',value:await decoy.webContents.executeJavaScript("document.body.dataset.count || '0'")});
    }else if (req.type === 'state') {
      try {
        send({ type: 'state', id: req.id, state: await state() });
      } catch (err) {
        send({ type: 'state', id: req.id, error: String(err) });
      }
    } else if (req.type === 'quit') {
      app.exit(0);
    }
  });
  // Runner went away: never linger.
  rl.on('close', () => app.exit(0));
}).catch((error) => {
  console.error('[fixture] startup failed:', error.message);
  app.exit(1);
});

app.on('window-all-closed', () => app.exit(0));
