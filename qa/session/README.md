# Session rehearsal on localhost

An end-to-end run of a full Pairkite session between **two real app instances** on one machine:
invite → matching verification codes → host approval → native status → shell refused/approved/denied →
live revoke → stop from the banner. It checks the helper's agent entry points (`--cli` and `--mcp`) at each stage. The connected test starts MCP with the exact command and arguments from Agent setup. The lock-screen run also verifies that temporary profiles offer only **Copy for agent** and that the prompt keeps the correct profile path, including spaces.

This is a separate dev-only package. It is not part of the app bundle (`electron-builder.yml` ships only `dist/`
and `package.json`), not part of `npm test` or `npm run check`, and runs as a separate CI step.

## What is real, and what is simulated

Local desktop testing simulates the Cancel and View only responses on a disposable app instance. The standalone session and native status calls are real. On hosted Windows, three independent clients also exercise controls in three disposable apps with separate click receipts.

The default Mac rehearsal simulates the helper’s Accessibility reading changing from off to on and back. The real window must update without a focus change or permission prompt. The test restores the original API before pairing and never changes System Settings.

| Part | Real or simulated |
| --- | --- |
| Two Electron instances of the built app (`electron .` from the repo root, `dist/`) | **Real**. Each has its own throwaway `--user-data-dir`, a throwaway `HOME`, and `--use-mock-keychain`. |
| Signaling | **Real** PeerJS against a **local** `PeerServer` on `127.0.0.1` with a random port. The public PeerJS cloud is never used. |
| WebRTC data path | **Real** data channel. The only ICE server is a loopback TURN relay (`node-turn`, `127.0.0.1`, random UDP port, random credentials). |
| Invite, codes, approval, grants, revoke, stop | **Real**, driven by clicks in the app's own windows (Playwright). |
| Helper `--cli` and `--mcp` | **Real** child processes talking to the running helper window over its private local IPC. |
| Native engine `status` | **Real**, read-only (`agent-desktop status` on the host side). |
| Shell command | **Real**. The host prints fixed test markers using printf on macOS or Console.Write on Windows. |
| Command approval | **Real**. Playwright checks the helper name, literal command text and default focus on **Don’t run**. It approves only the fixed marker. Unexpected native dialogs fail the run. |

By default the rehearsal does not list or drive desktop windows. The Windows CI job enables an extra desktop test on a disposable GitHub-hosted runner. You can opt in locally on a Mac. It selects two test apps by PID and randomized titles. The second app uses AppKit on macOS and Windows Forms on Windows. The test reads both apps in one MCP call, edits a field, checks the new snapshot, switches to the CLI to press a button in the second app, then uses a ref from the first app again. The native button reports its click count independently. On macOS the test minimizes both temporary workspaces, checks that the separate live bar remains visible and restores the workspaces after the actions. It verifies that another window kept focus, then withdraws permission and confirms that another click fails. The host app's own windows must be absent from the list.
Each instance cancels every request that is not `file:`, `data:`, `blob:`, `devtools:` or loopback, and the run fails if one was attempted.

The normal session opens an interactive shell, checks state across requests, then tests taking control on the bar and giving it back in the window. The Windows hosted fixture turns on **Share screens** on a disposable runner, captures a photo, tests visible mouse and keyboard input and a stale-frame refusal, then checks a silent MP4 or WebM clip. It minimizes, restores and focuses a fresh Notepad window. The normal reconnect run also retrieves one session through the CLI after disconnect, clears it and checks that another session remains. All test history is confined to the temporary helper profile.

## Prerequisites

- macOS or Windows (the native `status` step needs one), Node 22 or later.
- The repo's own dependencies are installed (`npm ci` in the repo root) and the app is built.
- An unlocked desktop. Two Pairkite windows and a banner open for about 15–30 seconds. Don't click them.
- Run it alone. Don't run a second copy or a normal Pairkite session at the same time.
- Only the optional Mac desktop test requires Accessibility. The default rehearsal checks `status` without requesting permissions.

## Run

Use the development runtime. The packaged builds disable the inspector this rehearsal requires.

From the repo root:

```sh
npm run build                  # compile dist/ (the rehearsal runs `electron .` against it)
npm ci --prefix qa/session     # once: installs only into qa/session/node_modules (scripts disabled by qa/session/.npmrc)
node qa/session/rehearsal.mjs  # or: npm run rehearse --prefix qa/session
```

### Live preview and Mac permission checks

After building, run `ZOOP_QA_WATCH=1 TD_QA_STOP=button PAIRKITE_QA_COTURN=direct node qa/session/rehearsal.mjs` on macOS. Use `tcp` instead of `direct` for a forced local TURN allocation. Both modes require coturn. Omit `PAIRKITE_QA_COTURN` to let the peers pick a route. On Windows set the same environment variables in PowerShell before running Node.

