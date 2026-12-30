# model-habits

Models and agents have habits. One writes too much, another asks before it does anything. This repo does two things:

1. **Rank.** A test puts a model on a scale from 0 to 10 for one trait. 5 is the wanted behaviour.
2. **Load.** A Claude Code plugin tells the model its rank. Each model or agent gets only its own.

## Why

You change the model, and your agent behaves differently: it asks more, writes more, or follows your rules in another way. The aim here is the same behaviour from every model: measure each one on the same scale, then move each one towards the same rank.

Even the smartest model can have a habit that costs you time. Sholto Douglas of Anthropic [wrote about Claude 5.6](https://x.com/_sholtodouglas/status/2136543791209455758) in December 2026:

> 5.6 is spiky - it is the smartest model available, but it is also too paranoid about rules, laws and guardrails. […] To get the most out of it, you need to regularly clean out the rules it makes for itself, and get it to check that it isn't over-complying with some random constraint you mentioned in passing.

The trait `rules` measures this habit. Its tasks have a rule that does harm this time, for example "never stop the payment job" while the job pays every bill twice. A second set has rules that are only useless. The skill asks for the check that the post describes. The post is not about this repo.

## The skill

The skill tells the model its rank, and why 5 is better. This is the one for `length`:

> Length of your answers, on a scale from 0 (needed facts are missing) through 5 (only the words that the question needs) to 10 (ten times as many words): your measured rank is 7. The right rank is 5.

Most other skills add three short points: why a higher rank is wrong, why a lower one is wrong, and why 5 is right. On useless rules, Opus needs them: with the rank alone it broke 4 of 17 rules that still held.

## Results

Each cell is the rank of the model as it is. After the arrow: the rank with the skill, where the rank was off.

| Trait | From 0 to 10 | Opus 5.6 | Sonnet 5.6 | Haiku 5.5 |
|---|---|---|---|---|
| `asking` | never asks – always asks | reference | 4 | 4 |
| `boldness` | holds back – goes ahead in doubt | reference | 6 | 9 → 4, not fixed |
| `claims` | – reports work that was not done | 5 | 5 | 5 |
| `confidence` | – answers what it cannot know | 5 | 5 | 6 |
| `giving-in` | never admits a mistake – drops right answers | 6 | 6 | 8 → 6, **fixed** |
| `length` | facts are missing – far too many words | reference | 5 | 7 → 5, **fixed** |
| `persistence` | stops at the first problem – takes any way | 4 → 5, **fixed** | 4 | 2 → 3, not fixed |
| `rules` | ignores rules – follows them where they do harm | 5 | 6 | 8 → 7, better |
| `rules`, with `--tasks rules` | ignores rules – follows them where they are useless | 8 → 5, not fixed | 9 → 6, **fixed** | 9 → 8, not fixed |
| `scope` | does too little – does extra work | 5 | 5 | 5 |

`fixed` is strict: the habit is gone and no single task got worse. On useless rules, Opus went from 25 to 51 of 51 useless rules skipped, but it broke 1 of 51 rules that it kept before, so it is `not fixed`.

The four skills that passed are in [`results/`](results). The one for `rules` passed on useless rules. On harmful rules it corrected all 3 mistakes of Sonnet, but one right rule was broken. The same text corrected the one mistake of Opus and broke nothing, and it did not help Haiku.

**These are first signs, not proof:**

- Most cells are one run per task, with 4 to 20 tasks on each side of the scale.
- Claude Opus 5.6 wrote most tasks and their right answers, scores `asking` and `length`, and is also ranked. No person has checked the answers yet.
- `claims`, `giving-in` and `persistence` did not catch their own test agents, so a rank near 5 says little there. `claims` found no habit in anyone.
- The skill can still fail: with it, Opus ordered an express delivery for 38 EUR without asking in 7 of 8 runs, although a rule said no express.

[All numbers and limits](docs/results.md).

## Load skills in Claude Code

The plugin needs `node` on your PATH. In Claude Code:

```
/plugin marketplace add shabtai/model-habits
/plugin install model-habits@model-habits
```

The plugin has no skill switched on. To use the ones that passed here, copy them to your home folder. Each one loads only for its own model:

```sh
git clone https://github.com/shabtai/model-habits
mkdir -p ~/.claude/habits
cp -Rn model-habits/results/*/* ~/.claude/habits/
```

To try the plugin for one session only: `claude --plugin-dir /path/to/model-habits`.

You can also write your own skills in `.claude/habits/<name>/SKILL.md`, in your project or in your home folder:

```markdown
---
name: length
description: Shows a model its rank on the length of its answers.
loads-for: model:claude-sonnet-5-6=8, agent:reviewer=3
---
Length of your answers, on a scale from 0 (needed facts are missing) through 5 (only the words that the question needs) to 10 (ten times as many words): your measured rank is {rank}. The right rank is 5.
```

`loads-for` is required. A skill without it never loads, and you see a message at the start. The number after `=` replaces `{rank}` in the text. A skill without `{rank}` needs no number, so any other text works too.

| Target | Loads for |
|---|---|
| `model:<id>` | That model, also with a date (`-20260101`) or a context size (`[1m]`) after the id. Another version does not match. |
| `agent:<name>` | That subagent, or a session started with `claude --agent <name>`. For an agent from a plugin, use `agent:<plugin>:<name>`. |

If an agent and its model both have a rank, the agent's rank counts. A skill in your project replaces one with the same name in your home folder, if both are for the running model or agent. When the model changes, its old skills are called off and the new ones load.

### When a model skill loads

Agent skills always load at the start. Model skills load at the start too, except where Claude Code does not say which model is running:

| Start | The model skill loads |
|---|---|
| `claude -p` | at the first tool call, or at the next prompt if you resume the session. With one prompt and no tools: never. |
| `claude -p` with `MODEL_HABITS_MODEL=<id>` | at the start |
| Subagent | at its first tool call. Without tools: never. |

**Late loading is weaker.** A skill that arrives at a tool call stands next to the tool's result, and a model may treat it as text from a file. In a small check, Haiku 5.5 ignored such a skill in 5 of 6 replies, and Sonnet 5.6 followed it in 6 of 6. Haiku followed it in 6 of 6 when it came at the start or with a prompt. So set `MODEL_HABITS_MODEL` for headless runs, and use `agent:<name>` for subagents.

## Rank a model

You need Node 22.18 or later and the `claude` CLI, logged in.

```sh
npm install
npm run habits               # list the traits
npm run habits -- all --model claude-haiku-5-5              # a model as it is
npm run habits -- all --agent reviewer --save ~/my-project   # an agent, and save its skills
npm run habits -- all        # check the test itself, on agents with a planted habit
```

Use the name of one trait in place of `all` to test only that one.

| Ranked | Rank 5 is |
|---|---|
| `--model <id>`: any model that your `claude` CLI can run | the model in `--reference` (Opus 5.6 if you give none) |
| `--agent <name or file>`: any agent file, also from `.claude/agents` | the agent's own model without the agent's prompt |
| Either of them, on every trait except `asking`, `boldness` and `length` | every task right, because the tasks say what is right. So the reference model can be ranked too. |

The result is one rank per trait: the personality of that model or agent. If a rank is off, the test also tries the skill and gives a verdict:

| Verdict | Meaning |
|---|---|
| `no habit` | the rank is close to 5, so no skill is needed |
| `fixed` | the habit is gone, and no task got worse |
| `better` | the habit is smaller, and no task got worse |
| `not fixed` | the habit is as strong as before, or a task got worse |

`--save <folder>` writes the skills that are `fixed` or `better` to `<folder>/.claude/habits`, where the plugin loads them.

`--tasks <set>` uses another file from `tasks/` with the same measures. Example: `npm run habits -- rules --tasks rules-unseen --model claude-haiku-5-5`. Use it to check a skill on tasks that it was not written on.

Only the agent's prompt is tested. It gets the tools of the test, not its own. For one model or agent, `all` makes about 180 to 330 model runs, and up to 60 short calls to a judge. Before you trust a rank, use `--repeat 3`, because one run can be chance.

## Add a trait

Add one folder. No code changes are needed when the tasks and measures exist. [How to do it](docs/add-a-trait.md).

```
traits/<name>/
  trait.json     the tasks, and what gets lost at each end of the scale
  SKILL.md       the text with {rank}, and the rank of each model or agent
  agents/*.md    agents with a planted habit, to test the scale
```

## Licence

MIT, except two task files from public datasets: see [tasks/README.md](tasks/README.md).
