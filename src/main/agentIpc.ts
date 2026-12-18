// Private local channel between the running Pairkite window and the agent
// entry point (`Pairkite --mcp` / `--cli`). It is a Unix domain socket
// (macOS/Linux) or a named pipe (Windows), never a TCP port, so web pages cannot
// reach it. Each run uses a fresh random endpoint and token that are written to
// a file only the current user can read.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, closeSync, constants, fchmodSync, fstatSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

export interface Endpoint {
  path: string;
  token: string;
  pid: number;
  reuse?:1;
}

export type IpcHandler = (request: unknown) => Promise<unknown>;

const MAX_LINE = 1024 * 1024;
const ENDPOINT_FILE = 'agent-endpoint.json';

export function endpointFile(userDataDir: string): string {
  return path.join(userDataDir, ENDPOINT_FILE);
}

// Not defined on Windows, where the user-data folder's inherited ACL keeps the file private.
const O_NOFOLLOW = constants.O_NOFOLLOW ?? 0;

/**
 * Writes the endpoint file atomically and private to the current user: a fresh temp file
 * (created exclusively, never through a symlink, chmod 0600 whatever the umask) is renamed
 * over the target. rename replaces whatever sits at the target, a stale file with loose
 * permissions or a planted symlink, without following it, and readers never see a partial file.
 */
export function writePrivateFileAtomic(file: string, contents: string): void {
  const temp = path.join(path.dirname(file), `.${path.basename(file)}.${randomBytes(8).toString('hex')}.tmp`);
  let fd: number | undefined;
  try {
    fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | O_NOFOLLOW, 0o600);
    if (process.platform !== 'win32') fchmodSync(fd, 0o600);
    writeFileSync(fd, contents);
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    renameSync(temp, file);
  } catch (error) {
    if (fd !== undefined) closeSync(fd);
    rmSync(temp, { force: true });
    throw error;
  }
}

/**
 * Reads a file this user wrote for this user only. Refuses a symlink, anything but a regular
 * file, and (outside Windows) a file owned by someone else or readable/writable by others.
 */
export function readPrivateFile(file: string): string {
  const fd = openSync(file, constants.O_RDONLY | O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error('not a regular file');
    if (process.platform !== 'win32') {
      if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) throw new Error('not owned by this user');
      if (stat.mode & 0o077) throw new Error('not private to this user');
    }
    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}

/** Removes temp files a crashed earlier run left behind (unlinks; never follows a link). */
function removeStaleTemps(file: string): void {
  const dir = path.dirname(file);
  const prefix = `.${path.basename(file)}.`;
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (!name.startsWith(prefix) || !/^[0-9a-f]{16}\.tmp$/.test(name.slice(prefix.length))) continue;
    try {
      rmSync(path.join(dir, name), { force: true });
    } catch {
      // Not a file (e.g. a directory someone made): leave it; the write uses a fresh name.
    }
  }
}

function newEndpointPath(userDataDir: string): string {
  const id = randomBytes(8).toString('hex');
  if (process.platform === 'win32') return `\\\\.\\pipe\\windowharbor-${id}`;
  const preferred = path.join(userDataDir, `agent-${id}.sock`);
  // Unix socket paths are limited to ~104 bytes.
  return preferred.length < 100 ? preferred : path.join(os.tmpdir(), `windowharbor-${id}.sock`);
}

function lines(socket: net.Socket, onLine: (line: string) => void, limit=MAX_LINE): void {
  let buffer = '';
  socket.setEncoding('utf8');
  socket.on('data', (chunk: string) => {
    buffer += chunk;

    let index: number;
    while ((index = buffer.indexOf('\n')) >= 0) {
      if(index>limit){socket.destroy();return;}
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      if (!line.trim()) continue;
      try {
        onLine(line);
      } catch {
        socket.destroy();
        return;
      }
    }
    if(buffer.length>limit)socket.destroy();
  });
}

/**
 * Constant-time token check. Both sides are hashed first so inputs of any length
 * or encoding (including multi-byte Unicode) compare safely and reveal nothing.
 */
