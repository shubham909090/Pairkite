// Window UI and the WebRTC side of both roles. Invite proofs and grant enforcement live in the
// main process; this page moves messages and shows people what is happening.
import { Peer, type PeerOptions } from 'peerjs';
import type { HarborApi } from '../preload/preload';
import { type Grants, PROTOCOL_VERSION, cleanName, parseGrants, parseInvite } from '../shared/protocol';
import { Link } from './link';

declare global {
  interface Window {
    harbor: HarborApi;
  }
}

interface AppConfig {
  platform: string;
  version: string;
  network: { peerServer?: Record<string, unknown>; iceServers?: RTCIceServer[] };
  /** Set when network.json exists but cannot be used. Sharing and joining stay off until restart. */
  networkError?: string;
  agentCommand: { command: string; args: string[] };
  accessibility: boolean;
}

const api = window.harbor;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const CONNECT_TIMEOUT_MS = 30_000;

let config: AppConfig;
let peer: Peer | undefined;
let link: Link | undefined;
let view = 'home';
let teardown: (() => void) | undefined;
let setupReturn = 'home';

type ClientId = 'claude' | 'codex';
interface ClientStatus {
  id: ClientId;
  name: string;
  scope: string;
  registration: 'registered' | 'not-registered' | 'unknown';
  canRegister: boolean;
  reason?: string;
  manualCommand: string;
  removeCommand: string;
  cliPath?: string;
}
interface SetupStatus {
  clients: ClientStatus[];
  t3Prompt: string;
  jsonSnippet: string;
  rawCommand: string;
}
type RegisterResult = { outcome: 'added' | 'cancelled' | 'exists' | 'unavailable' | 'failed'; message?: string; status: ClientStatus };

// ---------------------------------------------------------------- view helpers

function show(name: string): void {
  view = name;
  document.querySelectorAll<HTMLElement>('[data-view]').forEach((el) => {
    el.hidden = el.dataset.view !== name;
  });
  $('back').hidden = name !== 'agent-setup';
  if (name === 'home') {
    updateInviteHint();
    return;
  }
  const first = document.querySelector<HTMLElement>(`[data-view="${name}"] .primary:not(:disabled), [data-view="${name}"] input`);
  first?.focus();
}

function notice(title: string, text: string): void {
  $('notice-title').textContent = title;
  $('notice-text').textContent = text;
  show('notice');
}

function stopNetwork(): void {
  teardown?.();
  teardown = undefined;
  link?.close();
  link = undefined;
  peer?.destroy();
  peer = undefined;
}

function peerOptions(): PeerOptions {
  const options: PeerOptions = { debug: 1, ...(config.network.peerServer as PeerOptions) };
  if (config.network.iceServers?.length) options.config = { iceServers: config.network.iceServers };
  return options;
}

function peerErrorText(type: string): string {
  switch (type) {
    case 'peer-unavailable':
      return 'That invite is not active. The other person may have stopped sharing, or the code was mistyped. Ask for a new code.';
    case 'network':
    case 'server-error':
    case 'socket-error':
    case 'socket-closed':
      return 'Could not reach the connection service. Check your internet connection and try again.';
    case 'browser-incompatible':
      return 'This system does not support peer-to-peer connections.';
    default:
      return `Connection problem (${type}).`;
  }
}

