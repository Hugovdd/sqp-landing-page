// Endpoint behaviour against real SQLite with every migration applied, so the
// migration SQL and the Worker's INSERTs are checked together.
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";

import worker from "../src/index";

const MIGRATIONS = new URL("../migrations/", import.meta.url);
const UUID = "f47ac10b-58cc-4372-a567-0e02b2c3d479";

let sqlite: DatabaseSync;

// Minimal D1 shim: prepare().bind().run() and batch().
function d1(db: DatabaseSync) {
  const prepare = (sql: string) => {
    const stmt = {
      args: [] as unknown[],
      bind: (...args: unknown[]) => ((stmt.args = args), stmt),
      run: async () => db.prepare(sql).run(...(stmt.args as never[])),
    };
    return stmt;
  };
  return {
    prepare,
    batch: async (stmts: { run: () => Promise<unknown> }[]) => {
      for (const s of stmts) await s.run();
    },
  } as unknown as D1Database;
}

async function post(event: string, app: Record<string, unknown>, props = {}) {
  const waits: Promise<unknown>[] = [];
  const res = await worker.fetch(
    new Request("https://ingest.test/e", {
      method: "POST",
      body: JSON.stringify({ v: 1, installId: UUID, event, ts: Date.now(), app, props }),
    }),
    { DB: d1(sqlite), TELEMETRY_ENABLED: "true" },
    { waitUntil: (p: Promise<unknown>) => waits.push(p) } as unknown as ExecutionContext,
  );
  await Promise.all(waits);
  return res;
}

const rows = (sql: string) => sqlite.prepare(sql).all();

const ae = { brand: "altar", appVersion: "0.9.0", aeVersion: "26.0", os: "macOS 15" };
const premiere = { ...ae, hostApp: "premiere", aeVersion: "26.1" };

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:");
  for (const f of readdirSync(MIGRATIONS).filter((n) => n.endsWith(".sql")).sort()) {
    sqlite.exec(readFileSync(new URL(f, MIGRATIONS), "utf8"));
  }
});

describe("POST /e hostApp", () => {
  it("stores hostApp on every telemetry table", async () => {
    await post("session", premiere);
    await post("tool_used", premiere, { pane: "bridge", tool: "remove_ranges" });
    await post("error", premiere, { category: "react", name: "E", message: "m" });

    expect(rows("SELECT hostApp FROM installs")).toEqual([{ hostApp: "premiere" }]);
    expect(rows("SELECT hostApp FROM daily_active")).toEqual([{ hostApp: "premiere" }]);
    expect(rows("SELECT hostApp FROM usage_events")).toEqual([{ hostApp: "premiere" }]);
    // aeVersion keeps its name and carries the host's version (gate d4).
    expect(rows("SELECT hostApp, aeVersion FROM errors")).toEqual([
      { hostApp: "premiere", aeVersion: "26.1" },
    ]);
  });

  it("ingests an old payload without hostApp unchanged (NULL reads as After Effects)", async () => {
    await post("session", ae);
    await post("tool_used", ae, { pane: "rigging", tool: "pinning" });
    await post("error", ae, { category: "react", name: "E", message: "m" });

    expect(rows("SELECT hostApp FROM installs")).toEqual([{ hostApp: null }]);
    expect(rows("SELECT hostApp FROM daily_active")).toEqual([{ hostApp: null }]);
    expect(rows("SELECT hostApp, tool FROM usage_events")).toEqual([
      { hostApp: null, tool: "pinning" },
    ]);
    expect(rows("SELECT hostApp, aeVersion FROM errors")).toEqual([
      { hostApp: null, aeVersion: "26.0" },
    ]);
  });

  it("accepts hostApp ae", async () => {
    await post("tool_used", { ...ae, hostApp: "ae" }, { pane: "p", tool: "t" });
    expect(rows("SELECT hostApp FROM usage_events")).toEqual([{ hostApp: "ae" }]);
  });

  it("drops an event with an unknown hostApp", async () => {
    const res = await post("tool_used", { ...ae, hostApp: "illustrator" }, { pane: "p", tool: "t" });
    expect(res.status).toBe(204);
    expect(rows("SELECT * FROM usage_events")).toEqual([]);
  });
});

