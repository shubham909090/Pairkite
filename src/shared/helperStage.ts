// Advisory join progress on the helper side, for the local agent while it is not connected.
// The renderer reports only one of these fixed codes; main keeps the last one and answers
// remote_session with a fixed hint. Never carries invites, names, addresses, codes or errors.
// Connected state and grants stay owned by main and never depend on this.

export const HELPER_STAGES = [
  'ready', // a complete invite is pasted, Join not pressed yet
  'signaling', // reaching the connection service
  'contacting', // asking the other computer for a direct connection
  'verifying', // securing the connection and preparing the comparison code
  'approval', // waiting for the other person to Allow
  'failed_signaling', // the connection service did not answer
  'saved_offline', // the saved device has not started listening
  'failed_invite', // the invite expired, was used or is not active
  'failed_direct', // the computers could not open a direct connection
  'failed_proof', // the secure check did not finish
  'failed', // declined, closed or not trusted before approval
  'reconnecting', // set by main only: an approved session's connection dropped briefly; work is paused
  'lost', // an approved session's connection could not recover; nothing reconnects by itself
] as const;

export type HelperStage = (typeof HELPER_STAGES)[number];

/** The stage if `value` is exactly an allowlisted code; anything else is dropped. */
export function parseHelperStage(value: unknown): HelperStage | undefined {
  return typeof value === 'string' && (HELPER_STAGES as readonly string[]).includes(value) ? (value as HelperStage) : undefined;
}

const HINTS: Readonly<Record<HelperStage, string>> = Object.freeze({
  ready: 'An invite is pasted but Join was not pressed. Ask the user to press Join in "Give help".',
  signaling: 'Joining: reaching the connection service. Check again once the user sees a six-digit code.',
  contacting: 'Joining: contacting the other computer over the internet. Check again once the user sees a six-digit code.',
  verifying: 'Joining: securing the connection. Check again once the user sees a six-digit code.',
  approval:
    'Waiting for the other person to select Allow. The user compares the six-digit code with them. Check again once they say it is done; do not poll.',
  failed_signaling: 'Join failed: the connection service did not answer. Check the internet connection, then press Join again.',
  saved_offline: 'Ask the host to select Get help next to this helper in Saved, then use Try again. No invite needed.',
  failed_invite: 'Join failed: the invite expired, was already used or is no longer active. Ask the other person for a fresh invite.',
  failed_direct:
    'Join failed: the computers could not connect directly over the internet. Try another network or a phone hotspot on either side, or a relay, then join with a fresh invite.',
  failed_proof: 'Join failed: the secure check did not finish. Press Join again, or use a fresh invite.',
  failed: 'Join stopped before approval (declined, closed or not trusted). Ask the user what happened; a fresh invite usually helps.',
  reconnecting:
    'The connection dropped briefly. All work is paused and earlier requests were stopped. Check again in a minute; verify state before repeating any action.',
  lost: 'The connection was lost. If saved, both choose Reconnect and the other person selects Allow again; otherwise they need a fresh invite.',
});

/** Fixed, brief text for the agent. Never asks for or repeats the invite. */
export function helperStageHint(stage: HelperStage): string {
  return `${HINTS[stage]} Never ask for or share the invite code.`;
}
