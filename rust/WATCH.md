# Watch live and Mac host verification

## Lab dev.2 and Electron 0.6.4

From the Lab repository root, point `ZOOP_ELECTRON_SOURCE` at the Electron 0.6.4 checkout. Use the installed Electron dependencies, macOS Swift compiler and local coturn for the relay case.

```sh
export ZOOP_ELECTRON_SOURCE=/absolute/path/to/electron-checkout
node rust/qa-rtc.mjs --audio
node rust/qa-rtc.mjs --audio --relay
```

Both host directions passed with WebKit and Chromium using a muted image, then a requested audio sample and image, owner takeover, handback and a fresh read. The relay case interrupted local TURN for two seconds. These checks use synthetic samples and test capture callbacks. They do not verify physical audio devices or a wide-area network. Leave both source overrides unset and omit `--audio` to exercise the Electron 0.6.3 fallback without Watch live.

## Earlier test notes

**Release hold, 17 December 2026.** Keep the installed Electron 0.6.3 app and profile. Only use Lab packages in isolated profiles. See [prior build checks and raw artifacts](evidence/watch/checks.txt), [package digests](evidence/watch/SHA256SUMS) and [remaining release gates](MATRIX.md).

## Source follow-up for busy commands

**All existing Lab binaries and the unsigned layouts predate this fix.** The checksums and package measurements below describe the earlier build from `c16cb00`. No packages were rebuilt for this follow-up.

Previously the viewer closed after nine busy replies. The host deferred frames for the entire command review and execution. The updated link gives non-visual commands an 80 ms head start at most once per 500 ms. More than 64 KiB queued still defers a frame before capture or delivery. Rust keeps one capture in flight and checks sharing, ownership, visibility, rate and generation independently of command duration. On the third consecutive busy reply the viewer clears stale pixels. From the fifth reply it waits one second between pulls. An unanswered pull still times out after five seconds.

Focused checks on 17 December 2026 passed TypeScript checking and 17 tests using `tsx --test src/renderer/link.test.ts src/renderer/dial.test.ts src/shared/watch.test.ts`. In an offscreen WKWebView, the viewer stayed open through 11 busy replies, cleared on the third, recovered when the queue drained, discarded a late frame on revocation and timed out on silence. A second offscreen check used the Tauri web bridge and real review dialog with simulated IPC and JPEGs. It returned 12 frames during review and 12 during a pending terminal request. Take control blocked the next pull. No real command or desktop capture ran.

A follow-up check compiled the source at `7dd71fa` in an isolated Apple silicon environment using Rust 1.100.1 and a synthetic WebM. With `cargo test --locked --target aarch64-apple-darwin`, 40 app tests and 3 CLI tests passed, including the extended `live_view_needs_host_consent_and_status` test. The standard test run skipped six separately invoked integration fixtures. The packaged apps were unchanged. Native Windows execution and attended desktop capture remain open.

## Consent and compatibility

The helper offers `liveView:1` in hello. The host echoes that version only after approval and only if offered. Version 1 of the base protocol is unchanged. An older peer leaves the button hidden. An updated helper sees Watch live when connected, disabled until Share screens is on. This is a view of **all shared displays**, including notifications. The viewer has no input or save action. Closing it leaves agent access and separately authorized recordings alone.

A pull allows one JPEG on the same authenticated link. IDs increase for the link lifetime. Widths are 640, 960 and 1280. The host limits JPEGs to 98,304 bytes and 1280 × 1080, one outstanding capture and at least 100 ms between starts. It checks the view grant, host role, active share, visible bar, session generation and layout. Command traffic takes priority. The viewer drops late frames and clears its canvas on close, hide, loss, withdrawal or takeover. The host's Watching indication can linger up to the inactivity timer and next status tick. No live image enters agent history or creates a point reference. This cannot prevent a peer from using external capture tools.

Take control **before** private input. The credentials filter removes recognized secure fields and descendants, including references. A credential query or protected snapshot blocks a targeted fallback photo of that window, including from a legacy helper. A partial read cannot lift the block. A complete non-private read or a new session can. The guard survives ref eviction and control changes. After exceeding 128 blocked targets it denies all targeted fallback photos for that session. Unmarked fields and visible pixels may still contain secrets. Untargeted photos, Watch and recordings use independent sharing controls. Never rely on filtering to hide visible credentials.

On Mac, approval and live controls distinguish Accessibility, Screen Recording and folder access. Choose folder passes one session path to **new** commands and interactive shells via ZOOP_PROJECT. Take control before editing a live selection. The picker blocks Give back until dismissed. Clearing the terminal grant clears the path. The path does not sandbox commands. Use the exact requested directory and avoid scanning protected folders. Handle OS prompts locally. See [client usage](CLIENTS.md) for normal quit, pending save prompts, stale refs and shell recovery.

## Measurements for the Lab build before the busy-command fix

All seven [package hashes](evidence/watch/SHA256SUMS) were checked locally. The Windows numbers come from archive inspection. The Mac runs alternated disconnected, freshly extracted apps on the same machine using disposable profiles. The OS disk cache was warm. The startup measurement ends at the first authenticated status response and can precede UI readiness.

