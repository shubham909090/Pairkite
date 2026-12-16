// `Pairkite --cli <command> [args]` for agents and people who prefer a shell
// over MCP. Prints JSON on stdout (markdown for `guide`); exits non-zero on failure.

import type { LocalRequest } from './tools';

/** `guide` is answered locally (no connection needed); everything else goes to the window. */
export type CliCommand = LocalRequest | { kind: 'guide' };

export const CLI_USAGE = `Pairkite agent CLI

  --cli guide                       how to use Pairkite safely (markdown; offline)
  --cli session                     connection, remote person and granted permissions
  --cli status                      remote desktop status              (view)
  --cli windows                     list remote windows                (view)
  --cli snapshot <windowId>         accessibility tree of a window     (view)
  --cli click <ref>                 press an element                   (interact)
  --cli set-value <ref> <text>      set an element's text              (interact)
  --cli terminal <command...>       run a shell command                (terminal)
                                    off unless the person enabled it; each command
                                    needs their approval unless they allowed
                                    commands for the whole current session

  --mcp                             run as a stdio MCP server instead
`;

export function parseCliArgs(args: string[]): CliCommand {
  const [command, ...rest] = args;
  const need = (count: number) => {
    if (rest.length < count) throw new Error(`Missing arguments.\n\n${CLI_USAGE}`);
  };
  switch (command) {
    case 'guide':
      return { kind: 'guide' };
    case 'session':
      return { kind: 'session' };
    case 'status':
    case 'windows':
      return { kind: 'engine', request: { op: command } };
    case 'snapshot':
      need(1);
      return { kind: 'engine', request: { op: 'snapshot', windowId: rest[0] } };
    case 'click':
      need(1);
      return { kind: 'engine', request: { op: 'click', ref: rest[0] } };
    case 'set-value':
      need(2);
      return { kind: 'engine', request: { op: 'setValue', ref: rest[0], text: rest.slice(1).join(' ') } };
    case 'terminal':
      need(1);
      return { kind: 'engine', request: { op: 'terminal', command: rest.join(' ') } };
    default:
      throw new Error(CLI_USAGE);
  }
}
