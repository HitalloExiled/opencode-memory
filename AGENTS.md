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
- **GUI** — a SolidJS side panel (`./gui-experimental`).

Data lives under `~/.local/share/opencode/`; nothing is written inside the
repo. There is no external CLI and no daemon.

## Repo layout

```
index.ts                 plugin entry (tools, injection, service)
tools.ts                 memory.* tool definitions
src/                     GUI source (SolidJS + RPC)
test/                    bun tests
dist/gui-experimental.cjs  BUILT GUI artifact (gitignored)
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

## GUI guideline (shared kit)

The visual and behavioral contract for the side panels is
[docs/gui-guideline.md](https://github.com/HitalloExiled/opencode-tools/blob/main/docs/gui-guideline.md).
GUI code used by more than one plugin lives in
`opencode-shared/gui` (the parent's `shared/` submodule, linked
into `node_modules` by `setup.sh`) — never copy it into this repo.

Non-negotiables:

- only theme tokens (`--v2-*`); status via `--v2-state-*`; no raw hex.
- controls from `ctx.ui.*`; never a text action in a raw `<button>`.
- one scroll container per panel with the shared `ScrollNav` (infinite scroll,
  to-top/to-bottom, Home/End/PageUp/PageDown).
- every visible string in `src/gui/i18n.ts` (PT-BR + EN-US).
- shared `EmptyState`, `ErrorBanner`, `LoadingRow`, `EndMarker` and
  `StatusChip` instead of local copies.

## Build / typecheck / test

```bash
npm install --legacy-peer-deps
npm run typecheck       # tsc --noEmit (tools + RPC)
npm run typecheck:gui   # tsc -p tsconfig.gui.json (Solid JSX)
npm run gui:build       # vite build -> dist/gui-experimental.cjs
npm test                # bun test test/
```

After editing `src/**` (GUI), run `npm run gui:build`: the app loads
`dist/gui-experimental.cjs`, not the TypeScript source.

## Hot reload

The running OpenCode service watches the plugin; a rebuild triggers a reload.
Confirm in `~/.local/share/opencode/log/opencode.log` (`"loading plugin" …
plugins/memory`, no new `ERROR`/`WARN`).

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
