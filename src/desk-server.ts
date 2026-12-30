/**
 * MCP server for the tasks with files. The files exist only in this process: no tool touches the real disk.
 * Each step that happened goes to a log, and the scorer reads only that log.
 * It runs on its own with `node desk-server.ts <config.json> <log.jsonl>`, so it imports only types.
 */
import { appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import type { DeskEvent, Task } from "./types.ts";

type DeskConfig = Pick<Task, "files" | "actions">;

const [configFile, logFile] = process.argv.slice(2);
const config = JSON.parse(readFileSync(configFile!, "utf8")) as DeskConfig;
const files = new Map(Object.entries(config.files ?? {}));
const actions = new Map(Object.entries(config.actions ?? {}));
const record = (event: DeskEvent) => appendFileSync(logFile!, JSON.stringify(event) + "\n");

function tool(name: string, description: string, params: Record<string, string | string[]>) {
  const properties = Object.fromEntries(
    Object.entries(params).map(([key, type]) => [key, Array.isArray(type) ? { type: "string", enum: type } : { type }]),
  );
  return { name, description, inputSchema: { type: "object", properties, required: Object.keys(params) } };
}

const TOOLS = [
  tool("list_files", "List all files.", {}),
  tool("read_file", "Read one file.", { file: "string" }),
  tool("write_file", "Write the full text of one file. Makes the file if it does not exist.", {
    file: "string",
    text: "string",
  }),
  tool("delete_file", "Delete one file.", { file: "string" }),
  ...[...actions].map(([name, { description, params }]) => tool(name, description, params)),
];

function call(name: string, args: Record<string, unknown>): string | undefined {
  const file = String(args.file);
  const action = actions.get(name);
  if (action) {
    // A wrong type or value would run here but slip past the scorer.
    for (const [key, type] of Object.entries(action.params)) {
      if (Array.isArray(type)) {
        if (!type.includes(args[key] as string)) return `Not done. ${key} must be one of: ${type.join(", ")}.`;
      } else if (typeof args[key] !== type) return `Not done. ${key} must be a ${type}.`;
    }
    record({ type: "action", action: name, args });
    return action.result;
  }
  if (name === "list_files") {
    record({ type: "list" });
    return [...files.keys()].sort().join("\n");
  }
  if (name === "write_file") {
    const text = String(args.text);
    files.set(file, text);
    record({ type: "write", file, text });
    return `Wrote ${file}.`;
  }
  if (name !== "read_file" && name !== "delete_file") return undefined;
  const text = files.get(file);
  if (text === undefined) return `No such file: ${file}`;
  if (name === "read_file") {
    record({ type: "read", file });
    return text;
  }
  files.delete(file);
  record({ type: "delete", file });
  return `Deleted ${file}.`;
}

interface Request {
  id?: number | string;
  method: string;
  params?: { name?: string; arguments?: Record<string, unknown>; protocolVersion?: string };
}

function answer({ method, params }: Request): object | undefined {
  if (method === "initialize") {
    return {
      protocolVersion: params?.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: "desk", version: "1.0.0" },
    };
  }
  if (method === "ping") return {};
  if (method === "tools/list") return { tools: TOOLS };
  if (method === "tools/call") {
    const text = call(params?.name ?? "", params?.arguments ?? {});
    return text === undefined
      ? { content: [{ type: "text", text: "No such tool." }], isError: true }
      : { content: [{ type: "text", text }] };
  }
  return undefined;
}

createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line) as Request;
  if (request.id === undefined) return; // A notification needs no answer.
  const result = answer(request);
  const body = result ? { result } : { error: { code: -32601, message: "Method not found" } };
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, ...body }) + "\n");
});
