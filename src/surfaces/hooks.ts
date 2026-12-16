import { isAbsolute, join } from "node:path";
import type { Handler, PlanCtx, ScopedLoc } from "../harness/define.js";
import { reads } from "../harness/spec.js";
import type { HookNode } from "../ir/nodes.js";
import { renderHooksDir, usesHooksDir } from "../ir/templates.js";
import { configRootOf, displayPath } from "../ops/plan.js";
import type { ConfigFormat, FileOp, JsonValue, Op } from "../ops/types.js";
import type { HookEvent } from "../schema/manifest.js";

/** A hook as a harness needs it: its own event name, its own tool names, a runnable command. */
export interface NativeHook {
  name: string;
  event: string;
  /** The harness's names for the tools the hook applies to, or `undefined` for every tool. */
  tools?: string[];
  command: string;
  timeoutSec?: number;
}

/** Scripts live beside the harness configuration, including when the user relocated it. */
function scriptDir(ctx: PlanCtx, options: HookEventsOptions): string {
  const partner = ctx.harnesses.find((h) => h.id === options.shareScriptsWith);
  const root = partner ? configRootOf(partner, ctx.scope, ctx.env) : ctx.configRoot;
  return join(root, "hooks", ctx.pkg.name);
}

function hookFiles(node: HookNode, dir: string, ctx: PlanCtx): FileOp[] {
  if (!usesHooksDir(node.command)) return [];
  return ctx.pkg.hookFiles.map((file) => ({
    type: "file",
    hookScript: true,
    path: join(dir, ...file.rel.split("/")),
    content: file.bytes,
    executable: file.executable,
  }));
}

