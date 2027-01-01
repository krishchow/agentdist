import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import packageJson from "../package.json" with { type: "json" };
import { type ApplyResult, applyInstall, applyUninstall } from "./executor/apply.js";
import { fromLedgerPath, type Ledger, readLedger, scopeRoot } from "./executor/ledger.js";
import type { Env, HarnessDef } from "./harness/define.js";
import { HARNESSES } from "./harnesses/index.js";
import { NODE_KINDS, type NodeKind, type Package } from "./ir/nodes.js";
import { planInstall } from "./ops/plan.js";
import type { Plan } from "./ops/types.js";
import { SCOPES, type Scope } from "./schema/manifest.js";
import { headerEnv } from "./surfaces/mcp.js";

/** Annotated so the published type declarations do not reach for package.json. */
export const ENGINE_VERSION: string = packageJson.version;

/** The nearest ancestor holding a `.git`, which is where harnesses look for project config. */
export function findProjectRoot(cwd: string): string {
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) return dir;
    if (dirname(dir) === dir) return resolve(cwd);
  }
}

export function realEnv(overrides: Partial<Env> = {}): Env {
  return {
    home: homedir(),
    projectRoot: findProjectRoot(process.cwd()),
    vars: process.env,
    platform: process.platform,
    ...overrides,
  };
}

/** The harnesses a package may be installed into: the engine's, narrowed by the manifest. */
export function allowedHarnesses(pkg: Package, harnesses: HarnessDef[] = HARNESSES): HarnessDef[] {
  const allow = pkg.manifest.harnesses;
  return allow ? harnesses.filter((h) => allow.includes(h.id)) : harnesses;
}

export interface Support {
  harness: HarnessDef;
  /** For each kind the package contains: `undefined` if the harness takes it, else why not. */
  kinds: Partial<Record<NodeKind, string | undefined>>;
}

/** What each harness can do with this package, for showing before the user chooses. */
export function describeSupport(pkg: Package, harnesses: HarnessDef[]): Support[] {
  const present = NODE_KINDS.filter((kind) => pkg.nodes.some((n) => n.kind === kind));
  return harnesses.map((harness) => ({
    harness,
    kinds: Object.fromEntries(present.map((kind) => [kind, harness.kinds[kind].unsupported])),
  }));
}

export interface InstallRequest {
  pkg: Package;
  harnesses: HarnessDef[];
  scope: Scope;
  env: Env;
  dryRun?: boolean;
  force?: boolean;
  /** Every harness the engine knows, to re-plan the ones a previous install already covers. */
  registry?: HarnessDef[];
}

export interface InstallOutcome extends ApplyResult {
  plan: Plan;
  /** The harnesses the package is installed for afterwards: the requested ones plus earlier ones. */
  harnessIds: string[];
}

/**
 * Install or update a package. Harnesses it was already installed for at this scope are re-planned
 * with the requested ones, so everything the package owns moves to the new version together.
 */
export function install(request: InstallRequest): InstallOutcome {
  const { pkg, scope, env } = request;
  if (!pkg.manifest.scopes.includes(scope)) {
    throw new Error(`${pkg.name} does not support ${scope}-scope installs`);
  }
  const registry = request.registry ?? HARNESSES;
  const previous = readLedger(pkg.name, scope, env);
  const harnesses = [...request.harnesses];
  for (const id of previous?.harnesses ?? []) {
    if (harnesses.some((h) => h.id === id)) continue;
    const known = registry.find((h) => h.id === id);
    if (!known) {
      throw new Error(
        `${pkg.name} is installed for "${id}", which this version of the engine does not know. Uninstall it for that harness first.`,
      );
    }
    harnesses.push(known);
  }
  const plan = planFor(pkg, harnesses, scope, env);
  const harnessIds = harnesses.map((h) => h.id);
  const result = applyInstall({
    pkg,
    scope,
    env,
    plan,
    harnessIds,
    engineVersion: ENGINE_VERSION,
    dryRun: request.dryRun,
    force: request.force,
  });
  return { ...result, plan, harnessIds };
}

/**
 * Plan a package for some harnesses at a scope. The two scopes are installed separately, but a
 * harness in a project reads the user's directories as well, so a project plan is made knowing
 * what the package's user install already put there.
 */
function planFor(pkg: Package, harnesses: HarnessDef[], scope: Scope, env: Env): Plan {
  const user = scope === "local" ? readLedger(pkg.name, "user", env) : undefined;
  const atUserScope = Object.entries(user?.files ?? {}).map(([path, file]) => ({
    path: fromLedgerPath(path, scopeRoot("user", env)),
    node: file.node,
  }));
  return planInstall(pkg, harnesses, scope, env, atUserScope);
}

export interface UninstallRequest {
  pkgName: string;
  scope: Scope;
  env: Env;
  harnessIds?: string[];
  dryRun?: boolean;
  /**
   * The package, when it is at hand. Removing it for some harnesses then re-plans the ones that
   * stay, so nothing is left where only a removed harness would look for it.
   */
  pkg?: Package;
  /** Every harness the engine knows, to re-plan the ones that stay. */
  registry?: HarnessDef[];
}

