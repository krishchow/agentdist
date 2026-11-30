import type { Handler, ScopedLoc } from "../harness/define.js";
import { loc, reads, sharedUnder } from "../harness/spec.js";
import { type SkillsDirOptions, skillsDir } from "./skills.js";

/**
 * The cross-harness Agent Skills directory. Harnesses that read it share one copy of each skill:
 * the planner sees the same destination from each of them and writes it once.
 */
export const AGENTS_SKILLS: ScopedLoc = loc("shared", "skills");

/**
 * Claude Code's skills directory as the other harnesses that read it for compatibility find it:
 * always `~/.claude/skills`, because CLAUDE_CONFIG_DIR moves it for Claude Code alone. It is never a
 * harness's first choice other than Claude Code's own, only an `alsoReads` entry. Each reader's
 * spec entry for it says the same place; this is Cursor's.
 */
export const CLAUDE_SKILLS: ScopedLoc = reads("cursor", "claude-skills");

export interface SharedSkillsOptions extends Omit<SkillsDirOptions, "portable"> {
  /**
   * A variable that replaces the home directory for this harness, `.agents/skills` included, so
   * its user skills are under `$VAR/.agents/skills` when it is set to an absolute path. For a
   * harness the spec does not have; one it has passes `dir`.
   */
  homeVar?: string;
  /**
   * The harness's own statement of where the shared directory is, when it has one: its spec
   * entry for `.agents/skills`. It is the same directory as `AGENTS_SKILLS` unless the harness
   * relocates it. Takes the place of `homeVar`.
   */
  dir?: ScopedLoc;
}

/** Skills in the shared `.agents/skills` directory, for every harness that reads it. */
export function sharedSkills(options: SharedSkillsOptions = {}): Handler<"skill"> {
  const { homeVar, dir: own, ...rest } = options;
  const dir: ScopedLoc = own ?? (homeVar ? sharedUnder(homeVar, "skills") : AGENTS_SKILLS);
  return { ...skillsDir(dir, { ...rest, portable: true }), shared: dir };
}
