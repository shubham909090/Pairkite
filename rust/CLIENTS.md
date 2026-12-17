# Zoop clients for 0.7.0-dev.1

Use disposable profiles for these unsigned Lab builds. Keep the working 0.6.3 installation and its configuration. The clients use the local desktop's authenticated endpoint. Installing a client grants no access.

## Install and select a desktop

Verify the archive against clients.sha256. Unzip the matching native CLI into an empty, user-owned directory. Call its absolute path or add that directory to the current shell's PATH. The native commands are zoop, pairkite and windowharbor. Use the console executable on Windows. The desktop also includes a console client at `Zoop Lab.app/Contents/MacOS/zoop-cli` or `%LOCALAPPDATA%\Programs\Zoop Lab\cli\zoop.exe`. The bundled native client opens its sibling desktop with `open`. A standalone client checks standard installation paths and refuses ambiguous installations. Open explicit profiles manually.

```sh
zoop --version
zoop --help
zoop guide
zoop --user-data-dir="/absolute/disposable/profile" doctor
zoop --user-data-dir="/absolute/disposable/profile" session
```

Give the desktop the same first argument when launching a test profile. All new clients accept an absolute PAIRKITE_PROFILE environment variable. The first native profile flag takes precedence. Otherwise discovery requires a single endpoint among Zoop, Zoop Lab, Pairkite and WindowHarbor under Application Support or roaming AppData. With multiple profiles, explicitly select one. Never share a live Electron data directory with Rust. A stopped or stale endpoint needs a desktop restart. Inspect state after any uncertain delivery. Inputs are never retried by discovery.

The released Node client needs Node 22 or newer and an explicit PAIRKITE_PROFILE for Lab. To install the new optional Node client and SDK offline, use an empty project and run `npm install --offline --ignore-scripts --no-audit --no-fund /absolute/path/pairkite-cli-0.7.0-dev.1.tgz`. Run the aliases under node_modules/.bin. Use `await require('@pairkite/cli').run('session')` in an async function. Native clients require no Node runtime. To use the Rust SDK, extract zoop-client-rust.tar.gz, add a path dependency on zoop-client and call `zoop_client::call(&zoop_client::discover()?, serde_json::json!({"kind":"session"})).await?` from a Tokio runtime with I/O and time enabled. Building the SDK offline needs the locked crates cached or vendored.

## Agent use

Configure a stdio server with the absolute native console path and arguments `["--user-data-dir=/absolute/profile","mcp"]`. The Node equivalent uses `["mcp"]` and PAIRKITE_PROFILE. The desktop entry point accepts `--mcp` and `--cli`. Existing Electron command paths keep running Electron until the owner explicitly switches the registration. Check for zoop, pairkite and windowharbor before adding another entry. Back up the configuration, change only the intended server, restart the client and verify session and guide. Restore the previous entry to roll back. Optional `zoop skill install agents`, `codex` or `claude` writes the guide to that user's skill directory. Review the destination first.

Normal data commands return JSON on stdout. Help, version and guide return text. Failure exits 1 with diagnostics on stderr. Doctor also emits a status object. MCP uses line-delimited JSON-RPC and indicates tool failures in the result. Remote work needs an approved connection. Local work starts with `zoop local start` and explicit desktop approval. End with `zoop local stop`. Prefer one bounded batch for focus, shortcuts and verification. Re-inspect after handback or a changed ref. Leave private entry and OS decisions to the owner.

The compatibility checks cover the 0.6.3 request vocabulary. Features depend on the connected host. Use batchVerify and screen capabilities from the live session. Older peers may return WebM. Check the returned path and format. The 0.6.2 tests cover proofs, framing, recovery and host cancellation. No complete live cross-platform session has been certified.

To remove a standalone client, remove its dedicated directory and the PATH entry. Remove only registrations or skills added for that client. Removing the client preserves desktop data.
