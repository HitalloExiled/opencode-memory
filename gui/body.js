// Memory side panel body (Psychoscript port of src/gui/view.tsx).
//
// Search runs over the server plugin's RPC (hybrid index); results are grouped
// by session and a click opens the full conversation, paged by cursor as the
// user scrolls. "Add to context" quotes a bounded slice of a message into the
// routed session's composer, with the total size and the offset the agent needs
// to read around it.
//
// Reactivity model: mutable state lives in closures; the `sig` signal fires to
// redraw; render is synchronous and reads the state through `view.Memo`. Async
// work (RPC) runs in handlers/tasks and fires the signal when it lands.
//
// Parity gaps vs the legacy panel (the contract has no DOM access): the floating
// selection-quote toolbar is not ported — the per-message/per-hit "Add to
// context" button keeps the full quote flow. ScrollNav (to-top/to-bottom
// buttons, keyboard paging) is replaced by ui.virtualList's native windowing
// and onVisibleRows infinite scroll.

const ui = require("@opencode/ui");

const { groupHitsBySession, termsOf, mergeHits, highlightParts, buildQuote } = require("./filters");
const { rpcErrorMessage } = require("./rpc");

const LIST_PAGE_SIZE = 20;
const TIMELINE_PAGE_SIZE = 40;
const QUOTE_CHARS_DEFAULT = 2000;
const QUOTE_CHARS_OPTIONS = [1000, 2000, 4000];

const VIEW_INITIAL = { sessions: {} };

/**
 * Build the Memory panel body.
 * @param {object} bundle
 * @param {any} bundle.ctx window context
 * @param {object} bundle.api the memory RPC client (bound server + directory)
 * @param {() => string | undefined | null} bundle.getServer bound server key
 * @param {() => string | undefined} bundle.getSessionId the routed session id
 */
