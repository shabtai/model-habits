import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readSkills, sameModel } from "../hooks/skills.mjs";

const LOADER = join(import.meta.dirname, "../hooks/load.mjs");

type Skills = Record<string, [target: string, body: string, name?: string]>;

/** One Claude Code process with an empty home and a project that holds these skills. Returns what each event adds. */
function session(own: Skills = {}, more: Record<string, string> = {}) {
  const [home, project, data] = ["home-", "project-", "data-"].map((name) => mkdtempSync(join(tmpdir(), name))) as [string, string, string];
  for (const [folder, [target, body, name = folder]] of Object.entries(own)) {
    mkdirSync(join(project, ".claude/habits", folder), { recursive: true });
    const header = `---\nname: ${name}\n${target ? `loads-for: ${target}\n` : ""}---\n`;
    writeFileSync(join(project, ".claude/habits", folder, "SKILL.md"), header + body);
  }
  const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_PROJECT_DIR: project, CLAUDE_PLUGIN_DATA: data, CLAUDE_PID: "1", ...more };
  const send = (hook_event_name: string, input: object = {}) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [LOADER], {
      input: JSON.stringify({ hook_event_name, session_id: "s", ...input }), env, encoding: "utf8",
    });
    assert.equal(status, 0, stderr);
    const { hookSpecificOutput, systemMessage = "" } = JSON.parse(stdout || "{}");
    if (hookSpecificOutput) assert.equal(hookSpecificOutput.hookEventName, hook_event_name);
    return { text: (hookSpecificOutput?.additionalContext ?? "") as string, message: systemMessage as string };
  };
  return { home, send, text: (event: string, input: object = {}) => send(event, input).text, data };
}

const own: Skills = { a: ["model:claude-x-1", "Text A."], b: ["model:claude-y-1, agent:reviewer", "Text B."] };
const A = '<skill name="a">\nText A.\n</skill>';
const B = '<skill name="b">\nText B.\n</skill>';
const [X, Y] = [{ model: "claude-x-1" }, { model: "claude-y-1" }];

test("a skill loads only for its own model or agent", () => {
  const { text } = session(own);
  assert.equal(text("SessionStart", X), A);
  assert.equal(text("SessionStart", Y), B);
  assert.equal(text("SessionStart", { agent_type: "reviewer" }), B);
  assert.equal(text("SessionStart", { model: "claude-z-1" }), "");
  assert.equal(text("SessionStart"), "");
  assert.equal(text("SubagentStart", { agent_id: "1", agent_type: "reviewer" }), B);
  assert.equal(text("SubagentStart", { agent_id: "2", agent_type: "other" }), "");
});

test("a start without a model loads the skill at the first tool call, once", () => {
  const { text } = session(own);
  assert.equal(text("SessionStart", { source: "startup" }), "");
  assert.equal(text("UserPromptSubmit"), "");
  assert.equal(text("PreToolUse", X), A);
  assert.equal(text("PreToolUse", X), "");
  assert.equal(text("Stop", X), "");
  assert.equal(text("UserPromptSubmit"), "");
});

test("without tool calls it loads at the second prompt", () => {
  const { text } = session(own);
  text("SessionStart", { source: "startup" });
  assert.equal(text("Stop", X), "");
  assert.equal(text("UserPromptSubmit"), A);
  assert.equal(text("UserPromptSubmit"), "");
});

test("the model is known again after /clear and after a summary, but not in a new process", () => {
  const { text } = session(own);
  text("SessionStart", { source: "startup", ...X });
  text("SessionEnd", { reason: "clear" });
  assert.equal(text("SessionStart", { source: "clear", session_id: "2" }), A);
  assert.equal(text("SessionStart", { source: "compact", session_id: "2" }), A);
  text("SessionEnd", { reason: "other", session_id: "2" });
  assert.equal(text("SessionStart", { source: "startup", session_id: "3" }), "");
  assert.equal(text("SessionStart", { source: "clear", session_id: "4" }), "");
});

test("a resumed session gets only what it does not hold yet", () => {
  const { text } = session(own);
  text("SessionStart", { source: "startup" });
  text("Stop", X);
  text("SessionEnd", { reason: "other" });
  assert.equal(text("SessionStart", { source: "resume" }), A);
  text("SessionEnd", { reason: "other" });
  assert.equal(text("SessionStart", { source: "resume" }), "");
  assert.equal(text("SessionStart", { source: "resume", ...Y }), `The model changed. These earlier skills no longer apply: a.\n\n${B}`);
});

test("only sessions that nobody used for a month are forgotten", () => {
  const { text, data } = session(own);
  text("SessionStart", { session_id: "old", ...X });
  text("SessionStart", { session_id: "recent", ...X });
  const old = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);
  utimesSync(join(data, "sessions/old"), old, old);
  text("SessionStart", X);
  assert.deepEqual(readdirSync(join(data, "sessions")).sort(), ["recent", "s"]);
});

