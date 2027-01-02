import { isAbsolute, join, relative, sep } from "node:path";
import {
  type Dialect,
  type Env,
  type HarnessDef,
  hasOwnCommands,
  type PlanCtx,
  type Skip,
} from "../harness/define.js";
import { fromEnv } from "../harness/locations.js";
import { installedName, type Node, type NodeKind, nodeId, type Package } from "../ir/nodes.js";
import { type Ref, replaceRefs } from "../ir/refs.js";
import { renderServersDir, usesServersDir } from "../ir/templates.js";
import type { Scope } from "../schema/manifest.js";
import {
  type Claim,
  type ConfigItemOp,
  configKey,
  type Diagnostic,
  type FileOp,
  type Op,
  type Plan,
  type PlannedConfig,
  type PlannedFile,
  type PlannedItem,
} from "./types.js";

export function configRootOf(harness: HarnessDef, scope: Scope, env: Env): string {
  return scope === "user" ? harness.configRoot.user(env) : join(env.projectRoot, harness.configRoot.local);
}

function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** A path as content should spell it: `~/…` under home, repo-relative in a project. */
export function displayPath(abs: string, scope: Scope, env: Env): string {
  const posix = (p: string) => p.split(sep).join("/");
  if (scope === "local" && isInside(env.projectRoot, abs))
    return posix(relative(env.projectRoot, abs)) || ".";
  if (isInside(env.home, abs)) return `~/${posix(relative(env.home, abs))}`;
  return posix(abs);
}

/** One copy per user, which every harness runs. It does not move between versions, so configs hold. */
export function serversDirOf(pkg: Package, env: Env): string {
  const data = fromEnv(env, ["XDG_DATA_HOME"]) ?? join(env.home, ".local", "share");
  return join(data, "agentdist", pkg.name);
}

export function makeCtx(
  pkg: Package,
  harness: HarnessDef,
  scope: Scope,
  env: Env,
  harnesses: HarnessDef[],
  warn: (message: string) => void,
  dialect: Dialect = harness.dialect,
): PlanCtx {
  const installed = (name: string) => installedName(pkg, name);
  const show = (abs: string) => harness.showPath?.(abs, env) ?? displayPath(abs, scope, env);
  const renderRef = (ref: Ref, skillDir?: string): string => {
    switch (ref.type) {
      case "tool":
        return dialect.toolRef(ref.server, ref.tool);
      case "skill":
        return dialect.skillRef(installed(ref.name));
      case "agent":
        return dialect.agentRef(installed(ref.name));
      case "command":
        return dialect.commandRef(installed(ref.name));
      case "skill_dir":
        return skillDir ? show(skillDir) : "{{skill_dir}}";
      case "pkg.name":
        return pkg.name;
      case "pkg.version":
        return pkg.version;
    }
  };
  return {
    env,
    configRoot: configRootOf(harness, scope, env),
    pkg,
    scope,
    harness,
    harnesses,
    installed,
    renderRef,
    render: (text, skillDir) => replaceRefs(text, (ref) => renderRef(ref, skillDir)),
    displayPath: show,
    withDialect: (other) => makeCtx(pkg, harness, scope, env, harnesses, warn, other),
    warn,
  };
}

function sameContent(a: string | Uint8Array, b: string | Uint8Array): boolean {
  return Buffer.from(a).equals(Buffer.from(b));
}

/** A file the package's install at the other scope owns: its absolute path and the node it is for. */
export interface InstalledFile {
  path: string;
  node?: string;
}

/**
 * A project install of a command, for a harness with commands of its own, when the package's user
 * install already has that command as a skill in a user directory the harness reads as well. The
 * harness would show both. A project install cannot take the user's copy away, so it leaves its
 * own out: the harness has the command already, as that skill.
 */
function alreadyAsUserSkill(
  node: Node,
  harness: HarnessDef,
  scope: Scope,
  env: Env,
  atUserScope: InstalledFile[],
): string | undefined {
  if (node.kind !== "command" || scope !== "local" || !hasOwnCommands(harness)) return undefined;
  if (harness.skillsApart) return undefined;
  const dir = harness.kinds.skill.shared?.user?.({ env, configRoot: configRootOf(harness, "user", env) });
  if (!dir) return undefined;
  const there = atUserScope.some((file) => file.node === nodeId(node) && isInside(dir, file.path));
  return there ? displayPath(dir, "user", env) : undefined;
}

