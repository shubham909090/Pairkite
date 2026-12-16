import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { bannerSentence, bannerStatus, grantChips } from './banner';

const labels = (g: Parameters<typeof grantChips>[0]) => grantChips(g).map((c) => c.label);

test('chips follow the grants, in a fixed order', () => {
  assert.deepEqual(labels({ view: false, interact: false, terminal: false }), []);
  assert.deepEqual(labels({ view: true, interact: true, terminal: true }), ['See', 'Use apps', 'Commands (asks)']);
  assert.deepEqual(labels(undefined), []);
});

test('a terminal session never says it asks', () => {
  const chips = grantChips({ view: true, interact: false, terminal: true, terminalSession: true });
  assert.deepEqual(chips.map((c) => c.label), ['See', 'Terminal']);
  assert.ok(chips.every((c) => !/ask(s)? to|approve each|\(asks\)/.test(`${c.label} ${c.sentence}`)));
});

test('terminalSession without terminal shows nothing for the terminal', () => {
  assert.deepEqual(labels({ view: false, interact: false, terminal: false, terminalSession: true }), []);
});

test('reconnecting shows Paused with no grant chips; live shows Live with chips', () => {
  assert.deepEqual(bannerStatus(true), { live: 'Paused', verb: 'is reconnecting…', chips: false });
  assert.deepEqual(bannerStatus(false), { live: 'Live', verb: 'can', chips: true });
});

test('the paused bar never says the helper is connected or can do anything', () => {
  const grants = { view: true, interact: true, terminal: true, terminalSession: true } as const;
  const paused = `${bannerStatus(true).verb} ${bannerSentence('Mira', grants, true)}`;
  assert.doesNotMatch(paused, /\bconnected\b|\bcan\b|\bmay\b/);
  assert.match(paused, /reconnecting/);
  assert.match(bannerSentence('Mira', grants, false), /Mira is connected and may see your windows/);
});

test('paused hides chips but keeps End in both the bar and the pill', () => {
  const css = readFileSync(new URL('./banner.css', import.meta.url), 'utf8');
  assert.match(css, /body\.reconnecting \.grants \{ display: none; \}/);
  // Nothing hides End: not while paused, not collapsed.
  for (const rule of css.match(/[^{}]+\{[^}]*display: none[^}]*\}/g) ?? []) {
    assert.doesNotMatch(rule.split('{')[0], /#end|\.end\b/, rule);
  }
});
