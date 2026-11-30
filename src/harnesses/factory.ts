import { defineHarness } from "../harness/define.js";
import { dialect, proseToolRef } from "../harness/dialect.js";
import { hookTarget, loc, mcpTarget, specRoot, specSources } from "../harness/spec.js";
import { HOOK_EVENTS } from "../schema/manifest.js";
import { markdownAgents } from "../surfaces/agents.js";
import { markdownCommands } from "../surfaces/commands.js";
import { claudeStyleHook, hooksConfig } from "../surfaces/hooks.js";
import { httpEntry, mcpConfig, stdioEntry } from "../surfaces/mcp.js";
import { sharedSkills } from "../surfaces/shared.js";

export const factory = defineHarness({
  id: "factory",
  label: "Factory Droid",
  // FACTORY_HOME_OVERRIDE replaces the home directory for Factory: .factory and .agents/skills.
  ...specRoot("factory"),
  dialect: dialect({
    toolRef: proseToolRef,
    tools: {
      Read: "Read",
      Write: "Create",
      Edit: "Edit",
      Bash: "Execute",
      Glob: "Glob",
      Grep: "Grep",
      WebFetch: "FetchUrl",
      WebSearch: "WebSearch",
      // Not available to a droid, and always included, respectively: neither is listed.
      Task: null,
      TodoWrite: null,
      NotebookEdit: null,
    },
    // A droid is given whole MCP servers through its own `mcpServers` field, not single tools.
    mcpGrant: () => null,
  }),
  kinds: {
    skill: sharedSkills({ dir: loc("factory", "shared-skills") }),
    // Same markdown subagents as everyone else; Factory calls them droids.
    agent: markdownAgents(loc("factory", "droids"), { tools: "list" }),
    command: markdownCommands(loc("factory", "commands")),
    mcpServer: mcpConfig({
      ...mcpTarget("factory"),
      stdio: stdioEntry({ type: "stdio" }),
      // An unset variable fails the connection with an error that names it.
      http: httpEntry({ type: "http" }, { envRef: (name) => `\${${name}}` }),
    }),
    // In settings.json rather than hooks.json: an event in hooks.json replaces the same event in
    // settings.json, so writing there would silently switch off hooks the user already has.
    hook: hooksConfig({
      ...hookTarget("factory"),
      events: Object.fromEntries(HOOK_EVENTS.map((event) => [event, event])),
      projectDir: "$FACTORY_PROJECT_DIR",
      item: claudeStyleHook,
    }),
  },
  sources: specSources("factory"),
});
