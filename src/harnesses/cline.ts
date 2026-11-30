import { byScope, defineHarness, unsupported } from "../harness/define.js";
import { dialect, proseToolRef } from "../harness/dialect.js";
import { loc, mcpTarget, specRoot, specSources } from "../harness/spec.js";
import { markdownCommands } from "../surfaces/commands.js";
import { httpEntry, mcpConfig, stdioEntry } from "../surfaces/mcp.js";
import { sharedSkills } from "../surfaces/shared.js";
import { skillsDir } from "../surfaces/skills.js";

export const cline = defineHarness({
  id: "cline",
  label: "Cline",
  ...specRoot("cline"),
  dialect: dialect({ toolRef: proseToolRef }),
  kinds: {
    // A project's .agents/skills is read; the docs do not confirm ~/.agents/skills, so a user
    // install uses Cline's own directory.
    skill: byScope({
      user: skillsDir(loc("cline", "skills.user")),
      local: sharedSkills({ dir: loc("cline", "shared-skills.project") }),
    }),
    agent: unsupported("Cline does not document a subagent file format"),
    // Workflows.
    command: markdownCommands(loc("cline", "workflows"), {
      frontmatter: () => ({}),
      argumentsPlaceholder: null,
    }),
    // Cline has no project-level MCP file. The user's is in Cline's data directory, which
    // CLINE_DATA_DIR moves on its own, unless CLINE_MCP_SETTINGS_PATH names the file itself.
    mcpServer: mcpConfig({
      ...mcpTarget("cline"),
      stdio: stdioEntry(),
      // Header values are literal here, so a server that needs a variable is skipped.
      http: httpEntry({ type: "streamableHttp" }),
    }),
    hook: unsupported("Cline hooks are one script per event with their own input and output contract"),
  },
  sources: specSources(
    "cline",
    "https://docs.cline.bot/mcp/mcp-overview.md",
    "https://docs.cline.bot/customization/skills.md",
    "https://docs.cline.bot/getting-started/config.md",
  ),
});
