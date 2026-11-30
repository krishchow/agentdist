import { readFileSync } from "node:fs";
import { parse } from "jsonc-parser";
import { defineHarness, type PlanCtx, unsupported } from "../harness/define.js";
import { dialect, noToolGrants, proseSkillRef } from "../harness/dialect.js";
import { loc, mcpTarget, specRoot, specSources } from "../harness/spec.js";
import type { StdioServerNode } from "../ir/nodes.js";
import { markdownAgents } from "../surfaces/agents.js";
import { markdownCommands } from "../surfaces/commands.js";
import { compactEntry, httpEntry, mcpConfig } from "../surfaces/mcp.js";
import { CLAUDE_SKILLS, sharedSkills } from "../surfaces/shared.js";

/** The OpenCode family starts a server from one array, and adds `environment` to its own. */
export function opencodeEntry(extra: Record<string, boolean> = {}) {
  return (server: StdioServerNode) =>
    compactEntry({
      type: "local",
      command: [server.command, ...server.args],
      environment: server.env,
      ...extra,
    });
}

/** A remote server in the same family: `type: "remote"`, and `{env:NAME}` for a host variable. */
export function opencodeHttpEntry(extra: Record<string, boolean> = {}) {
  return httpEntry({ type: "remote", ...extra }, { envRef: (name) => `{env:${name}}` });
}

/**
 * OpenCode's config has two dialects: servers directly under `mcp`, and, since V2, under
 * `mcp.servers`. The file on disk decides; a file with no servers yet gets the current one.
 * OpenCode 1.19 was checked to load a server from either; a release from before V2 would not
 * understand the newer one.
 */
function mcpKeyPath(file: string, _ctx: PlanCtx): string[] {
  try {
    const mcp = parse(readFileSync(file, "utf8"))?.mcp;
    const flat = Object.entries(mcp ?? {}).some(
      ([key, value]) => key !== "servers" && typeof (value as { type?: unknown })?.type === "string",
    );
    if (flat && !mcp.servers) return ["mcp"];
  } catch {
    // No file yet, or one the executor will refuse to edit.
  }
  return ["mcp", "servers"];
}

export const opencode = defineHarness({
  id: "opencode",
  label: "OpenCode",
  ...specRoot("opencode"),
  // Subagents take permission rules rather than a tool list, and skills are loaded by the model.
  dialect: dialect({
    toolRef: (server, tool) => `${server}_${tool}`,
    skillRef: proseSkillRef,
    ...noToolGrants,
  }),
  // OpenCode reads .claude/skills too, and with a skill in both loads one copy or the other from
  // run to run (seen in the e2e image, 1.19.6).
  loadsSkillsFrom: [CLAUDE_SKILLS],
  kinds: {
    skill: sharedSkills({ dir: loc("opencode", "shared-skills") }),
    agent: markdownAgents(loc("opencode", "agents"), {
      // An agent file defaults to a primary agent; a package ships subagents.
      frontmatter: ({ description }) => ({ description, mode: "subagent" }),
    }),
    command: markdownCommands(loc("opencode", "commands"), {
      frontmatter: ({ description }) => ({ description }),
    }),
    mcpServer: mcpConfig({
      // opencode.jsonc if the user keeps one, otherwise opencode.json: in the config directory, and
      // for a project at the repository root rather than in .opencode.
      ...mcpTarget("opencode"),
      // The file on disk decides the key, not the spec's default for a new file.
      keyPath: mcpKeyPath,
      stdio: opencodeEntry(),
      http: opencodeHttpEntry(),
    }),
    hook: unsupported("OpenCode hooks are code plugins, not commands"),
  },
  sources: specSources("opencode"),
});
