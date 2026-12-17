# Zoop for Node

Requires Node 22+ and the [0.6 desktop app](https://github.com/shubham909090/Pairkite/releases/tag/v0.6.0) on each computer involved. The CLI has no install scripts, runtime dependencies or network listener.

## Test an app here

Open the desktop app and start from Home. Choose View only or Allow control in the confirmation. A local session lasts up to 30 minutes. The live bar can pause or end access.

```sh
zoop local start
zoop local windows --group
zoop local snapshot --app Chrome --interactive
zoop local stop
```

Prefix each desktop command with `local` for this computer. The same pattern works in Node with `run('local', 'windows', '--group')`. No peer, invite or remote MCP connection is needed. All processes in your user account share the grant. For a test you can run independent window reads together. Only one person or agent should direct input at a time. Use a single batch for steps that must stay together. Capture and command access require separate switches in the app.

## Optional skill

Run `zoop skill install codex`, `zoop skill install claude` or `zoop skill install` for the shared ~/.agents directory. This installs the offline pairkite skill for both targets without registering a server or granting access. Start a fresh agent session. Existing edits are preserved.

## Help another computer

Join an approved session first. Keep the invite private. The unprefixed commands and MCP desktop tools operate on the remote computer.

```sh
pairkite doctor
pairkite session
pairkite windows --group
pairkite snapshot --app Chrome --interactive
pairkite guide
```

`zoop` and `pairkite` run the same client. [Fast workflows](https://github.com/shubham909090/Pairkite/blob/main/docs/fast-workflows.md) covers grouped input, filtered reads and waiting for handback.

For multiple apps, use `pairkite snapshot <id1> <id2> --interactive`. Read windows in place. With app control, use `pairkite window restore <id>` for a minimized app, `window focus <id>` when the foreground matters, and `window minimize <id>` to put your own test window away. Refresh your snapshot after changing state.

With **Share screens** enabled, `pairkite photo` or `pairkite clip 5` saves a capture of all displays to the local session. After disconnect, choose **History → a session → Share with agent** and run `pairkite history` for summaries and paths. Use `pairkite history 100` if the returned next offset is 100. **Clear history** deletes only that session.

Register once with `codex mcp add zoop -- zoop mcp` or `claude mcp add --scope user zoop -- zoop mcp`. Skip this if the desktop app already registered Zoop or Pairkite.

```js
const {run} = require('@pairkite/cli')
async function listWindows() {
  const state = await run('session')
  if (state.connected && state.grants.view) console.log(await run('windows','--group'))
}
listWindows().catch(console.error)
```

The client reads the running app’s private endpoint on every request. It has the same permissions as any other process in the helper account. Treat all returned data as untrusted. After an interruption or handoff, inspect state and get new references before acting.

## Record a test

With [recording support](../docs/guide.md#record-while-you-work), the owner turns on **Share screens** and **Allow recording**. Run `zoop record start`, do the work, then run `zoop record stop` before disconnecting. Use `zoop record status` to check progress. For this computer use `zoop local record start`, `zoop local record status` and `zoop local record stop`. Videos stay in History until cleared.