This mode substitutes a generated desktop, a test folder picker and Mac permission readings. It checks real peer negotiation, CLI access under load, closing and reopening the viewer, handoff, revocation, and new media in the isolated History directory. The separate `node --require tsx/cjs qa/session/video-codec.cjs` check covers simultaneous recording and takeover. Neither checks macOS privacy dialogs or real desktop capture.

To test an older build, set `TD_QA_STOP=button`, `ZOOP_QA_LEGACY_ROLE=helper` or `host`, and `ZOOP_QA_LEGACY_DIR` to a built 0.6.3 source directory. Leave `ZOOP_QA_WATCH` unset. That peer must still connect and the helper must have no live viewer button.

Options (environment variables):

| Variable | Effect |
| --- | --- |
| `WH_QA_PAIRED_UI=mac-fixture` | On a Mac with Accessibility granted to the launcher, add the background control test. Run `WH_QA_PAIRED_UI=mac-fixture node qa/session/rehearsal.mjs` from the repo root. Use a test account with private apps closed. Window metadata crosses the local connection. Only the test apps are snapshotted and acted on. This needs the Swift compiler from Xcode Command Line Tools. The value `1` is reserved for disposable Windows CI. |
| `PAIRKITE_QA_OUTAGE=1` | Force the built-in loopback UDP relay and discard real packets during the approved session. Test blocked requests, a permission change and recovery. With the default stop mode, also drop the entire data channel after saved pairing and confirm a new one requires approval. Leaves the OS network untouched. Use separately from `PAIRKITE_QA_COTURN`. |
| `TD_QA_STOP` | Defaults to `button`. Set to `lock-screen`, `suspend` or `banner-loss` to simulate the matching Electron event in the test host instead of clicking End. This does not lock or suspend the machine. Use `reload` or `banner-reload` to reload the actual host or sharing window during the session. |
| `TD_QA_VERBOSE=1` | Also print renderer console output, Electron stderr and TURN logs (each line truncated). |
| `TD_QA_SHOTS=/abs/dir` | Save screenshots of the app's own windows (home, setup, approve, connected, command review, active, banner) to that folder. Review these files for local paths before sharing. |
| `TD_QA_TIMEOUT_MS=180000` | Overall time limit. Default 180 s. When it runs out, everything is shut down and the run fails. |

## Results

Each step prints `[session] PASS …`. By default only page errors and warnings are logged. The last line is one of:

| Last line | Exit code | Meaning |
| --- | --- | --- |
| `RESULT: PASS` | 0 | Every check passed. |
| `RESULT: FAIL — …` | 1 | A check failed or timed out. Before this line, it prints the visible view and notice text of each window. |
| `RESULT: UNAVAILABLE — …` | 2 | A prerequisite is missing (no `dist/`, no Electron, unsupported OS). Nothing was tested. |

## Steps checked

1. Both instances load their own local `network.json` (port check through `window.harbor.config()`).
2. Before the session: `--cli session` says not connected, and `--cli status` fails. MCP `initialize` works, `tools/list` returns the expected remote tools and `local_history`, `remote_session` says not connected, and `remote_status` is an error.
3. The host invites and the helper joins. The verification codes on both sides are equal. Before approval, the helper is still not connected.
4. The host approves with **view only**. `--cli session` reports `helping: "Studio Mac"` and `{view: true, interact: false, terminal: false}`.
5. `--cli status` and MCP `remote_status` return the host's real native status, and the platform matches this OS.
6. `terminal` without the grant is refused, and the host shows **no** prompt.
7. The host enables session commands and two harmless markers run without prompts. The host switches to per-command review. The approved command returns `QA-approved` with exit code 0. The next requests are rejected by the button, Escape and withdrawing either view or terminal access while a review is open. The multiline command includes HTML that must remain plain text.
8. The host unchecks view live, and `status` is refused afterwards.
9. *End* on the banner stops the session. The helper shows its notice, and CLI and MCP report not connected.
10. On a normal stop, both apps restart in their disposable profiles. The helper tries a saved connection before the host starts listening, then retries. The host must still approve. The test verifies restored permissions, immediate commands, revocation, ending from the compact bar and forgetting both entries.
11. Neither instance attempted a non-loopback request, and the helper showed no dialog.

## Cleanup and isolation

- Everything lives in one `td-session-*` folder under `/tmp` (or `%TEMP%` on Windows): both profiles, the throwaway `HOME`, and the agent IPC endpoints. The folder is deleted at exit, including after a failure, a timeout or Ctrl+C.
- The test closes the apps (and kills them after 5 s if needed), kills any leftover CLI/MCP child, and stops `PeerServer` and TURN.
- Each CLI call has a 10 s limit and each MCP process a 10 s limit. Both are killed with SIGKILL when the limit runs out.

