// Claude Code runs this on the events in hooks.json. It adds the skills of the current model or agent to the context.
// Not every event names the model: a headless start and a start after /clear do not. So each event that does name it
// loads what is still missing.
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { asText, readSkills, skillsFor } from "./skills.mjs";

const KEEP_MS = 30 * 24 * 60 * 60 * 1000;
const { env } = process;
const input = JSON.parse(readFileSync(0, "utf8"));
const event = input.hook_event_name;
const problems = [];

const data = env.CLAUDE_PLUGIN_DATA ?? join(tmpdir(), "model-habits");
const sessions = join(data, "sessions");
// What a context holds. It stays after the end, because a session can be resumed. A subagent has its own context.
const contextFile = join(sessions, input.session_id, `${input.agent_id ?? "main"}.json`);
// What runs in this process. Only /clear needs it: it starts a new session and does not name the model.
const processFile = join(data, "processes", `${env.CLAUDE_PID ?? input.session_id}.json`);

function read(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return {};
  }
}

function write(file, content) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(content));
}

function save(state) {
  write(contextFile, state);
  if (!input.agent_id) write(processFile, { agent: state.agent, model: state.model });
}

function removeOldSessions() {
  mkdirSync(sessions, { recursive: true });
  for (const name of readdirSync(sessions)) {
    const folder = join(sessions, name);
    if (Date.now() - statSync(folder).mtimeMs > KEEP_MS) rmSync(folder, { recursive: true, force: true });
  }
}

/** The skills for this model or agent. One of the project replaces one of the user, which replaces one of the plugin. */
function wantedSkills(who) {
  const folders = [
    join(dirname(fileURLToPath(import.meta.url)), "..", "traits"),
    join(homedir(), ".claude", "habits"),
    join(env.CLAUDE_PROJECT_DIR ?? input.cwd ?? ".", ".claude", "habits"),
  ];
  const byName = new Map();
  for (const folder of folders) {
    const skills = skillsFor(readSkills(folder, (problem) => problems.push(problem)), who);
    for (const { name, body } of skills) {
      if (skills.filter((skill) => skill.name === name).length > 1) problems.push(`${folder} has two skills "${name}" for the same target`);
      byName.set(name, { name, body });
    }
  }
  return [...byName.values()];
}

/** The text that takes a context from the skills it holds to the skills it should hold. */
function change(loaded, wanted) {
  const isIn = (list) => (skill) => list.some(({ name, body }) => name === skill.name && body === skill.body);
  const gone = loaded.filter((skill) => !isIn(wanted)(skill)).map((skill) => skill.name);
  const stop = gone.length > 0 ? `The model changed. These earlier skills no longer apply: ${gone.join(", ")}.` : "";
  return [stop, asText(wanted.filter((skill) => !isIn(loaded)(skill)))].filter(Boolean).join("\n\n");
}

/** Returns the text to add, and saves what the context holds after it. */
function next() {
  const isFirstStart = event === "SessionStart" && !["clear", "compact", "resume"].includes(input.source);
  const old = isFirstStart ? {} : read(input.source === "clear" ? processFile : contextFile);
  const agent = input.agent_type ?? old.agent;
  // This event cannot add text without making the model continue, so the next prompt does it.
  if (event === "Stop") {
    save({ ...old, agent, model: input.model ?? old.model });
    return "";
  }
  // MODEL_HABITS_MODEL is about how the process was started, so after that the remembered model is better.
  const started = event === "SessionStart" && !["clear", "compact"].includes(input.source);
  const model = input.to_model ?? input.model ?? (started ? env.MODEL_HABITS_MODEL : undefined) ?? old.model;
  const isEmpty = event === "SubagentStart" || (event === "SessionStart" && input.source !== "resume");
  if (!isEmpty && old.loaded && model === old.loadedFor) {
    save({ ...old, agent, model });
    return "";
  }
  const wanted = wantedSkills({ model, agent });
  save({ agent, model, loadedFor: model, loaded: wanted });
  return change(isEmpty ? [] : (old.loaded ?? []), wanted);
}

if (event === "SessionEnd") {
  if (input.reason !== "clear") rmSync(processFile, { force: true });
} else {
  if (event === "SessionStart") removeOldSessions();
  const additionalContext = next();
  const output = {};
  if (additionalContext) output.hookSpecificOutput = { hookEventName: event, additionalContext };
  // The user sees this. Once per session is enough.
  if (event === "SessionStart" && problems.length > 0) output.systemMessage = `model-habits: ${[...new Set(problems)].join("\n")}`;
  if (Object.keys(output).length > 0) console.log(JSON.stringify(output));
}
