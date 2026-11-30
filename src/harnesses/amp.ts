import { defineHarness, unsupported } from "../harness/define.js";
import { dialect, proseSkillRef, proseToolRef } from "../harness/dialect.js";
import { loc, mcpTarget, specRoot, specSources } from "../harness/spec.js";
import { commandsAsSkills, SHARED_COMMAND_NOTE } from "../surfaces/commands.js";
import { httpEntry, mcpConfig, stdioEntry } from "../surfaces/mcp.js";
import { sharedSkills } from "../surfaces/shared.js";

const skills = () => sharedSkills({ dir: loc("amp", "shared-skills") });

export const amp = defineHarness({
  id: "amp",
  label: "Amp",
  ...specRoot("amp"),
  dialect: dialect({ toolRef: proseToolRef, skillRef: proseSkillRef }),
  kinds: {
    skill: skills(),
    agent: unsupported("Amp has no user-defined subagents"),
    // Amp has no command files; a skill is its slash command.
    command: commandsAsSkills(skills()),
    mcpServer: mcpConfig({
      // settings.jsonc if the user keeps one, otherwise settings.json. The key is one flat key with
      // a dot in its name (`amp.mcpServers`), not a nested object.
      ...mcpTarget("amp"),
      stdio: stdioEntry(),
      http: httpEntry({}, { envRef: (name) => `\${${name}}` }),
    }),
    hook: unsupported("Amp hooks are code plugins, not commands"),
  },
  notes: [
    SHARED_COMMAND_NOTE,
    {
      kinds: ["mcpServer"],
      scope: "local",
      text: "Amp starts a project's MCP servers only once you approve each one (`amp mcp approve <name>`)",
    },
  ],
  sources: specSources("amp"),
});
