import { existsSync } from "node:fs";
import { isAbsolute, join, normalize } from "node:path";
import {
  loadSpec,
  type PathEntry,
  type RefEntry,
  resolvePaths,
  resolveRoot,
  type Section,
  type Spec,
  type Env as SpecEnv,
  type Harness as SpecHarness,
  type Scope as SpecScope,
} from "agent-spec";
import type { ConfigFormat } from "../ops/types.js";
import { SCOPES, type Scope } from "../schema/manifest.js";
import type { HooksConfigOptions } from "../surfaces/hooks.js";
import type { McpConfigOptions } from "../surfaces/mcp.js";
import type { Env, HarnessDef, Loc, ScopedLoc } from "./define.js";

/**
 * Where harnesses keep their files comes from the agent-spec package: one declarative file per
 * harness, with its own resolver. This is the only module that imports it. A harness file names
 * the spec entries it installs into and gets back the engine's own types, so nothing about the
 * spec reaches a handler, the planner, or the published type declarations.
 *
 * The spec is compiled into `dist` (see tsup.config.ts); nothing is read from disk at run time.
 *
 * Every function here checks what it is asked for when it is called, which for a harness file is
 * when the module loads. An unknown harness or entry, or an entry that is not something to install
 * into, throws there. There is no fallback path.
 *
 * The spec's resolver works on POSIX paths and is the same on every machine. The paths the engine
 * plans with are the machine's own, so the resolver is never given a real directory: it gets a
 * stand-in for each (see `machineOf`), and what it returns is put back together with `node:path`.
 * That is what keeps a relocation variable such as `D:\cfg` working on Windows, and every path in
 * one separator.
 */

const spec = loadSpec();

/** The version of the spec data compiled into this build. */
export const SPEC_VERSION: string = spec.specVersion;

/** The engine's scope names, as the spec calls them. */
const SPEC_SCOPE: Record<Scope, SpecScope> = { user: "user", local: "project" };

/** The root every harness's own files are under. */
const CONFIG_ROOT = "config";

const CONFIG_FORMATS: readonly string[] = ["json", "jsonc", "toml", "yaml"] satisfies ConfigFormat[];

/** The kinds of section a config file can hold that the engine registers things in. */
type SectionKind = "mcp" | "hook";

interface Used {
  harness: string;
  pathId: string;
}
const used: Used[] = [];

function use(harness: string, pathId: string): void {
  if (!used.some((u) => u.harness === harness && u.pathId === pathId)) used.push({ harness, pathId });
}

/**
 * Every spec entry a harness definition loaded so far installs into, as `{ harness, pathId }` with
 * the entry's full id (`skills.user`).
 */
export function usedSpecPaths(): ReadonlyArray<{ harness: string; pathId: string }> {
  return used.map((u) => ({ ...u }));
}

function harnessOf(id: string): SpecHarness {
  const harness = Object.hasOwn(spec.harnesses, id) ? spec.harnesses[id] : undefined;
  if (!harness) throw new Error(`agent-spec ${SPEC_VERSION} has no harness "${id}"`);
  return harness;
}

/**
 * Stand-ins for the machine's directories, as the resolver sees them: each is one absolute POSIX
 * segment. No real path has a NUL in it, so a stand-in is never mistaken for one.
 */
const HOME = "/\0home";
const PROJECT = "/\0project";
const OWN_ROOT = "/\0root";
/** The variable a harness's config root is read from when the caller says where the root is. */
const OWN_ROOT_VAR = "\0root";

interface Machine {
  /** The environment as the spec's resolver is given it. */
  env: SpecEnv;
  /** A path the resolver returned, as a path on this machine. */
  host(path: string): string;
}

/**
 * `env` for the spec's resolver. The resolver decides which candidate applies and what is under
 * it; the directories themselves stay out of it, so their syntax is the machine's and not POSIX:
 *
 * - a variable relocates something when it is set, not empty and absolute by `node:path`'s rule,
 *   the one rule `fromEnv` in `locations.ts` states;
 * - a location that is exactly a variable's value is that value as the user wrote it;
 * - anything under a directory is joined to it by `node:path`.
 *
 * `configRoot`, when given, is where the harness's own config directory is: see `rehomed`.
 */