// Synthetic paths and names in every place a client could put them.
describe("POST /e never stores the artist's paths, names or messages", () => {
  const PRIVATE = [
    "Jane", "José", "Clients", "Acme", "Launch", "Rushes", "script final", "Secret",
    "Größe", "東京", "Presets", "Volumes", "Users", "invalid result", "Pseudo",
  ];
  const MAC = "/Users/Jane Doe/Library/Application Support/Adobe/CEP/extensions/com.sidequestplugins.altar.cep/assets";
  const WIN = "C:\\Users\\José Ñ\\AppData\\Roaming\\Adobe\\CEP\\extensions\\com.sidequestplugins.altar.cep\\assets";
  const TABLES = ["installs", "daily_active", "usage_events", "errors", "counters"];

  function expectNothingPrivate() {
    const stored = JSON.stringify(TABLES.map((t) => rows(`SELECT * FROM ${t}`)));
    for (const text of PRIVATE) expect(stored).not.toContain(text);
  }

  const messages = [
    "ENOENT: no such file or directory, open '/Users/Jane Doe/Clients/Acme Launch/script final.srt'",
    "Cannot read /Volumes/Rushes 東京/Acme Launch/Größe.aep",
    "Cannot read C:\\Users\\José Ñ\\Clients\\Acme Launch\\Secret Trailer.mov",
    'After Effects returned an invalid result: {"layer":"Acme Launch\\nSecret 東京"}',
    `Acme\n    at Secret (${MAC}/Acme-Bh5kVfpk.js:1:2)\n    at C:\\Clients\\Launch-Bh5kVfpk.js:3:4`,
  ];

  it.each(messages)("error message %#", async (message) => {
    for (const [dir, sep] of [[MAC, "/"], [WIN, "\\"]]) {
      const stack =
        `Error: ${message}\n    at SecretFn (${dir}${sep}App-Bh5kVfpk.cjs:12:34)\n    at run (/Volumes/Rushes/Acme-Bh5kVfpk.js:5:6)` +
        `\nCaused by: Error: ${message}\n    at ${dir}${sep}Main-Cw-_v0Ll.cjs:7:8`;
      await post("error", { ...ae, appVersion: "0.13.0" }, { category: "unhandled", name: "Error", message, stack, action: "unhandledrejection" });
    }
    expectNothingPrivate();
    const stored = rows("SELECT category, name, stack, action, appVersion FROM errors");
    expect(stored).toHaveLength(2);
    for (const row of stored) {
      expect(row).toEqual({
        category: "unhandled", name: "Error", action: "unhandledrejection", appVersion: "0.13.0",
        stack: "at App-Bh5kVfpk.cjs:12:34\nat Main-Cw-_v0Ll.cjs:7:8",
      });
    }
  });

  it("a thrown string or object, and private text in every other error field", async () => {
    await post("error", ae, { category: "unhandled", name: "Error", message: "/Volumes/Rushes/Acme Launch.aep" });
    await post("error", ae, {
      category: "unhandled", name: "Acme Launch", code: "SECRET_ACME", message: "", stack: "at Acme Launch-Bh5kVfpk.js:1:2",
      action: "/Users/Jane", cause: { message: "Acme Launch" }, path: "/Users/Jane",
    });
    expect(rows("SELECT name, message, stack FROM errors")).toEqual([
      { name: "Error", message: "no code or stack", stack: null },
      { name: "Error", message: "no code or stack", stack: null },
    ]);
    expectNothingPrivate();
  });

  it("preset, script and effect runs keep only their kind", async () => {
    for (const tool of ["catalog:preset:/Volumes/Acme/東京 Größe.ffx", "catalog:preset:C:\\Presets\\Acme Launch.ffx", "catalog:script:/Clients/Acme.jsx", "catalog:effect:Pseudo/Acme Launch"]) {
      await post("tool_used", ae, { pane: "forge", tool, action: "preset", presetPath: "/Users/Jane/Acme.ffx" });
    }
    expect(rows("SELECT pane, tool, action FROM usage_events")).toEqual([
      { pane: "forge", tool: "catalog:preset", action: "preset" },
      { pane: "forge", tool: "catalog:preset", action: "preset" },
      { pane: "forge", tool: "catalog:script", action: "preset" },
      { pane: "forge", tool: "catalog:effect", action: "preset" },
    ]);
    expectNothingPrivate();
  });

  it("counts an old client's team insert without its action, and keeps every other field", async () => {
    const app = { ...ae, appVersion: "0.13.0", hostApp: "ae" };
    for (const tool of ["insert:panel:team:footage", "insert:mcp:team"]) {
      const res = await post("tool_used", app, { pane: "vault", tool, action: "Acme:abc1234" });
      expect(res.status).toBe(204);
    }
    const kept = { event: "tool_used", brand: "altar", installId: UUID, appVersion: "0.13.0", hostApp: "ae", pane: "vault" };
    expect(rows("SELECT event, brand, installId, appVersion, hostApp, pane, tool, action FROM usage_events")).toEqual([
      { ...kept, tool: "insert:panel:team:footage", action: null },
      { ...kept, tool: "insert:mcp:team", action: null },
    ]);
    expectNothingPrivate();
  });

  it("keeps the action of every other tool", async () => {
    const tools = ["insert:mcp:catalog:preset", "insert:panel:catalog:team", "team-brand"];
    for (const tool of tools) await post("tool_used", ae, { pane: "vault", tool, action: "wipe-01" });
    expect(rows("SELECT tool, action FROM usage_events")).toEqual(tools.map((tool) => ({ tool, action: "wipe-01" })));
  });

  it("stores the next release's cleaned error", async () => {
    await post("error", ae, { category: "unhandled", name: "TypeError", code: "TIMEOUT", message: "", stack: "at App-Bh5kVfpk.cjs:12:34", action: "window.onerror" });
    expect(rows("SELECT name, message, stack FROM errors")).toEqual([
      { name: "TypeError", message: "TIMEOUT App-Bh5kVfpk.cjs:12:34", stack: "at App-Bh5kVfpk.cjs:12:34" },
    ]);
  });
});