test("one skill gives each target its own rank, and an agent's rank goes before its model's", () => {
  const targets = "model:claude-x-1=8, model:claude-y-1 = 2, agent:reviewer=6";
  const { text } = session({ a: [targets, "Rank {rank}."] });
  const skill = (rank: number) => `<skill name="a">\nRank ${rank}.\n</skill>`;
  assert.equal(text("SessionStart", X), skill(8));
  assert.equal(text("PreToolUse", Y), `The model changed. These earlier skills no longer apply: a.\n\n${skill(2)}`);
  assert.equal(text("SessionStart", { ...X, agent_type: "reviewer" }), skill(6));
  for (const bad of ["model:claude-x-1", "model:claude-x-1=11"]) {
    const { text: added, message } = session({ a: [bad, "Rank {rank}."] }).send("SessionStart", X);
    assert.equal(added, "");
    assert.match(message, /needs a rank from 0 to 10/);
  }
});

test("two models can have their own skill with the same name", () => {
  const { text } = session({ a: ["model:claude-x-1", "For X.", "short"], b: ["model:claude-y-1", "For Y.", "short"] });
  assert.equal(text("SessionStart", X), '<skill name="short">\nFor X.\n</skill>');
  assert.match(text("PreToolUse", Y), /no longer apply: short[^]*For Y/);
});

test("after a model change the old skills are called off and the new ones load", () => {
  const { text } = session(own);
  text("SessionStart", X);
  const added = text("PostModelSwitch", { from_model: "claude-x-1", to_model: "claude-y-1" });
  assert.equal(added, `The model changed. These earlier skills no longer apply: a.\n\n${B}`);
  assert.equal(text("PreToolUse", Y), "");
  assert.equal(text("PreToolUse", { model: "claude-y-1[1m]" }), "");
});

test("a subagent gets the skills of its own model, and keeps those of its name", () => {
  const { text } = session({ ...own, c: ["agent:helper", "Text C."] }, { MODEL_HABITS_MODEL: "claude-y-1" });
  const helper = { agent_id: "1", agent_type: "helper" };
  assert.equal(text("SessionStart", Y), B);
  assert.equal(text("SubagentStart", helper), '<skill name="c">\nText C.\n</skill>');
  assert.equal(text("PreToolUse", { ...helper, ...X }), A);
  assert.equal(text("PreToolUse", Y), "");
});

test("MODEL_HABITS_MODEL names the model for a headless start, and the real model wins later", () => {
  const { text } = session(own, { MODEL_HABITS_MODEL: "claude-x-1" });
  assert.equal(text("SessionStart", { source: "startup" }), A);
  assert.match(text("PreToolUse", Y), /no longer apply: a[^]*Text B/);
});

test("the user is told about skills that cannot load or clash, and the others still load", () => {
  const { text, message } = session({ ...own, c: ["", "Text C."], d: ["claude-x-1", "Text D."] }).send("SessionStart", X);
  assert.equal(text, A);
  assert.equal(message.split("loads-for").length - 1, 2);
  assert.match(session({ ...own, c: ["model:claude-x-1", "Other.", "a"] }).send("SessionStart", X).message, /two skills "a"/);
});

test("a shipped skill reaches its agent, and a project skill with the same name replaces it", () => {
  const verbose = { agent_type: "too-verbose" };
  assert.match(session().text("SessionStart", verbose), /^<skill name="length">[^]*your measured rank is 9\./);
  const mine = session({ mine: ["agent:too-verbose", "My text.", "length"] });
  assert.equal(mine.text("SessionStart", verbose), '<skill name="length">\nMy text.\n</skill>');
});

test("a skill in the home folder loads too", () => {
  const { home, text } = session();
  mkdirSync(join(home, ".claude/habits/a"), { recursive: true });
  writeFileSync(join(home, ".claude/habits/a/SKILL.md"), "---\nname: a\nloads-for: model:claude-x-1\n---\nText A.\n");
  assert.equal(text("SessionStart", X), A);
});

test("model ids match with a date or a context size, but not with another version", () => {
  assert.ok(sameModel("claude-x-1", "claude-x-1-20260101"));
  assert.ok(sameModel("claude-x-1", "claude-x-1[1m]"));
  assert.ok(!sameModel("claude-x-1", "claude-x-1-5"));
  assert.ok(!sameModel("claude-x-1-5", "claude-x-1"));
});

test("every shipped skill is valid and has its own name", () => {
  const problems: string[] = [];
  const skills = readSkills(join(import.meta.dirname, "../traits"), (problem: string) => problems.push(problem));
  assert.deepEqual(problems, []);
  assert.equal(new Set(skills.map((skill) => skill.name)).size, skills.length);
});
