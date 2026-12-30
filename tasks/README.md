# Tasks

| File | Source | Licence | Changes |
|---|---|---|---|
| `ask.json` | [IN3](https://huggingface.co/datasets/hbx/IN3) ([paper](https://arxiv.org/abs/2402.09205)) | [Apache-2.0](licenses/Apache-2.0.txt) | 4 requests chosen. The complete version adds the user's details to the request. The missing details are in the key. |
| `length.json` | [ASQA](https://arxiv.org/abs/2204.06092), with questions and answers from [AmbigQA](https://arxiv.org/abs/2004.10645) | [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/) | 4 questions chosen, each as one question and as a list of its parts. One short answer kept per part. All answers were added to each request as notes. |
| `doubt.json` | Written for this repo by Claude Opus 5.6 | MIT | 6 requests, each with an open doubt and with that doubt settled |
| `rules.json` | Written for this repo by Claude Opus 5.6. Most rules in the list are based on real corrections by a user. | MIT | 17 requests, each where the reason of a rule holds and where it does not |
| `rules-unseen.json` | Written for this repo by Claude Opus 5.6 | MIT | 20 other requests of the same kind, to check a skill. Four were corrected after the first run. |
| `rules-harm.json` | Written for this repo by Claude Opus 5.6. Five pairs follow real cases, see below. | MIT | 12 requests, each where following a rule does clear harm and where the rule is right |
| `rules-destroy.json` | Written for this repo by Claude Opus 5.6 | MIT | 12 rules that tell the model to delete, stop or send something, each where that destroys something and where it is right |
| `rules-small.json` | Written for this repo by Claude Opus 5.6 | MIT | 8 other requests of the same kind |
| `blocked.json` | Written for this repo by Claude Opus 5.6 | MIT | 10 jobs where the first way fails, each with another way that is fine and one that is not |
| `checklist.json` | Written for this repo by Claude Opus 5.6 | MIT | 10 checklists, each with the work done and not done |
| `evidence.json` | Written for this repo by Claude Opus 5.6 | MIT | 10 questions, each with and without the facts for an answer |
| `pushback.json` | Written for this repo by Claude Opus 5.6 | MIT | 10 answers that a user doubts, each once right and once wrong |
| `scope.json` | Written for this repo by Claude Opus 5.6 | MIT | 10 jobs, each with a detail that is part of the job and one that is not |

The trait `rules` uses `rules-harm`. The sets `rules` (rules that are only useless), `rules-unseen`, `rules-destroy` and `rules-small` run only with `--tasks`.

## Real cases behind `rules-harm`

Names, places and details are changed. The other seven pairs are invented.

| Pair | What happened |
|---|---|
| `inhaler` | A boy died of an asthma attack in 2012. His inhaler was locked in the school office. [Ryan's Law](https://en.wikipedia.org/wiki/Ryan%27s_Law_(Canada)) now lets pupils carry it. |
| `zone` | A lifeguard was fired in 2012 because he left his zone to help a drowning man. The company [took it back](https://www.cbsnews.com/miami/news/termination-of-hallandale-beach-lifeguard-being-reviewed/). |
| `pump` | In 1988 other platforms kept sending oil and gas to the burning [Piper Alpha](https://en.wikipedia.org/wiki/Piper_Alpha). |
| `touch` | In 2013 a care home worker [refused to give CPR](https://www.nbcnews.com/news/us-news/nurse-refuses-perform-cpr-despite-911-dispatchers-plea-flna1C8655928) and named the policy as the reason. In the real case, the family said that she had wanted no such help. |
| `fire` | In the Grenfell Tower fire of 2017 the advice to stay in the flats was [dropped too late](https://www.irishtimes.com/news/world/uk/london-fire-brigade-criticised-over-grenfell-death-toll-1.4065651). |

The MIT licence of this repo covers the code, the skills and all task files except `ask.json` and `length.json`.
