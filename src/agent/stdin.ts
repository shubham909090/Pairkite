// The real stdin for the `--mcp` agent entry.
//
// Electron's main process on Windows replaces `process.stdin` with a stream that
// is already at EOF (lib/common/init.ts: "Always returns EOF for stdin stream"),
// so an MCP server reading it sees end-of-input at once and exits. The handle
// the parent passed is still inherited as fd 0, so on Windows we open that fd
// ourselves.
//
// Do not classify with isFIFO()/isSocket(): for the anonymous pipe an agent host
// passes to a Windows Electron process, fstat reports both as false. Reading such a
// pipe through fs.createReadStream works but leaves a blocking read on the
// threadpool, so app.exit() hangs; net.Socket reads it and lets the process exit.
// So only a regular file goes through fs; everything else is tried as a Socket,
// falling back to fs when libuv refuses the handle (the NUL device, say).

import { createReadStream, fstatSync } from 'node:fs';
import { Socket } from 'node:net';
import { ReadStream as TtyReadStream, isatty } from 'node:tty';

export type StdinKind = 'process' | 'pipe' | 'tty' | 'file';

export function openStdin(platform: NodeJS.Platform = process.platform, fd = 0): { stream: NodeJS.ReadableStream; kind: StdinKind } {
  if (platform !== 'win32') return { stream: process.stdin, kind: 'process' };
  if (isatty(fd)) return { stream: new TtyReadStream(fd), kind: 'tty' };
  if (!fstatSync(fd).isFile()) {
    try {
      // Same construction Node uses for a piped stdin (lib/internal/bootstrap/switches/is_main_thread.js).
      return { stream: new Socket({ fd, readable: true, writable: false }), kind: 'pipe' };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ERR_INVALID_FD_TYPE') throw error;
    }
  }
  // A regular file or a device such as NUL. `autoClose: false`: fd 0 is not ours to close.
  return { stream: createReadStream('', { fd, autoClose: false }), kind: 'file' };
}
