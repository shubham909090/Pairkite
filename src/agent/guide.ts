// The agent guide (skills/windowharbor/SKILL.md), served by `--cli guide` and the MCP
// resource windowharbor://guide. scripts/build.mjs inlines the file into the bundle, so
// reading it needs no connection, running window or file outside app.asar. Running from
// source (tests), it is read from the checkout instead.

import { readFileSync } from 'node:fs';
import path from 'node:path';

declare const WINDOWHARBOR_GUIDE: string | undefined;

export const GUIDE_URI = 'windowharbor://guide';
export const GUIDE_MIME = 'text/markdown';

let cached: string | undefined;

export function guideMarkdown(): string {
  if (cached === undefined) {
    cached =
      typeof WINDOWHARBOR_GUIDE === 'string'
        ? WINDOWHARBOR_GUIDE
        : readFileSync(path.join(__dirname, '..', '..', 'skills', 'windowharbor', 'SKILL.md'), 'utf8');
  }
  return cached;
}
