import { defineHarness } from "../harness/define.js";
import { canonicalDialect } from "../harness/dialect.js";
import { hookTarget, loc, mcpTarget, specRoot, specSources } from "../harness/spec.js";
import { HOOK_EVENTS } from "../schema/manifest.js";
import { markdownAgents } from "../surfaces/agents.js";
import { markdownCommands } from "../surfaces/commands.js";
import { claudeStyleHook, hooksConfig } from "../surfaces/hooks.js";
import { httpEntry, mcpConfig, stdioEntry } from "../surfaces/mcp.js";
import { skillsDir } from "../surfaces/skills.js";

export const claude = defineHarness({
  id: "claude",
  label: "Claude Code",
  ...specRoot("claude"),
  dialect: canonicalDialect,
  kinds: {
    skill: skillsDir(loc("claude", "skills")),
    agent: markdownAgents(loc("claude", "agents"), { passthrough: true }),
    command: markdownCommands(loc("claude", "commands"), { passthrough: true }),
    mcpServer: mcpConfig({
      // User-scope servers live in ~/.claude.json, which sits beside ~/.claude rather than in it
      // unless CLAUDE_CONFIG_DIR moves both into one directory. A project's are in .mcp.json.
      ...mcpTarget("claude"),
      stdio: stdioEntry({ type: "stdio" }, { toolTimeout: { field: "timeout", unit: "ms" } }),
      // An unset variable is left as written and reported by `claude mcp list`.
      http: httpEntry({ type: "http" }, { envRef: (name) => `\${${name}}` }),
    }),
    hook: hooksConfig({
      ...hookTarget("claude"),
      // The canonical events are Claude Code's own.
      events: Object.fromEntries(HOOK_EVENTS.map((event) => [event, event])),
      projectDir: "$CLAUDE_PROJECT_DIR",
      item: claudeStyleHook,
    }),
  },
  notes: [
    {
      kinds: ["mcpServer"],
      scope: "local",
      text: "Claude Code asks each person to approve the project's .mcp.json servers the first time they open it",
    },
  ],
  sources: specSources("claude"),
});
