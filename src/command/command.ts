// Command review window. The command is shown with textContent only, never as markup.
import type { CommandPromptApi } from './preload';

const api = (window as unknown as { commandPrompt: CommandPromptApi }).commandPrompt;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const run = $<HTMLButtonElement>('command-run');
const decline = $<HTMLButtonElement>('command-decline');
const stop = $<HTMLButtonElement>('command-stop');
const text = $<HTMLPreElement>('command-text');
const meta = $('command-meta');
let id: string | undefined;
let done = false;
let summary = '';

// The name goes in a one-line heading: drop invisible, control and line-break characters,
// fold whitespace, and cap it, so a peer cannot fake a second line or reorder the text.
function oneLineName(name: string): string {
  const clean = String(name)
    .replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  return clean || 'Your helper';
}

function answer(action: () => Promise<void>): void {
  if (done || !id) return;
  done = true;
  for (const b of [run, decline, stop]) b.disabled = true;
  action().catch(() => window.close());
}

function updateMeta(): void {
  const overflows = text.scrollHeight > text.clientHeight + 1 || text.scrollWidth > text.clientWidth + 1;
  meta.textContent = overflows ? `${summary} · Scroll to read all of it` : summary;
}

decline.addEventListener('click', () => answer(() => api.decide(id!, false)));
run.addEventListener('click', () => answer(() => api.decide(id!, true)));
stop.addEventListener('click', () => answer(() => api.endSession(id!)));
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    event.preventDefault();
    answer(() => api.decide(id!, false));
  }
});
window.addEventListener('resize', () => {
  if (summary) updateMeta();
});

decline.focus();
api.load().then(
  (prompt) => {
    id = prompt.id;
    const helper = oneLineName(prompt.helperName);
    const helperEl = $('command-helper');
    helperEl.textContent = helper;
    helperEl.title = helper;
    text.textContent = prompt.command;
    const lines = prompt.command.split('\n').length;
    const chars = prompt.command.length;
    summary = `${lines.toLocaleString()} line${lines === 1 ? '' : 's'} · ${chars.toLocaleString()} character${chars === 1 ? '' : 's'}`;
    updateMeta();
    decline.focus();
    // A short pause so a keystroke or click meant for another window cannot approve it.
    run.classList.add('arming');
    setTimeout(() => {
      run.classList.remove('arming');
      if (!done) run.disabled = false;
    }, 600);
  },
  () => window.close(),
);
