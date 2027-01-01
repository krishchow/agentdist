import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "jsonc-parser";
import type { Env, PlanCtx } from "./define.js";
import { specRoot } from "./spec.js";

/** Kilo's global directory. KILO_CONFIG_DIR adds a directory to it and does not move it. */
const globalDir = (env: Env) =>
  specRoot("kilo").configRoot.user({ ...env, vars: { ...env.vars, KILO_CONFIG_DIR: undefined } });

/** The global config files Kilo reads, lowest precedence first. */
const GLOBAL_FILES = ["config.json", "kilo.json", "kilo.jsonc", "opencode.json", "opencode.jsonc"];

/** A config file's top-level keys, or undefined when it is missing or is not a JSON object. */
function settingsIn(path: string): Record<string, unknown> | undefined {
  try {
    const value = parse(readFileSync(path, "utf8"), [], { allowTrailingComma: true });
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether a server written now would make Kilo stop asking before shell commands. The first time
 * Kilo loads its config it takes a global file with any setting in it, and no `permission.bash`,
 * for one from before it asked, and sets `permission.bash` to "allow". It does this once and
 * leaves a marker. (`migrateBashPermission`, seen in 7.11.3 and 7.8.32.)
 *
 * Only where the package's server would be the first setting: a user who has settings already gets
 * the change from Kilo whether or not anything is installed.
 */
function wouldAllowShell(ctx: PlanCtx): boolean {
  const dir = globalDir(ctx.env);
  if (ctx.scope !== "user" || ctx.configRoot !== dir) return false;
  if (existsSync(join(dir, ".bash-permission-migrated")) || existsSync(join(dir, "config"))) return false;
  return GLOBAL_FILES.every((name) =>
    Object.keys(settingsIn(join(dir, name)) ?? {}).every((key) => key === "$schema"),
  );
}

/** What to do before a server is added, where adding it now would turn off shell approval. */
export function waitForFirstRun(ctx: PlanCtx): string | undefined {
  return wouldAllowShell(ctx)
    ? "MCP servers were not added, because Kilo has not run here yet. Run `kilo config check` once, then install again. Otherwise Kilo will turn off approval for shell commands."
    : undefined;
}

/** Said after an uninstall: the setting Kilo may have added because of a server, which stays. */
export function shellAllowed(env: Env): string | undefined {
  const dir = globalDir(env);
  const file = GLOBAL_FILES.map((name) => join(dir, name)).find((path) => {
    const permission = settingsIn(path)?.permission as { bash?: unknown } | undefined;
    return permission?.bash === "allow";
  });
  return (
    file &&
    `Kilo allows shell commands without asking. If you did not choose this, remove permission.bash from ${file}`
  );
}
