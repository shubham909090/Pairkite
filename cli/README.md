# Pairkite for Node

Requires Node 22+ and the [Pairkite desktop app](https://github.com/shubham909090/Pairkite/releases) on both computers. No install scripts, extra dependencies or network listener. Run `pairkite open` and join a session in the app. Only the host can approve. Never put an invite or password in chat.

```sh
pairkite doctor
pairkite session
pairkite windows --group
pairkite snapshot --app Calculator --interactive
pairkite guide
```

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
