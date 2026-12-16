# WindowHarbor 0.1.0 verification

This is a preview for **Windows x64** and **Apple silicon Macs**. The builds lack trusted publisher signatures. Use disposable accounts with sample data. There is no automatic update service.

[Windows x64 and macOS arm64 both passed](https://github.com/shubham909090/WindowHarbor/actions/runs/49800059599) on commit `01edc3d`. The [preview downloads](https://github.com/shubham909090/WindowHarbor/releases/tag/v0.1.0) are the artifacts from that run. Both workflow archives matched the SHA-256 digests reported by GitHub. All 12 files in each application bundle’s `dist` directory matched the local build after accounting for Windows line endings in HTML and CSS.

## What the checks cover

| Check | Evidence and limits |
| --- | --- |
| TypeScript and tests | 83 tests selected on macOS and 74 on Windows. Platform-specific cases include Windows PowerShell, Unicode and child-process cleanup. Unit tests use a stand-in for GUI automation. On the development Mac, a fresh install from the committed lockfile rebuilt the same application files byte for byte. |
| Background controls on Windows | The [native test](qa/native/README.md) uses the packaged automation binary and a small Electron app with renderer accessibility enabled. It found the controls by name, set a field and pressed a button once while a different window kept focus. It rejected a stale reference. A second test drove the field and button through MCP over the approved WebRTC session and confirmed that another click was refused after permission withdrawal. Other apps may expose different accessibility behavior. |
| Background controls on Mac | On an Apple silicon Mac with Accessibility granted and Screen Recording off, the release engine set the test field, pressed the button exactly once and refused a stale reference. The foreground window kept focus. A separate [local MCP rehearsal](qa/session/README.md) repeated the background actions through two development app instances and confirmed that revoking access blocked a second click. These checks ran locally after the release build. |
| Installer on Windows | The [installer test](qa/packaged/WINDOWS-INSTALL.md) installs per user, opens the window, checks the CLI and all seven MCP tool definitions through a real stdin pipe, quits, checks endpoint removal and uninstalls. The harness removes the installer cache left by electron-builder. |
| Mac package | Mounted the DMG read-only, compared its application payload with the ZIP and checked the native binary checksums. Launched the packaged app with a temporary profile and checked the disconnected CLI, MCP handshake, tool list, session and status. |
| [Paired session](qa/session/README.md) | Two actual Electron windows with isolated profiles use local PeerJS and a loopback TURN server. The test compares digits, accepts read-only access, calls the native status tool over CLI and MCP, then verifies denial before permission and a successful approved shell command. It exercises the actual command review window, decline, Escape, literal multiline content, permission withdrawal and ending via the banner. |
| Interrupted session | The test host receives simulated Electron lock events. The helper loses access through the window, CLI and MCP. Separate local runs passed with simulated suspend and loss of the banner renderer. This does not demonstrate a physical screen lock or wake. |
| Agent setup | The development Mac registered real Codex and Claude Code executables in temporary profiles with a Finder-style search path and a simulated confirmation. It detected repeat registration. The T3 prompt and generic MCP configuration were checked without editing a user's agent configuration. |
| Public signaling | Two profiles on the same Mac compared verification codes using the default public settings. Rejection kept the helper disconnected. A second run accepted read-only access, queried native status and disconnected from the helper. A malformed private configuration disabled both roles. These checks do not establish reliability between different networks. |
| Dependencies | The production-only npm audit and separate rehearsal audit reported zero findings. The full audit lists 11 moderate findings involving glob and minimatch in the build toolchain. PeerJS is bundled from devDependencies, so a production-only audit cannot certify the shipped app. |

See the [workflow and run history](https://github.com/shubham909090/WindowHarbor/actions/workflows/verify-desktop.yml). Jobs use disposable GitHub-hosted Windows and Mac machines. Packaging never publishes automatically.

## Before production use

- [ ] Verify the installed Mac app’s own Accessibility grant and repeat the background actions with a helper on a second computer.
- [ ] Pair clean Windows and Mac installations in both directions across separate networks. Test direct and relayed sessions, refusal, expired invites, network loss, revocation during long commands, physical lock and sleep, reconnect and both stop buttons.
- [ ] Verify each coding client from its normal launch environment, including Windows paths with spaces. Check restart, removal, update and pre-existing MCP entries.
- [ ] Try the intended apps with disposable data. Include background work, native dialogs, multiple monitors and scaling. Check that an unsupported action or elevated window fails safely.
- [ ] Independently review consent, networking, dependency advisories, relay availability and release infrastructure.
- [ ] Sign Windows executables and installer. Sign the Mac app with Developer ID, notarize and staple it. Test both on clean machines with the platform's normal protections enabled.

## Verify a download

Download the installer and `SHA256SUMS` from the same release. From the folder containing the download, calculate its SHA-256 digest and compare it with the line for the exact filename. A match confirms the downloaded bytes match the published file. These checksums do not authenticate the publisher.

On Windows in PowerShell, run

```powershell
Get-FileHash .\WindowHarbor-Setup-0.1.0-x64.exe -Algorithm SHA256
```

On macOS, run

```sh
shasum -a 256 WindowHarbor-0.1.0-arm64.dmg
```

## Reproduce

Follow [Build and verify](README.md#build-and-verify). Use the target OS to create installers. If cross-building for Windows on Apple silicon, build first and pass `--win --x64 -c.toolsets.nsis=1.2.1 --publish never` to electron-builder. Native Windows builds use the default compiler.
