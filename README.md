# WindowHarbor

[![Desktop checks](https://github.com/shubham909090/WindowHarbor/actions/workflows/verify-desktop.yml/badge.svg?branch=main)](https://github.com/shubham909090/WindowHarbor/actions/workflows/verify-desktop.yml) [![MIT license](https://img.shields.io/badge/license-MIT-12635d)](LICENSE)

**Let a coding agent help on another Windows PC or Mac.** It can read a window, fill a field or press a button by name. You choose what to share and approve each terminal request.

[![Watch a session from invite to disconnect](docs/demo.gif)](https://github.com/shubham909090/WindowHarbor/raw/refs/heads/main/docs/windowharbor.mp4)

[**Watch the 30-second demo**](https://github.com/shubham909090/WindowHarbor/raw/refs/heads/main/docs/windowharbor.mp4) · [What we tested](RELEASE.md) · [Build from source](#build-and-verify)

The recording uses two test profiles on one Mac. The version comes from a real command. We hid the invite and added captions and a pointer.

## Try the preview

[**Windows x64**](https://github.com/shubham909090/WindowHarbor/releases/download/v0.2.1/WindowHarbor-Setup-0.2.1-x64.exe) · [**Mac with Apple silicon**](https://github.com/shubham909090/WindowHarbor/releases/download/v0.2.1/WindowHarbor-0.2.1-arm64.dmg) · [Checksums and release notes](https://github.com/shubham909090/WindowHarbor/releases/tag/v0.2.1)

**Use a spare account and test data.** These builds lack trusted publisher signatures and Mac notarization. Windows or macOS may block them. Respect your device’s security settings.

1. **Install on both computers.** On Mac, drag WindowHarbor to Applications and open it from there. Only a Mac getting help needs [Accessibility for window controls](docs/guide.md#mac-accessibility).
2. **Set up the helper’s agent once.** Open **Agent setup**. Choose **Add** beside Codex or Claude Code and confirm. For T3 Code, choose **Copy prompt** and paste it into a chat. Start a fresh agent session.
3. **Get help.** Choose **Create invite**, then **Copy invite**. Send it privately. It expires in 15 minutes.
4. **Give help.** Paste the invite and press Enter. Compare the six digits on a trusted call. Names alone don’t prove identity.
5. **Choose access.** If the codes match, start with viewing only and select **Allow**. Change permissions at any time or click **End** on the floating bar.

<details>
<summary>See the home screen and approval controls</summary>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/home-dark.png">
  <img alt="Create an invite or paste one to join" src="docs/home.png">
</picture>

![Choose which permissions to grant](docs/approval.png)
![Review the exact terminal command](docs/review.png)

</details>

## Give your agent a starting point

**In the current source build**, open **Agent setup → Copy for agent**. Paste it into a local coding agent. The same button appears after you connect. The agent starts by checking the session and permissions. It can use the app's command line immediately if MCP is unavailable.

**Already using the 0.2.1 download?** After the one-time setup above, paste this into your agent.

> Use WindowHarbor. Call remote_session and tell me whether I'm connected and what I'm allowed to do. Wait for my task. Never ask me to paste an invite here.

The [agent guide](skills/windowharbor/SKILL.md) covers all seven tools and what to do if pairing stalls. The new buttons and offline guide are in source only.

## Before you share

- **Viewing** covers accessible content across apps, including background windows. Close private apps first. Results can reach the helper’s AI provider.
- **Using apps** can send messages, delete data or control a terminal app without another prompt. Grant it only to someone you trust.
- **Running commands** asks you to review each request through the terminal tool. Commands run with your account’s permissions. Ending a session cannot undo a change.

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

Start with a reproducible test case in a disposable app. Include the OS, CPU architecture, WindowHarbor version, the expected result and the first failing step. For UI actions, include whether the target was in the background and whether focus moved. Remove invites, desktop contents, command output and user paths before posting. See [security reporting](SECURITY.md) for sensitive issues.

## License

WindowHarbor is available under the [MIT License](LICENSE). It bundles [Vercel Labs agent-desktop](https://github.com/vercel-labs/agent-desktop) 1.4.1 (Apache-2.0), [PeerJS](https://github.com/peers/peerjs) and [Electron](https://www.electronjs.org/). See [third-party notices](THIRD_PARTY_NOTICES.md).
