/**
 * Memory RPC over the Psychoscript contract: every read goes to the bound
 * server's memory index through `Server.RpcAsync` (rpcId `opencode.memory`).
 * The window never opens index.db or the OpenCode database — the server plugin
 * owns both, same pattern as the Plans panel. The RPC envelope is
 * `{ input }` -> `{ output }`; RpcAsync may or may not unwrap `output`, so we
 * unwrap defensively (no memory output has an `output` key of its own).
 *
 * ESM source bundled by esbuild into gui/dist/init.js; the Psychoscript VM loads
 * only that bundle, so plain ESM exports are fine (no `export =`, no IIFE).
 */

export const RPC_ID = "opencode.memory";

/**
 * Build the memory RPC client for the panel.
 * @param Server the Server service
 * @param getServer the panel's bound server key
 * @param getDirectory the request-location scope (the routed session's directory);
 *   the server resolves the project from it
 */
export function createRpc(
  Server: ServerService,
  getServer: () => string | undefined | null,
  getDirectory: () => string | undefined | null,
): MemoryRpcClient {
  /**
   * Call one RPC method against the bound server.
   */
  async function call(method: string, input: unknown): Promise<unknown> {
    const server = getServer();
    const directory = getDirectory ? getDirectory() : null;
    const options: ServerRequestOptions = {};
    if (server) options.server = server;
    if (directory) options.directory = directory;
    const res = await Server.RpcAsync(
      RPC_ID,
      method,
      input,
      Object.keys(options).length > 0 ? options : undefined,
    );
    if (!res.ok) {
      throw new Error(res.error || `memory RPC ${method} failed (HTTP ${res.status})`);
    }
    let json: unknown = res.json;
    if (json && typeof json === "object" && Object.prototype.hasOwnProperty.call(json, "output")) {
      json = (json as { output: unknown }).output;
    }
    return json;
  }

  return {
    status: (input) => call("status", input) as Promise<Status>,
    sessions: (input) => call("sessions", input) as Promise<SessionList>,
    search: (input) => call("search", input) as Promise<SearchResult>,
    timeline: (input) => call("timeline", input) as Promise<TimelineResult>,
    content: (input) => call("content", input) as Promise<ContentResult>,
  };
}

/** Human-readable message for a caught RPC error. */
export function rpcErrorMessage(e: unknown): string {
  if (e && typeof e === "object") {
    const message = (e as { message?: unknown }).message;
    if (typeof message === "string" && message.length > 0) return message;
  }
  return String(e);
}