/**
 * Remove a package, for every harness or for some. The ledger alone is enough for that. Harnesses
 * share entries, though: one that also reads its neighbour's files claims those instead of
 * writing its own. So when some harnesses stay and the package is at hand, they are planned again
 * as an install of just them would plan them: a harness that relied on a removed one gets files of
 * its own, and what only the removed one needed goes. Without the package, or with another version
 * of it, the shared entries are kept where they are and the result says so.
 */
export function uninstall(request: UninstallRequest): ApplyResult {
  const { pkgName, scope, env } = request;
  // Read first: the uninstall may delete it.
  const ledger = readLedger(pkgName, scope, env);
  const result = removePackage(request);
  const diagnostics = [...result.diagnostics];
  for (const id of request.harnessIds ?? ledger?.harnesses ?? []) {
    if (!ledger?.configs.some((c) => c.harnesses.includes(id))) continue;
    const harness = (request.registry ?? HARNESSES).find((h) => h.id === id);
    const message = harness?.afterConfigRemoved?.({ env, scope });
    if (message) diagnostics.push({ level: "next", harness: id, message });
  }
  return { ...result, diagnostics };
}

function removePackage(request: UninstallRequest): ApplyResult {
  const { pkgName, scope, env, pkg } = request;
  const ledger = readLedger(pkgName, scope, env);
  const removing = new Set(request.harnessIds ?? ledger?.harnesses ?? []);
  const staying = (ledger?.harnesses ?? []).filter((id) => !removing.has(id));
  if (!ledger || staying.length === 0) return applyUninstall(request);

  const registry = request.registry ?? HARNESSES;
  const harnesses = staying.map((id) => registry.find((h) => h.id === id));
  let fallback = "the package was not given";
  if (pkg && pkg.name === pkgName && harnesses.every((h) => h !== undefined)) {
    if (pkg.version !== ledger.version) {
      fallback = `version ${ledger.version} is installed and this is ${pkg.version}`;
    } else {
      const plan = planFor(pkg, harnesses as HarnessDef[], scope, env);
      const result = applyInstall({
        pkg,
        scope,
        env,
        plan,
        harnessIds: staying,
        engineVersion: ENGINE_VERSION,
        dryRun: request.dryRun,
      });
      // What the plan says about the harnesses that stay was said when they were installed.
      if (result.conflicts.length === 0) return { ...result, diagnostics: [] };
      fallback = `${result.conflicts[0]!.target} ${result.conflicts[0]!.reason}`;
    }
  } else if (pkg) {
    fallback = "it is installed for a harness this version of the engine does not know";
  }

  const shared = [
    ...Object.entries(ledger.files).map(([path, entry]) => ({ path, harnesses: entry.harnesses })),
    ...ledger.configs,
    ...ledger.items,
  ].filter((e) => e.harnesses.some((h) => removing.has(h)) && e.harnesses.some((h) => !removing.has(h)));
  const result = applyUninstall(request);
  if (shared.length === 0) return result;
  const paths = [...new Set(shared.map((e) => e.path))];
  const shown = paths.slice(0, 3).join(", ") + (paths.length > 3 ? ` and ${paths.length - 3} more` : "");
  return {
    ...result,
    diagnostics: [
      {
        level: "warn",
        harness: [...removing].join(", "),
        message: `kept what ${staying.join(", ")} still ${staying.length > 1 ? "use" : "uses"} (${shown}), where it was: ${fallback}`,
      },
      {
        level: "next",
        harness: staying.join(", "),
        message: "install again to plan it without the removed harness",
      },
    ],
  };
}

/** Where a package is installed, per scope. */
export function status(pkgName: string, env: Env): Partial<Record<Scope, Ledger>> {
  const found: Partial<Record<Scope, Ledger>> = {};
  for (const scope of SCOPES) {
    const ledger = readLedger(pkgName, scope, env);
    if (ledger) found[scope] = ledger;
  }
  return found;
}

export interface MissingEnv {
  name: string;
  description?: string;
  /** Why the package needs it: declared required, or used in a remote server's header. */
  reason: string;
}

/**
 * Variables the package needs that are not set where the installer is running. This is a hint and
 * no more: a harness started from a desktop launcher does not see what a shell exports, and one
 * started from another shell may see something else.
 */
export function missingEnv(pkg: Package, env: Env): MissingEnv[] {
  const needed = new Map<string, string>();
  for (const [name, declared] of Object.entries(pkg.manifest.environment)) {
    if (declared.required) needed.set(name, "required");
  }
  for (const node of pkg.nodes) {
    if (node.kind !== "mcpServer" || node.transport !== "http") continue;
    for (const name of headerEnv(node)) needed.set(name, `sent to the ${node.name} server`);
  }
  return [...needed]
    .filter(([name]) => !env.vars[name])
    .map(([name, reason]) => ({ name, reason, description: pkg.manifest.environment[name]?.description }));
}
