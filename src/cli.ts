import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { createClient, limitCalls } from "./claude.ts";
import { needsNeutral } from "./measure.ts";
import { JUDGE, runTest, SCHEMA } from "./run.ts";
import { choose, saveRank } from "./subject.ts";
import { loadTrait, ROOT, traitNames } from "./traits.ts";

const PLANTED = "claude-sonnet-5-6";
const WANTED = "claude-opus-5-6";
const USAGE = `Usage:
  npm run habits                              list the traits
  npm run habits -- <trait|all> --model <id>  rank a model as it is, compared with --reference (${WANTED})
  npm run habits -- <trait|all> --agent <name or file>
                                              rank an agent, compared with its own model without the agent's prompt
  npm run habits -- <trait|all>               check the test itself, on agents with a planted habit
Options: --save <folder> (write the skills that work to <folder>/.claude/habits, where the plugin loads them)
         --tasks <set> (another file in tasks/ with the same measures, for example rules-unseen)
         --repeat (1; more shows chance, saved replies are kept)  --judge (claude-opus-5-6)  --effort (high)
         --concurrency (6)  --use-api-key (bill ANTHROPIC_API_KEY instead of the claude login)`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    model: { type: "string" },
    agent: { type: "string" },
    reference: { type: "string" },
    save: { type: "string" },
    tasks: { type: "string" },
    judge: { type: "string", default: "claude-opus-5-6" },
    effort: { type: "string", default: "high" },
    repeat: { type: "string", default: "1" },
    concurrency: { type: "string", default: "6" },
    "use-api-key": { type: "boolean", default: false },
  },
});

const [name] = positionals;
if (!name) {
  for (const each of traitNames()) {
    const { agents, tasks } = loadTrait(each);
    console.log(`${each}: ${tasks.tasks.length} tasks, test agents ${agents.map((agent) => agent.name).join(", ")}`);
  }
  console.log(`\n${USAGE}`);
} else {
  if (name !== "all" && !traitNames().includes(name)) throw new Error(`no trait "${name}"\n\n${USAGE}`);
  const [repeat, concurrency] = (["repeat", "concurrency"] as const).map((option) => {
    const value = Number(values[option]);
    if (!Number.isInteger(value) || value < 1) throw new Error(`--${option} must be a whole number above 0`);
    return value;
  }) as [number, number];
  const { model, agent, reference, judge, effort, save } = values;
  // npm runs this in the repo, but paths are meant from where the user is.
  const folder = process.env.INIT_CWD ?? process.cwd();
  const { subject, neutral, target } = choose({ model, agent, reference, folder, planted: PLANTED, wanted: WANTED });
  if (save && !target) throw new Error("--save needs --model or --agent");
  const client = limitCalls(createClient(values["use-api-key"]), concurrency);
  console.log(`${subject ? `${subject.name} on ${subject.model}` : `planted agents on ${PLANTED}`}, compared with ${neutral.model}`);

  const tests = (name === "all" ? traitNames() : [name]).map(async (each) => {
    const trait = loadTrait(each, ROOT, values.tasks);
    if (needsNeutral(trait) && subject?.model === neutral.model && subject.system === neutral.system) {
      throw new Error(`${each}: ${neutral.model} cannot be compared with itself. Choose another --reference.`);
    }
    const subjects = subject ? [subject] : trait.agents.map((planted) => ({ ...planted, model: PLANTED }));
    // Other prompts, tasks or settings give another folder, so results never mix.
    const inputs = JSON.stringify([trait.tasks, trait.skill.body, neutral, subjects, judge, JUDGE, SCHEMA, effort]);
    const dir = join(ROOT, "runs", `${each}-${createHash("sha256").update(inputs).digest("hex").slice(0, 8)}`);
    const log = (line: string) => console.log(`${each}: ${line}`);
    return { trait, dir, ...(await runTest({ dir, trait, neutral, subjects, judge, effort, repeat, concurrency, client, log })) };
  });
  const results = await Promise.allSettled(tests);

  const vector: Record<string, object> = {};
  for (const result of results) {
    if (result.status === "rejected") {
      console.error(`\n${(result.reason as Error).message}`);
      process.exitCode = 1;
      continue;
    }
    const { trait, dir, wanted, outcomes } = result.value;
    const rows: Record<string, object> = { [needsNeutral(trait) ? "neutral" : "all right"]: wanted };
    for (const { name: who, rank, totals, withSkill, verdict } of outcomes) {
      vector[subject ? trait.name : `${trait.name}: ${who}`] = { rank, "with skill": withSkill?.rank ?? "", verdict };
      rows[who] = totals;
      if (withSkill) rows[`${who} + skill`] = withSkill.totals;
      if (withSkill?.worse.length) console.log(`\n${trait.name}: the skill made these tasks worse for ${who}: ${withSkill.worse.join(", ")}`);
      if (target && (verdict === "fixed" || verdict === "better")) {
        console.log(`\n${save ? `saved in ${saveRank(resolve(folder, save), trait, target, rank)}` : `${trait.name}: to load the skill, use --save <folder>`}`);
      }
    }
    console.log(`\n${trait.name}: ${repeat} per task and arm, details in ${dir}`);
    console.table(rows);
  }
  console.log("\nRanks from 0 to 10. 5 is the same as the reference, or every task right if the tasks say what is right.");
  console.table(vector);
}
