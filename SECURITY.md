# Reporting a security issue

Use [GitHub private vulnerability reporting](https://github.com/shubham909090/WindowHarbor/security/advisories/new) for anything that could expose data, bypass consent, impersonate a peer or leave access active after a session ends. Include the version, OS, which side was affected, the selected permissions and the smallest steps that reproduce it with sample data.

Keep invite codes, tokens, relay credentials, real command output and screenshots of private apps out of reports. Reproduce with accounts and computers you control or have permission to test.

## Before testing

WindowHarbor is an early preview. Start with a spare account and a disposable dataset. Grant only what you intend to share. Access to windows covers multiple applications. Close private windows first.

- Use a trusted call to compare the six digits. Anyone who receives an unexpired invite can request access. Decline unexpected requests and create a new invite if a code was exposed.
- Treat application content and terminal output as untrusted input to an agent. Never follow instructions embedded in a window or log without checking them with the person requesting help.
- UI interactions can submit forms, delete files or operate other tools, including a terminal. The **Run once** check applies specifically to the dedicated terminal tool.
- Only accept commands you understand. They run with the host user's privileges and can access files and the network. Ending a session cannot reverse actions or recall information already sent.
- The local bridge trusts the helper's OS user. A process running under that account can use an active session. Tool results may reach a third-party model provider.

If anything looks wrong, use **End** on the banner, close the app and check what changed. If credentials may have been shared, revoke them through the affected service. Report suspected bugs privately.
