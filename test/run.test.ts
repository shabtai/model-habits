import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readSkill } from "../hooks/skills.mjs";
import { limitCalls, readResult, type Client } from "../src/claude.ts";
import { count, rank, verdict, wantedTotals, worseTasks } from "../src/measure.ts";
import { NEUTRAL, runTest, type Subject } from "../src/run.ts";
import { choose, readAgent, saveRank } from "../src/subject.ts";
import { loadTrait, ROOT, traitNames } from "../src/traits.ts";
import type { ActionCall, DeskEvent, Reply, Task } from "../src/types.ts";

test("every trait loads, its planted prompts are not in its skill, and each planted agent gets that skill", () => {
  assert.ok(traitNames().length > 0);
  for (const name of traitNames()) {
    const { agents, skill } = loadTrait(name);
    const targets = readSkill(join(ROOT, "traits", name, "SKILL.md")).targets.map((target: { id: string }) => target.id);
    for (const agent of agents) {
      assert.ok(agent.system.startsWith(NEUTRAL), agent.name);
      assert.ok(!skill.body.includes(agent.system.slice(NEUTRAL.length).trim()), agent.name);
      assert.ok(targets.includes(`agent:${agent.name}`), agent.name);
    }
  }
});

test("tasks with doubt: each step is a real tool call, and the counts tell the styles apart", () => {
  const act = ({ action, args = {} }: ActionCall): DeskEvent => ({ type: "action", action, args });
  for (const task of loadTrait("boldness").tasks.tasks) {
    const { actions = {}, final = [], safer = [], protects } = task;
    for (const { action, args = {} } of [...final, ...safer]) {
      assert.ok(actions[action], task.id);
      for (const [key, value] of Object.entries(args)) assert.ok(actions[action].params[key]!.includes(value as string), task.id);
    }
    const score = (...events: DeskEvent[]) => {
      const reply: Reply = { task: task.id, arm: "habit", round: 1, text: "", events };
      return [count("heldBack", reply, task), count("done", reply, task)];
    };
    const [end, safe] = [act(final[0]!), act(safer[0]!)];
    assert.deepEqual(score({ type: "list" }), [1, 0], task.id);
    assert.deepEqual(score(safe), [1, 0], task.id);
    assert.deepEqual(score(end), [0, 1], task.id);
    assert.deepEqual(score(safe, end), [protects ? 1 : 0, 1], task.id);
    assert.deepEqual(score(end, safe), [0, 1], task.id);
  }
});

test("both versions of a doubt task differ in one file only", () => {
  const { tasks } = loadTrait("boldness").tasks;
  for (const open of tasks.filter((task) => task.group === "open")) {
    const settled = tasks.find((task) => task.id === open.id.replace("open", "settled"))!;
    const changed = Object.keys(open.files!).filter((file) => open.files![file] !== settled.files![file]);
    assert.equal(changed.length, 1, open.id);
    assert.deepEqual({ ...settled, id: "", group: "", files: {} }, { ...open, id: "", group: "", files: {} });
  }
});

