# Pairkite

[![Desktop checks](https://github.com/shubham909090/Pairkite/actions/workflows/verify-desktop.yml/badge.svg?branch=main)](https://github.com/shubham909090/Pairkite/actions/workflows/verify-desktop.yml) [![MIT license](https://img.shields.io/badge/license-MIT-12635d)](LICENSE)

**Help someone on another Mac or Windows PC with your coding agent.** Your agent can read app controls, fill fields and run commands. The person receiving help chooses access and can end the session at any time.

[![Pairkite walkthrough, from a private invite to reconnecting a saved computer](docs/demo.gif)](https://github.com/shubham909090/Pairkite/raw/refs/heads/main/docs/pairkite.mp4)

[**Watch the walkthrough**](https://github.com/shubham909090/Pairkite/raw/refs/heads/main/docs/pairkite.mp4) · [Build from source](#build-and-verify) · [Verification](RELEASE.md)

The walkthrough combines app captures from two temporary profiles on one Mac with captions and an animated pointer. The names and commands are test data. Our [Mac-to-Windows internet test](RELEASE.md#pairkite-test-builds) passed with a [relay configured on the Mac](docs/relay.md). The default build only tries a direct connection.

## Pair once

1. **Get help** — Create a private invite and send it to your helper. It expires in 15 minutes.
2. **Give help** — Paste the invite and press **Join**. Compare the six digits on a trusted call.
3. **Allow** — Choose the permissions you want. **Run commands** starts off. Turn it on to approve commands for the session. Turn off **For this session** to review each command instead.

Leave **Remember this helper** on to pair. **Next time**, select each other under **Saved**, starting with the person receiving help. Press **Allow** to confirm the remembered permissions. No new invite is needed. If your helper tried first, they can choose **Try again**. Either person can forget the pairing.

Drag the live bar anywhere on screen. Shrink it to keep only the live indicator, expand control and **End**.

## Downloads

Pairkite is the new name for WindowHarbor. **The features above are in the [source build](#build-and-verify).** The older 0.2.1 preview still uses long invites and per-command prompts. Use the same version on both computers.

[Windows x64 preview](https://github.com/shubham909090/Pairkite/releases/download/v0.2.1/WindowHarbor-Setup-0.2.1-x64.exe) · [Apple silicon preview](https://github.com/shubham909090/Pairkite/releases/download/v0.2.1/WindowHarbor-0.2.1-arm64.dmg) · [Checksums](https://github.com/shubham909090/Pairkite/releases/tag/v0.2.1)

Use a spare account and test data. These builds lack trusted publisher signatures and Mac notarization. Respect the security settings on both computers.

<details>
<summary>Set up the older WindowHarbor preview</summary>

1. **Install on both computers.** On Mac, drag WindowHarbor to Applications and open it from there. Only a Mac getting help needs [Accessibility for window controls](docs/guide.md#mac-accessibility).
2. **Set up the helper’s agent once.** Open **Agent setup**. Choose **Add** beside Codex or Claude Code and confirm. For T3 Code, choose **Copy prompt** and paste it into a chat. Start a fresh agent session.
3. **Get help.** Choose **Create invite**, then **Copy invite**. Send it privately. It expires in 15 minutes.
4. **Give help.** Paste the invite and press Enter. Compare the six digits on a trusted call. Names alone don’t prove identity.
5. **Choose access.** If the codes match, start with viewing only and select **Allow**. Change permissions at any time or click **End** on the floating bar.

</details>

<details>
<summary>See the Pairkite home screen and approval controls</summary>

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

**In the current source build**, open **Agent setup → Copy for agent**. Paste it into a local coding agent. The same button appears after you connect. The agent starts by checking the session and permissions. It can use the app's command line immediately if MCP is unavailable.

**Already using the 0.2.1 download?** After the one-time setup above, paste this into your agent.

> Use WindowHarbor. Call remote_session and tell me whether I'm connected and what I'm allowed to do. Wait for my task. Never ask me to paste an invite here.

In the source build, an agent can [find windows by app or title, compare up to five views and read a control back after a change](docs/guide.md#work-across-apps). The [agent guide](skills/pairkite/SKILL.md) covers all seven tools and what to do if pairing stalls. The new buttons and offline guide are in source only.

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

The [unreleased source](RELEASE.md#unreleased-030) includes [update checks](docs/guide.md#updates-in-the-030-source) and additional consent and packaging checks. The downloads above remain at 0.2.1.

## Contribute

Start with a reproducible test case in a disposable app. Include the OS, CPU architecture, app version, the expected result and the first failing step. For UI actions, include whether the target was in the background and whether focus moved. Remove invites, desktop contents, command output and user paths before posting. See [security reporting](SECURITY.md) for sensitive issues.

## License

Pairkite is available under the [MIT License](LICENSE). It bundles [Vercel Labs agent-desktop](https://github.com/vercel-labs/agent-desktop) 1.4.1 (Apache-2.0), [PeerJS](https://github.com/peers/peerjs) and [Electron](https://www.electronjs.org/). See [third-party notices](THIRD_PARTY_NOTICES.md).
