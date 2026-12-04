import { describe, expect, test } from "bun:test";

import { clip, fmtDate, normalizeWhitespace, parseDateBound, safeFilename, snippet, snippetOffset, splitChunks, timeMs, tokenize } from "../util.js";

describe("tokenize", () => {
  test("lowercases, dedupes and drops one-character terms", () => {
    expect(tokenize("Hello hello WORLD world a")).toEqual(["hello", "world"]);
  });

  test("keeps unicode letters, digits and underscores", () => {
    expect(tokenize("ação B7 café foo_bar")).toEqual(["ação", "b7", "café", "foo_bar"]);
  });

  test("splits on punctuation and drops short fragments", () => {
    expect(tokenize("foo-bar")).toEqual(["foo", "bar"]);
    expect(tokenize("a-b")).toEqual([]);
  });
});

describe("snippet", () => {
  test("returns the beginning when no term occurs", () => {
    expect(snippet("alpha beta", ["nope"], 5)).toBe("alph…");
  });

  test("windows around a distant occurrence", () => {
    const text = `${"x".repeat(200)}needle${"x".repeat(200)}`;
    const out = snippet(text, ["needle"], 100, 1);
    expect(out).toContain("needle");
    expect(out.startsWith("…")).toBe(true);
    expect(out.endsWith("…")).toBe(true);
  });

  test("merges overlapping occurrences into one window", () => {
    const text = `start needle one needle two ${"y".repeat(100)}`;
    const out = snippet(text, ["needle"], 40, 5);
    expect(out.split("  …  ")).toHaveLength(1);
  });

  test("caps the number of windows", () => {
    // "x" filler: whitespace padding would be collapsed before windowing.
    const text = ["zero needle", "one needle", "two needle", "three needle"]
      .map((part) => part + "x".repeat(80))
      .join("");
    const out = snippet(text, ["needle"], 20, 2);
    expect(out.split("  …  ")).toHaveLength(2);
  });

  test("normalizes whitespace before windowing", () => {
    expect(snippet("a\r\nb   c", ["c"], 100)).toBe("a\nb c");
  });
});

describe("snippetOffset", () => {
  test("points at the first matching term in the original text", () => {
    const text = `${"x".repeat(5000)} needle ${"y".repeat(100)} needle`;
    expect(snippetOffset(text, ["needle"])).toBe(5001);
  });

  test("anchors on the rarest term so a common word does not hide the hit", () => {
    const text = `${"log ".repeat(100)} quasar-04 ticket QTX-11679`;
    expect(snippetOffset(text, ["log", "quasar-04"])).toBe(text.indexOf("quasar-04"));
    expect(snippet(text, ["log", "quasar-04"], 80)).toContain("quasar-04");
  });

  test("breaks ties by the longer term, then earliest", () => {
    expect(snippetOffset("alpha beta gamma", ["gamma", "beta"])).toBe(11);
    expect(snippetOffset("alpha beta", ["beta", "alpha"])).toBe(0);
  });

  test("anchors a hyphenated identifier split by the tokenizer", () => {
    const text = `${"quasar log ".repeat(60)} registro quasar-07 porta 16107`;
    expect(snippetOffset(text, ["quasar", "07", "porta"])).toBe(text.indexOf("quasar-07"));
    expect(snippet(text, ["quasar", "07", "porta"], 120)).toContain("quasar-07");
  });

  test("returns 0 when nothing matches", () => {
    expect(snippetOffset("alpha beta", ["nope"])).toBe(0);
  });
});

describe("safeFilename", () => {
  test("strips path separators (no traversal)", () => {
    const safe = safeFilename("../../evil dir/../x", "fallback");
    expect(safe).not.toContain("/");
    expect(safe).not.toBe("..");
    expect(safe).not.toBe(".");
  });

  test("keeps the allowed characters and falls back", () => {
    expect(safeFilename("a.b_c-d 192k")).toBe("a.b_c-d_192k");
    expect(safeFilename("///", "fallback")).toBe("fallback");
  });
});

describe("timeMs and fmtDate", () => {
  test("accepts milliseconds, seconds and ISO strings", () => {
    expect(timeMs(1e13)).toBe(1e13);
    expect(timeMs(1700000000)).toBe(1700000000 * 1000);
    expect(timeMs("2026-10-22T12:00:00Z")).toBe(Date.parse("2026-10-22T12:00:00Z"));
    expect(timeMs(undefined)).toBe(0);
    expect(timeMs("garbage")).toBe(0);
  });

  test("formats zero as unknown", () => {
    expect(fmtDate(0)).toBe("unknown");
    expect(fmtDate(Date.parse("2026-10-22T12:34:56Z"))).toBe("2026-10-22 12:34Z");
  });
});

describe("parseDateBound", () => {
  test("a bare date covers the whole local day", () => {
    const start = parseDateBound("2026-11-01", "start")!;
    const end = parseDateBound("2026-11-01", "end")!;
    expect(new Date(start).getHours()).toBe(0);
    expect(new Date(end).getHours()).toBe(23);
    expect(end - start).toBe(86_399_999);
  });

  test("full timestamps are exact and invalid input is undefined", () => {
    expect(parseDateBound("2026-11-01T12:00:00Z", "start")).toBe(Date.parse("2026-11-01T12:00:00Z"));
    expect(parseDateBound("2026-11-01T12:00:00Z", "end")).toBe(Date.parse("2026-11-01T12:00:00Z"));
    expect(parseDateBound("not a date", "start")).toBeUndefined();
    expect(parseDateBound("   ", "start")).toBeUndefined();
  });
});

describe("splitChunks", () => {
  test("splits with overlap and keeps absolute offsets", () => {
    const text = "aaaa bbbb cccc dddd eeee ffff";
    const chunks = splitChunks(text, 12, 4);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(text.slice(chunk.offset, chunk.offset + chunk.text.length)).toBe(chunk.text);
      expect(chunk.text.length).toBeLessThanOrEqual(12);
    }
    expect(chunks[0]?.text).toBe("aaaa bbbb");
    expect(chunks[1]?.offset).toBeLessThan(chunks[0]!.offset + chunks[0]!.text.length);
  });

  test("returns nothing for blank text and one chunk for a short body", () => {
    expect(splitChunks("   ", 10, 2)).toEqual([]);
    expect(splitChunks("short", 10, 2)).toEqual([{ text: "short", offset: 0 }]);
  });

  test("prefers a newline near the limit", () => {
    const text = `${"x".repeat(8)}\n${"y".repeat(8)}`;
    const chunks = splitChunks(text, 12, 0);
    expect(chunks[0]?.text).toBe("xxxxxxxx");
    expect(chunks[1]).toEqual({ text: "yyyyyyyy", offset: 9 });
  });
});

describe("clip and normalizeWhitespace", () => {
  test("clips with the note and passes short text through", () => {
    expect(clip("abcdef", 4)).toBe("abc…");
    expect(clip("ab", 4)).toBe("ab");
  });

  test("collapses whitespace runs", () => {
    expect(normalizeWhitespace("a\r\nb\t\tc\n\n\nd")).toBe("a\nb c\n\nd");
  });
});
