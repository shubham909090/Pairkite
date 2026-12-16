// Always-on-top strip shown on the helped computer for the whole session.
import type { HarborApi } from '../preload/preload';

const api = (window as unknown as { harbor: HarborApi }).harbor;
const SVG = 'http://www.w3.org/2000/svg';

// Fixed, local icon paths (16x16, stroked). Nothing from the peer is ever drawn as markup.
const ICONS = {
  view: ['M1.75 8S4.25 3.25 8 3.25 14.25 8 14.25 8 11.75 12.75 8 12.75 1.75 8 1.75 8z', 'M8 6.25a1.75 1.75 0 1 0 0 3.5 1.75 1.75 0 1 0 0-3.5z'],
  interact: ['M3.5 2.5l9 4.25-3.75 1.25-1.25 3.75z', 'M8.75 8l3.5 3.5'],
  terminal: ['M2.5 3.5h11v9h-11z', 'M5 6.5l2 1.5-2 1.5', 'M8.5 10h2.5'],
} as const;

// Short chips for the strip, and a full sentence for the tooltip and screen readers.
const GRANTS = [
  ['view', 'See', 'see your windows'],
  ['interact', 'Use apps', 'click and type in your apps'],
  ['terminal', 'Commands (asks)', 'ask to run commands (you approve each one)'],
] as const;

function icon(paths: readonly string[]): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', '11');
  svg.setAttribute('height', '11');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.6');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of paths) {
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

// One line only: drop invisible, control and line-break characters and fold whitespace.
function oneLineName(name: string): string {
  const clean = String(name)
    .replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  return clean || 'Helper';
}

api.banner.onState((state: { helperName: string; grants: Record<string, boolean> }) => {
  const helper = oneLineName(state.helperName);
  const name = document.getElementById('name')!;
  name.textContent = helper;
  // "<name> can [See] [Use apps]": the live dot already says someone is connected.
  if (name.nextSibling?.nodeType === Node.TEXT_NODE) name.nextSibling.textContent = ' can ';
  const allowed = GRANTS.filter(([key]) => state.grants[key]);
  const box = document.getElementById('grants')!;
  box.replaceChildren(
    ...(allowed.length
      ? allowed.map(([key, chip]) => {
          const el = document.createElement('span');
          el.className = 'chip';
          el.append(icon(ICONS[key]), chip);
          return el;
        })
      : [Object.assign(document.createElement('span'), { className: 'chip none', textContent: 'Nothing right now' })]),
  );
  const sentence = allowed.length
    ? `${helper} is connected and may ${allowed.map(([, , text]) => text).join(', ')}.`
    : `${helper} is connected but may not do anything right now.`;
  document.querySelector('.text')!.setAttribute('title', sentence);
  document.querySelector('.bar')!.setAttribute('aria-label', sentence);
});
document.getElementById('end')!.addEventListener('click', () => api.banner.end());
document.getElementById('open')!.addEventListener('click', () => api.banner.focus());