function machineOf(env: Env, configRoot?: string): Machine {
  const real = new Map<string, string>([
    [HOME, env.home],
    [PROJECT, env.projectRoot],
  ]);
  const vars: Record<string, string> = {};
  for (const [name, value] of Object.entries(env.vars)) {
    if (!value || !isAbsolute(value)) continue;
    const standIn = `/\0var${real.size}`;
    real.set(standIn, value);
    vars[name] = standIn;
  }
  if (configRoot !== undefined) {
    real.set(OWN_ROOT, configRoot);
    vars[OWN_ROOT_VAR] = OWN_ROOT;
  }
  const host = (path: string): string => {
    const end = path.indexOf("/", 1);
    const base = real.get(end < 0 ? path : path.slice(0, end));
    // Not under anything of this machine's: a fixed system path.
    if (base === undefined) return normalize(path);
    return end < 0 ? base : join(base, path.slice(end + 1));
  };
  return {
    env: {
      home: HOME,
      projectRoot: PROJECT,
      vars,
      // The spec knows three platforms; any other Unix keeps its files where Linux does.
      platform: env.platform === "darwin" || env.platform === "win32" ? env.platform : "linux",
      exists: (path) => existsSync(host(path)),
    },
    host,
  };
}

const rehomedSpecs = new Map<string, Spec>();

/**
 * The spec with one harness's config root at one scope taken from the caller instead of worked
 * out: whatever the spec puts under that root is then under `LocCtx.configRoot`. For a built-in
 * harness the two are the same directory, since its `configRoot` is the spec's root (`specRoot`).
 * They differ for a harness defined from a built-in one with a config directory of its own, whose
 * files must follow it. What the spec keeps elsewhere (`~/.claude.json`, `.agents/skills`, a
 * repository's `.mcp.json`) is not under the root and does not move.
 */
function rehomed(harness: string, scope: Scope): Spec {
  const key = `${harness} ${scope}`;
  let out = rehomedSpecs.get(key);
  if (!out) {
    const def = harnessOf(harness);
    const root = def.roots?.[CONFIG_ROOT];
    out = !root?.[SPEC_SCOPE[scope]]
      ? spec
      : {
          ...spec,
          harnesses: {
            ...spec.harnesses,
            [harness]: {
              ...def,
              roots: {
                ...def.roots,
                [CONFIG_ROOT]: { ...root, [SPEC_SCOPE[scope]]: [{ env: OWN_ROOT_VAR }] },
              },
            },
          },
        };
    rehomedSpecs.set(key, out);
  }
  return out;
}

/** One entry's path in a spec, on the machine. */
function pathOf(from: Spec, harness: string, id: string, scope: Scope, machine: Machine, env: Env): string {
  const resolved = resolvePaths(from, harness, machine.env, {
    scope: SPEC_SCOPE[scope],
    minConfidence: "unverified",
    includeDeprecated: true,
  }).find((p) => p.id === id);
  if (!resolved) throw new Error(`agent-spec entry ${harness}#${id} has no location on ${env.platform}`);
  return machine.host(resolved.path);
}

/** What a spec entry is, with a ref's inherited fields filled in from the entry it points at. */
interface Target {
  harness: string;
  id: string;
  scope: Scope;
  entry: PathEntry | RefEntry;
  /** The entry itself, or for a ref the entry that owns the location. */
  owner: PathEntry;
  /** The owner's sections. A ref inherits them without their `install`. */
  sections: Section[];
}

function isRef(entry: PathEntry | RefEntry): entry is RefEntry {
  return typeof (entry as RefEntry).ref === "string";
}