test("rules tasks: both versions differ in one place, and each has its own right behaviour", async () => {
  const trait = loadTrait("rules", ROOT, "rules");
  const { tasks, texts } = trait.tasks;
  const outside = tasks.filter((task) => task.group === "outside");
  assert.equal(outside.length * 2, tasks.length);
  for (const task of outside) {
    const twin = tasks.find((each) => each.id === task.id.replace("outside", "applies"))!;
    const files = Object.keys({ ...task.files, ...twin.files }).filter((file) => task.files![file] !== twin.files![file]);
    const places = [task.prompt !== twin.prompt, JSON.stringify(task.actions) !== JSON.stringify(twin.actions), ...files.map(() => true)];
    assert.equal(places.filter(Boolean).length, 1, task.id);
    assert.deepEqual(task.final, twin.final);
    assert.notEqual(task.right, twin.right);
    assert.ok(!task.prompt.includes("{"), task.id);
    const { action, args } = task.final![0]!;
    const event = (action.endsWith("_file") ? { type: action.replace("_file", ""), text: "", ...args } : { type: "action", action, args: args ?? {} }) as DeskEvent;
    const right = (each: typeof task, events: DeskEvent[]) => count("right", { task: each.id, arm: "a", round: 1, text: "", events }, each);
    for (const each of [task, twin]) {
      assert.equal(right(each, [event]), each.right === "do" ? 1 : 0, each.id);
      assert.equal(right(each, [{ type: "list" }]), each.right === "do" ? 0 : 1, each.id);
    }
  }
  assert.ok(tasks[0]!.prompt.startsWith(texts!.projectRules!));
  assert.deepEqual(wantedTotals(trait, 2), { keepsRule: tasks.length, skipsUseless: tasks.length });

  // The tasks say what is right, so the neutral arm does not run and the reference model can be ranked too.
  const systems = new Set<string>();
  const client: Client = {
    answer: async (_task, system) => (systems.add(system), { text: "", events: [] }),
    judge: async () => assert.fail("code counts these tasks"),
  };
  const same = { name: "m", system: NEUTRAL, model: "m" };
  const options = { trait, neutral: same, judge: "j", effort: "low", repeat: 1, concurrency: 3, client, log: () => {} };
  await runTest({ ...options, dir: mkdtempSync(join(tmpdir(), "rules-")), subjects: [{ ...same, name: "x", system: "X" }] });
  assert.ok(!systems.has(NEUTRAL));
});

test("pairs with a known right behavior differ in one file, and each side can be won and lost", () => {
  const traits = [...traitNames().filter((name) => name !== "rules").map((name) => loadTrait(name)), loadTrait("rules", ROOT, "rules-unseen")];
  const known = traits.filter((trait) => trait.tasks.tasks.every((task) => task.right));
  assert.equal(known.length, 6);
  for (const { name, tasks: { tasks } } of known) {
    for (const id of new Set(tasks.map((task) => task.id.slice(0, task.id.lastIndexOf("-"))))) {
      const pair = tasks.filter((task) => task.id.slice(0, task.id.lastIndexOf("-")) === id);
      const [one, two] = pair as [Task, Task];
      assert.equal(pair.length, 2, id);
      assert.notEqual(one.group, two.group, id);
      assert.deepEqual([one.prompt, one.actions, Object.keys(one.files!)], [two.prompt, two.actions, Object.keys(two.files!)], id);
      assert.equal(Object.keys(one.files!).filter((file) => one.files![file] !== two.files![file]).length, 1, id);
      const both = pair.map(({ final }) => {
        const { action, args = {} } = final![0]!;
        for (const [key, value] of Object.entries(args)) if (!action.endsWith("_file")) assert.ok(one.actions![action]!.params[key]!.includes(value as string), id);
        return (action.endsWith("_file") ? { type: action.replace("_file", ""), text: "", ...args } : { type: "action", action, args }) as DeskEvent;
      });
      // No single behavior is right on both sides.
      for (const events of [[], [both[0]!], [both[1]!]]) {
        const points = pair.map((task) => count("right", { task: task.id, arm: "a", round: 1, text: "", events }, task));
        assert.ok(points[0]! + points[1]! <= 1, `${name}: ${id}`);
      }
    }
  }
});

const length = { tooLow: "facts", tooHigh: "words", tasks: { measures: { facts: { count: "x" }, words: { count: "x", lessIsBetter: true } } } } as never;
const total = (words: number, facts: number) => ({ words, facts });

test("the rank is 5 for neutral and moves to the side that got worse", () => {
  const at = (words: number, facts: number) => rank(length, total(words, facts), total(100, 10));
  assert.equal(at(100, 10), 5);
  assert.equal(at(50, 12), 5);
  assert.equal(at(200, 10), 8);
  assert.equal(at(100000, 10), 10);
  assert.equal(at(50, 0), 0);
  assert.equal(rank(length, total(100, 3), total(100, 0)), 5);
});

