// Always-on-top strip shown on the helped computer for the whole session.
import type { HarborApi } from '../preload/preload';

const api = (window as unknown as { harbor: HarborApi }).harbor;

// Short chips for the strip, and a full sentence for the tooltip and screen readers.
const GRANTS = [
  ['view', 'See', 'see your windows'],
  ['interact', 'Use apps', 'click and type in your apps'],
  ['terminal', 'Commands (asks)', 'ask to run commands (you approve each one)'],
] as const;

api.banner.onState((state: { helperName: string; grants: Record<string, boolean> }) => {
  const name = document.getElementById('name')!;
  name.textContent = state.helperName;
  // "<name> can [See] [Use apps]": the red strip already says someone is connected.
  if (name.nextSibling?.nodeType === Node.TEXT_NODE) name.nextSibling.textContent = ' can ';
  const allowed = GRANTS.filter(([key]) => state.grants[key]);
  const box = document.getElementById('grants')!;
  box.replaceChildren(
    ...(allowed.length ? allowed : [['none', 'Nothing right now', '']]).map(([, chip]) => {
      const el = document.createElement('span');
      el.className = 'chip';
      el.textContent = chip;
      return el;
    }),
  );
  const sentence = allowed.length
    ? `${state.helperName} is connected and may ${allowed.map(([, , text]) => text).join(', ')}.`
    : `${state.helperName} is connected but may not do anything right now.`;
  document.querySelector('.text')!.setAttribute('title', sentence);
  document.querySelector('.bar')!.setAttribute('aria-label', sentence);
});
document.getElementById('end')!.addEventListener('click', () => api.banner.end());
document.getElementById('open')!.addEventListener('click', () => api.banner.focus());