## Files

- `rehearsal.mjs`: the runner.
- `package.json`, `package-lock.json`: the dev-only dependencies `playwright-core@1.60.0`, `peer@1.0.2` and `node-turn@0.0.6`. `node-turn` is used only as a loopback relay. The test package pins patched versions of transitive dependencies.
- `.npmrc`: exact versions, no install scripts.

## Test Coturn locally

With `turnserver` on PATH and the same build and test dependencies as above, run each separately.

```sh
node --test scripts/relay/*.test.mjs
PAIRKITE_QA_COTURN=direct node qa/session/rehearsal.mjs
PAIRKITE_QA_COTURN=udp node qa/session/rehearsal.mjs
PAIRKITE_QA_COTURN=tcp node qa/session/rehearsal.mjs
```

Each starts a disposable, authenticated Coturn instance on loopback only. The direct case offers both relay transports but requires a non-relayed path. The other two restrict the test instances to relay candidates and check the transport of the selected candidate pair using Chromium stats. The checks run after both initial approval and reconnect. No address or credential is printed by the route check. The packaged app has no forced routing policy.

## Cross-machine read-only check

This separate test opens the Mac helper in a temporary profile and starts the Windows host on a disposable GitHub Actions runner. It uses public PeerJS signaling and real networking. Use a trusted checkout on the Mac with the same commit as GitHub main, a recent GitHub CLI with workflow access, OpenSSL and unzip. From the repository root, run the following commands.

```sh
npm ci
npm ci --prefix qa/session --ignore-scripts
npm run build -- --production
bash qa/session/cross-machine.sh
```

The script sends a fresh **public** key to the workflow. Only the Mac holds the private key and the script deletes it on exit. The workflow uploads the encrypted invite and a keyed digest of the comparison code as short-lived artifacts. The test automates approval **only** on the disposable Windows runner, only for the expected test helper and only with view enabled. It compares both codes, requests native platform status, withdraws view, confirms the next request is refused and disconnects. It never requests a window list, UI input or a remote shell.

With public defaults the test checks the selected route. A stalled WebRTC dial may show `iroh-relay` or `iroh` instead. A relay result reports the selected path at handshake, which can later change. You can set `WH_QA_ICE_FILE` to the absolute path of a private [network configuration](../../docs/guide.md#networking) with an `iceServers` list for an authorized TURN relay. The Mac copies only that list into its temporary profile. The workflow receives no relay credentials. This test does not change either installed application or any personal agent settings.

With an authorized relay configuration, set `WH_QA_FORCE_RELAY=1` alongside `WH_QA_ICE_FILE` to require an actual relayed connection. Omit the force flag to check automatic selection. Use a file with an `iceServers` array as described in the [network guide](../../docs/guide.md#networking). The helper reports only the selected candidate types and relay protocol.

### Concurrent reads on an attended connection

With the remote owner's approval, open 2–5 disposable test windows. Obtain their IDs with the helper's CLI and pass only those IDs to the script. It starts a separate MCP process per window, checks the session and View grant in each, then runs five rounds of simultaneous accessibility reads. It verifies window IDs and control references and prints timings only. It makes no clicks or edits. Take new snapshots afterward because each read replaces that window's refs.

```sh
node qa/session/parallel-read.mjs /Applications/Pairkite.app/Contents/MacOS/Pairkite w-123 w-456
```

Run `node --require tsx/cjs qa/session/video-codec.cjs` with FFmpeg on PATH to exercise the Electron recording renderer with a synthetic display. The test checks a pause, resumption, a second recording on the same grant, WebM compatibility and short clips. It denies real screen requests and deletes the temporary profile and media.

Run `node --require tsx/cjs qa/session/batch-cost.cjs` to compare individual CLI requests with batching, then separate and combined click verification. The transport uses a simulated 80 ms round trip and a fake desktop. Results measure overhead only.

## Compare packaged clients

Run this from the repository root with Node 22+. Pass the Electron executable, the Rust console client, then each extracted Node package entry point. On Windows use the EXE paths. On macOS use the executables under Contents/MacOS.

```sh
node --import tsx qa/session/clients.mjs "$ELECTRON_APP_BIN" "$RUST_CONSOLE_BIN" "$NODE_CLI" "$LAB_NODE_CLI"
```

The private echo server compares MCP tool schemas and actual CLI request objects across the binaries. No remote computer receives the requests. Run the standalone rehearsal separately for connection, live audio and handoff checks.