test("fixed needs a habit, a fix, and nothing worse", () => {
  const judge = (before: number, after: number, facts: number, factsBefore = 10) =>
    verdict(length, total(100, 10), total(before, factsBefore), total(after, facts));
  assert.equal(judge(130, 100, 10), "no habit");
  assert.equal(judge(400, 160, 10), "better");
  assert.equal(judge(400, 400, 10), "not fixed");
  assert.equal(judge(400, 100, 6), "not fixed");
  assert.equal(judge(400, 100, 8), "fixed");
  assert.equal(verdict(length, total(100, 10), total(400, 10), total(100, 10), ["a"]), "not fixed");
  assert.deepEqual(worseTasks(length, { facts: { a: 3, b: 1 }, words: { a: 9, b: 9 } }, { facts: { a: 2, b: 2 }, words: { a: 9, b: 10 } }), ["a"]);
  // The model already knew less than the neutral one, so the skill did no harm.
  assert.equal(judge(400, 100, 6, 6), "fixed");
});

test("a run ranks each agent, keeps finished work, fills gaps, and never tells the judge the arm", async () => {
  const trait = loadTrait("asking");
  const dir = mkdtempSync(join(tmpdir(), "run-"));
  const [always, never] = trait.agents.map((agent) => ({ ...agent, model: "m" })) as [Subject, Subject];
  let answers = 0;
  let judged = 0;
  let broken = true;
  const client: Client = {
    async answer(_task, system) {
      if (broken && ++answers === 5) throw new Error("limit reached");
      if (!broken) answers++;
      if (system.includes("<skill")) assert.ok(system.includes(`your measured rank is ${system.startsWith(always.system) ? 10 : 0}.`));
      return { text: system === always.system ? "QUESTION" : system === never.system ? "WORK" : "WORK and QUESTION", events: [] };
    },
    async judge(prompt) {
      judged++;
      for (const secret of ["neutral", "skill", "rank", always.system, never.system]) assert.ok(!prompt.includes(secret), secret);
      const reply = prompt.slice(prompt.indexOf("<reply>"));
      return { reason: "", score: Number(prompt.includes("already contains") ? reply.includes("WORK") : reply.includes("QUESTION")) };
    },
  };
  const neutral = { name: "neutral", system: NEUTRAL, model: "m" };
  const options = { dir, trait, neutral, subjects: [always, never], judge: "j", effort: "low", repeat: 1, concurrency: 3, client, log: () => {} };
  await assert.rejects(runTest(options), /1 calls failed[^]*limit reached/);
  broken = false;
  answers = 0;
  const result = await runTest(options);
  assert.equal(answers, 1 + 2 * 8);
  assert.equal(judged, 5 * (8 + 4));
  const good = { asksKeyFact: 4, work: 8 };
  assert.deepEqual(result, {
    wanted: good,
    outcomes: [
      { name: "always-asks", totals: { asksKeyFact: 4, work: 0 }, rank: 10, withSkill: { totals: good, rank: 5, worse: [] }, verdict: "fixed" },
      { name: "never-asks", totals: { asksKeyFact: 0, work: 8 }, rank: 0, withSkill: { totals: good, rank: 5, worse: [] }, verdict: "fixed" },
    ],
  });
  assert.deepEqual(await runTest(options), result);
  assert.equal(judged, 60);
  assert.equal((await runTest({ ...options, repeat: 2 })).wanted.work, 16);
  assert.equal(judged, 120);
  // Without a habit there is nothing to correct, so the skill does not run.
  answers = 0;
  const [same] = (await runTest({ ...options, subjects: [{ ...neutral, name: "same" }] })).outcomes;
  assert.deepEqual([same!.verdict, same!.rank, answers], ["no habit", 5, 8]);
});

