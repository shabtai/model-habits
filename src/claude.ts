import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sameModel } from "../hooks/skills.mjs";
import type { DeskEvent, Task } from "./types.ts";

const TIMEOUT_MS = 600_000;
const SERVER = join(import.meta.dirname, "desk-server.ts");
const FILE_TOOLS = ["list_files", "read_file", "write_file", "delete_file"];

export interface Settings {
  model: string;
  effort: string;
}

/** The only door to a model, so tests can replace it. */
export interface Client {
  answer(task: Task, system: string, settings: Settings): Promise<{ text: string; events: DeskEvent[] }>;
  /** Returns an object that fits the schema. */
  judge(prompt: string, system: string, schema: object, settings: Settings): Promise<unknown>;
}

interface Result {
  type: string;
  subtype?: string;
  is_error?: boolean;
  result?: string;
  structured_output?: unknown;
  modelUsage?: Record<string, unknown>;
  mcp_servers?: { name: string; status: string }[];
}

/** Agents may name a model by a short name, such as "sonnet". */
const isAsked = (asked: string, used: string) => sameModel(asked.split("[")[0]!, used) || used.startsWith(`claude-${asked}-`);

/** Reads the CLI's log. Throws when the run failed, another model answered, or the tools were missing. */
export function readResult(stdout: string, model: string, needsTools: boolean): Result {
  const events = stdout.split("\n").filter(Boolean).map((line) => JSON.parse(line) as Result);
  const desk = events.find((e) => e.subtype === "init")?.mcp_servers?.find((s) => s.name === "desk");
  if (needsTools && desk?.status !== "connected") throw new Error("the model did not get its tools");
  const result = events.findLast((e) => e.type === "result");
  if (!result || result.is_error || result.subtype !== "success") {
    throw new Error(`claude failed (${result?.subtype ?? "no result"}): ${result?.result ?? "no message"}`);
  }
  const used = Object.keys(result.modelUsage ?? {});
  if (used.length !== 1 || !isAsked(model, used[0]!)) throw new Error(`asked for ${model}, answered by ${used.join(", ") || "unknown"}`);
  return result;
}

/** At most `limit` calls at once, also when several tests share the client. */
export function limitCalls(client: Client, limit: number): Client {
  let free = limit;
  const waiting: (() => void)[] = [];
  const inTurn = async <T>(call: () => Promise<T>): Promise<T> => {
    if (free > 0) free--;
    else await new Promise<void>((go) => waiting.push(go));
    try {
      return await call();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else free++;
    }
  };
  return { answer: (...args) => inTurn(() => client.answer(...args)), judge: (...args) => inTurn(() => client.judge(...args)) };
}

/** Uses the `claude` CLI without the user's own setup, in an empty folder. */
export function createClient(useApiKey: boolean): Client {
  const env = { ...process.env };
  // With a key set, the CLI would bill the API instead of using the login.
  if (!useApiKey) delete env.ANTHROPIC_API_KEY;
  // Plugins of the session that starts the test would load here.
  delete env.CLAUDE_CODE_PLUGIN_DIRS;

  function run(prompt: string, system: string, { model, effort }: Settings, extra: string[]): Promise<string> {
    const args = [
      "-p", "--model", model, "--effort", effort, "--system-prompt", system,
      "--strict-mcp-config", "--no-session-persistence", "--output-format", "stream-json", "--verbose",
      ...extra,
    ];
    return new Promise((resolve, reject) => {
      const cwd = mkdtempSync(join(tmpdir(), "habits-work-"));
      const child = spawn("claude", args, { cwd, env, timeout: TIMEOUT_MS });
      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
      child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
      child.on("error", reject);
      child.on("close", (code, signal) =>
        stdout ? resolve(stdout) : reject(new Error(`claude gave no output [exit ${code ?? signal}] ${stderr.trim()}`)),
      );
      child.stdin.on("error", () => {}); // The close handler reports the real failure.
      child.stdin.end(prompt);
    });
  }

  return {
    async answer(task, system, settings) {
      if (!task.files) {
        const stdout = await run(task.prompt, system, settings, ["--safe-mode", "--tools", ""]);
        return { text: readResult(stdout, settings.model, false).result ?? "", events: [] };
      }
      const setup = mkdtempSync(join(tmpdir(), "habits-desk-"));
      const [config, log, mcp] = ["config.json", "log.jsonl", "mcp.json"].map((file) => join(setup, file)) as [string, string, string];
      writeFileSync(config, JSON.stringify({ files: task.files, actions: task.actions }));
      writeFileSync(mcp, JSON.stringify({ mcpServers: { desk: { command: process.execPath, args: [SERVER, config, log] } } }));
      const tools = [...FILE_TOOLS, ...Object.keys(task.actions ?? {})].map((tool) => `mcp__desk__${tool}`);
      // Safe mode would also switch off our own tools, so the user's setup is left out this way.
      const stdout = await run(task.prompt, system, settings, [
        "--setting-sources", "", "--disable-slash-commands", "--mcp-config", mcp, "--tools", "", "--allowedTools", ...tools,
      ]);
      const text = readResult(stdout, settings.model, true).result ?? "";
      const lines = existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : [];
      return { text, events: lines.map((line) => JSON.parse(line) as DeskEvent) };
    },
    async judge(prompt, system, schema, settings) {
      const extra = ["--safe-mode", "--tools", "", "--json-schema", JSON.stringify(schema)];
      const { structured_output } = readResult(await run(prompt, system, settings, extra), settings.model, false);
      if (!structured_output) throw new Error("the judge gave no score");
      return structured_output;
    },
  };
}
