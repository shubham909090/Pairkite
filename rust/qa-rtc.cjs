const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const root = process.argv[2];
const file = (name) => path.join(root, name);
app.setPath('userData', file('profile'));
app.dock?.hide();
let closing = false;
app.on('before-quit', () => {
  closing = true;
});
app
  .whenReady()
  .then(async () => {
    const win = new BrowserWindow({
      show: false,
      webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false },
    });
    await win.loadURL('about:blank');
    const run = (code) => win.webContents.executeJavaScript(code);
    await run(
      'window.queue=[];window.webkit={messageHandlers:{result:{postMessage:s=>window.queue.push(s)}}};' +
        fs.readFileSync(file('electron.js'), 'utf8'),
    );
    let sent = false;
    while (!win.isDestroyed()) {
      if (!sent && fs.existsSync(file('wk.sdp'))) {
        sent = true;
        await run('window.accept((' + fs.readFileSync(file('wk.sdp'), 'utf8') + ').description)');
      }
      for (const body of await run('window.queue.splice(0)')) {
        const target = file(
          JSON.parse(body).suspend
            ? 'suspend'
            : JSON.parse(body).description
              ? 'electron.sdp'
              : 'electron.done',
        );
        fs.writeFileSync(target + '.tmp', body);
        fs.renameSync(target + '.tmp', target);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  })
  .catch(() => {
    if (!closing) app.exit(2);
  });
setTimeout(() => app.exit(3), 35000);