function createMemoryBody(bundle) {
    const ctx = bundle.ctx;
    const { I18n, Toast, Composer, Sessions, Server, Store } = ctx.services;
    const api = bundle.api;

    const T = (key, args) => I18n.T(key, args);
    const localeId = () => I18n.Locale().id;

    /* ---------- state ---------- */
    const query = ctx.CreateEditor("");
    const sig = ctx.CreateSignal();

    let projectOnly = true;
    let quoteChars = QUOTE_CHARS_DEFAULT;
    let status = null;
    let projects = [];
    let error = "";
    let loading = false;
    let loadingMore = false;
    let hydratedSession = "";
    let hydrating = false;
    let listPage = 0;
    let lastServer;

    // Search results (query non-empty).
    let hits = [];
    let hitsHasMore = false;
    let searchPartial = false;
    let vectorNote = "";

    // Recent sessions (query empty).
    let sessions = [];
    let sessionsHasMore = false;

    // Timeline.
    let selectedSessionID = null;
    let timelineSession = null;
    let messages = [];
    let nextCursor;
    let timelineHasMore = false;
    let timelinePartial = false;
    let timelineSource = "";

    let attaching = null;

    // Legacy parity flags: restoreSelected survives one load; the gens discard
    // stale responses (the contract has no AbortController).
    let restoredSelected = false;
    let listGen = 0;
    let timelineGen = 0;
    let scheduleTimer = null;

    /* ---------- view store ---------- */
    // One entry per routed session, the legacy `{ sessions: { … } }` shape:
    // { query, projectOnly, quoteChars, paginated: false, selected? }.
    const viewStore = Store.Value("view", VIEW_INITIAL);

    function storeGet(sid) {
        const value = viewStore.Get();
        return value && value.sessions ? value.sessions[sid] : undefined;
    }

    /** Mirror the panel state into the store; writes wait for hydration. */
    function persist() {
        const sid = bundle.getSessionId();
        if (!sid || hydratedSession !== sid) return;
        const value = viewStore.Get();
        const all = value && value.sessions ? { ...value.sessions } : {};
        const entry = {
            query: query.Text(),
            projectOnly,
            quoteChars,
            paginated: false,
        };
        if (timelineSession) entry.selected = timelineSession;
        all[sid] = entry;
        viewStore.Set({ sessions: all });
    }

    /* ---------- derived helpers ---------- */
    const basename = (path) => {
        if (!path) return "";
        const clean = path.replace(/\/+$/, "");
        return clean.split("/").pop() || clean;
    };

    const projectLabel = (projectID, directory) => {
        const project = projectID ? projects.find((entry) => entry.id === projectID) : undefined;
        return project?.name || basename(project?.canonical) || basename(directory) || projectID || T("allProjects");
    };

    const formatDate = (ms) => {
        if (!ms) return "";
        const date = new Date(ms);
        return Number.isNaN(date.getTime()) ? "" : I18n.Date(ms, "dateTime");
    };

    const kindLabel = (kind) =>
        kind === "user"
            ? T("kindUser")
            : kind === "assistant"
              ? T("kindAssistant")
              : kind === "summary"
                ? T("kindSummary")
                : T("kindOther");

    // The legacy ChipTone info maps to the new accent tone (work.js convention).
    const kindTone = (kind) => (kind === "user" ? "accent" : kind === "assistant" ? "success" : "warning");

    /* ---------- projects (official app API, never the OpenCode DB) ---------- */
    async function fetchProjects(serverKey) {
        try {
            const res = await Server.RequestAsync("GET", "/api/project", undefined, serverKey ? { server: serverKey } : undefined);
            if (!res.ok || !Array.isArray(res.json)) {
                projects = [];
                return;
            }
            projects = res.json.map((project) => ({
                id: project.id,
                canonical: project.canonical,
                ...(project.name ? { name: project.name } : {}),
            }));
        } catch {
            projects = [];
        }
    }

    /* ---------- list loading ---------- */
    function resetList() {
        hits = [];
        hitsHasMore = false;
        searchPartial = false;
        vectorNote = "";
        sessions = [];
        sessionsHasMore = false;
        listPage = 0;
    }

    function closeTimeline() {
        timelineGen++;
        selectedSessionID = null;
        timelineSession = null;
        messages = [];
        nextCursor = undefined;
        timelineHasMore = false;
        timelinePartial = false;
        timelineSource = "";
        persist();
        sig.Fire();
    }

    async function loadList(page = 0, reset = false) {
        const gen = ++listGen;
        error = "";
        loading = true;
        sig.Fire();
        if (reset) {
            closeTimeline();
            resetList();
        }

        const routed = Sessions.Routed();
        if (!routed) {
            resetList();
            status = null;
            loading = false;
            sig.Fire();
            return;
        }

        const serverKey = bundle.getServer() ?? null;
        if (serverKey !== lastServer) {
            lastServer = serverKey;
            projects = [];
            void fetchProjects(serverKey);
        }

        const current = Math.max(0, Math.floor(page));
        const offset = current * LIST_PAGE_SIZE;
        const scope = projectOnly ? "project" : "all";
        const q = query.Text().trim();

        // Status is independent of the list; a failure must not hide results.
        if (current === 0) {
            void api
                .status({ sessionID: routed.id })
                .then((next) => {
                    if (gen === listGen) {
                        status = next;
                        sig.Fire();
                    }
                })
                .catch(() => {
                    if (gen === listGen) {
                        status = null;
                        sig.Fire();
                    }
                });
        }

        try {
            if (q) {
                const result = await api.search({
                    query: q,
                    scope,
                    sessionID: routed.id,
                    limit: LIST_PAGE_SIZE,
                    offset,
                    backfill: current === 0,
                });
                if (gen !== listGen) return;
                hits = current === 0 ? [...result.hits] : mergeHits(hits, result.hits ?? []);
                hitsHasMore = result.hasMore;
                searchPartial = result.partial;
                vectorNote = result.vectorNote ?? "";
            } else {
                const result = await api.sessions({ scope, sessionID: routed.id, limit: LIST_PAGE_SIZE, offset });
                if (gen !== listGen) return;
                const page2 = result.sessions ?? [];
                sessions =
                    current === 0
                        ? [...page2]
                        : [...sessions, ...page2.filter((item) => !sessions.some((old) => old.id === item.id))];
                sessionsHasMore = result.hasMore;
            }
            if (gen === listGen) listPage = current;
        } catch (cause) {
            if (gen === listGen) error = rpcErrorMessage(cause);
        } finally {
            if (gen === listGen) {
                loading = false;
                sig.Fire();
            }
        }
    }

    function loadMoreList() {
        if (loading) return;
        if (!(query.Text().trim() ? hitsHasMore : sessionsHasMore)) return;
        void loadList(listPage + 1);
    }

    /* ---------- timeline ---------- */
    async function loadTimeline(cursor, replace = false) {
        if (!Sessions.Routed() || !selectedSessionID) return;
        const gen = ++timelineGen;
        loadingMore = true;
        error = "";
        sig.Fire();
        try {
            const result = await api.timeline({ sessionID: selectedSessionID, cursor, limit: TIMELINE_PAGE_SIZE, order: "asc" });
            if (gen !== timelineGen) return;
            timelineSession = result.session;
            if (replace) {
                messages = result.messages.map((message) => ({ ...message, files: [...message.files] }));
            } else {
                const seen = new Set(messages.map((message) => message.id));
                messages = [
                    ...messages,
                    ...result.messages.filter((message) => !seen.has(message.id)).map((message) => ({ ...message, files: [...message.files] })),
                ];
            }
            nextCursor = result.nextCursor;
            timelineHasMore = result.hasMore;
            timelinePartial = result.partial;
            timelineSource = result.source;
            persist();
        } catch (cause) {
            if (gen === timelineGen) error = rpcErrorMessage(cause);
        } finally {
            if (gen === timelineGen) {
                loadingMore = false;
                sig.Fire();
            }
        }
    }

    function openTimeline(session) {
        selectedSessionID = session.id;
        timelineSession = session;
        messages = [];
        nextCursor = undefined;
        timelineHasMore = false;
        timelinePartial = false;
        timelineSource = "";
        persist();
        sig.Fire();
        void loadTimeline(undefined, true);
    }

    function loadMoreTimeline() {
        if (loadingMore || !timelineHasMore || !nextCursor) return;
        void loadTimeline(nextCursor);
    }

    /* ---------- quote into the composer ---------- */
    async function addToContext(target) {
        const routed = Sessions.Routed();
        if (!routed || !Composer.Active()) {
            Toast.Error(T("toast.noSession"), T("toast.noSessionHint"));
            return;
        }
        if (!Composer.Quotable()) {
            Toast.Error(T("toast.contextUnavailable"), T("toast.contextUnavailableHint"));
            return;
        }

        attaching = target.messageID;
        sig.Fire();
        try {
            const content = await api.content({
                sessionID: target.sessionID,
                messageID: target.messageID,
                query: target.query?.trim() || undefined,
                limit: quoteChars,
            });
            if (!content.text) {
                Toast.Error(T("toast.contentError"));
                return;
            }
            const quoteText = buildQuote(
                {
                    sessionID: target.sessionID,
                    messageID: target.messageID,
                    title: content.title ?? target.title,
                    kind: kindLabel(content.kind),
                    created: content.created,
                    text: content.text,
                    total: content.total,
                    offset: content.offset,
                    length: content.length,
                    start: content.start,
                    end: content.end,
                    limit: quoteChars,
                    query: target.query,
                },
                T,
            );

            if (Sessions.Routed()?.id !== routed.id) {
                Toast.Error(T("toast.noSession"), T("toast.noSessionHint"));
                return;
            }
            Composer.AttachQuote({
                text: quoteText,
                label: T("sourceLabel", { project: content.title ?? target.title ?? target.sessionID }),
                source: T("sourceSubject"),
                messageId: target.messageID,
                // The legacy button path attaches without taking focus (only
                // the dropped selection toolbar focused the quote).
                focus: false,
            });
            Toast.Success(T("toast.attached"), T("toast.attachedHint"));
        } catch (cause) {
            Toast.Error(T("toast.attachError"), rpcErrorMessage(cause));
        } finally {
            attaching = null;
            sig.Fire();
        }
    }

    /* ---------- navigation ---------- */
    function refresh() {
        if (selectedSessionID) {
            void loadTimeline(undefined, true);
        } else {
            void loadList(listPage);
        }
    }

    function back() {
        const empty = hits.length === 0 && sessions.length === 0;
        closeTimeline();
        if (empty) void loadList(0, true);
    }

    /* ---------- hydration ---------- */
    /** Restore this session's stored view; the body persists across sessions,
     *  so the list state resets and the gens discard in-flight responses. */
    function hydrate() {
        hydrating = true;
        const sid = bundle.getSessionId();
        const saved = sid ? storeGet(sid) : undefined;
        query.SetText(typeof saved?.query === "string" ? saved.query : "");
        projectOnly = saved?.projectOnly ?? true;
        quoteChars = typeof saved?.quoteChars === "number" && saved.quoteChars > 0 ? saved.quoteChars : QUOTE_CHARS_DEFAULT;
        restoredSelected = Boolean(saved?.selected);
        selectedSessionID = saved?.selected?.id ?? null;
        timelineSession = saved?.selected ?? null;
        hydrating = false;
        hydratedSession = sid ?? "";

        listGen++;
        timelineGen++;
        resetList();
        messages = [];
        nextCursor = undefined;
        timelineHasMore = false;
        timelinePartial = false;
        timelineSource = "";
        loading = false;
        loadingMore = false;
        error = "";
        status = null;
        sig.Fire();
    }

    function initialLoad() {
        if (restoredSelected) {
            restoredSelected = false;
            void loadTimeline(undefined, true);
        } else {
            void loadList(0, true);
        }
    }

    /** Debounced (re)load: query typing, scope toggles and session switches. */
    function scheduleLoad() {
        if (scheduleTimer) task.cancel(scheduleTimer);
        scheduleTimer = task.delay(0.2, () => {
            scheduleTimer = null;
            initialLoad();
        });
    }

    query.Changed.Connect(() => {
        if (hydrating) return;
        persist();
        scheduleLoad();
    });

    /* ---------- render ---------- */
    function render(view) {
        // s8: Memo wrap removed — cached node loses pointer-click focus;
        // version stays as a reactive tracking guard only.
        const version = `${localeId()}:${sig.Version()}`;
        void version;
        return buildBody(view);
    }

    function snippetNode(hit, terms) {
        const parts = highlightParts(hit.snippet, terms);
        return ui.rich(
            parts.map((part) => (part.match ? { text: part.text, bold: true, color: "accent" } : part.text)),
            { size: 12, wrap: true },
        );
    }

    function attachButton(view, key, target) {
        return ui.button({
            key: `memory-attach-${key}`,
            text: T("addToContext"),
            icon: "plus",
            size: "small",
            variant: "ghost",
            loading: attaching === target.messageID,
            onPress: view.Handler(() => void addToContext(target)),
        });
    }

    function emptyNode(icon, title, hint) {
        return ui.col({ w: "full", gap: 4, align: "center", py: 24 }, [
            ui.icon(icon, { size: 24, color: "icon-weaker" }),
            ui.text(title, { size: 14, weight: "medium", color: "text-strong", textAlign: "center" }),
            hint ? ui.text(hint, { size: 12, color: "text-weak", textAlign: "center" }) : null,
        ]);
    }

    function buildBody(view) {
        const q = query.Text().trim();
        const terms = termsOf(query.Text());
        const groups = groupHitsBySession(hits);
        const totalCount = q ? groups.length : sessions.length;

        // Header: icon + title + count, subtitle below, refresh on the right.
        const header = ui.col({ w: "full", gap: 2 }, [
            ui.row({ w: "full", gap: 8, align: "center" }, [
                ui.icon("brain", { size: 16, color: "text-weak" }),
                ui.text(T("title"), { size: 15, weight: "semibold", color: "text-strong" }),
                ui.text(T("resultsCount", { count: totalCount }), { size: 12, color: "text-faint" }),
                ui.box({ grow: 1 }),
                ui.iconButton({
                    key: "memory-refresh",
                    icon: "outline-rotate-clockwise",
                    label: T("refresh"),
                    variant: "ghost-muted",
                    size: "small",
                    onPress: view.Handler(() => refresh()),
                }),
            ]),
            ui.text(T("subtitle"), { size: 12, color: "text-weak" }),
        ]);

        // Controls (list mode only): search, scope toggle, quote size, status.
        const controls = selectedSessionID
            ? null
            : ui.col({ w: "full", gap: 8 }, [
                  ui.field({
                      key: "memory-search",
                      editor: query,
                      label: T("searchLabel"),
                      placeholder: T("searchPlaceholder"),
                      icon: "magnifying-glass",
                      clearable: true,
                  }),
                  ui.row({ w: "full", gap: 8, align: "center" }, [
                      ui.button({
                          key: "memory-project-only",
                          text: T("projectOnly"),
                          size: "small",
                          variant: projectOnly ? "contrast" : "ghost-muted",
                          pressed: projectOnly,
                          onPress: view.Handler(() => {
                              projectOnly = !projectOnly;
                              persist();
                              scheduleLoad();
                          }),
                      }),
                      ui.select({
                          key: "memory-quote-chars",
                          value: String(quoteChars),
                          options: QUOTE_CHARS_OPTIONS.map((size) => ({ value: String(size), label: `${T("quoteChars")}: ${size}` })),
                          onChange: view.Handler((event) => {
                              quoteChars = Number(event.value);
                              persist();
                          }),
                      }),
                  ]),
                  status
                      ? ui.text(
                            `${T("indexStatus", { docs: status.documents, summaries: status.summaries })} · ${T("backend", { backend: status.backend })}${status.error ? ` · ${status.error}` : ""}`,
                            { size: 11, color: "text-weak", wrap: true },
                        )
                      : null,
              ]);

        const backBar = selectedSessionID
            ? ui.row({ w: "full", gap: 8 }, [
                  ui.button({
                      key: "memory-back",
                      text: T("back"),
                      icon: "arrow-left",
                      size: "small",
                      variant: "ghost-muted",
                      onPress: view.Handler(() => back()),
                  }),
              ])
            : null;

        const errorNode =
            error !== ""
                ? ui.box({ w: "full", pad: 10, radius: 6, fill: "status-danger-bg", border: "status-danger" }, [
                      ui.text(error, { size: 13, color: "status-danger-strong", wrap: true }),
                  ])
                : null;

        // The scroll column: one scroller for the whole body (the legacy
        // ScrollNav container), with the list windowed inside it.
        const listChildren = [];
        if (selectedSessionID) {
            // Timeline head + partial note sit above the messages and scroll
            // with them, like the legacy single container.
            const headMeta = [projectLabel(timelineSession?.projectID, timelineSession?.directory)];
            const headDate = timelineSession?.updated || timelineSession?.created
                ? formatDate(timelineSession?.updated ?? timelineSession?.created)
                : "";
            if (headDate) headMeta.push(headDate);
            listChildren.push(
                ui.col({ w: "full", gap: 2 }, [
                    ui.text(timelineSession?.title || timelineSession?.id || T("conversation"), {
                        size: 14,
                        weight: "semibold",
                        color: "text-strong",
                        wrap: true,
                    }),
                    ui.text(headMeta.join(" · "), { size: 11, color: "text-weaker", wrap: true }),
                ]),
            );
            if (timelinePartial) {
                listChildren.push(ui.text(`${T("partial")} (${timelineSource})`, { size: 12, color: "text-weak", wrap: true }));
            }
            if (messages.length === 0 && !loadingMore) {
                listChildren.push(emptyNode("brain", T("noMessages"), null));
            } else {
                listChildren.push(
                    ui.virtualList({
                        key: "memory-timeline",
                        w: "full",
                        grow: 1,
                        scrollY: false,
                        count: messages.length,
                        estimatedRowHeight: 120,
                        gap: 8,
                        version: `${localeId()}:${sig.Version()}`,
                        rowKey: (index) => `msg:${messages[index].id}`,
                        renderRow: (index) => messageRow(view, messages[index]),
                        onVisibleRows: view.Handler((event) => {
                            if (event.last >= messages.length - 1) loadMoreTimeline();
                        }),
                    }),
                );
            }
        } else if (loading && hits.length === 0 && sessions.length === 0) {
            listChildren.push(
                ui.row({ w: "full", gap: 8, align: "center", py: 12, justify: "center" }, [
                    ui.loader({ size: 16 }),
                    ui.text(T("loading"), { size: 13, color: "text-weak" }),
                ]),
            );
        } else {
            const rows = buildListRows(view, q, groups, terms);
            listChildren.push(
                ui.virtualList({
                    key: "memory-list",
                    w: "full",
                    grow: 1,
                    scrollY: false,
                    count: rows.length,
                    estimatedRowHeight: 72,
                    gap: 6,
                    version: `${localeId()}:${sig.Version()}`,
                    rowKey: (index) => rows[index].key,
                    renderRow: (index) => rows[index].build(),
                    onVisibleRows: view.Handler((event) => {
                        if (event.last >= rows.length - 1) loadMoreList();
                    }),
                }),
            );
        }

        if (loadingMore) {
            listChildren.push(
                ui.row({ w: "full", gap: 8, align: "center", py: 8, justify: "center" }, [
                    ui.loader({ size: 14 }),
                    ui.text(T("loadingMore"), { size: 12, color: "text-weak" }),
                ]),
            );
        }
        if (selectedSessionID && !loading && !loadingMore && !timelineHasMore) {
            listChildren.push(ui.text(T("end"), { size: 12, color: "text-faint", textAlign: "center", py: 8 }));
        }

        return ui.col({ w: "full", h: "full", fill: "bg-base", pad: 12, gap: 10 }, [
            header,
            controls,
            backBar,
            errorNode,
            ui.col({ w: "full", grow: 1, gap: 6, scrollY: true }, listChildren),
        ]);
    }

    function buildListRows(view, q, groups, terms) {
        // virtualList renders rows in a later pass: nodes built here would come
        // from an earlier render and the host refuses them ("can't be reused").
        // Rows carry builders; renderRow calls them so every node is built in
        // its own pass.
        const rows = [];
        if (q) {
            rows.push({ key: "section", build: () => ui.text(T("resultsCount", { count: groups.length }), { size: 11, weight: "medium", color: "text-weak", pt: 6 }) });
            if (!loading && groups.length === 0) {
                rows.push({ key: "empty", build: () => emptyNode("brain", T("searchEmpty"), T("searchHint")) });
            }
            for (const group of groups) {
                rows.push({ key: `group:${group.sessionID}`, build: () => groupRow(view, group) });
                for (const hit of group.hits) {
                    rows.push({ key: `hit:${hit.id}`, build: () => hitRow(view, hit, group, terms) });
                }
                if (group.total > group.hits.length) {
                    rows.push({
                        key: `more:${group.sessionID}`,
                        build: () => ui.text(T("moreMatches", { count: group.total - group.hits.length }), { size: 12, color: "text-weaker" }),
                    });
                }
            }
            if (searchPartial) rows.push({ key: "partial", build: () => ui.text(T("partial"), { size: 12, color: "text-weak", wrap: true }) });
            if (vectorNote) rows.push({ key: "vector", build: () => ui.text(vectorNote, { size: 12, color: "text-weak", wrap: true }) });
        } else {
            rows.push({ key: "section", build: () => ui.text(T("recentTitle"), { size: 11, weight: "medium", color: "text-weak", pt: 6 }) });
            if (!loading && sessions.length === 0) {
                rows.push({ key: "empty", build: () => emptyNode("brain", T("recentEmpty"), null) });
            }
            for (const session of sessions) {
                rows.push({ key: `session:${session.id}`, build: () => sessionRow(view, session) });
            }
        }
        return rows;
    }

    function groupRow(view, group) {
        return ui.col({ w: "full", gap: 4, pad: 8, radius: 6, fill: "surface-1" }, [
            ui.row({ w: "full", gap: 8, align: "center" }, [
                ui.col({ grow: 1, gap: 2 }, [
                    ui.text(group.title || group.sessionID, { size: 13, weight: "medium", color: "text-strong", wrap: true }),
                    ui.text(`${projectLabel(group.projectID)} · ${formatDate(group.updated)} · ${T("matches", { count: group.total })}`, {
                        size: 11,
                        color: "text-weaker",
                        wrap: true,
                    }),
                ]),
                ui.button({
                    key: `memory-open-${group.sessionID}`,
                    text: T("openConversation"),
                    icon: "file-document",
                    size: "small",
                    variant: "ghost",
                    onPress: view.Handler(() =>
                        openTimeline({
                            id: group.sessionID,
                            projectID: group.projectID,
                            ...(group.title ? { title: group.title } : {}),
                            updated: group.updated,
                        }),
                    ),
                }),
            ]),
        ]);
    }

    function hitRow(view, hit, group, terms) {
        const targetMessageID = hit.messageID ?? hit.id;
        const meta = [kindLabel(hit.kind), formatDate(hit.created), hit.agent, hit.via].filter(Boolean).join(" · ");
        return ui.col({ w: "full", gap: 6, pad: 8, radius: 6 }, [
            ui.text(meta, { size: 11, color: "text-weaker", wrap: true }),
            snippetNode(hit, terms),
            attachButton(view, targetMessageID, {
                sessionID: hit.sessionID,
                messageID: targetMessageID,
                title: group.title,
                query: query.Text(),
            }),
        ]);
    }

    function sessionRow(view, session) {
        const meta = [projectLabel(session.projectID, session.directory), formatDate(session.updated ?? session.created)].filter(Boolean).join(" · ");
        return ui.row(
            { w: "full", gap: 4, py: 8, px: 8, radius: 6, hover: "surface-hover", press: "surface-press" },
            {
                key: `memory-session-${session.id}`,
                focusable: true,
                label: session.title || session.id,
                onPress: view.Handler(() => openTimeline(session)),
            },
            [
                ui.text(session.title || session.id, { size: 13, weight: "medium", color: "text-strong", wrap: true }),
                ui.text(meta, { size: 11, color: "text-weaker", wrap: true }),
                session.directory ? ui.text(session.directory, { size: 11, color: "text-faint", mono: true, wrap: true }) : null,
            ],
        );
    }

    function messageRow(view, message) {
        const meta = [formatDate(message.created), message.agent, message.model].filter(Boolean).join(" · ");
        const headChildren = [
            ui.pill({ text: kindLabel(message.kind), tone: kindTone(message.kind) }),
            ui.text(meta, { size: 11, color: "text-weaker" }),
        ];
        if (message.hasTools) headChildren.push(ui.badge({ key: "badge-tools", text: T("toolsHidden") }));
        return ui.col({ w: "full", gap: 6, pad: 8, radius: 6, fill: "surface-1" }, [
            ui.row({ w: "full", gap: 6, align: "center", wrap: true }, headChildren),
            ui.markdown({ source: message.text }),
            attachButton(view, message.id, {
                sessionID: timelineSession?.id ?? selectedSessionID,
                messageID: message.id,
                title: timelineSession?.title,
                query: query.Text(),
                created: message.created,
                kind: message.kind,
            }),
        ]);
    }

    return { render, hydrate, load: scheduleLoad };
}

module.exports = { createMemoryBody, QUOTE_CHARS_DEFAULT, QUOTE_CHARS_OPTIONS, LIST_PAGE_SIZE, TIMELINE_PAGE_SIZE };