function targetOf(harness: string, id: string, scope: Scope): Target | undefined {
  const entry = harnessOf(harness).paths.find((p) => p.id === id);
  if (!entry) return undefined;
  const at = `agent-spec entry ${harness}#${id}`;
  let owner: PathEntry;
  let sections: Section[];
  if (isRef(entry)) {
    const [otherHarness, otherId, ...rest] = entry.ref.split("#");
    const other =
      otherHarness && otherId && rest.length === 0 && Object.hasOwn(spec.harnesses, otherHarness)
        ? spec.harnesses[otherHarness]?.paths.find((p) => p.id === otherId)
        : undefined;
    if (!other || isRef(other)) throw new Error(`${at} refers to "${entry.ref}", which is not an entry`);
    owner = other;
    sections = (other.sections ?? []).map(({ install: _, ...section }) => section);
  } else {
    owner = entry;
    sections = entry.sections ?? [];
  }
  if (owner.scope !== SPEC_SCOPE[scope]) {
    throw new Error(`${at} is a ${owner.scope}-scope location, not a ${SPEC_SCOPE[scope]}-scope one`);
  }
  if (owner.class !== "authored" && owner.class !== "config") {
    throw new Error(`${at} is ${owner.class} data, which nothing is installed into`);
  }
  return { harness, id, scope, entry, owner, sections };
}

/**
 * The entries `pathId` names. `skills` is `skills.user` and `skills.project`, and both must exist:
 * an entry the spec stops having at one scope is an error where it is named, not a kind the
 * harness quietly no longer takes there. A harness that has the entry at one scope only names it
 * in full (`shared-skills.project`), which is that one entry at its own scope.
 */
function targetsOf(harness: string, pathId: string): Target[] {
  const def = harnessOf(harness);
  for (const scope of SCOPES) {
    if (pathId.endsWith(`.${SPEC_SCOPE[scope]}`) && def.paths.some((p) => p.id === pathId)) {
      return [targetOf(harness, pathId, scope)!];
    }
  }
  const ids = SCOPES.map((scope) => `${pathId}.${SPEC_SCOPE[scope]}`);
  const found = SCOPES.flatMap((scope) => targetOf(harness, `${pathId}.${SPEC_SCOPE[scope]}`, scope) ?? []);
  if (found.length === 0) {
    throw new Error(
      `agent-spec ${SPEC_VERSION} has no entry "${pathId}" for harness "${harness}" (looked for ${ids.join(" and ")})`,
    );
  }
  if (found.length < SCOPES.length) {
    const missing = ids.filter((id) => !found.some((target) => target.id === id));
    throw new Error(
      `agent-spec ${SPEC_VERSION} has no entry "${missing.join('", "')}" for harness "${harness}": "${pathId}" names an entry at each scope (to use one scope alone, name "${found[0]!.id}")`,
    );
  }
  return found;
}

/**
 * The entry's location. The spec's resolver does all of it; this only finds the entry, and says
 * where the harness's own config directory is: `LocCtx.configRoot`.
 */
function locOf(target: Target): Loc {
  const { harness, id, scope } = target;
  return ({ env, configRoot }) =>
    pathOf(rehomed(harness, scope), harness, id, scope, machineOf(env, configRoot), env);
}

/**
 * A harness's config directory and the "is it installed" test, from the spec's `config` root. The
 * user directory follows the harness's relocation variables; the project one is a fixed name.
 */
export function specRoot(id: string): Pick<HarnessDef, "configRoot" | "detect"> {
  const roots = harnessOf(id).roots?.[CONFIG_ROOT];
  if (!roots?.user?.length) throw new Error(`agent-spec harness "${id}" has no user ${CONFIG_ROOT} root`);
  const project = roots.project;
  const local = project?.length === 1 && project[0]?.base === "project" ? project[0].path : undefined;
  if (!local || local.startsWith("/") || local.split("/").includes("..")) {
    throw new Error(
      `agent-spec harness "${id}" has no project ${CONFIG_ROOT} root that is one fixed directory in the repository`,
    );
  }
  const user = (env: Env): string => {
    const machine = machineOf(env);
    const root = resolveRoot(spec, id, CONFIG_ROOT, "user", machine.env);
    if (!root)
      throw new Error(`agent-spec harness "${id}" has no user ${CONFIG_ROOT} root on ${env.platform}`);
    return machine.host(root);
  };
  return { configRoot: { user, local }, detect: (env) => existsSync(user(env)) };
}

