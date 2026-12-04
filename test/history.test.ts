import { describe, expect, test } from "bun:test";

import type { PluginContext } from "../context.js";
import { contentWindow, extractNarrative, extractSearchText, formatMessage, formatTimeline, searchSession } from "../history.js";
import type { MessageLike } from "../types.js";

const userMsg: MessageLike = { type: "user", id: "u1", text: "hello world", time: { created: 1000 } };

const assistantMsg: MessageLike = {
  type: "assistant",
  id: "a1",
  time: { created: 2000 },
  content: [
    { type: "text", text: "answer text" },
    { type: "reasoning", text: "secret thoughts" },
    { type: "tool", name: "shell", state: { status: "completed", title: "run x", input: { cmd: "ls" }, output: "out" } },
  ],
};

const compactionMsg: MessageLike = {
  type: "compaction",
  id: "c1",
  status: "completed",
  summary: "## Objective\n- x",
  time: { created: 3000 },
};

describe("extractNarrative", () => {
  test("indexes user text, assistant text and completed summaries only", () => {
    expect(extractNarrative(userMsg)?.kind).toBe("user");
    const assistant = extractNarrative(assistantMsg);
    expect(assistant?.kind).toBe("assistant");
    expect(assistant?.text).toBe("answer text"); // no reasoning, no tool payload
    expect(extractNarrative(compactionMsg)?.kind).toBe("summary");
  });

  test("excludes pending compactions and tool-only messages", () => {
    expect(extractNarrative({ ...compactionMsg, status: "pending", summary: "" })).toBeUndefined();
    expect(extractNarrative({ type: "assistant", id: "a2", content: [] })).toBeUndefined();
  });
});

describe("extractSearchText", () => {
  test("excludes reasoning and tool payloads by default", () => {
    const text = extractSearchText(assistantMsg);
    expect(text).toContain("answer text");
    expect(text).not.toContain("secret thoughts");
    expect(text).not.toContain("cmd");
  });

  test("includes them only when opted in", () => {
    const text = extractSearchText(assistantMsg, { includeTools: true, includeReasoning: true });
    expect(text).toContain("secret thoughts");
    expect(text).toContain("[tool: shell]");
  });
});

describe("formatMessage", () => {
  test("hides tools and reasoning by default", () => {
    const text = formatMessage(assistantMsg);
    expect(text).toContain("answer text");
    expect(text).not.toContain("[tool:");
    expect(text).not.toContain("secret thoughts");
  });

  test("shows them when opted in", () => {
    const text = formatMessage(assistantMsg, { includeTools: true, includeReasoning: true });
    expect(text).toContain("[tool: shell]");
    expect(text).toContain("secret thoughts");
  });

  test("compaction summaries are clipped", () => {
    const long: MessageLike = { type: "compaction", id: "c2", status: "completed", summary: "s".repeat(20_000), time: { created: 1 } };
    expect(formatMessage(long)).toContain("truncated");
  });
});

describe("formatTimeline", () => {
  test("truncates with a marker", () => {
    const big: MessageLike = { type: "user", id: "big", text: "z".repeat(50_000), time: { created: 1 } };
    const out = formatTimeline([big], { maxTotal: 1000 });
    expect(out).toContain("timeline truncated");
  });
});

describe("contentWindow", () => {
  test("centers on the first query term when no offset is given", () => {
    const text = `${"x".repeat(5000)} needle ${"y".repeat(5000)}`;
    const win = contentWindow(text, ["needle"], 100);
    expect(win.text).toContain("needle");
    expect(win.start + win.text.indexOf("needle")).toBe(5001);
  });

  test("an explicit offset wins and is clamped to the text", () => {
    expect(contentWindow("abcdef", [], 3, 2).text).toBe("cde");
    expect(contentWindow("abcdef", [], 3, 2).offset).toBe(2);
    expect(contentWindow("abcdef", [], 3, 999).text).toBe("def");
  });

  test("a window covers a hit found by the search offset", () => {
    const text = `${"x".repeat(5000)} needle ${"y".repeat(5000)}`;
    const at = text.indexOf("needle");
    const win = contentWindow(text, [], 2000, at);
    expect(win.text.startsWith("needle")).toBe(true);
  });
});

describe("searchSession", () => {
  // Real timestamps are epoch ms: 01:00, 02:00 and 03:00 on the same day.
  const base = 1_700_000_000_000;
  const messages: MessageLike[] = [0, 3_600_000, 7_200_000].map((offset, index) => ({
    type: "user",
    id: `m${index}`,
    text: `window ${index}`,
    time: { created: base + offset },
  }));
  const ctx = {
    session: {
      message: {
        list: async () => ({ data: messages, cursor: null }),
        get: async () => messages[0],
      },
    },
  } as unknown as PluginContext;

  test("since/until keep only messages created inside the window", async () => {
    const all = await searchSession(ctx, "s1", "window", { limit: 10 });
    expect(all.hits.map((hit) => hit.message.id)).toEqual(["m0", "m1", "m2"]);

    const narrowed = await searchSession(ctx, "s1", "window", {
      limit: 10,
      since: base + 1_800_000,
      until: base + 5_400_000,
    });
    expect(narrowed.hits.map((hit) => hit.message.id)).toEqual(["m1"]);

    const fromOnly = await searchSession(ctx, "s1", "window", { limit: 10, since: base + 3_600_000 });
    expect(fromOnly.hits.map((hit) => hit.message.id)).toEqual(["m1", "m2"]);

    const empty = await searchSession(ctx, "s1", "window", {
      limit: 10,
      since: base + 2_000_000,
      until: base + 3_000_000,
    });
    expect(empty.hits).toEqual([]);
  });

  test("role filters the author and offset pages the matches", async () => {
    const mixed: MessageLike[] = [
      { type: "user", id: "u1", text: "needle one", time: { created: base } },
      {
        type: "assistant",
        id: "a1",
        time: { created: base + 1000 },
        content: [{ type: "text", text: "needle two" }],
      },
      { type: "user", id: "u2", text: "needle three", time: { created: base + 2000 } },
    ];
    const mixedCtx = {
      session: {
        message: {
          list: async () => ({ data: mixed, cursor: null }),
          get: async () => mixed[0],
        },
      },
    } as unknown as PluginContext;

    const users = await searchSession(mixedCtx, "s1", "needle", { limit: 10, role: "user" });
    expect(users.hits).toHaveLength(2);
    expect(users.hits.every((hit) => hit.message.type === "user")).toBe(true);

    const assistants = await searchSession(mixedCtx, "s1", "needle", { limit: 10, role: "assistant" });
    expect(assistants.hits.map((hit) => hit.message.id)).toEqual(["a1"]);

    const pages = [];
    for (const offset of [0, 1, 2, 3]) {
      pages.push(await searchSession(mixedCtx, "s1", "needle", { limit: 1, offset }));
    }
    expect(pages.map((page) => page.hits.length)).toEqual([1, 1, 1, 0]);
    expect(pages.map((page) => page.hasMore)).toEqual([true, true, false, false]);
    expect(new Set(pages.flatMap((page) => page.hits.map((hit) => hit.message.id)))).toEqual(
      new Set(["u1", "a1", "u2"]),
    );
  });
});
