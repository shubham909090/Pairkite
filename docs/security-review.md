# WindowHarbor internal security review

**16 December 2026.** A separate AI reviewer read the consent, transport, agent bridge and packaging code at `1887245`. The development team checked the findings against the implementation, made changes and ran regression tests. This was a source review with focused verification. An independent external audit and signed-update testing remain open.

## Changes in the unreleased source

| Boundary | Change | Verification |
| --- | --- | --- |
| Installed app | Reject Chromium remote debugging switches at startup. | Unit checks cover argument forms. A temporary Mac package refused all three options. |
| Pairing | Require one well-formed SHA-256 fingerprint per endpoint and a compatible greeting. Limit the initial greeting wait to 15 seconds. | Parser and timer tests plus a working two-instance session. The approval screen keeps the invite's normal expiry. |
| Approval | Discard a late proof. If a peer disappears during approval, close the old session. Show a clear failure if approval expires. | A temporary test build delayed delivery of the real approval response by three seconds. Cancelling from the helper during that delay closed the host banner and left the CLI disconnected. |
| Local agent | Replace the endpoint file atomically, restrict Unix permissions, and show the actual executable path before agent registration. | Endpoint and setup tests. Windows relies on the user's profile ACL. |
| Native tools | Compare all six Mac and Windows binaries against repository pins before signing. Reject package and binary override mismatches. | Packaging tests replaced both a fixture binary and its checksum. The build refused them. The pins come from the npm tarball verified against the lockfile. |
| Updates | Unsigned previews can check GitHub and open a fixed releases page. Development, custom-network and busy sessions restrict checks. | Automated update state tests, an Electron check against the real release list and simulated progress in the UI. Signed downloads and restart require a future test with publisher credentials. |

## What still matters

- Compare the six digits over a trusted channel. The name is supplied by the peer. An invite may remain on the clipboard or in clipboard history after use. Single-use and expiry limit its lifetime.
- **Use your apps** can operate terminal applications. Per-command review covers only the dedicated command tool. A command that has already run may have lasting effects.
- Accessible window contents and command output can contain sensitive text or instructions directed at an agent. Treat the data as untrusted. Processes running under the helper's OS account share the bridge's trust.
- Public signaling and STUN expose network metadata. The [network guide](guide.md#networking) explains the private configuration. The public cross-network test reached signaling but could not establish a data channel.
- The root production dependency audit reported zero advisories after the updater's semver override. The full audit reported 11 moderate findings in build dependencies involving glob and minimatch. The production-only audit excludes packages bundled from devDependencies. Run both audits when refreshing the lockfile.
- Review signing, release access, publisher verification, rollback, relay operation and cross-network behavior before a production launch. A passing suite cannot establish that a remote support app is free of vulnerabilities.

[Report a concern privately](../SECURITY.md)