/**
 * Ask every selected harness what each node becomes, then merge. Two harnesses that read the same
 * directory produce the same op, which is planned once and claimed by both; that is how
 * `.agents/skills` is written a single time however many harnesses share it.
 */
export function planInstall(
  pkg: Package,
  harnesses: HarnessDef[],
  scope: Scope,
  env: Env,
  atUserScope: InstalledFile[] = [],
): Plan {
  const files = new Map<string, PlannedFile>();
  const configs = new Map<string, PlannedConfig>();
  const serversDir = serversDirOf(pkg, env);
  const diagnostics: Diagnostic[] = [];
  const show = (abs: string) => displayPath(abs, scope, env);
  const label = (id: string | undefined) => harnesses.find((h) => h.id === id)?.label ?? id;

  const scripts = new Map<Claim, FileOp[]>();
  const proposed: Array<{ op: Op; claim: Claim; harness: HarnessDef }> = [];
  for (const harness of harnesses) {
    let current: Node | undefined;
    const note = (level: Diagnostic["level"], message: string) => {
      // The same advice from several nodes is said once.
      if (level === "warn" && diagnostics.some((d) => d.harness === harness.id && d.message === message))
        return;
      diagnostics.push({ level, harness: harness.id, node: current ? nodeId(current) : undefined, message });
    };
    const ctx = makeCtx(pkg, harness, scope, env, harnesses, (message) => note("warn", message));
    const installed = new Set<NodeKind>();

    for (const declared of pkg.nodes) {
      const bundled =
        declared.kind === "mcpServer" && declared.transport === "stdio" && usesServersDir(declared);
      const node = bundled ? renderServersDir(declared, serversDir) : declared;
      current = node;
      const handler = harness.kinds[node.kind] as { plan(n: Node, c: PlanCtx): Op[] | Skip };
      const userSkills = alreadyAsUserSkill(node, harness, scope, env, atUserScope);
      if (userSkills) {
        note(
          "warn",
          `command ${node.name} is not installed for ${harness.label} in this project: ${harness.label} reads ${userSkills} too, where this package's user install has the command as a skill, and would show it twice`,
        );
      }
      const wait = harness.wait?.[node.kind]?.(ctx);
      if (wait) note("warn", wait);
      const result: Op[] | Skip = userSkills
        ? {
            skip: `${harness.label} already has it as the skill this package's user install put in ${userSkills}`,
          }
        : wait
          ? { skip: `${harness.label} needs a step from you first` }
          : handler.plan(node, ctx);
      if (!Array.isArray(result)) {
        note("info", `skipped: ${result.skip}`);
        continue;
      }
      const claim: Claim = { harness: harness.id, node: nodeId(node) };
      if (bundled) {
        for (const { rel, bytes, executable } of pkg.serverFiles)
          proposed.push({
            op: { type: "file", path: join(serversDir, rel), content: bytes, executable },
            claim,
            harness,
          });
      }
      for (const op of result) {
        if (op.type === "file" && op.hookScript) {
          const files = scripts.get(claim) ?? [];
          files.push(op);
          scripts.set(claim, files);
        } else proposed.push({ op, claim, harness });
      }
      installed.add(node.kind);
    }
    current = undefined;
    // Next steps, for what this harness actually got at this scope.
    for (const n of harness.notes ?? []) {
      if (n.scope && n.scope !== scope) continue;
      if (n.kinds && !n.kinds.some((kind) => installed.has(kind))) continue;
      diagnostics.push({
        level: "next",
        harness: harness.id,
        message: n.text,
        ...(n.kinds ? { kinds: n.kinds } : {}),
      });
    }
  }

  const claimFile = (path: string, op: FileOp, claim: Claim, harness: HarnessDef, borrowed = false) => {
    const existing = files.get(path);
    if (!existing) {
      const { satisfiedBy: _, coveredBy: __, ...file } = op;
      files.set(path, { ...file, path, claims: [claim] });
      return;
    }
    // A harness borrowing the copy in another harness's own directory reads that rendering anyway.
    if (!borrowed && !sameContent(existing.content, op.content)) {
      const first = label(existing.claims[0]?.harness);
      diagnostics.push({
        level: "warn",
        harness: harness.id,
        node: claim.node,
        message: `${show(path)} is shared with ${first} but renders differently for ${harness.label}; the ${first} rendering is installed`,
      });
    }
    existing.claims.push(claim);
  };

  // Files a harness writes unconditionally come first, so that a harness able to read the same
  // artifact from somewhere else can see what will already be there. A file another harness's
  // config registration may cover waits for the registrations, below.
  for (const { op, claim, harness } of proposed) {
    if (op.type === "file" && !op.satisfiedBy?.length && !op.coveredBy?.length)
      claimFile(op.path, op, claim, harness);
  }
  for (const { op, claim, harness } of proposed) {
    if (op.type !== "file" || !op.satisfiedBy?.length || op.coveredBy?.length) continue;
    const elsewhere = files.has(op.path) ? undefined : op.satisfiedBy.find((path) => files.has(path));
    claimFile(elsewhere ?? op.path, op, claim, harness, elsewhere !== undefined);
  }

  for (const { op, claim, harness } of proposed) {
    if (op.type !== "config") continue;
    const key = configKey(op);
    const existing = configs.get(key);
    if (!existing) {
      configs.set(key, { ...op, claims: [claim] });
      continue;
    }
    if (JSON.stringify(existing.value) !== JSON.stringify(op.value)) {
      const first = label(existing.claims[0]?.harness);
      diagnostics.push({
        level: "warn",
        harness: harness.id,
        node: claim.node,
        message: `${show(op.path)} → ${op.keyPath.join(".")} is shared with ${first} but differs for ${harness.label}; the ${first} entry is installed`,
      });
    }
    existing.claims.push(claim);
  }

  const items = new Map<string, PlannedItem>();
  const claimItem = (op: ConfigItemOp, claim: Claim) => {
    // Identity is the value itself: two harnesses sharing a file and wanting the same element share it.
    const key = `${configKey(op)}\u0000${JSON.stringify(op.value)}`;
    const existing = items.get(key);
    if (existing) existing.claims.push(claim);
    else {
      const { coveredBy: _, preamble: __, ...item } = op;
      items.set(key, { ...item, claims: [claim] });
    }
    for (const extra of op.preamble ?? []) {
      const config = { type: "config" as const, path: op.path, format: op.format, ...extra };
      const planned = configs.get(configKey(config));
      if (planned) planned.claims.push(claim);
      else configs.set(configKey(config), { ...config, claims: [claim] });
    }
  };
  for (const { op, claim } of proposed) {
    if (op.type === "config-item" && !op.coveredBy?.length) claimItem(op, claim);
  }
  // Another harness's registration of the same node, in a file this one also acts on. Claiming it
  // keeps it installed for this harness until this harness is uninstalled too.
  const coveringItem = (coveredBy: string[], claim: Claim) =>
    [...items.values()].find(
      (item) =>
        coveredBy.includes(item.path) &&
        item.claims.some((c) => c.node === claim.node && c.harness !== claim.harness),
    );
  for (const { op, claim } of proposed) {
    if (op.type !== "config-item" || !op.coveredBy?.length) continue;
    const covering = coveringItem(op.coveredBy, claim);
    if (covering) covering.claims.push(claim);
    else claimItem(op, claim);
  }
  for (const { op, claim, harness } of proposed) {
    if (op.type !== "file" || !op.coveredBy?.length) continue;
    const covering = coveringItem(op.coveredBy, claim);
    if (covering) covering.claims.push(claim);
    else claimFile(op.path, op, claim, harness);
  }

  // A harness borrowing another's registration also needs its scripts, even if the original
  // harness is later uninstalled without the package available to re-plan the remaining ones.
  for (const registration of [...items.values(), ...files.values()]) {
    const supporting = scripts.get(registration.claims[0]!);
    if (!supporting) continue;
    for (const claim of registration.claims) {
      const harness = harnesses.find((h) => h.id === claim.harness)!;
      for (const file of supporting) claimFile(file.path, file, claim, harness);
    }
  }

  return {
    files: [...files.values()],
    configs: [...configs.values()],
    items: [...items.values()],
    diagnostics,
  };
}
