import { defineHarness, unsupported } from "../harness/define.js";
import { dialect, noToolGrants } from "../harness/dialect.js";
import { shellAllowed, waitForFirstRun } from "../harness/kilo-shell.js";
import { loc, mcpTarget, specRoot, specSources } from "../harness/spec.js";
import { markdownAgents } from "../surfaces/agents.js";
import { markdownCommands } from "../surfaces/commands.js";
import { headerEnv, mcpConfig } from "../surfaces/mcp.js";
import { sharedSkills } from "../surfaces/shared.js";
import { opencodeEntry, opencodeHttpEntry } from "./opencode.js";

/** Kilo Code is an OpenCode fork that still uses the older config dialect, with servers under `mcp`. */
export const kilo = defineHarness({
  id: "kilo",
  label: "Kilo Code",
  ...specRoot("kilo"),
  dialect: dialect({ toolRef: (server, tool) => `${server}_${tool}`, ...noToolGrants }),
  kinds: {
    skill: sharedSkills({ dir: loc("kilo", "shared-skills") }),
    agent: markdownAgents(loc("kilo", "agents"), {
      frontmatter: ({ description }) => ({ description, mode: "subagent" }),
    }),
    command: markdownCommands(loc("kilo", "commands"), {
      frontmatter: ({ description }) => ({ description }),
    }),
    mcpServer: mcpConfig({
      // kilo.jsonc if the user keeps one, otherwise kilo.json; a project's is at the repository root.
      ...mcpTarget("kilo"),
      stdio: opencodeEntry({ enabled: true }),
      // A project's kilo.json may not reference the environment: Kilo ignores {env:…} there.
      http: (server, ctx) =>
        ctx.scope === "local" && headerEnv(server).length > 0
          ? {
              skip: "Kilo Code ignores environment references in a project's config; install it at user scope",
            }
          : opencodeHttpEntry({ enabled: true })(server, ctx),
    }),
    hook: unsupported("Kilo Code hooks are code plugins, not commands"),
  },
  wait: { mcpServer: waitForFirstRun },
  afterConfigRemoved: ({ env, scope }) => (scope === "user" ? shellAllowed(env) : undefined),
  sources: specSources(
    "kilo",
    "https://github.com/Kilo-Org/kilocode/blob/v7.8.32/packages/opencode/src/kilocode/config/config.ts#L462-L558",
  ),
});
