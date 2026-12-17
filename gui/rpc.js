// Memory RPC over the new Psychoscript contract: every read goes to the bound
// server's memory index through `Server.RpcAsync` (rpcId `opencode.memory`).
// The window never opens index.db or the OpenCode database — the server plugin
// owns both, same pattern as the Plans panel. The RPC envelope is
// `{ input }` -> `{ output }`; RpcAsync may or may not unwrap `output`, so we
// unwrap defensively (no memory output has an `output` key of its own).

const RPC_ID = "opencode.memory";

/**
 * Build the memory RPC client for the panel.
 * @param {any} Server the Server service
 * @param {() => string | undefined | null} getServer the panel's bound server key
 * @param {() => string | undefined | null} getDirectory the request-location scope
 *   (the routed session's directory); the server resolves the project from it
 */
function createRpc(Server, getServer, getDirectory) {
    /**
     * Call one RPC method against the bound server.
     * @param {string} method
     * @param {any} input
     */
    async function call(method, input) {
        const server = getServer();
        const directory = getDirectory ? getDirectory() : null;
        const options = {};
        if (server) options.server = server;
        if (directory) options.directory = directory;
        const res = await Server.RpcAsync(RPC_ID, method, input, Object.keys(options).length > 0 ? options : undefined);
        if (!res.ok) {
            throw new Error(res.error || `memory RPC ${method} failed (HTTP ${res.status})`);
        }
        let json = res.json;
        if (json && typeof json === "object" && Object.prototype.hasOwnProperty.call(json, "output")) {
            json = json.output;
        }
        return json;
    }

    return {
        call,
        status: (input) => call("status", input),
        sessions: (input) => call("sessions", input),
        search: (input) => call("search", input),
        timeline: (input) => call("timeline", input),
        content: (input) => call("content", input),
    };
}

/** Human-readable message for a caught RPC error. */
function rpcErrorMessage(e) {
    if (e && typeof e.message === "string" && e.message.length > 0) return e.message;
    return String(e);
}

module.exports = { createRpc, rpcErrorMessage, RPC_ID };