/** Expand only the harness's project expression or $HOME, never shell syntax in a directory name. */
function hooksDirExpression(dir: string, ctx: PlanCtx, projectDir: string | undefined): string {
  const path = displayPath(dir, ctx.scope, ctx.env);
  const escapePath = (s: string) => s.replace(/["\\$`]/g, "\\$&");
  if (path.startsWith("~/")) return `"$HOME/${escapePath(path.slice(2))}"`;
  if (isAbsolute(path)) return `"${escapePath(path)}"`;
  if (projectDir) return `"${projectDir}/${escapePath(path)}"`;
  return /^[a-zA-Z0-9._/-]+$/.test(path) ? path : `"${escapePath(path)}"`;
}

export interface HookEventsOptions {
  /** Canonical event to this harness's event name. An event left out is one the harness lacks. */
  events: Partial<Record<HookEvent, string>>;
  /**
   * A shell expression for the project directory inside a hook command, usually a variable the
   * harness sets: `$CLAUDE_PROJECT_DIR`. Without one, a repository install uses a relative path.
   */
  projectDir?: string;
  /** Use the same command path as this harness when both are installed, for command deduplication. */
  shareScriptsWith?: string;
  /**
   * The harness's names for tools in a hook matcher, when they are not the ones its subagent
   * tool lists use. A tool mapped to `null` cannot be matched.
   */
  tools?: Record<string, string | null>;
}

function toNative(
  node: HookNode,
  ctx: PlanCtx,
  options: HookEventsOptions,
  scripts: string,
): NativeHook | string {
  const event = options.events[node.event];
  if (!event) return `${ctx.harness.label} has no ${node.event} hook`;
  let tools: string[] | undefined;
  if (node.matcher) {
    tools = [];
    for (const tool of node.matcher) {
      const native = (options.tools ?? ctx.harness.dialect.tools)[tool];
      if (native === undefined) tools.push(tool);
      else if (native !== null && !tools.includes(native)) tools.push(native);
    }
    // A hook meant for some tools must not quietly become a hook on all of them.
    if (tools.length === 0)
      return `${ctx.harness.label} has none of the tools this hook matches (${node.matcher.join(", ")})`;
  }
  return {
    name: `${ctx.pkg.name}-${node.name}`,
    event,
    tools,
    command: renderHooksDir(node.command, hooksDirExpression(scripts, ctx, options.projectDir)),
    timeoutSec: node.timeoutSec,
  };
}

export interface HooksConfigOptions extends HookEventsOptions {
  /** The config file hooks are registered in, per scope. */
  file: ScopedLoc;
  format: ConfigFormat;
  /** Where the list of registrations for an event is. */
  keyPath: (hook: NativeHook, ctx: PlanCtx) => string[];
  /** One registration, as an element of that list. */
  item: (hook: NativeHook) => JsonValue;
  /** Keys the file needs beside the registrations, such as a format version. */
  preamble?: Array<{ keyPath: string[]; value: JsonValue }>;
  /** Other harnesses' hook files this harness also runs hooks from, per scope. */
  alsoReads?: ScopedLoc[];
}

/** The files in `alsoReads` at the scope being planned. */
function alsoRead(alsoReads: ScopedLoc[] | undefined, ctx: PlanCtx): string[] {
  return (alsoReads ?? []).flatMap((loc) => {
    const other = loc[ctx.scope];
    return other ? [other(ctx)] : [];
  });
}

/**
 * Hooks registered as elements of a list in a config file, which is how Claude Code does it and
 * most harnesses since. The engine owns the element it adds and nothing else in the list.
 */
export function hooksConfig(options: HooksConfigOptions): Handler<"hook"> {
  return {
    plan(node, ctx) {
      const file = options.file[ctx.scope];
      if (!file) return { skip: `no ${ctx.scope}-scope hook configuration` };
      const scripts = scriptDir(ctx, options);
      const hook = toNative(node, ctx, options, scripts);
      if (typeof hook === "string") return { skip: hook };
      const path = file(ctx);
      const ops: Op[] = hookFiles(node, scripts, ctx);
      ops.push({
        type: "config-item",
        path,
        format: options.format,
        keyPath: options.keyPath(hook, ctx),
        value: options.item(hook),
        preamble: options.preamble,
        coveredBy: alsoRead(options.alsoReads, ctx),
      });
      return ops;
    },
  };
}

export interface HookFilesOptions extends HookEventsOptions {
  /** The directory hook definition files go in, per scope. */
  dir: ScopedLoc;
  /** The file for one hook: its name and its JSON content. */
  file: (hook: NativeHook) => { name: string; content: JsonValue };
  /**
   * Other harnesses' hook files this harness also runs hooks from, per scope. A hook registered
   * there for the same install gets no file here.
   */
  alsoReads?: ScopedLoc[];
}

/** Hooks as one definition file each in a directory the harness scans. */
export function hooksDir(options: HookFilesOptions): Handler<"hook"> {
  return {
    plan(node, ctx) {
      const dir = options.dir[ctx.scope];
      if (!dir) return { skip: `no ${ctx.scope}-scope hook directory` };
      const scripts = scriptDir(ctx, options);
      const hook = toNative(node, ctx, options, scripts);
      if (typeof hook === "string") return { skip: hook };
      const { name, content } = options.file(hook);
      return [
        ...hookFiles(node, scripts, ctx),
        {
          type: "file",
          path: join(dir(ctx), name),
          content: `${JSON.stringify(content, null, 2)}\n`,
          coveredBy: alsoRead(options.alsoReads, ctx),
        },
      ];
    },
  };
}

/** The registration shape Claude Code defined, which several harnesses adopted unchanged. */
export function claudeStyleHook(hook: NativeHook): JsonValue {
  const entry: Record<string, JsonValue> = { type: "command", command: hook.command };
  if (hook.timeoutSec) entry.timeout = hook.timeoutSec;
  return { ...(hook.tools ? { matcher: hook.tools.join("|") } : {}), hooks: [entry] };
}

/**
 * Claude Code's settings files as the other harnesses that run its hooks find them: always
 * `~/.claude/settings.json`, because CLAUDE_CONFIG_DIR moves it for Claude Code alone. Only ever an
 * `alsoReads` entry. Each reader's spec entry for it says the same place; this is Devin's, which
 * reads it at both scopes. A harness the spec has names its own (`reads(id, "claude-settings")`).
 */
export const CLAUDE_HOOKS: ScopedLoc = reads("devin", "claude-settings");

/** A matcher that must equal a whole tool name, for harnesses that test theirs as an unanchored regex. */
export const anchored = (tools: string[]): string => `^(${tools.join("|")})$`;
