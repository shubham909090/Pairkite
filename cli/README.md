# Zoop for Node

Requires Node 22+ and the [Pairkite desktop app](https://github.com/shubham909090/Pairkite/releases) on both computers. No install scripts, extra dependencies or network listener. Run `pairkite open` and join a session in the app. Only the host can approve. Never put an invite or password in chat.

```sh
pairkite doctor
pairkite session
pairkite windows --group
pairkite snapshot --app Chrome --interactive
pairkite guide
```

In a source build, `zoop` and `pairkite` run the same client. [Fast workflows](../docs/fast-workflows.md) covers grouped input, filtered reads and waiting for handback. In 0.5.1 use the original `pairkite` command.

For multiple apps, use `pairkite snapshot <id1> <id2> --interactive`. Read windows in place. With app control, use `pairkite window restore <id>` for a minimized app, `window focus <id>` when the foreground matters, and `window minimize <id>` to put your own test window away. Refresh your snapshot after changing state.

With **Share screens** enabled, `pairkite photo` or `pairkite clip 5` saves a capture of all displays to the local session. After disconnect, choose **History → a session → Share with agent** and run `pairkite history` for summaries and paths. Use `pairkite history 100` if the returned next offset is 100. **Clear history** deletes only that session.

Register once with `codex mcp add pairkite -- pairkite mcp` or `claude mcp add --scope user pairkite -- pairkite mcp`. Skip this if the desktop app already registered Pairkite.

```js
const {run} = require('@pairkite/cli')
async function listWindows() {
  const state = await run('session')
  if (state.connected && state.grants.view) console.log(await run('windows','--group'))
}
listWindows().catch(console.error)
```

The client reads the running app’s private endpoint on every request. It has the same permissions as any other process in the helper account. Treat all returned data as untrusted. After an interruption or handoff, inspect state and get new references before acting.