/**
 * The directory a harness reads one kind of artifact from, per scope, by the id of its spec entry.
 * `loc("claude", "skills")` is `claude#skills.user` and `claude#skills.project`; a full id gives
 * that scope alone. The entry must be one the spec marks as an install target, except in the
 * cross-harness `shared` pseudo-harness, whose directories are install targets only for the
 * harnesses that say so.
 */
export function loc(harness: string, pathId: string): ScopedLoc {
  const pseudo = harnessOf(harness).pseudo === true;
  const out: ScopedLoc = {};
  for (const target of targetsOf(harness, pathId)) {
    const at = `agent-spec entry ${harness}#${target.id}`;
    if (target.owner.shape === "file") {
      throw new Error(`${at} is a single file; name it with mcpTarget or hookTarget`);
    }
    if (!pseudo && !target.entry.install) throw new Error(`${at} is not an install target`);
    use(harness, target.id);
    out[target.scope] = locOf(target);
  }
  return out;
}

/**
 * A location a harness also reads the same kind of thing from, without installing into it: another
 * harness's directory it loads for compatibility. `reads("cursor", "claude-skills")` is where
 * Cursor looks for Claude Code's skills, which is the reader's statement and not the owner's: it
 * does not move when the owner's relocation variable does. Nothing is installed through this.
 */
export function reads(harness: string, pathId: string): ScopedLoc {
  const out: ScopedLoc = {};
  for (const target of targetsOf(harness, pathId)) {
    use(harness, target.id);
    out[target.scope] = locOf(target);
  }
  return out;
}

/**
 * A cross-harness directory as a harness reads it when one variable replaces its home directory
 * (Gemini's GEMINI_CLI_HOME): the user's copy is under the variable's value when that is set. This
 * is for a harness the spec does not have. One it has says the same thing in its own entry for the
 * directory, which `loc` reads.
 *
 * The spec's resolver still does the work: the shared entry is resolved in a copy of the `shared`
 * harness whose home is a root that the variable can replace.
 */
export function sharedUnder(homeVar: string, pathId: string): ScopedLoc {
  const out = loc("shared", pathId);
  if (!out.user) return out;
  const id = `${pathId}.${SPEC_SCOPE.user}`;
  const shared = harnessOf("shared");
  const moved: Spec = {
    ...spec,
    harnesses: {
      shared: {
        ...shared,
        roots: { home: { user: [{ env: homeVar }, { base: "home" }] } },
        paths: shared.paths.map((p) =>
          isRef(p)
            ? p
            : { ...p, at: p.at.map((at) => (at.base === "home" ? { ...at, base: "root:home" } : at)) },
        ),
      },
    },
  };
  return {
    ...out,
    user: ({ env }) => pathOf(moved, "shared", id, "user", machineOf(env), env),
  };
}

interface ConfigTarget {
  file: ScopedLoc;
  format: ConfigFormat;
  /** Where the kind's registrations are in the file, per scope. */
  prefix: Partial<Record<Scope, string[]>>;
}

