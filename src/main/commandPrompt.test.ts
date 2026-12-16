// Local page checks used to gate privileged Electron IPC.

import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { isLocalPage } from './commandPrompt';

test('isLocalPage accepts only the exact local file', () => {
  const page = path.resolve('dist', 'command', 'command.html');
  const url = pathToFileURL(page).href;
  assert.equal(isLocalPage(url, page), true);
  assert.equal(isLocalPage(`${url}#x`, page), true);
  assert.equal(isLocalPage(pathToFileURL(path.resolve('dist', 'renderer', 'index.html')).href, page), false);
  assert.equal(isLocalPage(url.replace('file:', 'https:'), page), false);
  assert.equal(isLocalPage('about:blank', page), false);
  assert.equal(isLocalPage('not a url', page), false);
});

test('isLocalPage copes with spaces and non-ASCII install paths', () => {
  const page = path.resolve('Program Files', 'Wíndow Harbor', 'index.html');
  assert.equal(isLocalPage(pathToFileURL(page).href, page), true);
});
