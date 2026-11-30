import { defineHarness, unsupported } from "../harness/define.js";
import { dialect } from "../harness/dialect.js";
import { loc, mcpTarget, specRoot, specSources } from "../harness/spec.js";
import { markdownCommands } from "../surfaces/commands.js";
import { httpEntry, mcpConfig, stdioEntry } from "../surfaces/mcp.js";
import { sharedSkills } from "../surfaces/shared.js";

export const pi = defineHarness({
  id: "pi",
  label: "pi",
  // The user directory is ~/.pi/agent, but a project's is plain .pi.
  ...specRoot("pi"),
  dialect: dialect({ skillRef: (name) => `/skill:${name}` }),
  skillsApart: true,
  kinds: {
    skill: sharedSkills({ dir: loc("pi", "shared-skills") }),
    agent: unsupported("pi has no subagent definitions"),
    // Prompt templates.
    command: markdownCommands(loc("pi", "prompts"), {
      frontmatter: ({ description }) => ({ description }),
    }),
    mcpServer: mcpConfig({
      // The project file is read only once the user has trusted the project.
      ...mcpTarget("pi"),
      stdio: stdioEntry({}, { toolTimeout: { field: "timeout", unit: "s" } }),
      http: httpEntry(
        { type: "http" },
        { envRef: (name) => `\${${name}}`, toolTimeout: { field: "timeout", unit: "s" } },
      ),
    }),
    hook: unsupported("pi hooks are TypeScript extensions, not commands"),
  },
  notes: [
    {
      scope: "local",
      text: "pi loads a project's skills, prompts and MCP servers only once you trust the project",
    },
  ],
  sources: specSources(
    "pi",
    "https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/mcp.md",
    "https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/skills.md",
    "https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/prompt-templates.md",
  ),
});
