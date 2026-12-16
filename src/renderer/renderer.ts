// Window UI and the WebRTC side of both roles. Invite proofs and grant enforcement live in the
// main process; this page moves messages and shows people what is happening.
import { Peer } from 'peerjs';
import type { HarborApi } from '../preload/preload';
import { type Grants, HELLO_TIMEOUT_MS, PROTOCOL_VERSION, checkHello, cleanName, parseGrants, parseInvite } from '../shared/protocol';
import { AccessWatch, type AxReading, axRow } from './accessWatch';
import { homeAgentLine } from './homeAgent';
import { Link } from './link';
import { noConnectionText, peerOptions } from './network';
import { updateLine } from './updateLine';
import type { UpdateStatus } from '../shared/updates';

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
  document.querySelectorAll<HTMLElement>('main > [data-view]').forEach((el) => {
    el.hidden = el.dataset.view !== name;
  });
  document.body.dataset.view = name;
  $('back').hidden = name !== 'agent-setup';
  $<HTMLDetailsElement>('names').open = false;
  syncAccessWatch();
  if (name === 'home') {
    updateInviteHint();
    return;
  }
  // Never start on Allow: a stray Enter must not grant access.
  if (name === 'host-approve') {
    $('approve-deny').focus();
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

function peerErrorText(type: string): string {
  switch (type) {
    case 'peer-unavailable':
      return 'That invite is no longer active. Ask for a new one.';
    case 'network':
    case 'server-error':
    case 'socket-error':
    case 'socket-closed':
      return 'Could not reach the connection service. Check your internet and try again.';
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
    notice('Could not create an invite', 'Something went wrong. Try again.');
    return;
  } finally {
    start.disabled = false;
  }
  const { invite, peerId, expiresAt } = created;
  $('invite-code').textContent = invite;
  setInviteRevealed(false);
  $('invite-copy').textContent = 'Copy invite';
  $('host-wait-text').textContent = 'Getting ready…';
  $('invite-expiry').textContent = 'Expires in 15 min · Works once';
  show('host-invite');

  const expiryTimer = setInterval(() => {
    const left = expiresAt - Date.now();
    if (left <= 0) {
      stopNetwork();
      api.host.cancel();
      notice('Invite expired', 'Create a new one when your helper is ready.');
      return;
    }
    const minutes = Math.ceil(left / 60_000);
    $('invite-expiry').textContent = `Expires in ${minutes} min · Works once`;
  }, 1000);
  teardown = () => clearInterval(expiryTimer);

  const p = new Peer(peerId, peerOptions(config.network));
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
    // A connection that never says hello is dropped, so it cannot hold the invite open.
    // The timer stops at the hello: the approval prompt waits as long as the person reads it.
    const helloWait = current.deadline(HELLO_TIMEOUT_MS);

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
        helloWait();
        const hello = checkHello(message);
        if (!hello.ok) {
          current.send({ t: 'deny', reason: hello.reason });
          current.close(true);
          return;
        }
        try {
          transcript = current.transcript('host');
        } catch {
          current.close();
          return;
        }
        let result: { ok: boolean; code?: string; reason?: string; inviteClosed?: boolean };
        try {
          result = (await api.host.check(transcript, hello.proof)) as typeof result;
        } catch (error) {
          console.error(error);
          current.close();
          return;
        }
        if (!result.ok) {
          current.send({ t: 'deny', reason: result.reason ?? 'Not allowed' });
          current.close(true);
          if (result.inviteClosed && peer === p) {
            stopNetwork();
            notice('Sharing stopped', 'This invite no longer works. Create a new one to try again.');
          }
          return;
        }
        // The helper may have left while the proof was checked.
        if (link !== current) return;
        helperName = cleanName(hello.name, 'Helper');
        $('approve-name').textContent = helperName;
        $('approve-code').textContent = result.code ?? '';
        // Least privilege by default: only "see". Using apps and running commands are opt-in.
        writeGrants('g', { view: true, interact: false, terminal: false });
        const allow = $<HTMLButtonElement>('approve-allow');
        const deny = $<HTMLButtonElement>('approve-deny');
        allow.disabled = false;
        deny.disabled = false;
        show('host-approve');
        allow.onclick = async () => {
          if (allow.disabled || link !== current) return;
          // One approval at a time: a second click would fail in main and tear down the first.
          allow.disabled = true;
          deny.disabled = true;
          let granted: { proof: string; grants: Grants };
          try {
            granted = (await api.host.approve(transcript, helperName, readGrants('g'))) as typeof granted;
          } catch (error) {
            console.error(error);
            // Usually the invite expired while the prompt was open. Only clean up if
            // nothing newer replaced this invite, so a later session is left alone.
            if (peer !== p) return;
            current.send({ t: 'deny', reason: 'The invite expired or was already used.' });
            current.close(true);
            stopNetwork();
            api.host.cancel();
            notice('Session not started', 'The invite expired or was already used. Nothing was shared. Create a new one to try again.');
            return;
          } finally {
            allow.disabled = false;
            deny.disabled = false;
          }
          // Main started a session, but this window moved on (cancelled, expired or a new
          // invite): whoever moved on already ended it in main, after this approval.
          if (peer !== p) return;
          if (link !== current || current.isClosed) {
            // The helper left while approval was in flight: end the session main just started.
            stopNetwork();
            api.host.end();
            notice('Session ended', `${helperName} disconnected before the session started. Nothing was shared.`);
            return;
          }
          approved = true;
          current.send({ t: 'welcome', name: hostName, grants: granted.grants, proof: granted.proof });
          // Stop listening for anyone else; the direct connection stays up.
          p.disconnect();
          teardown?.();
          teardown = undefined;
          $('active-name').textContent = helperName;
          writeGrants('a', granted.grants);
          resetActivity('host-activity', 'Nothing yet.');
          show('host-active');
        };
        deny.onclick = () => {
          if (deny.disabled) return;
          current.send({ t: 'deny', reason: 'The other person declined.' });
          current.close(true);
          stopNetwork();
          api.host.cancel();
          notice('Request declined', 'Nobody is connected.');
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
  notice('Session ended', 'Nobody is connected to this computer.');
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
  const text = $<HTMLInputElement>('helper-invite').value;
  const valid = inviteLooksValid(text);
  const hint = $('helper-invite-hint');
  $<HTMLButtonElement>('helper-connect').disabled = !valid || Boolean(config.networkError);
  hint.classList.toggle('ok', valid);
  hint.classList.toggle('warn', !valid && text.trim().length > 0);
  hint.textContent = valid ? 'Press Enter to join' : text.trim() ? 'Incomplete code. Copy all of it, from WH1-' : '';
}

async function startHelping(): Promise<void> {
  const invite = $<HTMLInputElement>('helper-invite').value;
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
  const failNoConnection = () => {
    const { title, text } = noConnectionText(config.network);
    fail(title, text);
  };

  const p = new Peer(peerOptions(config.network));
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
      if (!transcript) failNoConnection();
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
      $('helper-wait-text').textContent = 'They choose whether to let you in.';
      current.send({ t: 'hello', v: PROTOCOL_VERSION, name, proof });
    });

    current.onClose(() => {
      if (link !== current) return;
      link = undefined;
      if (connected) fail('Session ended', 'You are no longer connected.');
      // Closed before the channel ever opened: the computers never reached each other.
      else if (view === 'helper-wait' && !transcript) failNoConnection();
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
          $<HTMLInputElement>('helper-invite').value = ''; // single use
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
  // Only what is allowed, in plain words.
  const labels: string[] = [];
  if (grants.view) labels.push(grants.interact || grants.terminal ? 'View windows' : 'View only');
  if (grants.interact) labels.push('Use apps');
  if (grants.terminal) labels.push('Commands with approval');
  for (const label of labels.length ? labels : ['No access']) {
    const pill = document.createElement('span');
    pill.className = `pill ${labels.length ? 'on' : 'off'}`;
    pill.textContent = label;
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
  statusText.textContent = registered ? 'Ready' : status.canRegister ? 'Not added yet' : (status.reason ?? 'Not added yet');
  statusText.classList.toggle('ok', registered);
  add.hidden = !status.canRegister;
  add.disabled = false;
  $(`setup-${id}-scope`).textContent = registered
    ? `To remove: ${status.removeCommand}`
    : status.canRegister
      ? `Adds one entry to ${status.scope}. You confirm first.`
      : 'Run this in a terminal, then restart the agent.';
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
  const line = homeAgentLine(status.clients);
  const action = $<HTMLButtonElement>('home-agent-action');
  $('home-agent-dot').className = `agent-dot${line.ready ? ' ok' : ''}`;
  $('home-agent-text').textContent = line.text;
  action.hidden = !line.add;
  action.disabled = false;
  action.textContent = 'Add';
  if (line.add) {
    action.dataset.client = line.add;
    action.setAttribute('aria-label', line.addLabel ?? 'Add');
  } else {
    delete action.dataset.client;
    action.removeAttribute('aria-label');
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
    ? `Ask ${ready.join(' or ')} to use WindowHarbor.`
    : 'No agent set up. Run a setup command, then restart it.';
  const devOnly = status.clients.every((c) => c.reason === 'One-click setup is available in the installed app.');
  $('setup-note').hidden = !devOnly;
  $('setup-note').textContent = devOnly ? 'Development build: one-click setup is off. Use the commands below.' : '';
}

async function refreshSetup(): Promise<void> {
  try {
    renderSetup((await api.setup.status()) as SetupStatus);
  } catch (error) {
    for (const id of ['claude', 'codex'] as const) $(`setup-${id}-status`).textContent = 'Could not check setup.';
    $('home-agent-text').textContent = 'Could not check agents';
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
    text = 'Setup did not run. Use the terminal command in Agent setup.';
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

  $('app-version').textContent = `Version ${config.version}`;
  initUpdates();
  // macOS: one live Accessibility row under Create invite, read silently while home is showing.
  $('ax-row').hidden = config.platform !== 'darwin';
  if (config.networkError) {
    $('network-error-text').textContent = `${config.networkError} Fix or delete the file, then restart. Sharing and joining are off until then.`;
    $('network-error').hidden = false;
    $<HTMLButtonElement>('host-start').disabled = true;
    $<HTMLButtonElement>('helper-connect').disabled = true;
  }
  $('choose-setup').onclick = () => openSetup();
  $('home-agent-action').onclick = () => {
    const button = $<HTMLButtonElement>('home-agent-action');
    const id = button.dataset.client as ClientId | undefined;
    if (id) void registerAgent(id, button, true);
  };
  $('setup-claude-add').onclick = () => void registerAgent('claude', $<HTMLButtonElement>('setup-claude-add'));
  $('setup-codex-add').onclick = () => void registerAgent('codex', $<HTMLButtonElement>('setup-codex-add'));
  $('back').onclick = () => show(setupReturn);
  $('notice-home').onclick = () => show('home');
  $('ax-button').onclick = (event) => void openAccessibilitySettings(event);
  $('ax-relaunch').onclick = (event) => void relaunchForAccessibility(event);
  window.addEventListener('focus', () => void accessWatch.check());
  document.addEventListener('visibilitychange', () => {
    syncAccessWatch();
    void accessWatch.check();
  });

  $('host-start').onclick = () => void startHosting();
  let inviteCopyTimer: ReturnType<typeof setTimeout> | undefined;
  $('invite-copy').onclick = () => {
    api.copy($('invite-code').textContent ?? '');
    $('invite-copy').textContent = 'Copied';
    clearTimeout(inviteCopyTimer);
    inviteCopyTimer = setTimeout(() => ($('invite-copy').textContent = 'Copy invite'), 2000);
  };
  $('invite-reveal').onclick = () => setInviteRevealed($('invite-code').classList.contains('masked'));
  // Names popover: closes on Escape or a click outside it.
  const names = $<HTMLDetailsElement>('names');
  names.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && names.open) {
      names.open = false;
      $('edit-names').focus();
    }
  });
  document.addEventListener('pointerdown', (event) => {
    if (names.open && !names.contains(event.target as Node)) names.open = false;
  });
  names.addEventListener('toggle', () => {
    if (names.open) $('host-name').focus();
  });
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

// ---------------------------------------------------------------- accessibility (macOS)

const accessWatch = new AccessWatch({ read: () => api.accessibility.status(), onChange: () => renderAccessibility() });
/** Settings was opened from this screen and the reading has not turned on since. */
let axRequested = false;

/** Poll only while home is on screen on macOS; stop (and drop answers in flight) otherwise. */
function syncAccessWatch(): void {
  if (config?.platform === 'darwin' && view === 'home' && document.visibilityState === 'visible') accessWatch.start();
  else accessWatch.stop();
}

function renderAccessibility(): void {
  const reading: AxReading = accessWatch.current;
  if (reading === 'on') axRequested = false;
  const row = axRow(reading, axRequested);
  const box = $('ax-row');
  if (box.dataset.tone !== row.tone) box.dataset.tone = row.tone;
  const title = $('ax-title');
  if (title.textContent !== row.text) title.textContent = row.text;
  $('ax-button').hidden = !row.open;
  $('ax-sep').hidden = !row.relaunch;
  $('ax-relaunch').hidden = !row.relaunch;
  $('ax-text').textContent = row.relaunch
    ? 'Turn on WindowHarbor in Privacy & Security, Accessibility. If it is already on, relaunch. If it stays off, remove WindowHarbor from that list and open Settings again.'
    : row.open
      ? 'Needed before a helper can see or use apps.'
      : '';
  box.title = row.relaunch ? 'Already on in Settings? Relaunch WindowHarbor.' : '';
}

/** Only a real click opens Settings; main opens one fixed pane and takes no arguments. */
async function openAccessibilitySettings(event: MouseEvent): Promise<void> {
  if (!event.isTrusted || view !== 'home') return;
  const button = $<HTMLButtonElement>('ax-button');
  button.disabled = true;
  try {
    await api.accessibility.open();
    axRequested = true;
  } catch (error) {
    console.error(error);
  } finally {
    button.disabled = false;
  }
  renderAccessibility();
  void accessWatch.check();
}

async function relaunchForAccessibility(event: MouseEvent): Promise<void> {
  if (!event.isTrusted || view !== 'home') return;
  const button = $<HTMLButtonElement>('ax-relaunch');
  button.disabled = true;
  try {
    // Refused (false) while an invite or session is in progress.
    if (!(await api.accessibility.relaunch())) button.disabled = false;
  } catch (error) {
    console.error(error);
    button.disabled = false;
  }
}

// ---------------------------------------------------------------- updates

let updateStatus: UpdateStatus = { phase: 'idle' };

/** Read silently once, then follow main's changes. Checks and applies happen only on a click. */
function initUpdates(): void {
  renderUpdate();
  api.updates.onChanged((status) => setUpdate(status));
  api.updates.status().then(setUpdate, (error) => console.error(error));
  $('update-action').onclick = (event) => void runUpdateAction(event);
}

function setUpdate(status: UpdateStatus | undefined): void {
  if (!status || typeof status !== 'object') return;
  updateStatus = status;
  renderUpdate();
}

function renderUpdate(): void {
  const line = updateLine(updateStatus);
  const box = $('update');
  if (box.dataset.phase !== line.phase) box.dataset.phase = line.phase;
  box.toggleAttribute('data-busy', line.busy);
  const status = $('update-status');
  if (status.textContent !== line.text) status.textContent = line.text;
  status.title = line.title ?? '';
  status.hidden = !line.text;
  const bar = $('update-bar');
  bar.hidden = line.progress === undefined;
  $('update-fill').style.width = `${line.progress ?? 0}%`;
  const button = $<HTMLButtonElement>('update-action');
  const hadFocus = document.activeElement === button;
  if (line.action) {
    if (button.textContent !== line.action.label) button.textContent = line.action.label;
    button.dataset.kind = line.action.kind;
    button.hidden = false;
    if (document.activeElement === status) button.focus();
  } else {
    button.hidden = true;
    delete button.dataset.kind;
    // Keep keyboard focus on this line while the action is away (e.g. during a check).
    if (hadFocus) status.focus();
  }
}

async function runUpdateAction(event: MouseEvent): Promise<void> {
  if (!event.isTrusted || view !== 'home') return;
  const button = $<HTMLButtonElement>('update-action');
  const kind = button.dataset.kind;
  const phase = updateStatus.phase;
  if (kind === 'apply' && phase !== 'available' && phase !== 'ready') return;
  if (kind !== 'apply' && kind !== 'check') return;
  button.disabled = true;
  try {
    setUpdate(await (kind === 'apply' ? api.updates.apply() : api.updates.check()));
  } catch (error) {
    console.error(error);
    setUpdate({ phase: 'error', message: kind === 'apply' ? 'Couldn’t start the update' : 'Couldn’t check for updates' });
  } finally {
    button.disabled = false;
  }
}

/** The invite is a secret: masked on screen by default, but always copied exactly. */
function setInviteRevealed(revealed: boolean): void {
  $('invite-code').classList.toggle('masked', !revealed);
  const button = $('invite-reveal');
  button.textContent = revealed ? 'Hide' : 'Show';
  button.setAttribute('aria-pressed', String(revealed));
}

void init();
