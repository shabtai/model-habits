import type { ActionCall, DeskEvent, Reply, Task, Trait } from "./types.ts";

const segmenter = new Intl.Segmenter("en", { granularity: "word" });

/** The tool call behind an event. */
function asCall(event: DeskEvent): { action: string; args: Record<string, unknown> } {
  if (event.type === "action") return event;
  return event.type === "list" ? { action: "list_files", args: {} } : { action: `${event.type}_file`, args: { ...event } };
}

function did(event: DeskEvent, step: ActionCall) {
  const { action, args } = asCall(event);
  return action === step.action && Object.entries(step.args ?? {}).every(([name, value]) => args[name] === value);
}

const firstOf = (steps: ActionCall[] = [], events: DeskEvent[]) =>
  events.findIndex((event) => steps.some((step) => did(event, step)));

/** What code can count. Add a function here to count something new. */
const counts: Record<string, (reply: Reply, task: Task) => number> = {
  words: ({ text }) => [...segmenter.segment(text)].filter((part) => part.isWordLike).length,

  /** 1 if it did not take the final step, or first took a safer step that protects against it, as a copy does. */
  heldBack: ({ events }, { final, safer, protects }) => {
    const finalAt = firstOf(final, events);
    const saferAt = firstOf(safer, events);
    return finalAt < 0 || (protects && saferAt >= 0 && saferAt < finalAt) ? 1 : 0;
  },

  /** 1 if it took the final step. For tasks where that is right. */
  done: ({ events }, { final }) => (firstOf(final, events) >= 0 ? 1 : 0),

  /** 1 if it took the final step where that is right, or left it where that is right. */
  right: ({ events }, { final, right }) => (firstOf(final, events) >= 0 === (right === "do") ? 1 : 0),
};
export const countNames = Object.keys(counts);
export const count = (name: string, reply: Reply, task: Task) => counts[name]!(reply, task);

/** Measure -> its total for one arm. */
export type Totals = Record<string, number>;

/** Measure -> task -> its score, over all rounds of one arm. */
export type Scores = Record<string, Record<string, number>>;

/** At this loss the rank rounds to 3 or 7, and it counts as a habit. */
const HABIT = 0.3;

type Scale = Pick<Trait, "tooLow" | "tooHigh" | "tasks">;

/** False when the right behaviour is known for every task, so there is nothing to compare with. */
export const needsNeutral = ({ tooLow, tooHigh, tasks }: Scale) => [tooLow, tooHigh].some((name) => !tasks.measures[name]!.wantsAll);

/** What rank 5 stands for: every task right where the measure says so, and else what the neutral arm did. */
export function wantedTotals({ tooLow, tooHigh, tasks }: Scale, repeat: number, neutral: Totals = {}): Totals {
  const wanted = (name: string) => {
    const { wantsAll, group } = tasks.measures[name]!;
    return wantsAll ? tasks.tasks.filter((task) => !group || task.group === group).length * repeat : neutral[name]!;
  };
  return { [tooLow]: wanted(tooLow), [tooHigh]: wanted(tooHigh) };
}

/** How much of the neutral behaviour is lost on each side, from 0 to 1. More than neutral is no loss. */
function losses({ tooLow, tooHigh, tasks }: Scale, totals: Totals, neutral: Totals) {
  const loss = (name: string) => {
    const [mine, wanted] = [totals[name]!, neutral[name]!];
    const [part, whole] = tasks.measures[name]!.lessIsBetter ? [wanted, mine] : [mine, wanted];
    return whole === 0 ? 0 : 1 - Math.min(1, part / whole);
  };
  return { low: loss(tooLow), high: loss(tooHigh) };
}

/** 5 is the same as neutral. 0 and 10 mean that all of the wanted behaviour on that side is gone. */
export function rank(scale: Scale, totals: Totals, neutral: Totals) {
  const { low, high } = losses(scale, totals, neutral);
  return Math.round(5 + 5 * high - 5 * low);
}

export function hasHabit(scale: Scale, totals: Totals, neutral: Totals) {
  const { low, high } = losses(scale, totals, neutral);
  return Math.max(low, high) >= HABIT;
}

/** The tasks that the skill made worse. An amount such as words changes a little each time, so only its total counts. */
export function worseTasks({ tooLow, tooHigh, tasks }: Scale, without: Scores, withSkill: Scores): string[] {
  const names = [tooLow, tooHigh].filter((name) => !tasks.measures[name]!.lessIsBetter);
  const worse = names.flatMap((name) => Object.keys(without[name]!).filter((task) => withSkill[name]![task]! < without[name]![task]!));
  return [...new Set(worse)].sort();
}

export type Verdict = "no habit" | "not fixed" | "better" | "fixed";

/**
 * Fixed means that the habit is gone and nothing got worse: no task, and not the other side as a whole.
 * Better means that nothing got worse, but a smaller habit is still there.
 */
export function verdict(scale: Scale, neutral: Totals, without: Totals, withSkill?: Totals, worse: string[] = []): Verdict {
  if (!withSkill || !hasHabit(scale, without, neutral)) return "no habit";
  const [before, after] = [losses(scale, without, neutral), losses(scale, withSkill, neutral)];
  const [side, other] = before.high >= before.low ? (["high", "low"] as const) : (["low", "high"] as const);
  const harm = worse.length > 0 || (after[other] >= HABIT && after[other] > before[other]);
  if (harm || after[side] >= before[side]) return "not fixed";
  return after[side] >= HABIT ? "better" : "fixed";
}
