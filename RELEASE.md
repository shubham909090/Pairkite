# WindowHarbor 0.1.0 verification

**Internal test builds only.** The local artifacts target Apple silicon and Windows x64. Keep real customer data and production systems out of testing. This project has no public release, hosted infrastructure or update channel.

## Evidence from the development Mac

| Check | Result and scope |
| --- | --- |
| TypeScript and unit tests | Type checking and all 71 tests selected on macOS passed. Desktop action tests use a fake native executable. Windows PowerShell cases require Windows. A clean npm install from the lockfile reproduced the compiled application files byte for byte. |
| Local session | Two real Electron instances with separate profiles and local PeerJS and TURN. Verified matching codes, view-only default, host approval, native status, CLI and all seven MCP tool definitions, denial before grant, real shell output, rejected command, permission revocation and banner stop. The test substituted deterministic answers for the native command dialog. |
| Interrupted sessions | Simulated Electron screen-lock, suspend and banner-loss events in separate paired runs. All three ended the session and both helper interfaces reported disconnection. The screen itself was never locked during testing. |
| Default network | Two instances on this Mac used public signaling, matched codes and declined the request. A denied helper remained disconnected. This does not establish reliability across two networks. |
| Helper setup | Called the registration logic with the real Codex and Claude Code CLIs, throwaway user directories and simulated confirmation. Both added the correct executable path and detected repeat registration. Checked the T3 prompt and JSON in the setup screen. Actual T3 settings were untouched. |
| macOS artifacts | Checked the DMG checksum, ZIP contents, app payload, native executables and sidecars. Ran the packaged CLI and MCP handshake. Native status reported Accessibility denied. |
| Windows artifacts | Cross-built the NSIS installer on macOS. Extracted the embedded x64 app and compared it, its ASAR and the native executable with the build inputs. No Windows installation or execution has been verified. |
| Dependencies | The production dependency audit and isolated rehearsal audit reported zero findings. The full npm audit reported 11 moderate findings in packaging dependencies involving glob and minimatch. PeerJS is bundled from devDependencies, so the production-only audit alone cannot certify the shipped app. |

See [verification workflow](.github/workflows/verify-desktop.yml). It builds from the lockfile, rehearses sessions, packages without publishing, checks the bundled engine and runs a Windows desktop fixture. A workflow file by itself provides no evidence of a passing CI run.

## Before distributing

- [ ] Run CI on Windows x64 and macOS arm64. Confirm the PowerShell tests and installer checks pass on Windows.
- [ ] Run the [native fixture](qa/native/README.md) with macOS Accessibility granted and on an unlocked Windows desktop. Confirm a background field changes, the button fires once, an old reference is rejected and the other window keeps focus. Repeat against the installed app through a real helper.
- [ ] Install on fresh machines and pair in both directions across separate networks. Verify direct and relayed connections, refusal, expired invites, a dropped connection, revocation during a command, both End buttons, real lock/suspend, wake, and a fresh invite after disconnect.
- [ ] Confirm actual OS command prompts show the entire command, especially long or multiline commands and Unicode. Check Cancel, Escape and closing a prompt. Check the host can stop the session while a prompt is open.
- [ ] Exercise the supported coding clients from their normal launch environments, including Windows paths with spaces. Check removal, restart, update, uninstall and a pre-existing MCP entry.
- [ ] Use a disposable POS dataset. Inspect a named window while someone types in a different app. Check native dialogs, minimization, multiple displays, DPI scaling and unsupported elevated apps. Confirm no action touches a real order.
- [ ] Review the permission and networking boundaries independently. Resolve or document build-tool advisories. Test service capacity and failure handling before depending on public signaling and relay infrastructure.
- [ ] Sign the Windows installer and executables with a publisher certificate. Sign the Mac app with Developer ID, notarize and staple it. Verify the resulting files on clean devices, including Gatekeeper, SmartScreen, Accessibility and the native sidecars after signing. Generate checksums from the final signed artifacts.

## Reproducing checks

Run the commands in the [README](README.md) and the two QA guides. The test harness has no hooks inside the distributed build. On Apple silicon the project selects the NSIS toolset that includes a native compiler. A cross-build is useful for verifying the archive, but Windows behavior still requires a Windows test run.
