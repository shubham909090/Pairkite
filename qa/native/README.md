# Native smoke test (manual)

A real, end-to-end check of `src/engine.ts` and the bundled `agent-desktop` binary against a throwaway
Electron window. It does not use Playwright, a network connection, or any new dependency.

## What it does

1. Starts `fixture/main.cjs` with Electron and renderer accessibility enabled at startup. It opens two windows, both titled with a random nonce:
   - **WindowHarbor QA Fixture &lt;nonce&gt;**: a labeled `QA Name` input, a `QA Apply` button and a status line.
   - **WindowHarbor QA Decoy &lt;nonce&gt;**: placed in front and focused.
2. In a separate Node process (`smoke.mts`, run by tsx) it loads `createEngine` from `src/engine.ts` and:
   - runs `windows` and restricts the search to the fixture process. If macOS returns only the application name, the test selects that process’s unique background window while the decoy is focused. It verifies the random title in the accessibility tree before acting. It never prints or snapshots other applications.
   - runs `snapshot` on that window and finds the field and button refs.
   - runs `setValue` and checks the DOM value of the input.
   - runs `click` and checks the button handler ran exactly once.
   - takes a new snapshot and checks the old ref is refused and changes nothing.
   - after each action, checks that the decoy window still has focus and the fixture window got no focus event.
   - checks that GUI ops never asked `confirmCommand` to approve a shell command (the test denies any such request).
3. Closes the engine and the fixture, including after a failure or Ctrl+C.

It never requests, prompts for, or works around OS permissions, and never passes `--headed`.

## Prerequisites

- Node 22 or later, and `npm install` already run in the repo. This installs `electron`, `agent-desktop@1.4.1` and `tsx`.
- macOS 13 or later, or Windows 10/11, on x64 or arm64.
- **macOS:** your terminal app (Terminal, iTerm, VS Code, …) must already have **Accessibility** permission under
  System Settings → Privacy & Security → Accessibility. Without it the test reports `UNAVAILABLE` and stops.
- **Windows:** no extra permission. Run from a normal (non-elevated) terminal in an unlocked desktop session.
- An unlocked screen. Don't click anything or switch windows while the test runs (about 10–20 seconds): the
  focus checks would fail.

## Run

From the repo root, on macOS or Windows:

```sh
npx tsx qa/native/smoke.mts
```

To use a different agent-desktop executable, set `AGENT_DESKTOP_BIN`:

```sh
AGENT_DESKTOP_BIN=/abs/path/agent-desktop npx tsx qa/native/smoke.mts        # macOS
$env:AGENT_DESKTOP_BIN="C:\abs\agent-desktop.exe"; npx tsx qa/native/smoke.mts  # Windows PowerShell
```

## Results

Each step prints a `[qa] PASS …` line. The last line is one of:

| Last line            | Exit code | Meaning                                                                |
| -------------------- | --------- | ---------------------------------------------------------------------- |
| `RESULT: PASS`        | 0         | Every check passed.                                                    |
| `RESULT: FAIL — …`    | 1         | A check failed. The message includes the fixture state it found.     |
| `RESULT: UNAVAILABLE — …` | 2     | A prerequisite is missing or Accessibility permission is not granted. Nothing was tested. |

## Files

- `smoke.mts` runs the checks.
- `target.mjs` identifies the fixture for the native and paired tests.
- `fixture/main.cjs`: the Electron main process. It reports DOM and focus state over stdin/stdout.
- `fixture/support.html`, `fixture/support.js`: the support window.
- `fixture/decoy.html`, `fixture/decoy.js`: the decoy foreground window.
