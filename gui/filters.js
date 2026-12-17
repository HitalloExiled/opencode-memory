// Pure view helpers for the Memory panel (Psychoscript port of
// src/gui/filters.ts): hit grouping, snippet highlighting and the exact quote
// text that is attached to the composer. Free of host APIs so it stays
// unit-testable.
//
// i18n note: the legacy positional `{0}` keys became named `{{arg}}`
// placeholders; `t(key, args)` receives an object of named args.

/** Group ranked hits by session, preserving first-appearance order. */
function groupHitsBySession(hits, maxSnippets = 3) {
    const groups = new Map();
    for (const hit of hits) {
        let group = groups.get(hit.sessionID);
        if (!group) {
            group = {
                sessionID: hit.sessionID,
                projectID: hit.projectID,
                ...(hit.title ? { title: hit.title } : {}),
                updated: hit.created,
                hits: [],
                total: 0,
            };
            groups.set(hit.sessionID, group);
        }
        group.total++;
        group.updated = Math.max(group.updated, hit.created);
        if (group.hits.length < maxSnippets) group.hits.push(hit);
    }
    return [...groups.values()];
}

/** Lowercase query terms used for highlighting (same shape as the index tokenizer). */
function termsOf(query) {
    const seen = new Set();
    const out = [];
    for (const raw of query.toLocaleLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []) {
        if (raw.length < 2 || seen.has(raw)) continue;
        seen.add(raw);
        out.push(raw);
    }
    return out;
}

/** Append a page of hits, dropping ids already present. */
function mergeHits(previous, next) {
    const seen = new Set(previous.map((hit) => hit.id));
    return [...previous, ...next.filter((hit) => !seen.has(hit.id))];
}

function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Split `text` into plain/marked segments for the query terms. */
function highlightParts(text, terms) {
    const clean = terms.map((term) => term.trim()).filter((term) => term.length > 0);
    if (clean.length === 0 || !text) return [{ text, match: false }];
    const pattern = new RegExp(`(${clean.map(escapeRegExp).join("|")})`, "gi");
    const pieces = text.split(pattern);
    return pieces
        .map((piece, index) => ({ text: piece, match: index % 2 === 1 }))
        .filter((part) => part.text.length > 0);
}

function formatCharsRange(start, end, total, t) {
    return t("quote.chars", { start, end, total });
}

function isoDate(ms, t) {
    if (!ms) return t("quote.unknownDate");
    const date = new Date(ms);
    if (Number.isNaN(date.getTime())) return t("quote.unknownDate");
    return date.toISOString().replace("T", " ").slice(0, 16) + "Z";
}

/**
 * The text attached to the composer. It always carries the total size and the
 * offset of the slice, plus the exact tool call the agent can use to read
 * around the occurrence. Every label comes from the panel's translation table
 * (named args: quote.range takes {range, offset, size, limit}, quote.chars
 * {start, end, total}, quote.occurrence {query}).
 */
function buildQuote(input, t) {
    const title = input.title?.trim() || input.sessionID;
    const occurrence = input.query?.trim() ? ` · ${t("quote.occurrence", { query: input.query.trim() })}` : "";
    const selected = input.selected ? ` ${t("quote.selected")}` : "";
    const header = [
        `[${t("quote.tag")}] ${title} · ${t("quote.session")} ${input.sessionID} · ${t("quote.message")} ${input.messageID} · ${input.kind} · ${isoDate(input.created, t)}${occurrence}${selected}`,
        t("quote.range", {
            range: formatCharsRange(input.start, input.end, input.total, t),
            offset: input.offset,
            size: input.length,
            limit: input.limit,
        }),
        `${t("quote.around")} memory.history action="message" sessionID="${input.sessionID}" messageID="${input.messageID}" charOffset=${input.start} charLimit=${input.limit}`,
    ];
    return `${header.join("\n")}\n\n${input.text}`;
}

module.exports = {
    groupHitsBySession,
    termsOf,
    mergeHits,
    highlightParts,
    formatCharsRange,
    buildQuote,
};