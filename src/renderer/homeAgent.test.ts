import assert from 'node:assert/strict';
import test from 'node:test';
import { type HomeAgentClient, homeAgentLine } from './homeAgent';

const claude = (over: Partial<HomeAgentClient> = {}): HomeAgentClient => ({ id: 'claude', name: 'Claude Code', registration: 'not-registered', canRegister: true, ...over });
const codex = (over: Partial<HomeAgentClient> = {}): HomeAgentClient => ({ id: 'codex', name: 'Codex', registration: 'not-registered', canRegister: true, ...over });

test('two addable agents: one plain line, no second setup control', () => {
  assert.deepEqual(homeAgentLine([claude(), codex()]), { ready: false, text: 'No agent set up' });
});

test('exactly one addable agent keeps the quick add', () => {
  assert.deepEqual(homeAgentLine([claude(), codex({ canRegister: false })]), {
    ready: false,
    text: 'Claude Code not set up',
    add: 'claude',
    addLabel: 'Add Claude Code',
  });
});

test('ready agents are named; nothing to add', () => {
  assert.deepEqual(homeAgentLine([claude({ registration: 'registered', canRegister: false }), codex()]), { ready: true, text: 'Claude Code ready' });
  assert.deepEqual(
    homeAgentLine([claude({ registration: 'registered', canRegister: false }), codex({ registration: 'registered', canRegister: false })]),
    { ready: true, text: 'Claude Code and Codex ready' },
  );
});

test('nothing found', () => {
  assert.deepEqual(homeAgentLine([claude({ canRegister: false }), codex({ canRegister: false })]), { ready: false, text: 'No agent set up' });
});
