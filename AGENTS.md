# AGENTS.md — working on `opencode-memory`

Agent-facing operating notes: how to build, typecheck and test the plugin.
Read `README.md` for product docs (PT-BR).

## What this is

`opencode-memory` is a self-contained OpenCode (V2) plugin:

- **Capture** — saves every compaction summary as Markdown under the data dir.
- **Injection** — adds the memory-routing rule as its own system part on every
  agent-loop request (never persisted, no context block).
- **Search** — hybrid FTS5 + local CPU embeddings over user/assistant text and
  summaries (`memory.search`, `memory.summaries`, `memory.history`) plus index
  maintenance (`memory.index`). Long messages are indexed as overlapping
  chunks (4,000/400 by default) and deduped to one hit per message with an
  absolute `charOffset`; the vector layer covers only the document head.
- **GUI** — a Psychoscript side panel (`./gui-experimental`): a single CJS bundle
  (`gui/dist/init.js`) built by **esbuild** from `src/gui/*.ts`; the window reads
  past conversations over the server's `opencode.memory` RPC and never opens the DB.

Data lives under `~/.local/share/opencode/`; nothing is written inside the
repo. There is no external CLI and no daemon.

## Repo layout

```
index.ts                 plugin entry (tools, injection, RPC service)
tools.ts                 memory.* tool definitions
<root *.ts>              server modules: commands, inject, runtime, storage,
                         index-db, embed, indexer, summaries, service, context, …
src/server/              server code — consumed by Bun as TypeScript (no build)
  contract.ts            the opencode.memory RPC contract (types + Schema)
  rpc.ts                 server RPC handlers
  scope.ts               project scoping
  search.ts              search formatting/helpers
src/gui/                 GUI TypeScript SOURCES — esbuild compiles; the loader
                         never sees these (outside the psychoscript folder)
  init.ts                ./gui-experimental entry → defineWindow (ESM + module.exports)
  body.ts                the side-panel UI (search, sessions, timeline, quote)
  rpc.ts                 Server.RpcAsync client (rpcId opencode.memory)
  filters.ts             pure grouping/highlight/quote helpers (no host deps)
  types.d.ts             ambient contract declarations
  tsconfig.json          typecheck:gui config (module Preserve + Bundler)
  package.json           { "type": "commonjs" } — esbuild classifies the GUI as CJS
gui/                     Psychoscript folder — the loader sees ONLY this
  plugin.toml            manifest (contract 1.21, entry dist/init.js)
  dist/init.js           BUILT CJS bundle (gitignored) — the only JS the loader loads
  locales/br.json        PT-BR copy
  locales/en.json        EN-US copy (fallback)
test/                    bun tests
```

## Hard rules (do not violate)

- **UI copy is PT-BR; code is English.**
- **Every message the plugin displays — UI copy, toasts and synthetic/session
  messages — must exist in PT-BR and EN-US, with EN-US as the fallback.** This
  covers product strings only; agent chat replies follow the user's language and
  are not duplicated per locale. Code and identifiers stay English. Never
  hardcode a displayed string in a single language.
- **Never read OpenCode's `opencode.db` directly.** GUI/app data comes from the
  official `ctx.client.*` APIs only.
- **Do not write data inside the repo.** Models, indexes and summaries go under
  the OpenCode data dir.
- **Self-contained.** This plugin injects only its own routing rule and never
  reads data from another layer.
- **Tool descriptions fit the Code Mode catalog budget.** The catalog truncates
  a description around 119 characters, so keep it ≤110 with the load-bearing
  sentence first; parameter descriptions stay ≤6 words. `test/tools.test.ts`
  enforces both.

## GUI contract (Psychoscript)

The GUI sources are **ESM** (`src/gui/*.ts`) with typed named imports, bundled by
esbuild into the single CJS `gui/dist/init.js` the Psychoscript VM loads. The entry
keeps the contract shape — it ends with `module.exports = defineWindow(...)`: the
host reads `module.exports` directly (`verify_module_half` reads
`module.exports.__half`, with no `.default` unwrap — an `export default` entry
breaks the load). Host modules are named imports (external in the bundle → bare
`require`, no interop wrapper). The view/input types are ambient
(`src/gui/types.d.ts` + `@opencode/plugin/gui-experimental/opencode.d.ts`), mirrored
from the server contract so the bundle stays self-contained — the GUI never imports
`src/server/contract.ts` (it pulls `effect` + `@opencode/schema`, which the VM lacks).

