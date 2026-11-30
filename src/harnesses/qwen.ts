import { defineHarness } from "../harness/define.js";
import { CANONICAL_TOOLS, dialect } from "../harness/dialect.js";
import { hookTarget, loc, mcpTarget, specRoot, specSources } from "../harness/spec.js";
import { HOOK_EVENTS } from "../schema/manifest.js";
import { markdownAgents } from "../surfaces/agents.js";
import { markdownCommands } from "../surfaces/commands.js";
import { hooksConfig } from "../surfaces/hooks.js";
import { httpEntry, mcpConfig, stdioEntry } from "../surfaces/mcp.js";
import { sharedSkills } from "../surfaces/shared.js";

export const qwen = defineHarness({
  id: "qwen",
  label: "Qwen Code",
  ...specRoot("qwen"),
  // MCP tools are named as in Claude Code; the built-in tools are Gemini CLI's, mostly.
  dialect: dialect({
    tools: {
      Read: "read_file",
      Write: "write_file",
      Edit: "edit",
      Bash: "run_shell_command",
      Glob: "glob",
      Grep: "grep_search",
      WebFetch: "web_fetch",
      WebSearch: "web_search",
      Task: "agent",
      TodoWrite: "todo_write",
      NotebookEdit: null,
    },
  }),
  kinds: {
    skill: sharedSkills({ dir: loc("qwen", "shared-skills") }),
    agent: markdownAgents(loc("qwen", "agents")),
    // Markdown commands take Gemini's placeholder; a `$ARGUMENTS` in one reaches the model as written,
    // with the arguments appended after it.
    command: markdownCommands(loc("qwen", "commands"), { argumentsPlaceholder: "{{args}}" }),
    mcpServer: mcpConfig({
      ...mcpTarget("qwen"),
      stdio: stdioEntry({}, { toolTimeout: { field: "timeout", unit: "ms" } }),
      http: httpEntry(
        {},
        { url: "httpUrl", envRef: (name) => `\${${name}}`, toolTimeout: { field: "timeout", unit: "ms" } },
      ),
    }),
    hook: hooksConfig({
      ...hookTarget("qwen"),
      events: Object.fromEntries(HOOK_EVENTS.map((event) => [event, event])),
      projectDir: "$QWEN_PROJECT_DIR",
      // A matcher made only of Claude Code's tool names is accepted as it is.
      tools: Object.fromEntries(CANONICAL_TOOLS.map((tool) => [tool, tool])),
      item: (hook) => ({
        ...(hook.tools ? { matcher: hook.tools.join("|") } : {}),
        hooks: [
          {
            type: "command",
            command: hook.command,
            name: hook.name,
            ...(hook.timeoutSec ? { timeout: hook.timeoutSec } : {}),
          },
        ],
      }),
    }),
  },
  notes: [
    {
      kinds: ["hook"],
      scope: "local",
      text: "Qwen Code runs a project's hooks only with folder trust on and the folder trusted",
    },
  ],
  sources: specSources("qwen"),
});
