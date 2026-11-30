import { defineHarness, unsupported } from "../harness/define.js";
import { dialect } from "../harness/dialect.js";
import { loc, mcpTarget, specRoot, specSources } from "../harness/spec.js";
import { commandsAsSkills, SHARED_COMMAND_NOTE } from "../surfaces/commands.js";
import { httpEntry, mcpConfig, stdioEntry } from "../surfaces/mcp.js";
import { sharedSkills } from "../surfaces/shared.js";

const skills = () => sharedSkills({ dir: loc("zed", "shared-skills") });

export const zed = defineHarness({
  id: "zed",
  label: "Zed",
  ...specRoot("zed"),
  dialect: dialect({ toolRef: (server, tool) => `mcp:${server}:${tool}` }),
  kinds: {
    skill: skills(),
    agent: unsupported("Zed has no subagent definition files"),
    // A skill is Zed's slash command.
    command: commandsAsSkills(skills()),
    mcpServer: mcpConfig({
      // Zed does not document whether project settings may declare context servers, so only the
      // user's settings are written: the spec has no project file to install into.
      ...mcpTarget("zed"),
      stdio: stdioEntry(),
      // Header values are literal here, so a server that needs a variable is skipped.
      http: httpEntry(),
    }),
    hook: unsupported("Zed has no lifecycle hooks"),
  },
  notes: [SHARED_COMMAND_NOTE],
  sources: specSources("zed"),
});