The panel is registered with `ctx.AddCommand` (palette, `mod+shift+m`) +
`ctx.AddPanel` (the side tab and the `+` launcher). The window talks to the server
plugin's RPC (`opencode.memory`) with the routed session's server; it never opens
`index.db` or the OpenCode database. Scrolling uses `ui.virtualList` windowing +
`onVisibleRows` infinite scroll (no ScrollNav — the contract has no DOM access).

Non-negotiables:

- only theme tokens (`Color` semantic tokens); no raw hex.
- controls from the named `ui.*` imports; never a text action in a raw element.
- every visible string in `gui/locales/br.json` + `gui/locales/en.json` (PT-BR +
  EN-US fallback), read through `I18n.T` with named `{{arg}}` placeholders.

## Build / typecheck / test

Run from the plugin directory (`plugins/memory/`):

```bash
npm install --legacy-peer-deps   # once
bun run typecheck                # tsc --noEmit → root *.ts + src/server/**
bun run typecheck:gui            # tsc -p src/gui/tsconfig.json --noEmit → src/gui/**
bun run gui:build                # esbuild bundle → gui/dist/init.js (single CJS file)
bun test test
```

`gui:build` runs `rm -rf gui/dist && esbuild src/gui/init.ts --bundle --platform=node
--format=cjs --target=es2022 --outfile=gui/dist/init.js --external:@opencode/plugin
--external:@opencode/ui --log-level=warning`. esbuild is the only GUI compiler —
there is no `tsc` emit and no vite. The plugin tsconfig `include`s the root `*.ts`
and `src/server/**` only — the server typecheck must not pull the GUI sources, which
need the contract ambient declarations. `src/gui/package.json` (`{ "type":
"commonjs" }`) makes esbuild classify the GUI sources as CJS so `module.exports` is
the real global.

## Hot reload (the dev loop)

The running OpenCode service watches this plugin. The GUI sources live in `src/gui/`,
OUTSIDE the psychoscript folder (`gui/`), so editing them does NOT trigger a reload —
only the rebuilt bundle (`gui/dist/init.js`) does. The loop:

```
edit src/gui/*.ts  →  bun run typecheck:gui  →  bun run gui:build  →  service reloads the bundle
```

Confirm in `~/.local/share/opencode/log/opencode.log`:
- `"loading plugin" ... plugins/memory` = reloaded OK.
- Any `level=ERROR`/`WARN` after the rebuild = something broke — read it.

The server half (`index.ts`/root `*.ts`/`src/server/**`) needs a service restart to
pick up changes.

## Validating in the desktop

The desktop + devtools is an acceptance and timing tool, not a
logic-verification tool. The full procedure and the when-worth-it rule live in
the parent repo (`README.md` § "Subir o OpenCode desktop para validar UI";
`AGENTS.md` § "Validating plugin UI in the OpenCode desktop"). Worth the setup
when the change is temporal/live or touches the plugin ↔ app-shell integration
(panel registration, palette, slots); for summary capture, injection and
search logic the contract tests (`test/`) prove the behavior faster. Remember:
panels open from the command palette (`Ctrl+K`) or the side-region "+", never
from the session "More options" menu, and synthetic CDP key events do not fire
the app keymap.

## Git workflow (two-part)

`plugins/memory` is a **git submodule** (its own repo, `opencode-memory`); the
parent `opencode-tools` tracks the pointer.

Never commit on `main`: `git switch -c <type>/<slug>` from an up-to-date `main`,
commit on the branch, and merge only after the user approves (`git merge
--no-ff`). Delete the branch once merged (local and `origin`) — no dead branches.

1. Commit on the **submodule** branch first (`plugins/memory`).
2. On approval, merge/push `main` here, delete the branch; then bump the pointer
   on a **parent** branch (`git add plugins/memory`), re-pointing at this repo's
   new `main` tip, and merge/push the parent last.

## Live paths (debugging)

| Thing | Path |
|---|---|
| Data dir | `~/.local/share/opencode/memory/` |
| OpenCode DB (sessions/projects) | `~/.local/share/opencode/opencode.db` — **context only, do NOT read directly** |
| OpenCode log | `~/.local/share/opencode/log/opencode.log` |
| Plugin install (symlink) | `~/.config/opencode/plugins/memory` → this repo |
