import type { NodeKind, NodeOf, Package } from "../ir/nodes.js";
import type { Ref } from "../ir/refs.js";
import type { Op } from "../ops/types.js";
import type { Scope } from "../schema/manifest.js";

/** Everything about the machine a plan depends on, injected so planning is a pure function. */
export interface Env {
  home: string;
  /** Root of the repository a `local` install targets. */
  projectRoot: string;
  vars: Record<string, string | undefined>;
  platform: NodeJS.Platform;
}

export interface LocCtx {
  env: Env;
  /** The harness's own config directory at the scope being planned. */
  configRoot: string;
}

/** A location, resolved against the environment at plan time. */
export type Loc = (ctx: LocCtx) => string;

/** A location per scope. A missing scope means the harness has no such surface there. */
export type ScopedLoc = Partial<Record<Scope, Loc>>;

/**
 * How a harness spells the things package content refers to symbolically. Rendering references is
 * the only content rewriting the engine does, so a dialect is small.
 */
export interface Dialect {
  /** An MCP tool, as the model must name it: `mcp__server__tool` in Claude Code. */
  toolRef(server: string, tool: string): string;
  skillRef(name: string): string;
  agentRef(name: string): string;
  commandRef(name: string): string;
  /**
   * Canonical built-in tool name to this harness's name, used for tool grants in frontmatter.
   * `null` means the harness has no equivalent and the grant is dropped with a warning.
   */
  tools: Record<string, string | null>;
  /** An MCP grant in a tool list. `tool` is `*` for the whole server. */
  mcpGrant(server: string, tool: string): string | null;
  /**
   * The harness has no per-subagent tool list at all, so dropped grants are reported once per
   * subagent instead of once per grant.
   */
  quietGrants?: boolean;
}

export interface PlanCtx extends LocCtx {
  pkg: Package;
  scope: Scope;
  harness: HarnessDef;
  /** Every harness this install plans for at this scope, this one included. */
  harnesses: HarnessDef[];
  /** The name an artifact is installed under, after namespacing. */
  installed(name: string): string;
  /** Resolve symbolic references in `text`. `skillDir` is the absolute directory of the skill it belongs to. */
  render(text: string, skillDir?: string): string;
  renderRef(ref: Ref, skillDir?: string): string;
  /** A path as content should spell it: `~/…` under home, repo-relative in a project. */
  displayPath(abs: string): string;
  /** The same context rendering references in another dialect. */
  withDialect(dialect: Dialect): PlanCtx;
  warn(message: string): void;
}

export interface Skip {
  skip: string;
}

export interface Handler<K extends NodeKind> {
  /** Why the harness cannot take this kind at all. Shown to the user, never silently dropped. */
  unsupported?: string;
  /**
   * Skills only: the cross-harness directory the handler puts skills in, per scope. Other
   * harnesses read it too, so what goes there shows up in each of them.
   */
  shared?: ScopedLoc;
  /** Commands only: a command is installed as a skill, not in a command format of the harness's own. */
  asSkill?: boolean;
  plan(node: NodeOf<K>, ctx: PlanCtx): Op[] | Skip;
}

/** The harness has slash commands of its own, which a command is installed as. */
export function hasOwnCommands(harness: HarnessDef): boolean {
  const { unsupported, asSkill } = harness.kinds.command;
  return !unsupported && !asSkill;
}

export function unsupported<K extends NodeKind>(reason: string): Handler<K> {
  return { unsupported: reason, plan: () => ({ skip: reason }) };
}

/** A different handler per scope, for a harness whose two scopes do not work the same way. */
export function byScope<K extends NodeKind>(handlers: Record<Scope, Handler<K>>): Handler<K> {
  const { user, local } = handlers;
  return {
    // Each scope's shared directory is the one its own handler uses. A mark that is not per scope
    // holds only if it holds at both.
    shared: { user: user.shared?.user, local: local.shared?.local },
    asSkill: user.asSkill && local.asSkill,
    plan: (node, ctx) => handlers[ctx.scope].plan(node, ctx),
  };
}

/**
 * A harness is a config home, a dialect, and one handler per node kind. The handlers come from the
 * shared surfaces in `src/surfaces`, so a harness file is mostly a statement of where things go.
 */
export interface HarnessDef {
  id: string;
  label: string;
  /** The harness's config directory at each scope. `local` is relative to the project root. */
  configRoot: { user: (env: Env) => string; local: string };
  /** Whether the harness looks installed on this machine, used only to preselect it in prompts. */
  detect(env: Env): boolean;
  dialect: Dialect;
  /**
   * The harness runs a skill under another name than a command (`/skill:name`, not `/name`), so a
   * skill in a directory it reads does not stand in for its own command of that name.
   */
  skillsApart?: boolean;
  /**
   * Skills directories of other harnesses that this one loads a skill from as readily as from its
   * own, with no telling which copy it takes. A harness installed alongside that writes there
   * writes in the portable dialect, so either copy reads right in both.
   */
  loadsSkillsFrom?: ScopedLoc[];
  kinds: { [K in NodeKind]: Handler<K> };
  /**
   * How content should spell an absolute path, when the default (`~/…` or repo-relative) is wrong
   * because the harness relocates the files, as a plugin cache does.
   */
  showPath?: (abs: string, env: Env) => string;
  /**
   * Kinds that must not be installed on this machine yet, though the harness takes them: what the
   * user has to do first, or undefined to go ahead. Said as a warning, and the kind is skipped.
   */
  wait?: Partial<Record<NodeKind, (ctx: PlanCtx) => string | undefined>>;
  /**
   * What the user has to do, or should know, once something is installed: a one-time approval the
   * harness asks for, or a limit on where it loads an artifact. Said after the install.
   */
  notes?: Note[];
  /**
   * What the user should know after an uninstall that had config entries of this harness to remove:
   * something the harness changed itself, which the install record does not cover.
   */
  afterConfigRemoved?: (at: { env: Env; scope: Scope }) => string | undefined;
  /** The documentation each path and shape in this file was checked against. */
  sources: string[];
}

/** A next step for the user, said when the install put something of `kinds` at `scope`. */
export interface Note {
  /** Omit to say it whatever was installed. */
  kinds?: NodeKind[];
  /** Omit for both scopes. */
  scope?: Scope;
  text: string;
}

export function defineHarness(def: HarnessDef): HarnessDef {
  return def;
}