export function sameToken(a: unknown, b: string): boolean {
  if (typeof a !== 'string' || a.length > MAX_LINE) return false;
  const digest = (value: string) => createHash('sha256').update(value, 'utf8').digest();
  return timingSafeEqual(digest(a), digest(b));
}

/** A JSON-safe request id: echoed back only when it is a small number or string. */
function replyId(id: unknown): number | string | null {
  if (typeof id === 'number' && Number.isFinite(id)) return id;
  if (typeof id === 'string' && id.length <= 64) return id;
  return null;
}

function safeWrite(socket: net.Socket, payload: Record<string, unknown>, end = false): void {
  let line: string;
  try {
    line = `${JSON.stringify(payload)}\n`;
  } catch {
    line = `${JSON.stringify({ id: payload.id ?? null, ok: false, error: 'Pairkite could not encode the reply.' })}\n`;
  }
  if (socket.destroyed || !socket.writable) return;
  if (end) socket.end(line);
  else socket.write(line);
}

export class AgentIpcServer {
  private sockets=new Set<net.Socket>();
  private server: net.Server | undefined;
  private endpoint: Endpoint | undefined;

  constructor(
    private readonly userDataDir: string,
    private readonly handler: IpcHandler,
  ) {}

  async start(): Promise<Endpoint> {
    mkdirSync(this.userDataDir, { recursive: true, mode: 0o700 });
    const endpoint: Endpoint = {
      path: newEndpointPath(this.userDataDir),
      token: randomBytes(32).toString('hex'),
      pid: process.pid, reuse:1,
    };
    const server = net.createServer((socket) => this.accept(socket, endpoint.token));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(endpoint.path, () => resolve());
    });
    if (process.platform !== 'win32') chmodSync(endpoint.path, 0o600);
    try {
      removeStaleTemps(endpointFile(this.userDataDir));
      writePrivateFileAtomic(endpointFile(this.userDataDir), JSON.stringify(endpoint));
    } catch (error) {
      server.close();
      if (process.platform !== 'win32') rmSync(endpoint.path, { force: true });
      throw error;
    }
    this.server = server;
    this.endpoint = endpoint;
    return endpoint;
  }

  stop(): void {
    this.server?.close();
    for(const s of this.sockets)s.destroy();
    this.server = undefined;
    if (!this.endpoint) return;
    try {
      const current = JSON.parse(readPrivateFile(endpointFile(this.userDataDir))) as Endpoint;
      if (current.path === this.endpoint.path) rmSync(endpointFile(this.userDataDir), { force: true });
    } catch {
      // Already gone.
    }
    if (process.platform !== 'win32') rmSync(this.endpoint.path, { force: true });
    this.endpoint = undefined;
  }

  private accept(socket: net.Socket, token: string): void {
    this.sockets.add(socket);
    socket.once('close',()=>this.sockets.delete(socket));
    socket.on('error', () => socket.destroy());
    lines(socket, (line) => {
      // Nothing a local client sends may crash this process.
      let message: Record<string, unknown>;
      try {
        const parsed: unknown = JSON.parse(line);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
        message = parsed as Record<string, unknown>;
      } catch {
        socket.destroy();
        return;
      }
      const id = replyId(message.id);
      if (!sameToken(message.token, token)) {
        safeWrite(socket, { id, ok: false, error: 'Unauthorized' }, true);
        return;
      }
      let pending: Promise<unknown>;
      try {
        pending = Promise.resolve(this.handler(message.request));
      } catch (error) {
        pending = Promise.reject(error);
      }
      pending.then(
        (result) => safeWrite(socket, { id, ok: true, result }),
        (error: unknown) => safeWrite(socket, { id, ok: false, error: error instanceof Error ? error.message : String(error) }),
      );
    });
  }
}

export class IpcUnavailableError extends Error {}

const NOT_RUNNING =
  'Pairkite is not running on this computer. Ask the user to open Pairkite, choose "Give help", and join the session.';

