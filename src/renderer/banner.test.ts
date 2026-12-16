import assert from 'node:assert/strict';
import { test } from 'node:test';
import { grantChips } from './banner';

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
