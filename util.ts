/** Small formatting/search helpers with no OpenCode dependency. */

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}

/** Accepts milliseconds or an ISO string and always returns milliseconds. */
export function timeMs(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value > 1e12 ? value : value * 1000;
  }
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

/**
 * Date bound for tool inputs. A bare `YYYY-MM-DD` covers that whole day in the
 * caller's local timezone (start 00:00, end 23:59:59.999); anything else goes
 * through `Date.parse` so full ISO timestamps are exact. Undefined means the
 * input could not be read as a date.
 */
export function parseDateBound(value: string, edge: "start" | "end"): number | undefined {
  const text = value.trim();
  if (!text) return undefined;
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (dateOnly) {
    const [, year, month, day] = dateOnly;
    const date =
      edge === "start"
        ? new Date(Number(year), Number(month) - 1, Number(day))
        : new Date(Number(year), Number(month) - 1, Number(day), 23, 59, 59, 999);
    const ms = date.getTime();
    return Number.isFinite(ms) ? ms : undefined;
  }
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function fmtDate(ms: number): string {
  if (!ms) return "unknown";
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return "unknown";
  return date.toISOString().replace("T", " ").slice(0, 16) + "Z";
}

export function shortID(id: string, size = 10): string {
  if (!id) return "?";
  return id.length <= size ? id : `${id.slice(0, size)}…`;
}

export function clip(text: string, max: number, note = "…"): string {
  if (text.length <= max) return text;
  if (max <= note.length) return text.slice(0, max);
  return text.slice(0, max - note.length) + note;
}

export function normalizeWhitespace(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
}

export function tokenize(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.toLocaleLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []) {
    if (raw.length < 2) continue;
    if (seen.has(raw)) continue;
    seen.add(raw);
    out.push(raw);
  }
  return out;
}

const WORD = "[\\p{L}\\p{N}_]";

/**
 * Occurrences of a term as a whole token, so a short numeric term such as "08"
 * does not match inside "2028". Falls back to substring matching when the term
 * only appears inside a larger token (the LIKE index can surface those).
 */
function termPositions(text: string, term: string): number[] {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(?<!${WORD})${escaped}(?!${WORD})`, "giu");
  const positions: number[] = [];
  for (const match of text.matchAll(re)) positions.push(match.index ?? 0);
  if (positions.length > 0) return positions;
  const lower = text.toLocaleLowerCase();
  let from = 0;
  for (;;) {
    const at = lower.indexOf(term, from);
    if (at < 0) break;
    positions.push(at);
    from = at + Math.max(1, term.length);
  }
  return positions;
}

function escapeRe(term: string): string {
  return term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Occurrences of adjacent query terms as one phrase, allowing the separators a
 * tokenizer drops: "quasar-07" and "quasar 07" both match ["quasar", "07"].
 */
function phrasePositions(text: string, terms: string[]): number[] {
  const pattern = terms.map(escapeRe).join("[\\s\\-_./]?");
  const re = new RegExp(`(?<!${WORD})${pattern}(?!${WORD})`, "giu");
  const positions: number[] = [];
  for (const match of text.matchAll(re)) positions.push(match.index ?? 0);
  return positions;
}

interface Anchor {
  positions: number[];
  length: number;
}

/**
 * Anchor for a snippet: the rarest unit in the text, where a unit is a whole
 * query term or an adjacent phrase. Phrases are considered so a hyphenated
 * identifier split by the tokenizer ("quasar", "07") is still seen as the one
 * rare "quasar-07". Ties go to the longer unit. With no occurrence, undefined.
 */
function anchorPositions(text: string, terms: string[]): Anchor | undefined {
  let best: Anchor | undefined;
  const consider = (positions: number[], length: number) => {
    if (positions.length === 0) return;
    if (
      !best ||
      positions.length < best.positions.length ||
      (positions.length === best.positions.length && length > best.length)
    ) {
      best = { positions, length };
    }
  };
  for (const term of terms) {
    if (term) consider(termPositions(text, term), term.length);
  }
  for (let size = 2; size <= Math.min(3, terms.length); size++) {
    for (let i = 0; i + size <= terms.length; i++) {
      const slice = terms.slice(i, i + size);
      if (slice.some((term) => !term)) continue;
      consider(phrasePositions(text, slice), slice.join(" ").length);
    }
  }
  return best;
}

/**
 * Window(s) around the occurrences of the most specific query term, useful for
 * compact search results. Up to `maxWindows` non-overlapping windows, each
 * `width` characters centered on a cluster of occurrences; clusters that
 * overlap merge into one window. With no occurrence the beginning of the text
 * is returned instead.
 */
export function snippet(text: string, terms: string[], width = 260, maxWindows = 1): string {
  const flat = normalizeWhitespace(text);
  if (!flat) return "";
  const anchor = anchorPositions(flat, terms);
  if (!anchor) return clip(flat, width);
  const positions = anchor.positions;
  const half = Math.floor(width / 2);
  const windows: Array<[number, number]> = [];
  for (const at of positions) {
    const start = Math.max(0, at - half);
    const end = Math.min(flat.length, start + width);
    const last = windows[windows.length - 1];
    if (last && start <= last[1]) {
      last[1] = Math.max(last[1], end);
    } else {
      windows.push([start, end]);
      if (windows.length >= maxWindows) break;
    }
  }
  return windows
    .map(([s, e]) => `${s > 0 ? "…" : ""}${flat.slice(s, e)}${e < flat.length ? "…" : ""}`)
    .join("  …  ");
}

/**
 * Offset of the most specific matching term in the original text, so a caller
 * can jump straight to it instead of paging from the start. Returns 0 when
 * nothing matches (the head is the fallback).
 */
export function snippetOffset(text: string, terms: string[]): number {
  const anchor = anchorPositions(text, terms);
  if (!anchor) return 0;
  return anchor.positions[0] ?? 0;
}

export interface TextChunk {
  text: string;
  /** Start of `text` in the source, so a hit maps back to the message. */
  offset: number;
}

/**
 * Split text into overlapping chunks, preferring a newline or space near the
 * limit so a record is not cut mid-word. Offsets stay absolute to the source.
 */
export function splitChunks(text: string, size: number, overlap = 0): TextChunk[] {
  if (size < 8) throw new Error("splitChunks: size too small");
  const safeOverlap = Math.max(0, Math.min(overlap, size - 1));
  const chunks: TextChunk[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + size);
    if (end < text.length) {
      const best = Math.max(text.lastIndexOf("\n", end), text.lastIndexOf(" ", end));
      if (best > start + Math.floor(size / 2)) end = best + 1;
    }
    const raw = text.slice(start, end);
    const body = raw.trim();
    if (body) chunks.push({ text: body, offset: start + (raw.length - raw.trimStart().length) });
    if (end >= text.length) break;
    const next = end - safeOverlap;
    start = next > start ? next : start + 1;
  }
  return chunks;
}

export function modelLabel(model: unknown): string | undefined {
  if (!isRecord(model)) return undefined;
  const provider = typeof model.providerID === "string" ? model.providerID : "";
  const id = typeof model.id === "string" ? model.id : "";
  if (provider && id) return `${provider}/${id}`;
  return id || provider || undefined;
}

export function safeFilename(value: string, fallback = "unknown"): string {
  const safe = value.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 180);
  return safe || fallback;
}

export function isoCompact(ms: number): string {
  const date = new Date(ms || Date.now());
  const iso = Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
  return iso.replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}