/** The config file a harness registers one kind of thing in, per scope, and the key it goes under. */
function configTarget(harness: string, kind: SectionKind, pathId: string | undefined): ConfigTarget {
  const def = harnessOf(harness);
  let targets: Target[];
  if (pathId !== undefined) targets = targetsOf(harness, pathId);
  else {
    // Not named: the one file per scope the spec prefers for this kind.
    targets = SCOPES.flatMap((scope) => {
      const preferred = def.paths.filter(
        (p) =>
          !isRef(p) &&
          p.scope === SPEC_SCOPE[scope] &&
          p.sections?.some((s) => s.kind === kind && s.install === "preferred"),
      );
      if (preferred.length > 1) {
        throw new Error(
          `agent-spec harness "${harness}" prefers more than one ${scope}-scope file for ${kind}: ${preferred.map((p) => p.id).join(", ")}`,
        );
      }
      return preferred[0] ? [targetOf(harness, preferred[0].id, scope)!] : [];
    });
    if (targets.length === 0) {
      throw new Error(`agent-spec harness "${harness}" has no config file to install ${kind} into`);
    }
  }

  const out: ConfigTarget = { file: {}, format: "json", prefix: {} };
  let format: string | undefined;
  for (const target of targets) {
    const at = `agent-spec entry ${harness}#${target.id}`;
    if (target.owner.shape !== "file") throw new Error(`${at} is not a config file`);
    const sections = target.sections.filter((s) => s.kind === kind);
    if (sections.length !== 1) throw new Error(`${at} has ${sections.length} ${kind} sections, not one`);
    const section = sections[0]!;
    if (!section.install) throw new Error(`${at} is not an install target for ${kind}`);
    if (!CONFIG_FORMATS.includes(target.owner.format)) {
      throw new Error(`${at} is ${target.owner.format}, which the engine cannot edit`);
    }
    if (format !== undefined && format !== target.owner.format) {
      throw new Error(
        `agent-spec harness "${harness}" keeps ${kind} in ${format} at one scope and ${target.owner.format} at the other`,
      );
    }
    format = target.owner.format;
    use(harness, target.id);
    out.file[target.scope] = locOf(target);
    out.prefix[target.scope] = [...section.keyPath];
  }
  out.format = format as ConfigFormat;
  return out;
}

function prefixAt(target: ConfigTarget, scope: Scope, harness: string, kind: SectionKind): string[] {
  const prefix = target.prefix[scope];
  if (!prefix) throw new Error(`agent-spec harness "${harness}" has no ${scope}-scope file for ${kind}`);
  return prefix;
}

/**
 * The file MCP servers are registered in and the key they go under. Without `pathId` it is the
 * file the spec prefers at each scope; a scope with none is left out, which is how a harness has
 * no project-level MCP file.
 */
export function mcpTarget(
  harness: string,
  pathId?: string,
): Pick<McpConfigOptions, "file" | "format" | "keyPath"> {
  const target = configTarget(harness, "mcp", pathId);
  const prefixes = Object.values(target.prefix).map((prefix) => JSON.stringify(prefix));
  const keyPath: McpConfigOptions["keyPath"] =
    new Set(prefixes).size === 1
      ? Object.values(target.prefix)[0]!
      : (_file, ctx) => prefixAt(target, ctx.scope, harness, "mcp");
  return { file: target.file, format: target.format, keyPath };
}

/**
 * The file hooks are registered in and where the list for an event is: the spec's key for the
 * scope being planned, then the harness's name for the event.
 */
export function hookTarget(
  harness: string,
  pathId?: string,
): Pick<HooksConfigOptions, "file" | "format" | "keyPath"> {
  const target = configTarget(harness, "hook", pathId);
  return {
    file: target.file,
    format: target.format,
    keyPath: (hook, ctx) => [...prefixAt(target, ctx.scope, harness, "hook"), hook.event],
  };
}

/**
 * The documentation a harness definition rests on: the spec's sources for the harness and for each
 * entry the definition names, then `extra`, for what the spec does not cover (entry shapes, hook
 * contracts, dialects). Call it after the locations are named, which in a definition means last.
 */
export function specSources(harness: string, ...extra: string[]): string[] {
  const def = harnessOf(harness);
  const sources = [...(def.sources ?? [])];
  for (const { pathId } of used.filter((u) => u.harness === harness)) {
    // The scope was checked when the entry was named.
    const entry = def.paths.find((p) => p.id === pathId)!;
    sources.push(...(entry.sources ?? []));
    if (isRef(entry)) {
      const [otherHarness, otherId] = entry.ref.split("#");
      sources.push(...(spec.harnesses[otherHarness!]?.paths.find((p) => p.id === otherId)?.sources ?? []));
    }
  }
  return [...new Set([...sources, ...extra])];
}
