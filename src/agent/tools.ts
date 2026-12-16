// Agent-facing tools, shared by the stdio MCP server and the CLI. Each tool maps
// to one local IPC request; the helper's WindowHarbor window forwards it to the
// remote host, where the person's grants and terminal prompts apply.

export type LocalRequest = { kind: 'session' } | { kind: 'engine'; request: Record<string, unknown> };

export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: { type: 'object'; properties: Record<string, unknown>; required?: string[]; additionalProperties: false };
  toRequest(args: Record<string, unknown>): LocalRequest;
}

const s = (description: string) => ({ type: 'string', description });

export const TOOLS: ToolSpec[] = [
  {
    name: 'remote_session',
    description:
      'Show whether WindowHarbor is connected to the remote computer, who is on the other end, and which permissions (view, interact, terminal) they granted. Call this first.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    toRequest: () => ({ kind: 'session' }),
  },
  {
    name: 'remote_status',
    description: 'Desktop status of the remote computer (platform, accessibility permission, focused app). Needs "view".',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    toRequest: () => ({ kind: 'engine', request: { op: 'status' } }),
  },
  {
    name: 'remote_windows',
    description: 'List open windows on the remote computer with their ids. Needs "view".',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    toRequest: () => ({ kind: 'engine', request: { op: 'windows' } }),
  },
  {
    name: 'remote_snapshot',
    description:
      'Read the accessibility tree of one remote window. Returns elements with refs usable by remote_click and remote_set_value. Needs "view".',
    inputSchema: {
      type: 'object',
      properties: { windowId: s('Window id from remote_windows') },
      required: ['windowId'],
      additionalProperties: false,
    },
    toRequest: (a) => ({ kind: 'engine', request: { op: 'snapshot', windowId: a.windowId } }),
  },
  {
    name: 'remote_click',
    description:
      'Activate (press) an element by ref from the latest snapshot. Uses accessibility actions, not the mouse, so the person keeps their keyboard. Needs "interact".',
    inputSchema: {
      type: 'object',
      properties: { ref: s('Element ref from remote_snapshot') },
      required: ['ref'],
      additionalProperties: false,
    },
    toRequest: (a) => ({ kind: 'engine', request: { op: 'click', ref: a.ref } }),
  },
  {
    name: 'remote_set_value',
    description:
      'Set the text of an editable element by ref without simulating keystrokes. Needs "interact".',
    inputSchema: {
      type: 'object',
      properties: { ref: s('Element ref from remote_snapshot'), text: s('New text value') },
      required: ['ref', 'text'],
      additionalProperties: false,
    },
    toRequest: (a) => ({ kind: 'engine', request: { op: 'setValue', ref: a.ref, text: a.text } }),
  },
  {
    name: 'remote_terminal',
    description:
      'Run one shell command on the remote computer and return its output. The person sees the full command and must click Run each time. Needs "terminal". Prefer short, explainable commands.',
    inputSchema: {
      type: 'object',
      properties: { command: s('Exact shell command to run') },
      required: ['command'],
      additionalProperties: false,
    },
    toRequest: (a) => ({ kind: 'engine', request: { op: 'terminal', command: a.command } }),
  },
];

export const SERVER_INSTRUCTIONS =
  'WindowHarbor gives you attended access to another person\'s computer. They approved this session, can see a banner the whole time, ' +
  'can change permissions, and can end it instantly. Start with remote_session. Explain what you are about to do in plain language. ' +
  'Prefer remote_snapshot + remote_click/remote_set_value over terminal commands. Each terminal command needs the person to click Run, ' +
  'so keep commands short and non-destructive, and never try to hide what a command does.';
