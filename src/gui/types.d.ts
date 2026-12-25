/**
 * Memory GUI ambient types (no import/export) so every `src/gui/*.ts` file sees
 * them. Listed in `src/gui/tsconfig.json`'s `files`, alongside the Psychoscript
 * contract declarations (`@opencode/plugin/gui-experimental/opencode.d.ts`).
 *
 * The view/input types mirror the server's `opencode.memory` RPC contract
 * (`src/server/contract.ts`) across the RPC: the GUI never opens index.db or the
 * OpenCode database, it talks to the RPC. They are mirrored (not imported) so the
 * GUI bundle stays self-contained — the server contract pulls `effect` and
 * `@opencode/schema`, which the Psychoscript VM does not have.
 */

type Scope = "project" | "all";
type SearchKind = "any" | "user" | "assistant" | "summary";

/** Server-process identity the panel shows: which server this plugin runs on. */
interface ServerBlock {
  pid: number;
  hostname?: string | undefined;
  appVersion: string;
  dbPath: string;
}

interface Status {
  backend: string;
  error?: string | undefined;
  projectID: string;
  projectName?: string | undefined;
  projectCanonical?: string | undefined;
  documents: number;
  summaries: number;
  embedModel: string;
  embedDisabled: boolean;
  /** Which server process answered; absent on older servers. */
  server?: ServerBlock | undefined;
}

interface SessionView {
  id: string;
  title?: string | undefined;
  projectID: string;
  directory?: string | undefined;
  created?: number | undefined;
  updated?: number | undefined;
}

interface SessionList {
  sessions: SessionView[];
  hasMore: boolean;
}

interface HitView {
  id: string;
  sessionID: string;
  projectID: string;
  messageID?: string | undefined;
  kind: string;
  created: number;
  title?: string | undefined;
  agent?: string | undefined;
  model?: string | undefined;
  snippet: string;
  via?: string | undefined;
}

interface SearchResult {
  hits: HitView[];
  hasMore: boolean;
  partial: boolean;
  vectorNote?: string | undefined;
  projectID?: string | undefined;
}

interface MessageView {
  id: string;
  type: string;
  kind: string;
  created: number;
  text: string;
  agent?: string | undefined;
  model?: string | undefined;
  files: string[];
  hasTools: boolean;
}

interface TimelineResult {
  session: SessionView;
  messages: MessageView[];
  nextCursor?: string | undefined;
  previousCursor?: string | undefined;
  hasMore: boolean;
  partial: boolean;
  source: string;
}

interface ContentResult {
  sessionID: string;
  messageID: string;
  projectID?: string | undefined;
  title?: string | undefined;
  text: string;
  total: number;
  offset: number;
  length: number;
  start: number;
  end: number;
  kind: string;
  created: number;
  agent?: string | undefined;
  model?: string | undefined;
}

interface StatusInput {
  sessionID?: string | undefined;
}

interface SessionsInput {
  scope: Scope;
  sessionID?: string | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

interface SearchInput {
  query: string;
  scope: Scope;
  sessionID?: string | undefined;
  kind?: SearchKind | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
  backfill?: boolean | undefined;
}

interface TimelineInput {
  sessionID: string;
  cursor?: string | undefined;
  limit?: number | undefined;
  order?: "asc" | "desc" | undefined;
}

interface ContentInput {
  sessionID: string;
  messageID: string;
  query?: string | undefined;
  offset?: number | undefined;
  limit?: number | undefined;
  includeTools?: boolean | undefined;
  includeReasoning?: boolean | undefined;
}

/** The RPC client the panel body talks to (rpc.ts). */
interface MemoryRpcClient {
  status(input: StatusInput): Promise<Status>;
  sessions(input: SessionsInput): Promise<SessionList>;
  search(input: SearchInput): Promise<SearchResult>;
  timeline(input: TimelineInput): Promise<TimelineResult>;
  content(input: ContentInput): Promise<ContentResult>;
}

/** The localized-string function the body receives (`I18n.T`, named args). */
type TFunc = (key: string, args?: Record<string, unknown>) => string;

/** One project the panel can scope to (fetched from the host API, never the DB). */
interface ProjectView {
  id: string;
  canonical?: string | undefined;
  name?: string | undefined;
}

/** The per-session view entry the body persists in the app Store. */
interface ViewEntry {
  query: string;
  projectOnly: boolean;
  quoteChars: number;
  paginated: boolean;
  selected?: SessionView | undefined;
}

/** The shape of the persisted `view` store value. */
interface ViewStore {
  sessions: Record<string, ViewEntry>;
}

/** What `attachButton` needs to quote a message into the composer. */
interface QuoteTarget {
  sessionID: string;
  messageID: string;
  title?: string | undefined;
  query?: string | undefined;
  created?: number | undefined;
  kind?: string | undefined;
}

/** The body's dependency bundle (init.ts wires it). */
interface MemoryBodyDeps {
  ctx: WindowContext;
  api: MemoryRpcClient;
  getServer: () => string | null;
  getSessionId: () => string | undefined;
}
