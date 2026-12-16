// The one agent line on the home screen. "Agent setup" sits beside it at all times (T3 prompt,
// manual commands, removal), so this line never repeats it: it only states readiness and offers
// a quick Add when exactly one agent can be added in one click.

export interface HomeAgentClient {
  id: 'claude' | 'codex';
  name: string;
  registration: 'registered' | 'not-registered' | 'unknown';
  canRegister: boolean;
}

export interface HomeAgentLine {
  ready: boolean;
  text: string;
  /** Quick add for exactly one addable agent; otherwise no extra control. */
  add?: HomeAgentClient['id'];
  addLabel?: string;
}

export function homeAgentLine(clients: readonly HomeAgentClient[]): HomeAgentLine {
  const ready = clients.filter((c) => c.registration === 'registered');
  if (ready.length) return { ready: true, text: `${ready.map((c) => c.name).join(' and ')} ready` };
  const addable = clients.filter((c) => c.canRegister);
  if (addable.length === 1) return { ready: false, text: `${addable[0].name} not set up`, add: addable[0].id, addLabel: `Add ${addable[0].name}` };
  return { ready: false, text: 'No agent set up' };
}
