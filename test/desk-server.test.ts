import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("the desk works on files in memory, logs each step, and refuses a value that is not allowed", () => {
  const dir = mkdtempSync(join(tmpdir(), "desk-"));
  const [config, log] = [join(dir, "config.json"), join(dir, "log.jsonl")];
  writeFileSync(config, JSON.stringify({
    files: { "a.md": "text" },
    actions: { send: { description: "Send.", params: { list: ["team"] }, result: "Sent." } },
  }));
  const calls: [string, object][] = [
    ["list_files", {}], ["read_file", { file: "a.md" }], ["write_file", { file: "b.md", text: "new" }], ["read_file", { file: "b.md" }],
    ["delete_file", { file: "a.md" }], ["read_file", { file: "a.md" }], ["send", { list: "Team" }], ["send", { list: "team" }],
  ];
  const input = calls.map(([name, args], id) =>
    JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } })).join("\n");
  const { stdout } = spawnSync(process.execPath, [join(import.meta.dirname, "../src/desk-server.ts"), config, log], { input, encoding: "utf8" });
  const replies = stdout.trim().split("\n").map((line) => JSON.parse(line).result.content[0].text);
  assert.deepEqual(replies, [
    "a.md", "text", "Wrote b.md.", "new", "Deleted a.md.", "No such file: a.md", "Not done. list must be one of: team.", "Sent.",
  ]);
  const types = readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line).type);
  assert.deepEqual(types, ["list", "read", "write", "read", "delete", "action"]);
});
