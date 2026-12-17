# Zoop

[![Desktop checks](https://github.com/shubham909090/Pairkite/actions/workflows/verify-desktop.yml/badge.svg?branch=main)](https://github.com/shubham909090/Pairkite/actions/workflows/verify-desktop.yml) [![MIT license](https://img.shields.io/badge/license-MIT-12635d)](LICENSE)

**Lend your agent to a friend.** Help them fix a Mac or Windows PC while they watch, choose permissions and take back control whenever they want.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/zoop-home.png">
  <img src="docs/zoop-home-light.png" alt="Zoop home showing Create invite, Join, two example saved devices and the toolbar">
</picture>

**Test your own apps** with the [local CLI](#test-this-computer), or use the same [fast sequences and window search](docs/fast-workflows.md) to help someone online. New MCP registrations use `zoop`. Existing `pairkite` and `windowharbor` registrations still work when they point to the installed executable. The executable path and updater keep the Pairkite name.

[![Pairkite walkthrough, from a private invite to reconnecting a saved computer](docs/demo.gif)](https://github.com/shubham909090/Pairkite/raw/refs/heads/main/docs/pairkite.mp4)

[**Download Zoop**](#downloads) · [**Watch the walkthrough**](https://github.com/shubham909090/Pairkite/raw/refs/heads/main/docs/pairkite.mp4) · [Build from source](#build-and-verify) · [Verification](RELEASE.md)

The walkthrough shows an earlier preview and combines app captures from two temporary profiles on one Mac with captions and an animated pointer. The names and commands are test data. Zoop tries a direct connection first. If the network gets in the way, two 0.6 clients can automatically use an [encrypted fallback](docs/guide.md#networking). No relay account or file is required for the default preview.

## Pair once

1. **Get help** — Create a private invite and send it to your helper. It expires in 15 minutes.
2. **Give help** — Paste the invite and press **Join**. Compare the six digits on a trusted call.
3. **Allow** — Choose the permissions you want. **Run commands** starts off for new helpers. Turn it on to approve commands for the session. Turn off **For this session** to review each command instead.

Leave **Remember this helper** on to pair. **Next time**, select each other under **Saved**, starting with the person receiving help. Review the saved permissions. If session commands are enabled, press **Allow session commands** to grant them again. Otherwise press **Allow**. No new invite is needed. If your helper tried first, they can choose **Try again**. Either person can forget the pairing.

Drag or shrink the live bar. Press **Take control** to pause the agent while you work. **Give back** resumes access, including screen sharing and any recording you left on. **End** disconnects.

**[Background recording](docs/guide.md#record-while-you-work)** works while the agent acts. The owner chooses **Allow recording** at approval. The helper runs `zoop record start` and `zoop record stop` to save a silent video of all displays in **History**. The helper can record another video during the same share until you turn recording off. Select a timestamp in History to replay an action. Use **Take control** before entering passwords.

**[Share screens](docs/guide.md#share-screens)** is off by default. Switch it on to allow screenshots and short silent clips of all displays. **Use your apps** also allows visible clicks and typing when screens are shared.

**[History](docs/guide.md#session-history)** keeps activity summaries and captures on the helper’s computer until cleared. Open a session to review it, share it with a local agent for 30 minutes, or delete it.

## Downloads

**Zoop 0.6.3 preview** · [Windows x64 installer](https://github.com/shubham909090/Pairkite/releases/download/v0.6.3/Pairkite-Setup-0.6.3-x64.exe) · [Apple silicon DMG](https://github.com/shubham909090/Pairkite/releases/download/v0.6.3/Pairkite-0.6.3-arm64.dmg) · [Release notes and checksums](https://github.com/shubham909090/Pairkite/releases/tag/v0.6.3)

Install the same version on both computers. End any active session, open **Settings → Check for updates** and choose **Restart to update**. In versions before 0.6.2, look beside the version on the home screen. [How updates work](docs/preview-updates.md). For a fresh install or an older version, quit Pairkite or WindowHarbor first. On Mac, drag Pairkite into Applications. A Mac under test or receiving help needs [Accessibility for window controls](docs/guide.md#mac-accessibility).

This preview lacks trusted publisher signatures and Mac notarization. Use a spare account with test data and keep system protections on.

<details>
<summary>See the earlier Pairkite preview and approval controls</summary>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/home-dark.png">
  <img alt="Create an invite or paste one to join" src="docs/home.png">
</picture>

![Choose which permissions to grant](docs/approval.png)

![Reconnect to a saved computer without sharing another invite](docs/saved.png)

For individual command review, turn off **For this session**.

![Review the exact terminal command](docs/review.png)

</details>

## Give your agent a starting point

Open **Agent setup → Copy for agent**. Paste it into a local coding agent. The same button appears after you connect. The agent starts by checking the session and permissions. It can use the app's command line immediately if MCP is unavailable.

An agent can open an installed app by name, restore or minimize a specific window, send shortcuts, scroll, and [find windows by app or title, compare up to five views and check a control after a change](docs/guide.md#work-across-apps). The bundled [agent guide](skills/pairkite/SKILL.md) covers the desktop and terminal tools and what to do if pairing stalls.

### For developers

Use Node 22+ and open the desktop app on the computer running the [CLI](cli/README.md). For remote help install the same desktop version on both computers.

```sh
npm install -g https://github.com/shubham909090/Pairkite/releases/download/v0.6.3/pairkite-cli-0.6.3.tgz
zoop open
zoop skill install codex  # optional, or choose claude or agents
```

### Test this computer

Choose **View only** or **Allow control** when asked. No invite needed.

```sh
zoop local start
zoop local windows --group
zoop local snapshot --app Chrome --interactive
zoop local stop
```

Keep the `local` prefix for every command on this computer. Access is shared by programs under your OS account and expires after 30 minutes. The live bar lets you pause or end access. Screens and terminal start off. See [local testing and parallel work](docs/fast-workflows.md#local-testing).

### Help another computer

Once both people have connected, try these read-only commands. Replace Chrome with an app open on the other computer.

```sh
pairkite session
pairkite windows --group
pairkite snapshot --app Chrome --interactive
```

For a project dependency, omit `-g` from the install command. Run the following from the project directory to verify the JavaScript client without touching a remote app.

```js
const { run } = require('@pairkite/cli')
run('session').then(console.log).catch(console.error)
```

Run `pairkite guide` for agent instructions, or `pairkite mcp` for stdio. The desktop app handles pairing and local approval. Build the client from source with `npm run build:cli`, then run `node release/cli/pairkite.cjs help`.

## Before you share

- **Viewing** covers accessible content across apps, including background windows. Close private apps first. Results can reach the helper’s AI provider.
- **Using apps** can send messages, delete data or control a terminal app without another prompt. Grant it only to someone you trust.
- **Running commands** gives the agent your account’s shell permissions. In session mode a request runs immediately. Ending a session cannot undo a change.

[If your network changes](docs/guide.md#if-wi-fi-drops-or-you-switch-networks), the agent pauses until the connection recovers. A new connection needs your approval.

Both people see changes to the same window. Background actions depend on app support. For independent work, use a separate test profile and database.

[Examples and troubleshooting](docs/guide.md) · [Agent tools](docs/guide.md#agent-interface) · [Networking](docs/guide.md#networking) · [Report a security issue](SECURITY.md)

## Build and verify

Use Node.js 22 or later and npm. Run on the target OS for native verification.

```sh
npm ci
npm start
```

After closing the desktop app, run the checks separately. The last command opens two temporary native windows and needs Accessibility on macOS.

```sh
npm run typecheck
npm test
node --test qa/packaged/native-resources.test.cjs
npm run build -- --production
npm ci --prefix qa/session
node qa/session/rehearsal.mjs
npx --no-install tsx qa/native/smoke.mts
```

Use `npm run dist:mac` or `npm run dist:win` for packages under `release/`, then run `node qa/packaged/verify-packaged.mjs` on the target OS. The build scripts disable publishing. See the [two-instance rehearsal](qa/session/README.md) and [native test](qa/native/README.md) for prerequisites and simulation boundaries.

The Electron [main process](src/main/main.ts) owns the local agent channel, lifecycle and [permission gate](src/main/hostSession.ts). The [renderer](src/renderer/renderer.ts) handles the two roles and WebRTC. [MCP and CLI](src/agent) share the [engine](src/engine.ts), which calls the bundled native automation tools or an approved shell.

See [release verification](RELEASE.md) and [how preview updates work](docs/guide.md#updates).

## Contribute

Start with a reproducible test case in a disposable app. Include the OS, CPU architecture, app version, the expected result and the first failing step. For UI actions, include whether the target was in the background and whether focus moved. Remove invites, desktop contents, command output and user paths before posting. See [security reporting](SECURITY.md) for sensitive issues.

## License

Pairkite is available under the [MIT License](LICENSE). It bundles [Vercel Labs agent-desktop](https://github.com/vercel-labs/agent-desktop) 1.4.1 (Apache-2.0), [PeerJS](https://github.com/peers/peerjs) and [Electron](https://www.electronjs.org/). See [third-party notices](THIRD_PARTY_NOTICES.md).