function addActivity(listId: string, entry: { at: number; summary: string; outcome: string; detail?: string }): void {
  const list = $(listId);
  list.querySelector('.empty')?.remove();
  const item = document.createElement('li');
  item.className = `outcome-${entry.outcome}`;
  const time = document.createElement('time');
  time.textContent = new Date(entry.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const text = document.createElement('span');
  text.textContent = entry.summary;
  item.append(time, text);
  if (entry.detail) {
    const detail = document.createElement('small');
    detail.textContent = entry.detail;
    item.append(detail);
  }
  list.prepend(item);
  while (list.children.length > 200) list.lastElementChild?.remove();
}

function resetActivity(listId: string, emptyText: string): void {
  const list = $(listId);
  list.replaceChildren();
  const empty = document.createElement('li');
  empty.className = 'empty';
  empty.textContent = emptyText;
  list.append(empty);
}

function readGrants(prefix: string): Grants {
  return parseGrants({
    view: $<HTMLInputElement>(`${prefix}-view`).checked,
    interact: $<HTMLInputElement>(`${prefix}-interact`).checked,
    terminal: $<HTMLInputElement>(`${prefix}-terminal`).checked,
  });
}

function writeGrants(prefix: string, grants: Grants): void {
  $<HTMLInputElement>(`${prefix}-view`).checked = grants.view;
  $<HTMLInputElement>(`${prefix}-interact`).checked = grants.interact;
  $<HTMLInputElement>(`${prefix}-terminal`).checked = grants.terminal;
}

/** Interact needs view; turning view off turns interact off. */
function linkGrantBoxes(prefix: string, onChange?: () => void): void {
  const viewBox = $<HTMLInputElement>(`${prefix}-view`);
  const interactBox = $<HTMLInputElement>(`${prefix}-interact`);
  viewBox.addEventListener('change', () => {
    if (!viewBox.checked) interactBox.checked = false;
    onChange?.();
  });
  interactBox.addEventListener('change', () => {
    if (interactBox.checked) viewBox.checked = true;
    onChange?.();
  });
  $<HTMLInputElement>(`${prefix}-terminal`).addEventListener('change', () => onChange?.());
}

// ---------------------------------------------------------------- host role

async function startHosting(): Promise<void> {
  stopNetwork();
  const hostName = $<HTMLInputElement>('host-name').value.trim() || 'Remote computer';
  const start = $<HTMLButtonElement>('host-start');
  if (config.networkError) return;
  start.disabled = true;
  let created: { invite: string; peerId: string; expiresAt: number };
  try {
    created = (await api.host.createInvite()) as typeof created;
  } catch (error) {
    console.error(error);
    notice('Could not create an invite', 'Something went wrong while creating the code. Try again.');
    return;
  } finally {
    start.disabled = false;
  }
  const { invite, peerId, expiresAt } = created;
  $('invite-code').textContent = invite;
  $('invite-copy').textContent = 'Copy invite code';
  $('host-wait-text').textContent = 'Connecting to the connection service…';
  $('invite-expiry').textContent = 'Expires in 15 minutes. Single use.';
  show('host-invite');

  const expiryTimer = setInterval(() => {
    const left = expiresAt - Date.now();
    if (left <= 0) {
      stopNetwork();
      api.host.cancel();
      notice('Invite expired', 'Invite codes work for 15 minutes. Create a new one when your helper is ready.');
      return;
    }
    const minutes = Math.ceil(left / 60_000);
    $('invite-expiry').textContent = `Expires in ${minutes} minute${minutes === 1 ? '' : 's'}. Single use.`;
  }, 1000);
  teardown = () => clearInterval(expiryTimer);

  const p = new Peer(peerId, peerOptions());
  peer = p;
  p.on('open', () => {
    $('host-wait-text').textContent = 'Waiting for your helper to connect…';
  });
  p.on('error', (error) => {
    if (link) return; // errors after a helper connected are handled by the link
    stopNetwork();
    api.host.cancel();
    notice('Could not start sharing', peerErrorText(error.type));
  });
  p.on('connection', (conn) => {
    if (link) {
      conn.on('open', () => conn.close());
      return;
    }
    const current = new Link(conn);
    link = current;
    let transcript = '';
    let approved = false;
    let helperName = '';

    current.onClose(() => {
      if (link !== current) return;
      link = undefined;
      if (approved) {
        stopNetwork();
        api.host.end();
        notice('Session ended', `${helperName} is no longer connected.`);
      } else if (view === 'host-approve') {
        show('host-invite');
      }
    });

    current.onMessage(async (message) => {
      if (message.t === 'hello' && !transcript) {
        try {
          transcript = current.transcript('host');
        } catch {
          current.close();
          return;
        }
        const result = (await api.host.check(transcript, message.proof)) as {
          ok: boolean;
          code?: string;
          reason?: string;
          inviteClosed?: boolean;
        };
        if (!result.ok) {
          current.send({ t: 'deny', reason: result.reason ?? 'Not allowed' });
          current.close(true);
          if (result.inviteClosed) {
            stopNetwork();
            notice('Sharing stopped', 'This invite can no longer be used. Create a new code to try again.');
          }
          return;
        }
        helperName = cleanName(message.name, 'Helper');
        $('approve-name').textContent = helperName;
        $('approve-code').textContent = result.code ?? '';
        // Least privilege by default: only "see". Using apps and running commands are opt-in.
        writeGrants('g', { view: true, interact: false, terminal: false });
        show('host-approve');
        $('approve-allow').onclick = async () => {
          const { proof, grants } = (await api.host.approve(transcript, helperName, readGrants('g'))) as { proof: string; grants: Grants };
          approved = true;
          current.send({ t: 'welcome', name: hostName, grants, proof });
          // Stop listening for anyone else; the direct connection stays up.
          p.disconnect();
          teardown?.();
          teardown = undefined;
          $('active-name').textContent = helperName;
          writeGrants('a', grants);
          resetActivity('host-activity', 'Nothing yet.');
          show('host-active');
        };
        $('approve-deny').onclick = () => {
          current.send({ t: 'deny', reason: 'The other person declined.' });
          current.close(true);
          stopNetwork();
          api.host.cancel();
          notice('Request declined', 'Nobody is connected. Create a new invite code whenever you are ready.');
        };
        return;
      }
      if (message.t === 'req' && approved && typeof message.id === 'number') {
        const response = await api.host.request(message.request);
        current.send({ t: 'res', id: message.id, response: response as never });
        return;
      }
      if (message.t === 'bye') current.close();
    });
  });
}

function endHosting(reason = 'The session has ended.'): void {
  link?.send({ t: 'bye', reason });
  link?.close(true);
  stopNetwork();
  api.host.end();
  notice('Session ended', 'Nobody is connected to this computer any more.');
}

// ---------------------------------------------------------------- helper role

/** Checks the pasted invite locally so Connect is only offered for a complete code. */
function inviteLooksValid(text: string): boolean {
  try {
    parseInvite(text);
    return true;
  } catch {
    return false;
  }
}

function updateInviteHint(): void {
  const text = $<HTMLTextAreaElement>('helper-invite').value;
  const valid = inviteLooksValid(text);
  const hint = $('helper-invite-hint');
  $<HTMLButtonElement>('helper-connect').disabled = !valid || Boolean(config.networkError);
  hint.classList.toggle('ok', valid);
  hint.classList.toggle('warn', !valid && text.trim().length > 0);
  hint.textContent = valid
    ? 'Code looks complete. Press Enter or Connect.'
    : text.trim()
      ? 'This code is incomplete. Copy all of it, starting with WH1-.'
      : 'Paste the code, then press Enter or Connect.';
}

async function startHelping(): Promise<void> {
  const invite = $<HTMLTextAreaElement>('helper-invite').value;
  if (!inviteLooksValid(invite) || view !== 'home' || config.networkError) return;
  const name = $<HTMLInputElement>('helper-name').value.trim() || 'Helper';
  const errorBox = $('helper-join-error');
  errorBox.hidden = true;
  let peerId: string;
  try {
    ({ peerId } = (await api.helper.join(invite)) as { peerId: string });
  } catch (error) {
    errorBox.textContent = String(error instanceof Error ? error.message : error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    errorBox.hidden = false;
    return;
  }
  stopNetwork();
  $('helper-wait-title').textContent = 'Connecting…';
  $('helper-wait-text').textContent = 'Reaching the other computer.';
  $('helper-code-panel').hidden = true;
  show('helper-wait');

  const fail = (title: string, text: string) => {
    stopNetwork();
    api.helper.end();
    notice(title, text);
  };

  const p = new Peer(peerOptions());
  peer = p;
  p.on('error', (error) => {
    if (link && view === 'helper-active') return;
    fail('Could not connect', peerErrorText(error.type));
  });
  p.on('open', () => {
    const conn = p.connect(peerId, { serialization: 'raw', reliable: true });
    const current = new Link(conn);
    link = current;
    let transcript = '';
    let connected = false;
    const timeout = setTimeout(() => {
      if (!transcript) {
        fail(
          'No direct connection',
          'The two computers could not reach each other. Some company or hotel networks block peer-to-peer traffic. Try another network, or set up a TURN relay (see the README).',
        );
      }
    }, CONNECT_TIMEOUT_MS);
    teardown = () => clearTimeout(timeout);

    conn.on('open', async () => {
      try {
        transcript = current.transcript('helper');
      } catch {
        fail('Could not connect', 'The connection could not be secured.');
        return;
      }
      const { proof, code } = (await api.helper.proof(transcript)) as { proof: string; code: string };
      $('helper-code').textContent = code;
      $('helper-code-panel').hidden = false;
      $('helper-wait-title').textContent = 'Waiting for approval';
      $('helper-wait-text').textContent = 'The other person is deciding whether to let you in and what you may do.';
      current.send({ t: 'hello', v: PROTOCOL_VERSION, name, proof });
    });

    current.onClose(() => {
      if (link !== current) return;
      link = undefined;
      if (connected) fail('Session ended', 'You are no longer connected.');
      else if (view === 'helper-wait') fail('Could not connect', 'The connection closed before it was approved.');
    });

    current.onMessage(async (message) => {
      switch (message.t) {
        case 'welcome': {
          if (connected) return;
          const ok = await api.helper.verifyHost(transcript, message.proof, message.name, message.grants);
          if (!ok) {
            fail('Connection not trusted', 'The other computer could not prove it holds the invite. Nothing was shared.');
            return;
          }
          connected = true;
          p.disconnect();
          teardown?.();
          teardown = undefined;
          $<HTMLTextAreaElement>('helper-invite').value = ''; // single use
          $('helping-name').textContent = cleanName(message.name, 'Remote computer');
          renderHelperGrants(parseGrants(message.grants));
          resetActivity('helper-activity', 'Waiting for your agent.');
          show('helper-active');
          return;
        }
        case 'deny':
          fail('Not connected', typeof message.reason === 'string' ? message.reason : 'The request was declined.');
          return;
        case 'grants':
          if (!connected) return;
          await api.helper.setGrants(message.grants);
          renderHelperGrants(parseGrants(message.grants));
          addActivity('helper-activity', { at: Date.now(), summary: 'Permissions changed', outcome: 'done' });
          return;
        case 'res':
          if (connected && typeof message.id === 'number') {
            const response = message.response as { ok: boolean; error?: string };
            await api.helper.respond(message.id, response);
            if (response && !response.ok) addActivity('helper-activity', { at: Date.now(), summary: 'Refused', outcome: 'refused', detail: response.error });
          }
          return;
        case 'bye':
          current.close();
          return;
      }
    });
  });
}

function renderHelperGrants(grants: Grants): void {
  const box = $('helper-grants');
  box.replaceChildren();
  for (const [key, on, off] of [
    ['view', 'See windows', 'No seeing windows'],
    ['interact', 'Use apps', 'No using apps'],
    ['terminal', 'Run commands (they approve each)', 'No commands'],
  ] as const) {
    const pill = document.createElement('span');
    pill.className = `pill ${grants[key] ? 'on' : 'off'}`;
    pill.textContent = grants[key] ? on : off;
    box.append(pill);
  }
}

// ---------------------------------------------------------------- agent setup

/** Found on this computer (or already set up), so it belongs with the main choices. */
function isDetected(status: ClientStatus): boolean {
  return status.registration === 'registered' || status.canRegister || !!status.cliPath;
}

function renderClient(status: ClientStatus): void {
  const id = status.id;
  const statusText = $(`setup-${id}-status`);
  const add = $<HTMLButtonElement>(`setup-${id}-add`);
  const registered = status.registration === 'registered';
  statusText.textContent = registered ? 'Ready' : status.canRegister ? 'Found, not set up yet' : (status.reason ?? 'Not set up yet');
  statusText.classList.toggle('ok', registered);
  add.hidden = !status.canRegister;
  add.disabled = false;
  $(`setup-${id}-scope`).textContent = registered
    ? `WindowHarbor is in ${status.scope}. To remove it, run: ${status.removeCommand}`
    : status.canRegister
      ? `Adds one entry to ${status.scope}. You'll confirm first.`
      : 'Run this command in a terminal, then restart the agent.';
  $(`setup-${id}-cmd`).textContent = status.manualCommand;
  const manual = $<HTMLDetailsElement>(`setup-${id}-manual`);
  manual.hidden = registered;
  // Without a one-click option the command is the only way, so show it.
  if (!status.canRegister) manual.open = true;
  // Agents not found on this computer move under manual setup, before the generic MCP entry.
  const card = $(`setup-${id}`);
  const home = isDetected(status) ? $('setup-detected') : $('setup-manual-list');
  if (card.parentElement !== home) home.insertBefore(card, home.id === 'setup-detected' ? $('setup-t3-card') : home.firstElementChild);
}

function renderHomeAgent(status: SetupStatus): void {
  const ready = status.clients.filter((c) => c.registration === 'registered');
  const addable = status.clients.filter((c) => c.canRegister);
  const action = $<HTMLButtonElement>('home-agent-action');
  const dot = $('home-agent-dot');
  action.hidden = true;
  action.disabled = false;
  delete action.dataset.client;
  dot.className = 'agent-dot';
  if (ready.length) {
    dot.classList.add('ok');
    $('home-agent-text').textContent = `${ready.map((c) => c.name).join(' and ')} ready`;
  } else if (addable.length === 1) {
    $('home-agent-text').textContent = `${addable[0].name} not set up`;
    action.textContent = `Add to ${addable[0].name}`;
    action.dataset.client = addable[0].id;
    action.hidden = false;
  } else if (addable.length > 1) {
    $('home-agent-text').textContent = `${addable.length} agents not set up`;
    action.textContent = 'Choose agent';
    action.hidden = false;
  } else {
    $('home-agent-text').textContent = 'No agent set up yet';
  }
  // "Agent setup" always stays visible: it is the only way to the T3 prompt and manual setup.
}

function renderSetup(status: SetupStatus): void {
  for (const client of status.clients) renderClient(client);
  renderHomeAgent(status);
  $('setup-none').hidden = status.clients.some(isDetected);
  $('setup-t3').textContent = status.t3Prompt;
  $('setup-json').textContent = status.jsonSnippet;
  const [claude, codex] = status.clients;
  $('snip-claude').textContent = claude.manualCommand;
  $('snip-codex').textContent = codex.manualCommand;
  $('snip-raw').textContent = status.rawCommand;
  const ready = status.clients.filter((c) => c.registration === 'registered').map((c) => c.name);
  $('helper-agent-status').textContent = ready.length
    ? `WindowHarbor is set up in ${ready.join(' and ')}. Ask your agent to use its WindowHarbor tools; it works while this window is connected.`
    : 'Ask your agent to use its WindowHarbor tools. If it has none, add WindowHarbor with one of the commands below, then restart the agent.';
  const devOnly = status.clients.every((c) => c.reason === 'One-click setup is available in the installed app.');
  $('setup-note').hidden = !devOnly;
  $('setup-note').textContent = devOnly ? 'This is a development build, so one-click setup is off. Use the commands below.' : '';
}

async function refreshSetup(): Promise<void> {
  try {
    renderSetup((await api.setup.status()) as SetupStatus);
  } catch (error) {
    for (const id of ['claude', 'codex'] as const) $(`setup-${id}-status`).textContent = 'Could not check setup.';
    $('home-agent-text').textContent = 'Could not check agent setup';
    console.error(error);
  }
}

/** Runs one-click setup. Main shows a confirmation dialog first; nothing changes without it. */
async function registerAgent(id: ClientId, trigger: HTMLButtonElement, homeLine = false): Promise<void> {
  const message = $(`setup-${id}-msg`);
  trigger.disabled = true;
  message.textContent = '';
  message.classList.remove('error');
  let text = '';
  let failed = false;
  try {
    const result = (await api.setup.register(id)) as RegisterResult;
    renderClient(result.status);
    text = result.outcome === 'added' ? `Added. Restart ${result.status.name} if it is already running.` : result.outcome === 'cancelled' ? '' : (result.message ?? '');
    failed = result.outcome === 'failed';
  } catch (error) {
    text = 'Setup did not run. Use the terminal command in Agent setup instead.';
    failed = true;
    console.error(error);
  } finally {
    trigger.disabled = false;
  }
  message.textContent = text;
  message.classList.toggle('error', failed);
  await refreshSetup();
  if (homeLine && text) {
    $('home-agent-text').textContent = text;
    $('home-agent-dot').className = `agent-dot ${failed ? 'bad' : 'ok'}`;
  }
}

function openSetup(): void {
  setupReturn = view === 'agent-setup' ? setupReturn : view;
  for (const id of ['claude', 'codex'] as const) $(`setup-${id}-msg`).textContent = '';
  show('agent-setup');
  void refreshSetup();
}

// ---------------------------------------------------------------- wiring

async function init(): Promise<void> {
  config = (await api.config()) as AppConfig;
  document.body.dataset.platform = config.platform;
  $('footer').textContent = `WindowHarbor ${config.version} · Connections are end-to-end encrypted (WebRTC DTLS).`;

  void refreshSetup();
  document.querySelectorAll<HTMLButtonElement>('[data-copy]').forEach((button) => {
    const label = button.textContent ?? 'Copy';
    let timer: ReturnType<typeof setTimeout> | undefined;
    button.addEventListener('click', () => {
      api.copy($(button.dataset.copy!).textContent ?? '');
      button.textContent = button.dataset.copied ?? 'Copied';
      clearTimeout(timer);
      timer = setTimeout(() => (button.textContent = label), 1500);
    });
  });

  // macOS permission help stays on the home screen, next to Create invite code.
  $('ax-row').hidden = config.platform !== 'darwin';
  $('host-note').hidden = config.platform === 'darwin';
  refreshAccessibility(config.accessibility);
  if (config.networkError) {
    $('network-error-text').textContent = `${config.networkError} Fix or delete the file, then restart WindowHarbor. Sharing and joining are off until then.`;
    $('network-error').hidden = false;
    $<HTMLButtonElement>('host-start').disabled = true;
    $<HTMLButtonElement>('helper-connect').disabled = true;
  }
  $('choose-setup').onclick = () => openSetup();
  $('home-agent-action').onclick = () => {
    const button = $<HTMLButtonElement>('home-agent-action');
    const id = button.dataset.client as ClientId | undefined;
    if (id) void registerAgent(id, button, true);
    else openSetup();
  };
  $('setup-claude-add').onclick = () => void registerAgent('claude', $<HTMLButtonElement>('setup-claude-add'));
  $('setup-codex-add').onclick = () => void registerAgent('codex', $<HTMLButtonElement>('setup-codex-add'));
  $('back').onclick = () => show(setupReturn);
  $('notice-home').onclick = () => show('home');
  $('ax-button').onclick = async () => refreshAccessibility((await api.requestAccessibility()) as boolean);
  window.addEventListener('focus', async () => {
    if (view === 'home' && config.platform === 'darwin') {
      config = (await api.config()) as AppConfig;
      refreshAccessibility(config.accessibility);
    }
  });

  $('host-start').onclick = () => void startHosting();
  let inviteCopyTimer: ReturnType<typeof setTimeout> | undefined;
  $('invite-copy').onclick = () => {
    api.copy($('invite-code').textContent ?? '');
    $('invite-copy').textContent = 'Copied. Send it to your helper';
    clearTimeout(inviteCopyTimer);
    inviteCopyTimer = setTimeout(() => ($('invite-copy').textContent = 'Copy invite code'), 2500);
  };
  $('host-cancel').onclick = () => {
    stopNetwork();
    api.host.cancel();
    show('home');
  };
  $('active-end').onclick = () => endHosting();
  api.host.onForceEnd(() => endHosting());
  linkGrantBoxes('g');
  linkGrantBoxes('a', async () => {
    const grants = (await api.host.setGrants(readGrants('a'))) as Grants;
    writeGrants('a', grants);
    link?.send({ t: 'grants', grants });
  });
  api.host.onActivity((entry) => addActivity('host-activity', entry));

  $('helper-connect').onclick = () => void startHelping();
  $('helper-invite').addEventListener('input', () => {
    $('helper-join-error').hidden = true;
    updateInviteHint();
  });
  $('helper-invite').addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void startHelping();
    }
  });
  $('helper-cancel').onclick = () => {
    stopNetwork();
    api.helper.end();
    show('home');
    $('helper-invite').focus();
  };
  $('helper-end').onclick = () => {
    link?.send({ t: 'bye', reason: 'The helper disconnected.' });
    link?.close(true);
    stopNetwork();
    api.helper.end();
    notice('Disconnected', 'You are no longer connected to the other computer.');
  };
  api.helper.onRequest(({ id, request }) => {
    if (!link || view !== 'helper-active') {
      api.helper.respond(id, { ok: false, error: 'Not connected.' });
      return;
    }
    link.send({ t: 'req', id, request: request as never });
  });
  api.helper.onActivity((entry) => addActivity('helper-activity', entry));

  show('home');
}

function refreshAccessibility(trusted: boolean): void {
  $('ax-title').textContent = trusted ? 'Accessibility is on' : 'Accessibility is off';
  $('ax-text').textContent = trusted
    ? 'Your helper still sees nothing until you approve.'
    : 'Needed to see windows and use apps. Turn on WindowHarbor in Privacy & Security › Accessibility.';
  $('ax-row').classList.toggle('ok', trusted);
  $('ax-button').hidden = trusted;
}

void init();