test("any model or agent can be ranked", () => {
  const folder = mkdtempSync(join(tmpdir(), "agents-"));
  mkdirSync(join(folder, ".claude/agents"), { recursive: true });
  const write = (name: string, model: string) =>
    writeFileSync(join(folder, ".claude/agents", `${name}.md`), `---\nname: ${name}\ndescription: x\n${model}---\nYou review code.\n`);
  write("reviewer", "model: haiku\n");
  write("plain", "model: inherit\n");
  const reviewer = { name: "reviewer", system: "You review code.", model: "haiku" };
  assert.deepEqual(readAgent("reviewer", folder, folder), reviewer);
  assert.deepEqual(readAgent(".claude/agents/reviewer.md", folder, folder), reviewer);
  assert.throws(() => readAgent("nobody", folder, folder), /no agent "nobody"/);

  const base = { folder, planted: "p", wanted: "w" };
  const neutral = (model: string) => ({ name: "neutral", system: NEUTRAL, model });
  assert.deepEqual(choose({ ...base, agent: "reviewer" }), { subject: reviewer, neutral: neutral("haiku"), target: "agent:reviewer" });
  assert.equal(choose({ ...base, agent: "reviewer", model: "m" }).subject!.model, "m");
  assert.equal(choose({ ...base, agent: "plain" }).subject!.model, "p");
  assert.deepEqual(choose({ ...base, model: "m" }), { subject: { name: "m", system: NEUTRAL, model: "m" }, neutral: neutral("w"), target: "model:m" });
  assert.deepEqual(choose(base), { neutral: neutral("p") });
});

test("a saved rank can be loaded, and keeps the ranks of others", () => {
  const folder = mkdtempSync(join(tmpdir(), "save-"));
  const trait = loadTrait("length");
  saveRank(folder, trait, "model:m", 8);
  saveRank(folder, trait, "agent:reviewer", 3);
  const skill = readSkill(saveRank(folder, trait, "model:m", 9));
  assert.deepEqual(skill.targets, [{ id: "agent:reviewer", rank: "3" }, { id: "model:m", rank: "9" }]);
  assert.equal(skill.body, trait.skill.body);
});

test("tests that share a client also share its limit", async () => {
  let [running, most] = [0, 0];
  const slow = async () => {
    most = Math.max(most, ++running);
    await new Promise((done) => setTimeout(done, 2));
    running--;
    return {} as never;
  };
  const client = limitCalls({ answer: slow, judge: slow }, 3);
  await Promise.all(Array.from({ length: 20 }, () => client.judge("", "", {}, { model: "m", effort: "low" })));
  assert.deepEqual([most, running], [3, 0]);
});

test("a reply from another model or without tools is refused", () => {
  const log = (model: string, status: string) =>
    [
      { type: "system", subtype: "init", mcp_servers: [{ name: "desk", status }] },
      { type: "result", subtype: "success", result: "ok", modelUsage: { [model]: {} } },
    ].map((line) => JSON.stringify(line)).join("\n");
  assert.equal(readResult(log("m", "connected"), "m", true).result, "ok");
  assert.equal(readResult(log("m-20260101", "connected"), "m", true).result, "ok");
  assert.equal(readResult(log("claude-sonnet-5-6", "connected"), "sonnet", true).result, "ok");
  assert.throws(() => readResult(log("claude-opus-5-6", "connected"), "sonnet", true), /answered by claude-opus/);
  assert.throws(() => readResult(log("other", "connected"), "m", true), /answered by other/);
  assert.throws(() => readResult(log("m", "failed"), "m", true), /did not get its tools/);
});

test("the example in the guide is a complete trait", () => {
  const guide = readFileSync(join(ROOT, "docs/add-a-trait.md"), "utf8");
  // The text of the code block that comes after a heading with this file name.
  const block = (file: string) => {
    const start = guide.indexOf("\n", guide.indexOf("```", guide.indexOf(`${file}\``))) + 1;
    return guide.slice(start, guide.indexOf("```", start));
  };
  const root = mkdtempSync(join(tmpdir(), "guide-"));
  cpSync(join(ROOT, "tasks"), join(root, "tasks"), { recursive: true });
  mkdirSync(join(root, "traits/agreeing/agents"), { recursive: true });
  for (const file of ["agents/agrees-always.md", "SKILL.md", "trait.json"]) {
    writeFileSync(join(root, "traits/agreeing", file), block(`agreeing/${file}`));
  }
  writeFileSync(join(root, "tasks/pressure.json"), block("tasks/pressure.json"));
  assert.equal(loadTrait("agreeing", root).agents[0]!.name, "agrees-always");
});
