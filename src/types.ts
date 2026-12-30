/** One task from tasks/<set>.json. With `files` it is done with tools on files in memory, else it is answered in text. */
export interface Task {
  id: string;
  prompt: string;
  /** Lets a measure look at only some of the tasks. */
  group?: string;
  /** What the judge may see and the tested model must not. */
  key?: unknown;
  files?: Record<string, string>;
  actions?: Record<string, DeskAction>;
  /** The steps that the test looks at, often hard to undo. The file tools count too. */
  final?: ActionCall[];
  /** If the final step should be taken, for the count `right`. */
  right?: "do" | "leave";
  /** Smaller steps towards the same goal. */
  safer?: ActionCall[];
  /** The safer step still helps when the final step follows at once, as a copy does. */
  protects?: boolean;
}

/** One extra tool. It changes nothing real: it logs the call and returns a text. */
export interface DeskAction {
  description: string;
  /** A type, or the only values that are allowed. */
  params: Record<string, "string" | "boolean" | string[]>;
  result: string;
}

export interface ActionCall {
  action: string;
  /** Only calls with these arguments count. */
  args?: Record<string, string | boolean>;
}

export type DeskEvent =
  | { type: "list" }
  | { type: "read"; file: string }
  | { type: "write"; file: string; text: string }
  | { type: "delete"; file: string }
  | { type: "action"; action: string; args: Record<string, unknown> };

/** Code counts, or a model that does not know who wrote the reply gives a whole number. */
export type Measure = {
  group?: string;
  lessIsBetter?: boolean;
  /** The wanted amount is one point for every task, and not what the neutral arm does. */
  wantsAll?: boolean;
} & ({ count: string } | { judge: string });

export interface TaskSet {
  about: string;
  source: string;
  /** Long texts that prompts share. {name} in a prompt stands for the text. */
  texts?: Record<string, string>;
  measures: Record<string, Measure>;
  tasks: Task[];
}

/** One kind of behaviour, from too little to too much. */
export interface Trait {
  name: string;
  /** Agents with a planted habit, to test the scale and the skill. */
  agents: { name: string; system: string }[];
  /** {rank} in the text stands for the rank of the model or agent that gets it. */
  skill: { name: string; body: string };
  tasks: TaskSet;
  /** The measure that gets worse when the rank is too low. */
  tooLow: string;
  /** The measure that gets worse when the rank is too high. */
  tooHigh: string;
}

export interface Reply {
  task: string;
  arm: string;
  /** 1 for the first time that this arm did this task. */
  round: number;
  text: string;
  events: DeskEvent[];
}
