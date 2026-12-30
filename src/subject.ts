import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { parseMarkdown, readSkill } from "../hooks/skills.mjs";
import { NEUTRAL, type Subject } from "./run.ts";
import type { Trait } from "./types.ts";

/** Reads a Claude Code agent: a file, or a name in .claude/agents of the project or the home folder. */
export function readAgent(nameOrFile: string, folder: string, home = homedir()): { name: string; system: string; model?: string } {
  const places = [resolve(folder, nameOrFile), ...[folder, home].map((root) => join(root, ".claude/agents", `${nameOrFile}.md`))];
  const file = places.find((place) => place.endsWith(".md") && existsSync(place));
  if (!file) throw new Error(`no agent "${nameOrFile}". Looked for:\n${places.join("\n")}`);
  const { fields, body } = parseMarkdown(readFileSync(file, "utf8"), file) as { fields: Record<string, string>; body: string };
  if (!body) throw new Error(`${file} has no prompt`);
  const model = fields.model && fields.model !== "inherit" ? { model: fields.model } : {};
  return { name: fields.name || basename(file, ".md"), system: body, ...model };
}

export interface Choice {
  /** The subjects are the planted agents of each trait when there is neither a model nor an agent. */
  subject?: Subject;
  neutral: Subject;
  /** What goes into "loads-for", without the rank. */
  target?: string;
}

/** An agent is compared with its own model without the agent's prompt, and a model with the reference model. */
export function choose(options: { model?: string; agent?: string; reference?: string; folder: string; planted: string; wanted: string }): Choice {
  const { folder, planted, wanted } = options;
  const neutral = (model: string): Subject => ({ name: "neutral", system: NEUTRAL, model });
  if (options.agent) {
    const agent = readAgent(options.agent, folder);
    const model = options.model ?? agent.model ?? planted;
    return { subject: { ...agent, model }, neutral: neutral(options.reference ?? model), target: `agent:${agent.name}` };
  }
  if (options.model) {
    const reference = options.reference ?? wanted;
    return { subject: { name: options.model, system: NEUTRAL, model: options.model }, neutral: neutral(reference), target: `model:${options.model}` };
  }
  return { neutral: neutral(options.reference ?? planted) };
}

/** Writes the skill of a trait to .claude/habits in a folder, where the plugin finds it. Ranks of others stay. */
export function saveRank(folder: string, { name, skill }: Trait, target: string, rank: number): string {
  const file = join(folder, ".claude/habits", name, "SKILL.md");
  const old: { id: string; rank?: string }[] = existsSync(file) ? readSkill(file).targets : [];
  const targets = [...old.filter(({ id }) => id !== target), { id: target, rank }];
  const list = targets.map((each) => `${each.id}=${each.rank}`).join(", ");
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, `---\nname: ${skill.name}\ndescription: Shows a model its measured rank.\nloads-for: ${list}\n---\n${skill.body}\n`);
  return file;
}
