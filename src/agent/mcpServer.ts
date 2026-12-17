// Minimal stdio MCP server (newline-delimited JSON-RPC 2.0). Hand-written to
// keep the install dependency-free; it implements initialize, ping, tools/list,
// tools/call and the read-only guide resource (resources/list, resources/read),
// which never needs a connection or a running window.

import { GUIDE_MIME, GUIDE_URI, guideMarkdown, LEGACY_GUIDE_URI } from './guide';
import { type LocalRequest, SERVER_INSTRUCTIONS, TOOLS } from './tools';

const GUIDE_RESOURCE = {
  uri: GUIDE_URI,
  name: 'pairkite-guide',
  title: 'Zoop agent guide',
  description: 'How to join, check grants, pick a window, act safely and verify results. Read before using the tools.',
  mimeType: GUIDE_MIME,
};

type Call = (request: LocalRequest) => Promise<unknown>;
type JsonRpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };

const SUPPORTED_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

export function createMcpHandler(call: Call, version: string) {
  return async function handle(message: JsonRpc): Promise<object | undefined> {
    const { id, method, params } = message;
    const isNotification = id === undefined || id === null;
    const reply = (result: object) => ({ jsonrpc: '2.0', id, result });
    const fail = (code: number, text: string) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message: text } });

    switch (method) {
      case 'initialize': {
        const requested = typeof params?.protocolVersion === 'string' ? params.protocolVersion : '';
        return reply({
          protocolVersion: SUPPORTED_VERSIONS.includes(requested) ? requested : SUPPORTED_VERSIONS[0],
          capabilities: { tools: { listChanged: false }, resources: { subscribe: false, listChanged: false } },
          serverInfo: { name: 'zoop', title: 'Zoop', version },
          instructions: SERVER_INSTRUCTIONS,
        });
      }
      case 'ping':
        return reply({});
      case 'tools/list':
        return reply({
          tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
        });
      case 'resources/list':
        return reply({ resources: [GUIDE_RESOURCE] });
      case 'resources/templates/list':
        return reply({ resourceTemplates: [] });
      case 'resources/read': {
        const uri = params?.uri;
        if (uri !== GUIDE_URI && uri !== LEGACY_GUIDE_URI) return fail(-32002, `Resource not found: ${String(uri)}`);
        // Echo the URI asked for, so a client still using the pre-rename one matches its own request.
        return reply({ contents: [{ uri, mimeType: GUIDE_MIME, text: guideMarkdown() }] });
      }
      case 'tools/call': {
        const tool = TOOLS.find((t) => t.name === params?.name);
        if (!tool) return fail(-32602, `Unknown tool ${String(params?.name)}`);
        const args = (params?.arguments && typeof params.arguments === 'object' ? params.arguments : {}) as Record<string, unknown>;
        try {
          const result = await call(tool.toRequest(args));
          if (((tool.name==='remote_visual' && args.action==='photo') || (tool.name==='remote_snapshot' && args.visualFallback===true)) && result && typeof result==='object' && 'jpeg' in result && typeof result.jpeg==='string') {
            const {jpeg,...meta}=result;
            return reply({content:[{type:'text',text:JSON.stringify(meta)},{type:'image',data:jpeg,mimeType:'image/jpeg'}],isError:false});
          }
          const text = typeof result === 'string' ? result : JSON.stringify(result, null, 2);
          // A result that reports its own failure ({ ok: false, ... }) is still an error to the client.
          const failed = !!result && typeof result === 'object' && (result as { ok?: unknown }).ok === false;
          return reply({ content: [{ type: 'text', text }], isError: failed });
        } catch (error) {
          return reply({ content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }], isError: true });
        }
      }
      default:
        if (isNotification) return undefined;
        return fail(-32601, `Method not found: ${String(method)}`);
    }
  };
}

/** Wires the handler to newline-delimited stdio. Resolves when stdin closes. */
export function serveStdio(call: Call, version: string, input: NodeJS.ReadableStream, output: NodeJS.WritableStream): Promise<void> {
  const handle = createMcpHandler(call, version);
  let buffer = '';
  const write = (value: object) => output.write(`${JSON.stringify(value)}\n`);
  return new Promise((resolve) => {
    input.setEncoding('utf8');
    input.on('data', (chunk: string) => {
      buffer += chunk;
      let index: number;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (!line) continue;
        let message: JsonRpc;
        try {
          message = JSON.parse(line);
        } catch {
          write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
          continue;
        }
        handle(message).then((response) => response && write(response));
      }
    });
    input.on('end', () => resolve());
    input.on('close', () => resolve());
  });
}
