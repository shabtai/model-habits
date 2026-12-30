// Reads skills and decides who gets them. Plain JavaScript without packages, because it also runs inside the plugin.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Splits a markdown file into its header fields and its text. Header values are plain one-line strings. */
export function parseMarkdown(text, file = "file") {
  const lines = text.split("\n").map((line) => line.trimEnd());
  const end = lines.indexOf("---", 1);
  if (lines[0] !== "---" || end < 0) throw new Error(`${file} must start with a header between two "---" lines`);
  const fields = {};
  for (const line of lines.slice(1, end)) {
    const colon = line.indexOf(":");
    if (colon > 0) fields[line.slice(0, colon).trim()] = line.slice(colon + 1).trim();
  }
  return { fields, body: lines.slice(end + 1).join("\n").trim() };
}

const RANK = "{rank}";
const RANKS = Array.from({ length: 11 }, (_, i) => String(i));
export const withRank = (body, rank) => body.replaceAll(RANK, rank);

/** Throws when a skill does not say who it is for, so no skill can end up loaded for everyone. */
export function readSkill(file) {
  const { fields, body } = parseMarkdown(readFileSync(file, "utf8"), file);
  const targets = (fields["loads-for"] ?? "").split(",").map((t) => t.trim()).filter(Boolean).map((target) => {
    const [id, rank] = target.split("=").map((part) => part.trim());
    return { id, rank };
  });
  const kinds = ["model:", "agent:"];
  const valid = ({ id }) => kinds.some((kind) => id.startsWith(kind) && id.length > kind.length);
  if (targets.length === 0 || !targets.every(valid)) {
    throw new Error(`${file}: "loads-for" must list targets such as "model:claude-sonnet-5-6" or "agent:reviewer"`);
  }
  if (!fields.name || !body) throw new Error(`${file} needs a name and a text`);
  if (body.includes(RANK) && !targets.every(({ rank }) => RANKS.includes(rank))) {
    throw new Error(`${file}: its text uses ${RANK}, so each target in "loads-for" needs a rank from 0 to 10, such as "agent:reviewer=8"`);
  }
  return { name: fields.name, targets, body };
}

/**
 * Reads <folder>/<name>/SKILL.md. A broken skill is reported and skipped, so it cannot stop the others.
 * @param {string} folder
 * @param {(problem: string) => void} report
 */
export function readSkills(folder, report) {
  if (!existsSync(folder)) return [];
  const skills = [];
  for (const name of readdirSync(folder).sort()) {
    const file = join(folder, name, "SKILL.md");
    if (!existsSync(file)) continue;
    try {
      skills.push(readSkill(file));
    } catch (error) {
      report(error.message);
    }
  }
  return skills;
}

const isDate = (text) => text.length === 8 && [...text].every((c) => c >= "0" && c <= "9");

/** "claude-x-1" also fits "claude-x-1[1m]" and "claude-x-1-20260101", but never "claude-x-1-5". */
export function sameModel(wanted, actual) {
  const base = actual.split("[")[0];
  return base === wanted || (base.startsWith(`${wanted}-`) && isDate(base.slice(wanted.length + 1)));
}

/** The skills for this model or agent, each with the rank of its target. The rank of an agent goes before that of its model. */
export function skillsFor(skills, { model, agent }) {
  return skills.flatMap(({ name, targets, body }) => {
    const target =
      targets.find(({ id }) => id === `agent:${agent}`) ??
      targets.find(({ id }) => id.startsWith("model:") && !!model && sameModel(id.slice("model:".length), model));
    return target ? [{ name, body: withRank(body, target.rank) }] : [];
  });
}

export const asText = (skills) => skills.map(({ name, body }) => `<skill name="${name}">\n${body}\n</skill>`).join("\n\n");
