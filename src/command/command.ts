// Command review window. The command is shown with textContent only, never as markup.
import type { CommandPromptApi } from './preload';

const api = (window as unknown as { commandPrompt: CommandPromptApi }).commandPrompt;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const run = $<HTMLButtonElement>('command-run');
const decline = $<HTMLButtonElement>('command-decline');
const stop = $<HTMLButtonElement>('command-stop');
let id: string | undefined;
let done = false;

function answer(action: () => Promise<void>): void {
  if (done || !id) return;
  done = true;
  for (const b of [run, decline, stop]) b.disabled = true;
  action().catch(() => window.close());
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

decline.focus();
api.load().then(
  (prompt) => {
    id = prompt.id;
    $('command-helper').textContent = prompt.helperName;
    $('command-text').textContent = prompt.command;
    const lines = prompt.command.split('\n').length;
    $('command-meta').textContent = `${lines} line${lines === 1 ? '' : 's'}, ${prompt.command.length} characters. Scroll to read all of it.`;
    decline.focus();
    // A short pause so a keystroke or click meant for another window cannot approve it.
    setTimeout(() => {
      if (!done) run.disabled = false;
    }, 600);
  },
  () => window.close(),
);
