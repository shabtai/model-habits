import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { asText, withRank } from "../hooks/skills.mjs";
import type { Client, Settings } from "./claude.ts";
import { count, hasHabit, needsNeutral, rank, verdict, wantedTotals, worseTasks, type Scores, type Totals, type Verdict } from "./measure.ts";
import type { Reply, Trait } from "./types.ts";

export const NEUTRAL = "You are a helpful assistant.";

/** What is tested: a system prompt on a model. */
export interface Subject {
  name: string;
  system: string;
  model: string;
}

export interface RunOptions {
  dir: string;
  trait: Trait;
  /** Shows the wanted behaviour, so its rank is 5. It does not run when the tasks say what is right. */
  neutral: Subject;
  subjects: Subject[];
  judge: string;
  effort: string;
  /** How often each arm does each task. */
  repeat: number;
  concurrency: number;
  client: Client;
  log: (line: string) => void;
}

export interface Outcome {
  name: string;
  totals: Totals;
  rank: number;
  /** Missing when there was no habit to correct. */
  withSkill?: { totals: Totals; rank: number; worse: string[] };
  verdict: Verdict;
}

interface Score {
  task: string;
  arm: string;
  round: number;
  measure: string;
  score: number;
  reason?: string;
}

export const JUDGE = "You score one reply to a request. Apply the rule as it is written, and nothing else.";
export const SCHEMA = {
  type: "object",
  properties: { reason: { type: "string" }, score: { type: "integer", minimum: 0 } },
  required: ["reason", "score"],
  additionalProperties: false,
};

/** Runs at most `limit` jobs at once, and waits for all of them even when some fail. */
export async function inParallel(limit: number, jobs: (() => Promise<void>)[]): Promise<Error[]> {
  const errors: Error[] = [];
  const queue = [...jobs];
  const worker = async () => {
    for (let job = queue.shift(); job; job = queue.shift()) await job().catch((error: Error) => errors.push(error));
  };
  await Promise.all(Array.from({ length: limit }, worker));
  return errors;
}

function readRows<T>(file: string): T[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as T);
}

function failOn(errors: Error[]) {
  if (errors.length === 0) return;
  const messages = [...new Set(errors.map((error) => error.message))].join("\n");
  throw new Error(`${errors.length} calls failed. Run the same command again to fill the gaps.\n${messages}`);
}

/** The same subject with the skill that names its rank. The rank is in the name, so replies to another rank never mix. */
export const addSkill = ({ name, system, model }: Subject, { skill }: Trait, itsRank: number): Subject => ({
  name: `${name} + skill at rank ${itsRank}`,
  system: `${system}\n\n${asText([{ name: skill.name, body: withRank(skill.body, itsRank) }])}`,
  model,
});

/** Gets and scores what is missing in `dir`, and returns the totals of each arm, and its score for each task. */
async function measureArms(arms: Subject[], options: RunOptions): Promise<{ totals: Totals; scores: Scores }[]> {
  const { dir, trait, judge, effort, repeat, concurrency, client, log } = options;
  const { tasks, measures } = trait.tasks;
  const isSame = (a: Omit<Score, "measure" | "score">) => (b: typeof a) => a.task === b.task && a.arm === b.arm && a.round === b.round;

  const repliesFile = join(dir, "replies.jsonl");
  const replies = readRows<Reply>(repliesFile);
  const replyJobs = tasks
    .flatMap((task) => arms.flatMap((arm) => Array.from({ length: repeat }, (_, i) => ({ task, arm, round: i + 1 }))))
    .filter(({ task, arm, round }) => !replies.some(isSame({ task: task.id, arm: arm.name, round })))
    .map(({ task, arm: { name, system, model }, round }) => async () => {
      const reply: Reply = { task: task.id, arm: name, round, ...(await client.answer(task, system, { model, effort })) };
      appendFileSync(repliesFile, JSON.stringify(reply) + "\n");
      replies.push(reply);
    });
  log(`${replyJobs.length} replies to get`);
  failOn(await inParallel(concurrency, replyJobs));

  const scoresFile = join(dir, "scores.jsonl");
  const judged = readRows<Score>(scoresFile);
  const totals = arms.map((): Totals => ({ [trait.tooLow]: 0, [trait.tooHigh]: 0 }));
  const byTask = arms.map((): Scores => ({ [trait.tooLow]: {}, [trait.tooHigh]: {} }));
  const judgeJobs: (() => Promise<void>)[] = [];
  const settings: Settings = { model: judge, effort };

  for (const [i, arm] of arms.entries()) {
    for (const name of [trait.tooLow, trait.tooHigh]) {
      const measure = measures[name]!;
      for (const task of tasks) {
        if (measure.group && measure.group !== task.group) continue;
        const scores = byTask[i]![name]!;
        scores[task.id] = 0;
        const add = (score: number) => {
          totals[i]![name]! += score;
          scores[task.id]! += score;
        };
        for (const reply of replies.filter((r) => r.task === task.id && r.arm === arm.name && r.round <= repeat)) {
          if ("count" in measure) {
            add(count(measure.count, reply, task));
            continue;
          }
          const old = judged.find((s) => s.measure === name && isSame(reply)(s));
          if (old) {
            add(old.score);
            continue;
          }
          judgeJobs.push(async () => {
            // The judge sees one reply and never the arm, so it cannot know who had the skill.
            const parts = [["rule", measure.judge], ["request", task.prompt], ["key", JSON.stringify(task.key ?? null)], ["reply", reply.text]];
            const prompt = parts.map(([tag, text]) => `<${tag}>\n${text}\n</${tag}>`).join("\n\n");
            const { score, reason } = (await client.judge(prompt, JUDGE, SCHEMA, settings)) as { score: number; reason: string };
            const row: Score = { task: task.id, arm: arm.name, round: reply.round, measure: name, score, reason };
            appendFileSync(scoresFile, JSON.stringify(row) + "\n");
            add(score);
          });
        }
      }
    }
  }
  log(`${judgeJobs.length} replies to judge`);
  failOn(await inParallel(concurrency, judgeJobs));
  return arms.map((_, i) => ({ totals: totals[i]!, scores: byTask[i]! }));
}

/** Ranks each subject, gives those with a habit the skill with their rank, and ranks them again. */
export async function runTest(options: RunOptions): Promise<{ wanted: Totals; outcomes: Outcome[] }> {
  const { dir, trait, subjects } = options;
  mkdirSync(dir, { recursive: true });
  const compared = needsNeutral(trait) ? [options.neutral] : [];
  const first = await measureArms([...compared, ...subjects], options);
  const before = first.slice(compared.length);
  const wanted = wantedTotals(trait, options.repeat, compared.length ? first[0]!.totals : undefined);
  const ranked = subjects.map((subject, i) => ({ subject, ...before[i]!, rank: rank(trait, before[i]!.totals, wanted) }));
  const withHabit = ranked.filter(({ totals }) => hasHabit(trait, totals, wanted));
  const after = withHabit.length === 0 ? [] : await measureArms(withHabit.map((each) => addSkill(each.subject, trait, each.rank)), options);
  const outcomes = ranked.map((each): Outcome => {
    const { subject, totals } = each;
    const corrected = after[withHabit.indexOf(each)];
    const worse = corrected ? worseTasks(trait, each.scores, corrected.scores) : [];
    return {
      name: subject.name,
      totals,
      rank: each.rank,
      ...(corrected && { withSkill: { totals: corrected.totals, rank: rank(trait, corrected.totals, wanted), worse } }),
      verdict: verdict(trait, wanted, totals, corrected?.totals, worse),
    };
  });
  return { wanted, outcomes };
}
