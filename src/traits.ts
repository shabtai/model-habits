import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseMarkdown, readSkill } from "../hooks/skills.mjs";
import { countNames } from "./measure.ts";
import type { TaskSet, Trait } from "./types.ts";

export const ROOT = join(import.meta.dirname, "..");
const json = (file: string) => JSON.parse(readFileSync(file, "utf8"));

export const traitNames = () => readdirSync(join(ROOT, "traits")).filter((name) => existsSync(join(ROOT, "traits", name, "trait.json"))).sort();

/** Reads one trait and fails on mistakes, before any model is called. */
export function loadTrait(name: string, root = ROOT, otherTasks?: string): Trait {
  const dir = join(root, "traits", name);
  const { tasks: own, tooLow, tooHigh } = json(join(dir, "trait.json")) as { tasks: string; tooLow: string; tooHigh: string };
  const set = otherTasks ?? own;
  const tasks = json(join(root, "tasks", `${set}.json`)) as TaskSet;
  if (new Set(tasks.tasks.map((task) => task.id)).size !== tasks.tasks.length) throw new Error(`${set}: two tasks share an id`);
  for (const [key, text] of Object.entries(tasks.texts ?? {})) {
    for (const task of tasks.tasks) task.prompt = task.prompt.replaceAll(`{${key}}`, () => text);
  }
  for (const each of [tooLow, tooHigh]) {
    const measure = tasks.measures[each];
    if (!measure) throw new Error(`${name}: ${set} has no measure "${each}"`);
    if ("count" in measure && !countNames.includes(measure.count)) throw new Error(`unknown count "${measure.count}"`);
  }
  const skill = readSkill(join(dir, "SKILL.md"));
  if (!skill.body.includes("{rank}")) throw new Error(`${name}: the text of SKILL.md must contain {rank}`);
  const agents = readdirSync(join(dir, "agents")).sort().map((file) => ({
    name: basename(file, ".md"),
    system: parseMarkdown(readFileSync(join(dir, "agents", file), "utf8"), `${name}/agents/${file}`).body as string,
  }));
  return { name, agents, skill, tasks, tooLow, tooHigh };
}
