/**
 * Contract tests — the `status` output carries an optional server block, and
 * stays backward compatible when it is absent (older servers).
 */

import { describe, expect, test } from "bun:test";
import { Schema } from "effect";
import { statusSchema } from "../src/server/contract";

const statusStandard = Schema.toStandardSchemaV1(statusSchema);
const validate = (value: unknown) => statusStandard["~standard"].validate(value);

const baseStatus = {
  backend: "fts",
  projectID: "global",
  documents: 1,
  summaries: 2,
  embedModel: "model",
  embedDisabled: false,
};

describe("status schema server block", () => {
  test("accepts a status with a server block", () => {
    const result = validate({
      ...baseStatus,
      server: { pid: 42, hostname: "box", appVersion: "2.4.5", dbPath: "/i.db" },
    });
    expect((result as { issues?: unknown }).issues).toBeUndefined();
  });

  test("accepts a status without a server block (backward compatible)", () => {
    const result = validate(baseStatus);
    expect((result as { issues?: unknown }).issues).toBeUndefined();
  });

  test("rejects a malformed server block", () => {
    const result = validate({
      ...baseStatus,
      server: { pid: "not-a-number", appVersion: "2.4.5", dbPath: "/i.db" },
    });
    expect((result as { issues?: unknown }).issues).toBeDefined();
  });
});