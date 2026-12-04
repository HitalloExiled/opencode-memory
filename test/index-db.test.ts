import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";

import { JsonIndex, openIndex } from "../index-db.js";
import type { MemoryIndex } from "../index-db.js";
import { contentWindow } from "../history.js";
import type { IndexDoc, MessageKind } from "../types.js";

// /tmp is ephemeral in the agent environment: keep scratch state in the repo
// (untracked) and clean it up afterwards.
const testBase = process.env.MEMORY_TEST_TMP ?? join(process.cwd(), ".memory-test-tmp");

let dataDir = "";

beforeAll(async () => {
  await mkdir(testBase, { recursive: true });
  dataDir = await mkdtemp(join(testBase, "memory-index-"));
  process.env.MEMORY_DATA_DIR = dataDir;
});

afterAll(async () => {
  await rm(dataDir, { recursive: true, force: true });
  await rm(testBase, { recursive: true, force: true }).catch(() => undefined);
});

const docs: IndexDoc[] = [
  { id: "m1", projectID: "pA", sessionID: "s1", messageID: "m1", kind: "user", created: 1000, text: "first text in A" },
  { id: "m2", projectID: "pB", sessionID: "s2", messageID: "m2", kind: "assistant", created: 2000, text: "hello from B" },
  { id: "m3", projectID: "pA", sessionID: "s1", messageID: "m3", kind: "summary", created: 3000, text: "summary text here" },
];

const ids = (hits: Array<{ id: string }>) => hits.map((hit) => hit.id);
const searchAll = (index: MemoryIndex, query: string, kind: MessageKind | "any") =>
  index.search(query, { scope: "all", kind, limit: 10 });

describe("SqliteIndex", () => {
  test("upsert, scoped search, kind filter, counts and removal", async () => {
    const index = await openIndex();
    expect(index.backend).toBe("sqlite-fts5");

    await index.upsert(docs);
    // Same doc id twice: the later one wins.
    await index.upsert([{ ...docs[0]!, text: "replaced text in A" }]);

    expect(await index.count()).toBe(3);
    expect(await index.count("pA")).toBe(2);

    // The replaced m1 no longer contains "hello", so pA has no match.
    expect(
      ids(await index.search("hello", { scope: "project", projectID: "pA", kind: "any", limit: 10 })),
    ).toEqual([]);
    expect(
      ids(await index.search("replaced", { scope: "project", projectID: "pA", kind: "any", limit: 10 })),
    ).toEqual(["m1"]);
    expect(ids(await searchAll(index, "hello", "any"))).toEqual(["m2"]);
    expect(ids(await searchAll(index, "text", "summary"))).toEqual(["m3"]);

    expect(await index.summaryIDs()).toEqual(["m3"]);
    expect(await index.summaryIDs("pB")).toEqual([]);

    index.setSession("s1", "pA", 1234);
    expect(index.getSession("s1")).toEqual({ projectID: "pA", updatedAt: 1234 });

    await index.remove(["m2"]);
    expect(await index.count()).toBe(2);
    await index.clearProject("pA");
    expect(await index.count()).toBe(0);
    expect(await searchAll(index, "hello", "any")).toEqual([]);
    await index.close();
  });

  test("since/until filter by created time (inclusive bounds)", async () => {
    const index = await openIndex();
    await index.upsert(docs);
    const window = async (since?: number, until?: number) =>
      ids(await index.search("text", { scope: "all", kind: "any", since, until, limit: 10 }));
    // Most recent first: m3 (3000) then m1 (1000); m2 has no "text".
    expect(await window()).toEqual(["m3", "m1"]);
    expect(await window(1000)).toEqual(["m3", "m1"]);
    expect(await window(1500)).toEqual(["m3"]);
    expect(await window(undefined, 1500)).toEqual(["m1"]);
    expect(await window(3000, 3000)).toEqual(["m3"]);
    expect(await window(1500, 2500)).toEqual([]);
    await index.close();
  });

  test("filters a conversation to user + assistant kinds", async () => {
    const index = await openIndex();
    await index.clearAll();
    await index.upsert(docs);

    const hits = await index.search("text", {
      scope: "all",
      kinds: ["user", "assistant"],
      limit: 10,
    });
    expect(ids(hits)).toEqual(["m1"]);

    const summaries = await index.search("text", {
      scope: "all",
      kinds: ["summary"],
      limit: 10,
    });
    expect(ids(summaries)).toEqual(["m3"]);

    await index.close();
  });
test("search hits carry the match offset for a direct read", async () => {
    const index = await openIndex();
    await index.clearAll();
    await index.upsert([
      { id: "long", projectID: "pA", sessionID: "s1", messageID: "long", kind: "user", created: 1000, text: `${"x".repeat(5000)} needle` },
    ]);
    const [hit] = await index.search("needle", { scope: "all", kind: "any", limit: 10 });
    expect(hit?.snippetOffset).toBe(5001);
    await index.close();
  });

  test("chunks a long message and returns one deduped hit at the absolute offset", async () => {
    const index = await openIndex();
    await index.clearAll();
    const fact = "registro quasar-70 porta 56048";
    const text = `${"filler ".repeat(1200)}${fact}${" tail".repeat(800)}`;
    await index.upsert([
      { id: "deep", projectID: "pA", sessionID: "s1", messageID: "deep", kind: "user", created: 1000, text },
    ]);

    const hits = await index.search("quasar-70 porta 56048", { scope: "all", kind: "any", limit: 10 });
    expect(hits).toHaveLength(1);
    expect(hits[0]?.id).toBe("deep");
    expect(hits[0]?.snippetOffset).toBe(text.indexOf("quasar-70"));
    expect(hits[0]?.snippet).toContain("56048");

    // One history read at the hit offset lands on the deep fact.
    const [port] = await index.search("56048", { scope: "all", kind: "any", limit: 10 });
    expect(port?.snippetOffset).toBe(text.indexOf("56048"));
    expect(contentWindow(text, [], 2000, port?.snippetOffset).text).toContain("56048");

    await index.remove(["deep"]);
    expect(await index.search("56048", { scope: "all", kind: "any", limit: 10 })).toEqual([]);
    await index.close();
  });
});

describe("JsonIndex", () => {
  test("mirrors the index contract", async () => {
    const index = await JsonIndex.open(join(dataDir, "index.json"), "test");
    await index.upsert(docs);

    expect(await index.count()).toBe(3);
    expect(await index.count("pA")).toBe(2);
    expect(ids(await searchAll(index, "hello", "any"))).toEqual(["m2"]);
    expect(
      ids(await index.search("hello", { scope: "project", projectID: "pA", kind: "any", limit: 10 })),
    ).toEqual([]);
    expect(await index.summaryIDs()).toEqual(["m3"]);
    expect(await index.summaryIDs("pB")).toEqual([]);

    index.setSession("s1", "pA", 99);
    expect(index.getSession("s1")).toEqual({ projectID: "pA", updatedAt: 99 });

    await index.remove(["m2"]);
    expect(await index.count()).toBe(2);
    await index.close();
  });
});