| Measurement | Electron 0.6.3 | Rust Lab |
|---|---:|---:|
| Mac DMG bytes | 115,166,428 | 12,550,419 |
| Mac ZIP bytes | 121,234,593 | 11,319,161 |
| Mac extracted app bytes | 278,918,729 | 33,533,467 |
| Windows setup bytes | 108,835,816 | 7,248,996 |
| Windows archive payload bytes | 348,216,837 | 25,340,959 |
| Mac median first status across 3 runs | 195.04 ms | 177.15 ms |
| Mac median CLI session query across 15 runs | 138.35 ms | 6.24 ms |

[Startup samples](evidence/watch/measurements.json) and [component sizes](evidence/watch/artifacts.json) include raw measurements. The median idle CPU sample rounded to zero for both builds. System WebKit processes fall outside the measured app tree. The RSS samples cannot establish total memory savings.

| Six offscreen trials, median ms | [Alone](evidence/watch/views.json) | [With synthetic movie](evidence/watch/views-recording.json) |
|---|---:|---:|
| Three windows in parallel | 13.64 | 12.10 |
| Three windows serially | 36.73 | 35.29 |
| Focus, shortcut, find | 25.33 | 24.56 |
| Click and wait for a result | 19.59 | 20.00 |

The 960 × 540 synthetic movie measured [12.02 fps alone](evidence/watch/movie-solo.json) and [11.95 fps with the window workload](evidence/watch/movie.json). The overlapping run decoded 169 frames over 14.142 seconds of a 15.330 second run. A 1.15 second hold was excluded. Both movies had zero red private markers and passed indexed seeks. The viewer exercised three synthetic pulls including a canceled one. This does not measure a continuously watched physical desktop.

## Repeat isolated checks

Follow the [build instructions](README.md). Use a private temporary home for the native fixture. It creates only its own transparent Mac application. It checks trust without requesting it. If refused, record the missing permission and leave it unchanged.

```sh
set -eu
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
xcrun swiftc -O native/Point.swift -o "$work/PairkitePoint"
HOME="$work" CFFIXED_USER_HOME="$work" ZOOP_POINT="$work/PairkitePoint" node qa/native/quit-mac.mjs
bash rust/qa-views.sh
bash rust/qa-movie.sh
node rust/qa-transfer.mjs
node rust/qa-mixed.mjs
ZOOP_062=1 node rust/qa-mixed.mjs
for route in direct relay; do
  args=()
  if [[ $route = relay ]]; then args=(--relay); fi
  node rust/qa-rtc.mjs ${args[@]+"${args[@]}"}
  ZOOP_062=1 node rust/qa-rtc.mjs ${args[@]+"${args[@]}"}
  ZOOP_BOTH_RUST=1 node rust/qa-rtc.mjs ${args[@]+"${args[@]}"}
  ZOOP_ELECTRON_SOURCE="$ELECTRON_CHECKOUT" node rust/qa-rtc.mjs ${args[@]+"${args[@]}"}
done
```

Use Bash and set ELECTRON_CHECKOUT to the trusted, updated Electron source tree. The legacy tests use pinned Git objects. TURN runs locally with disposable credentials and blocks other destinations. The RTC fixture compiles each peer's protocol, recovery and Watch modules and simulates approval with a fixture key. It checks one JPEG where negotiated, matching proofs, handoff, a lost action response, one counted action, resync and a 200 kB response. Iroh loopback separately checks pinned identities, a Watch pull and busy reply, disconnection and a new endpoint address. These checks do not exercise a public relay or production signaling.

The separate WKWebView fixture uses synthetic pixels and invokes the viewer handler directly. It checks four open/close cycles, late decode, lower resolution on failure, revocation, concurrent movie, private interval, seek, clean restart and resource cleanup. The offscreen view fixture uses WebKit and AppKit controls with an adapter. It verifies zero dispatch for stale focus/click batches and the targeted fallback guard. Timings exclude native desktop enumeration and display acquisition.

## Later attended checks

1. Use isolated Mac and Windows accounts with fixture windows only. Pair both directions with an updated peer and with 0.6.3. Check the comparison code, disabled states, owner bar visibility in compact and expanded modes and no Watch offer to legacy peers.
2. On direct and forced fallback connections, open, resize, then close the viewer while a bounded batch and a separate recording run. Verify traffic stops, the agent continues, the recording remains playable and Watch creates no history item, media file or point reference. Measure RTT, throughput and CPU under load.
3. Use a harmless synthetic marker for private entry. Take control during a pending pull. Verify viewer clearing, no returned marker frames and no recorded private interval. Withdraw a grant while held. Check display changes, lock, sleep and network loss. Confirm no stale action, automatic viewer reopening or unapproved share after handback.
4. Test denied Mac permissions, picker cancellation and approval, session path removal and a normal quit with an unsaved document. Verify exact owner and window, safe refusal, no automatic replay, no permission resets and no substituted action. Run the [Windows workload](REHEARSAL.md) and the signed upgrade and rollback gates before reconsidering release.
