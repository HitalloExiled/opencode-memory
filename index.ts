/**
 * memory plugin (formerly agent-toolbelt).
 *
 * - Captures every completed compaction summary as a Markdown file under XDG data.
 * - Injects the repository state and the previous session handoff on every
 *   agent-loop request, rendered once per session so the bytes stay stable.
 * - Exposes read-only tools to search summaries and past conversations.
 */

import { Plugin } from "@opencode/plugin";
import { registerCommands } from "./commands.js";
import { MemoryRpc } from "./src/server/contract.js";
import { createRpcHandlers } from "./src/server/rpc.js";
import { openIndex } from "./index-db.js";
import { onCompaction, onContext } from "./inject.js";
import { createRuntime } from "./runtime.js";
import { ensureDataDirs } from "./storage.js";
import { registerTools } from "./tools.js";

export default Plugin.define({
  id: "memory",
  async setup(ctx) {
    await ensureDataDirs().catch((error) => {
      console.error(`[memory] data directory unavailable: ${error instanceof Error ? error.message : String(error)}`);
    });

    const index = await openIndex();
    const runtime = createRuntime(ctx, index);

    const registrations = await Promise.all([
      registerTools(ctx, runtime),
      registerCommands(ctx),
      ctx.rpc.register(MemoryRpc, createRpcHandlers(ctx, runtime)),
      ctx.session.hook("compaction", (event) => {
        // The summary does not exist yet; mark the session and read it on the
        // next agent-loop context.
        runtime.pendingCompactions.add(event.sessionID);
        // The compaction request is built with the same system as the agent
        // loop: re-push the constant rule verbatim so the head stays
        // byte-identical (otherwise the whole prompt is re-prefilled).
        onCompaction(event);
      }),
      ctx.session.hook("context", async (event) => {
        await onContext(ctx, runtime, { sessionID: event.sessionID, system: event.system });
      }),
    ]);

    return async () => {
      for (const registration of registrations) {
        await registration.dispose().catch(() => undefined);
      }
      await index.close().catch(() => undefined);
    };
  },
});
