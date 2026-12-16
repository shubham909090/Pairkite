# WindowHarbor 0.1.0 verification

This is a preview for **Windows x64** and **Apple silicon Macs**. The builds lack trusted publisher signatures. Use disposable accounts with sample data. There is no automatic update service.

## What the checks cover

| Check | Evidence and limits |
| --- | --- |
| TypeScript and tests | 82 tests selected on macOS and 74 on Windows. Platform-specific cases include Windows PowerShell, Unicode and child-process cleanup. Unit tests use a stand-in for GUI automation. |
| Installer on Windows | The [installer test](qa/packaged/WINDOWS-INSTALL.md) installs per user, opens the window, checks the CLI and all seven MCP tool definitions through a real stdin pipe, quits, checks endpoint removal and uninstalls. The harness removes the installer cache left by electron-builder. |
| Mac package | Verified the DMG checksum, application payload and native binary checksums. Launched the packaged app with a temporary profile and checked the disconnected CLI, MCP handshake, tool list, session and status. |
| [Paired session](qa/session/README.md) | Two actual Electron windows with isolated profiles use local PeerJS and a loopback TURN server. The test compares digits, accepts read-only access, calls the native status tool over CLI and MCP, then verifies denial before permission and a successful approved shell command. It exercises the actual command review window, decline, Escape, literal multiline content, permission withdrawal and ending via the banner. |
| Interrupted session | The test host receives simulated Electron lock events. The helper loses access through the window, CLI and MCP. Suspend and banner loss have separate test modes. This does not demonstrate a physical screen lock or wake. |
| Agent setup | The development Mac registered real Codex and Claude Code executables in temporary profiles with a Finder-style search path and a simulated confirmation. It detected repeat registration. The T3 prompt and generic MCP configuration were checked without editing a user's agent configuration. |
| Public signaling | Two profiles on the same development Mac matched codes and declined a request. The helper stayed disconnected. This checks the public signaling path only. |
| Dependencies | The production-only npm audit and separate rehearsal audit reported zero findings. The full audit lists 11 moderate findings involving glob and minimatch in the build toolchain. PeerJS is bundled from devDependencies, so a production-only audit cannot certify the shipped app. |

See the [workflow and run history](https://github.com/shubham909090/WindowHarbor/actions/workflows/verify-desktop.yml). Jobs use disposable GitHub-hosted Windows and Mac machines. Packaging never publishes automatically.

## Before production use

- [ ] Verify the [native fixture](qa/native/README.md) on an unlocked Mac with Accessibility enabled. The local test process lacked the grant. Repeat with the installed application through a helper.
- [ ] Pair clean Windows and Mac installations in both directions across separate networks. Test direct and relayed sessions, refusal, expired invites, network loss, revocation during long commands, physical lock and sleep, reconnect and both stop buttons.
- [ ] Verify each coding client from its normal launch environment, including Windows paths with spaces. Check restart, removal, update and pre-existing MCP entries.
- [ ] Try the intended apps with disposable data. Include background work, native dialogs, multiple monitors and scaling. Check that an unsupported action or elevated window fails safely.
- [ ] Independently review consent, networking, dependency advisories, relay availability and release infrastructure.
- [ ] Sign Windows executables and installer. Sign the Mac app with Developer ID, notarize and staple it. Test both on clean machines with the platform's normal protections enabled.

## Reproduce

Follow [Build and verify](README.md#build-and-verify). Use the target OS to create installers. If cross-building for Windows on Apple silicon, build first and pass `--win --x64 -c.toolsets.nsis=1.2.1 --publish never` to electron-builder. Native Windows builds use the default compiler.
