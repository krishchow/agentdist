import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import type { Env } from "../harness/define.js";
import { fromEnv } from "../harness/locations.js";
import { Scope } from "../schema/manifest.js";

/**
 * The ledger is the engine's record of what it wrote for one package at one scope. It is the only
 * basis for deleting anything: a file or config key that is not in the ledger is the user's.
 *
 * Entries are keyed by destination and list every harness that needs them, so a directory several
 * harnesses read is written once and survives until the last of them is uninstalled.
 */
export const Ledger = z.object({
  ledgerVersion: z.literal(1),
  package: z.string(),
  version: z.string(),
  scope: Scope,
  engine: z.string(),
  installedAt: z.string(),
  harnesses: z.array(z.string()),
  files: z.record(
    z.string(),
    z.object({
      hash: z.string(),
      harnesses: z.array(z.string()),
      /** The `kind:name` of the package node the file belongs to. */
      node: z.string().optional(),
      /**
       * The file was already there, identical, before the package was installed. As for a config
       * entry, it is not removed: something else put it there and may still need it.
       */
      adopted: z.boolean().optional(),
    }),
  ),
  configs: z.array(
    z.object({
      path: z.string(),
      format: z.enum(["json", "jsonc", "toml", "yaml"]),
      keyPath: z.array(z.string()),
      hash: z.string(),
      harnesses: z.array(z.string()),
      /** The engine created the file, so it may delete it again once nothing is left in it. */
      createdFile: z.boolean().optional(),
      /**
       * The engine created the containers on the way to the entry, from the key path's first
       * `createdFrom` keys down, so it may remove them again once nothing is left in them.
       */
      createdFrom: z.number().int().positive().optional(),
      /**
       * The entry was already there, identical, before the package was installed. It is not
       * removed on uninstall: something else put it there and may still need it.
       */
      adopted: z.boolean().optional(),
    }),
  ),
  /** Elements owned inside arrays in the user's config files, identified by the hash of their value. */
  items: z
    .array(
      z.object({
        path: z.string(),
        format: z.enum(["json", "jsonc", "toml", "yaml"]),
        keyPath: z.array(z.string()),
        hash: z.string(),
        harnesses: z.array(z.string()),
        createdFile: z.boolean().optional(),
        /** As for configs; the array itself counts as one of the containers. */
        createdFrom: z.number().int().positive().optional(),
      }),
    )
    .default([]),
});
export type Ledger = z.infer<typeof Ledger>;

/** The directory a scope's paths are recorded relative to: the repository, or the user's home. */
export function scopeRoot(scope: Scope, env: Env): string {
  return scope === "user" ? env.home : env.projectRoot;
}

/** A replacement checkout at the same path must not inherit permission to remove files. */
function projectKey(root: string): string {
  const stat = statSync(root, { bigint: true, throwIfNoEntry: false });
  return hashBytes(stat ? `${realpathSync(root)}:${stat.dev}:${stat.ino}` : resolve(root));
}

export interface LedgerStore {
  stateHome: string;
  /** Resolve again on write in case this install created the project directory. */
  file: () => string;
  ledger?: Ledger;
  legacy?: string;
}

export function openLedger(pkgName: string, scope: Scope, env: Env): LedgerStore {
  const stateHome = fromEnv(env, ["XDG_STATE_HOME"]) ?? join(env.home, ".local", "state");
  const root = scopeRoot(scope, env);
  const name = `${pkgName}.json`;
  const file = () =>
    scope === "user"
      ? join(stateHome, "agentdist", "user", name)
      : join(stateHome, "agentdist", "projects", projectKey(root), name);
  const store: LedgerStore = { stateHome, file };
  const current = file();
  const legacy = join(root, ".agentdist", name);
  const path = existsSync(current) ? current : legacy;
  if (!existsSync(path)) return store;
  const parsed = Ledger.safeParse(JSON.parse(readFileSync(path, "utf8")));
  if (!parsed.success || parsed.data.package !== pkgName)
    throw new Error(`${path} is not a ledger for ${pkgName}`);
  // Running from the home directory can expose the same legacy path at both scopes.
  if (path === legacy && parsed.data.scope !== scope) return store;
  if (parsed.data.scope !== scope) throw new Error(`${path} is not a ${scope} ledger`);
  store.ledger = parsed.data;
  if (path === legacy) store.legacy = legacy;
  return store;
}

export function readLedger(pkgName: string, scope: Scope, env: Env): Ledger | undefined {
  return openLedger(pkgName, scope, env).ledger;
}

/** Keep installed paths relative to the scope, even though the ledger lives outside it. */
export function toLedgerPath(abs: string, root: string): string {
  const rel = relative(root, abs);
  return rel.startsWith("..") || isAbsolute(rel) ? abs : rel.split(sep).join("/");
}

export function fromLedgerPath(stored: string, root: string): string {
  return isAbsolute(stored) ? stored : join(root, ...stored.split("/"));
}

export function hashBytes(content: string | Uint8Array): string {
  return createHash("sha256").update(content).digest("hex");
}
