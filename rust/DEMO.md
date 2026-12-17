# Windows demonstration follow-up

**Hold the Rust release.** The Sol Windows demonstration reported 134 command groups, 15 failures, 41 standalone snapshots and zero batches. These counts come from the demonstration report. The input trace and a disposable Windows session were unavailable here. There is no post-change Windows failure rate. Keep the working Electron 0.6.3 installation in service.

## Repeatable checks on macOS arm64

Run the [build steps](README.md) first through the frontend build. Then run the two scripts from the repository root with the Rust toolchain on PATH. Both remove their private working directories on exit.

- `bash rust/qa-views.sh` builds a test adapter and two isolated AppKit processes. One owns two offscreen WKWebViews with actual DOM controls. The other owns an NSTextField in a third window. The Rust engine issues requests through the adapter and counts launches. The adapter reads fixture data and executes fixture operations only. Focus flags and the keyboard safety result are simulated. No global desktop automation, real browser account or personal input participates.
- `bash rust/qa-movie.sh` runs the renderer, Media and VideoStream in a nonpersistent WKWebView against synthetic JPEG frames. The Rust recorder reassembles the encoded data in 113-byte fragments, rejects duplicate indices, and finalizes an indexed MP4. AVFoundation seeks forward, backward and into the last 50 ms. FFprobe checks the only track is video, timestamps increase strictly, PTS equals DTS, every duration is positive and multiple keyframes exist. FFmpeg decodes all frames and separately seeks to the last keyframe. A request past the final sample start can give FFmpeg zero frames with accurate seeking, so the separate AVFoundation check covers that interval.

### Window workload

Each row is the median of six trials. Serial and concurrent order alternated. [Raw samples](evidence/views.json) include launch counts where instrumented. Timings start at Rust engine dispatch and end after the result, excluding CLI startup and transport.

| Workload | Separate run | During synthetic recording | Adapter launches |
|---|---:|---:|---:|
| Three windows read serially | 37.602 ms | 34.303 ms | 9 |
| Same windows read concurrently | 12.632 ms | 11.729 ms | 5 |
| Focus, press and find | 24.491 ms | 24.024 ms | 6 |
| Click and wait for Ready | 19.785 ms | 19.735 ms | Uncounted |

The [overlapping run](evidence/views-recording.json) uses separate processes on the same Mac. The recording source is synthetic. Six short trials and different scheduling do not establish an overhead percentage.
One inventory can serve overlapping readers. A new input turn takes an exclusive lock and clears that inventory. Inputs still get fresh lists. The two windows sharing a browser PID exposed an overstrict rejection in the first test. The final run allowed one unambiguous foreground window and denied no focus, double focus, changed PID and a protected prompt. Six counted clicks succeeded, with no additional clicks after six stale attempts. A transient toolbar-only result recovered after a single scoped read. Persistent missing content and duplicate refs exposed no actionable target. The fixture also tested one checked focus attempt before a shortcut. Native OS focus theft during dispatch remains a release gate.

### Recording

The [media trace](evidence/movie.json) measured 15.266 s wall time and 14.116 s active fixture time. The silent H.264 movie ran for 14.105 s, 11 ms from the separate active clock. All 170 frames decoded at 12.05 fps. No red private markers appeared and there were zero source reads during the hold. The second start received a different handle. Revocation during the second hold blocked a third start. The separate clip measured 2.000 s. The earlier 39ec3ce run decoded 10 frames in 3.406 s. A native timer now drives the WebView during recording. The fixture uses a Swift timer for the same event the packaged Rust runtime emits.

The [Rust frame benchmark](evidence/frame-cost.json) feeds two synthetic 3840 × 2160 RGBA tiles into one 1920 × 540 RGB image. Each of 12 alternating pairs produced identical JPEG bytes. Median composition took 24.227 ms in the earlier path and 1.812 ms after sampling directly into RGB. Including JPEG encoding and base64, the medians were 32.298 ms and 9.800 ms. Source acquisition, IPC, WebView decoding, video encoding and disk writes are outside these timings.

This covers the media bridge, codec, Rust receiver, muxer and native playback using test data. It does not exercise a real monitor, a peer connection, a physical takeover or a Windows decoder. The clip check uses the same Rust muxer via the fixture receiver. Test the actual multipart clip path with large, changing displays before release.

## Client contract

- Use `zoop batch focus w-1 press w-1 ctrl+l find w-1 Address` or `zoop batch click @abc:e4 wait-for w-1 Ready` with live IDs. Prefix local commands with `zoop local`. Up to 12 steps are validated before dispatch. Only a final observation can poll. Snapshots advertise `batchVerify:true` so supported clients can use a single action-plus-observation batch. Older peers retain the separate read path. No action is automatically retried after a failed verification.
- A stale or ambiguous ref can trigger a read of its previously known window. Matching uses short keyed role and name digests, discarded on reset. Inspect fresh candidates before deciding. A missing page or filter miss can request `snapshot w-1 --visual-fallback` or MCP `visualFallback:true`. This may show **all shared displays**. It requires current screen sharing and a single verified foreground target before and after capture. It never initiates input. Do not request it during private entry.
- Recording permission lasts for the current share. Only clean explicit completion can retain it for another separately requested video. Take control pauses work and recording. Give back requires the same live approval. Revocation, network interruption, sharing end and display changes invalidate capture. The media receiver discards interrupted partial transfers. Recovery removes only recognized Lab partial files under valid History directories while holding the profile lock.
- New helpers request `format:"mp4"` for clips and movies. Lab peers additionally negotiate `avcSamples:true` and an `avc1` reply for framed AVC samples. The helper writes the MP4 index. An ordinary MP4 request uses MediaRecorder where available. Older requests use the WebM path. For raw containers, the helper selects the extension from the returned bytes and rejects unknown headers. The [mixed-engine tests](REHEARSAL.md) cover transport and recovery. A separate queue fixture passes synthetic MP4 and WebM through the 0.6.3 producer and Rust receiver, including interrupted cleanup. Live mixed-version media remains open.
- History resolves `playback.file` and `playback.offsetMs` only against a finalized movie in that session. A monotonic clock excludes held time and stops before final transfer. The UI seeks with a short lead-in. The local agent must have a valid, explicit History share to retrieve markers. Real peer latency can affect alignment.

## Open acceptance checks

Repeat the Sol tasks with a counted fixture and retained operation trace in a disposable Windows VM. Record successes and failures by cause, standalone snapshots, batches, elapsed time and native launches. Verify denial before consent, wrong foreground, a replaced process, private entry, lock, display removal, repeat recording in one share, revocation during a hold, media cleanup, seek links and per-session deletion. Force a network change during input and verify no replay. Run the same workload on optimized 0.6.3 and Lab on the same hardware. Include attributed WebView memory, CPU, cold UI readiness, recording overhead and installed bytes.

The [release matrix](MATRIX.md) tracks outstanding signing, compatibility, permissions, update, rollback and installer gates. No Windows execution, developer signing identity, production migration or permission continuity has been demonstrated by these tests.
