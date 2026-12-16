# Windows install smoke test

`windows-install.ps1` installs the real NSIS installer, opens the app, checks the agent entry points, and
uninstalls the app again, all on one machine. It is for **ephemeral GitHub-hosted Windows x64 runners**. It
installs software for the current user and deletes that user's Pairkite profile (and any earlier WindowHarbor profile).

## Run

PowerShell 7.2 or later (`pwsh`), Windows x64:

```powershell
pwsh -NoProfile -File qa/packaged/windows-install.ps1 -Installer release/Pairkite-Setup-0.5.1-x64.exe
```

`-Installer` takes the installer file, or a folder that holds exactly one `Pairkite-Setup-<version>-x64.exe`
(for example `${{ steps.packaged.outputs.out_dir }}` from `verify-packaged.mjs`).

| Option | Default | Meaning |
| --- | --- | --- |
| `-ExpectedSha256 <hex>` | none | Refuse unless the installer has this sha256. |
| `-DisposableAccount` | off | Allow a run outside a GitHub-hosted runner (see below). |
| `-InstallTimeoutSec` | 180 | Limit for the silent installer. |
| `-LaunchTimeoutSec` | 90 | Limit for the window and agent endpoint to appear, and for the app to quit. |
| `-CommandTimeoutSec` | 30 | Limit for each `--cli` call and for the whole MCP exchange. |
| `-UninstallTimeoutSec` | 120 | Limit for the silent uninstaller and for the files to disappear. |

Every wait has a limit. When a process runs past its limit, the script kills that process and everything it
started.

## When it refuses to run (exit 2, nothing changed)

- The OS is not Windows x64, or PowerShell is not x64.
- The machine is not a GitHub-hosted runner (`GITHUB_ACTIONS=true`, `RUNNER_ENVIRONMENT=github-hosted`).
  To run it on a throwaway account anyway, pass `-DisposableAccount` and set
  `WINDOWHARBOR_QA_DISPOSABLE_ACCOUNT` to that account's exact user name. Never use your own account or
  any other account that matters.
- Any of these already exists: `%LOCALAPPDATA%\Programs\windowharbor`, `%APPDATA%\Pairkite`, `%APPDATA%\WindowHarbor`,
  a Pairkite or WindowHarbor Start menu or desktop shortcut, the installer cache `%LOCALAPPDATA%\windowharbor-updater`,
  a Pairkite or WindowHarbor uninstall entry (HKCU or HKLM), a machine-wide install in Program Files, or a running
  `Pairkite` or `WindowHarbor` process. The install folder and installer cache keep the package name `windowharbor`
  so earlier WindowHarbor installs upgrade in place.
- The installer is missing, has an unexpected name, is not a PE executable, is smaller than 10 MiB, or does not
  match `-ExpectedSha256`.

## What it checks

1. Silent per-user install (`/S`): the install folder, the uninstall entry (`InstallLocation`, uninstaller path),
   the exe version matches the installer name, `app.asar` is present, and the bundled `agent-desktop` engine
   matches its sha256 sidecar.
2. With the app closed, `--cli session` fails and says Pairkite is not running.
3. Launch: the main window appears, and the agent endpoint file is written by the process that was launched.
   The endpoint must be a `\\.\pipe\windowharbor-*` named pipe. The script checks only the shape of the
   endpoint and never prints it.
4. CLI with no session: `--cli session` returns `connected: false` with a hint. `--cli status` fails with
   "not connected".
5. Private stdio MCP (`--mcp`): `initialize` (protocol `2025-11-25`, `serverInfo` is `pairkite` with the
   installer's version), `tools/list` returns the expected `remote_*` tools plus `local_history`, `remote_session` returns
   `connected: false`, and `remote_status` is an error that says "not connected". The server exits with code 0
   after stdin closes.
6. The script closes the main window. The app and all of its child processes exit, the endpoint file is
   removed, and `--cli session` says Pairkite is not running again.
7. Silent uninstall (`Uninstall Pairkite.exe /currentuser /S`): the install folder, the profile
   (`deleteAppDataOnUninstall`), the uninstall entry, the `HKCU\Software\<app guid>` key and the shortcuts
   are all gone, and no Pairkite process is left. electron-builder's uninstaller does not remove the
   installer copy in `%LOCALAPPDATA%\windowharbor-updater`. The script reports that folder as a warning
   (`::warning` on Actions) and then deletes it, because this run created it.

It never starts a session and never calls the engine against the desktop. It never changes system
policies or anything outside the paths above.

## Output and failures

Each step prints a `[win-install] PASS …` line. The last line is `RESULT: PASS`, `RESULT: FAIL — <reason>`
or `RESULT: REFUSED — <reason>`, with exit code 0, 1 or 2. On GitHub Actions, a failure or refusal also
creates an `::error` annotation. A failure message names the step that failed, what it expected, and a
clipped excerpt of the output, with long hex strings and pipe names redacted. If the app wrote anything to
stderr, a redacted excerpt follows.

After a failure, the script cleans up only what this run created. It stops processes started from the
install folder, runs the uninstaller, and then removes the exact install folder, profile folder, shortcuts
and registry keys that were confirmed absent before the install. It also deletes its own temporary log
folder.

## Workflow step (for integration)

```yaml
- name: Windows install smoke (real install/uninstall)
  if: runner.os == 'Windows'
  timeout-minutes: 15
  shell: pwsh
  run: ./qa/packaged/windows-install.ps1 -Installer '${{ steps.packaged.outputs.out_dir }}'
```
