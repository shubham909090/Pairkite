// Launch flags the installed app refuses. Remote debugging would let any local process (or,
// with remote-allow-origins, a web page) drive WindowHarbor's windows and approve a session.
// Checked at module load, before ready: Chromium opens the DevTools endpoint after the main
// script has run, so exiting here means the port or pipe is never opened.

export const FORBIDDEN_SWITCHES = ['remote-debugging-port', 'remote-debugging-pipe', 'remote-allow-origins'] as const;

/**
 * The forbidden switches present in argv (without argv[0]). Matches the way Chromium parses
 * switches: a "--" or "-" prefix (and "/" on Windows), any case, an optional "=value".
 * Arguments after a bare "--" are not switches to Chromium, but they are still refused:
 * an extra refusal costs nothing, a missed one opens a debugging port.
 */
export function forbiddenSwitches(argv: readonly string[], platform: NodeJS.Platform): string[] {
  const found = new Set<string>();
  for (const raw of argv) {
    if (typeof raw !== 'string') continue;
    const match = (platform === 'win32' ? /^(?:--?|\/)([^=]+)/ : /^--?([^=]+)/).exec(raw.trim());
    if (!match) continue;
    const name = match[1].trim().toLowerCase();
    for (const forbidden of FORBIDDEN_SWITCHES) if (name === forbidden) found.add(forbidden);
  }
  return [...found];
}

export interface LaunchGuardDeps {
  isPackaged: boolean;
  argv: readonly string[];
  platform: NodeJS.Platform;
  /** Chromium's own parse of the command line (app.commandLine.hasSwitch). */
  hasSwitch(name: string): boolean;
}

/** An error message when this launch must be refused, otherwise undefined. Dev builds are never refused. */
export function launchRefusal(deps: LaunchGuardDeps): string | undefined {
  if (!deps.isPackaged) return undefined;
  const found = new Set(forbiddenSwitches(deps.argv, deps.platform));
  for (const name of FORBIDDEN_SWITCHES) {
    try {
      if (deps.hasSwitch(name)) found.add(name);
    } catch {
      // The argv scan above still applies.
    }
  }
  if (found.size === 0) return undefined;
  return `WindowHarbor will not start with ${[...found].map((name) => `--${name}`).join(', ')}: remote debugging is not allowed in the installed app.`;
}