export function readEndpoint(userDataDir: string): Endpoint {
  try {
    const parsed = JSON.parse(readPrivateFile(endpointFile(userDataDir))) as Endpoint;
    if (!parsed || typeof parsed.path !== 'string' || typeof parsed.token !== 'string') throw new Error('bad file');
    return parsed;
  } catch {
    throw new IpcUnavailableError(NOT_RUNNING);
  }
}

// A checked-out channel has exactly one request in flight. Never retry an
// uncertain write. Legacy endpoints still receive one connection per call.
const idle=new Map<net.Socket,{path:string;until:number;detach:()=>void}>();
let sequence=0;
function checkout(path:string){
  for(const [socket,item] of idle){
    if(item.path!==path)continue;
    item.detach();
    if(socket.readable&&socket.writable&&!socket.destroyed&&item.until>performance.now())return socket.ref();
    socket.destroy();
  }
}
function park(socket:net.Socket,path:string){
  if(idle.size>=4||socket.destroyed||!socket.readable||!socket.writable)return socket.destroy();
  const drop=()=>{detach();socket.destroy()};
  const timer=setTimeout(drop,2500).unref();
  function detach(){
    clearTimeout(timer);
    idle.delete(socket);
    for(const event of ['end','close','error','data'])socket.off(event,drop);
  }
  for(const event of ['end','close','error','data'])socket.once(event,drop);
  idle.set(socket,{path,until:performance.now()+2500,detach});
  socket.unref();
}

export function callAgentIpc(endpoint: Endpoint, request: unknown, timeoutMs?: number): Promise<unknown> {
  // Session is a local status lookup. Never wait through a blocked OS dialog
  // as if this were a terminal command awaiting a person's decision.
  const session = (request as { kind?: unknown } | null)?.kind === 'session';
  const wait = (request as {waitMs?:number} | null)?.waitMs;
  const extra = typeof wait==='number' && Number.isInteger(wait) && wait>0 && wait<=60000 ? wait : 0;
  const deadline = timeoutMs ?? (session ? 5000 + extra : 15 * 60 * 1000);
  return new Promise((resolve, reject) => {
    const id=endpoint.reuse===1?++sequence:1;
    const line=JSON.stringify({id,token:endpoint.token,request})+'\n';
    const cached=endpoint.reuse===1?checkout(endpoint.path):undefined;
    const socket=cached??net.connect(endpoint.path);
    let done=false;
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(session
        ? 'Pairkite is not responding. Check this computer for a system prompt' +
          (process.platform === 'darwin' ? ' such as Pairkite Safe Storage in Keychain' : '') +
          ', then check the session again. Connection status is unknown.'
        : 'Timed out waiting for Pairkite.'));
    }, deadline);
    const finish = (fn: () => void, reuse=false) => {
      if(done)return;
      done=true;
      clearTimeout(timer);
      if(reuse&&endpoint.reuse===1){
        for(const event of ['connect','data','error','close'])socket.removeAllListeners(event);
        park(socket,endpoint.path);
      }else socket.destroy();
      fn();
    };
    socket.on('error', (error: NodeJS.ErrnoException) =>
      finish(() => reject(['ENOENT', 'ECONNREFUSED'].includes(error.code ?? '') ? new IpcUnavailableError(NOT_RUNNING) : error)),
    );
    if(!cached)socket.once('connect',()=>socket.write(line));
    lines(socket, (line) => {
      try {
        const reply = JSON.parse(line) as { id?:unknown; ok?: unknown; result?: unknown; error?: unknown } | null;
        if (!reply || typeof reply !== 'object'||reply.id!==id) throw new Error('Pairkite sent an unreadable reply.');
        const error = typeof reply.error === 'string' && reply.error ? reply.error : 'Request failed';
        finish(() => (reply.ok === true ? resolve(reply.result) : reject(new Error(error))),reply.ok===true);
      } catch (error) {
        finish(() => reject(error));
      }
    }, 32*1024*1024);
    if(cached)socket.write(line); // Native multi-window results may exceed the request limit.
    socket.on('close', () => finish(() => reject(new Error('Pairkite closed the connection.'))));
  });
}
