import { defineHarness, type LocCtx, unsupported } from "../harness/define.js";
import { dialect, proseSkillRef, proseToolRef } from "../harness/dialect.js";
import { configRootExists, xdgConfig } from "../harness/locations.js";
import { commandsAsSkills, SHARED_COMMAND_NOTE } from "../surfaces/commands.js";
import { httpEntry, mcpConfig, stdioEntry } from "../surfaces/mcp.js";
import { sharedSkills } from "../surfaces/shared.js";
import { jsonOrJsonc } from "./opencode.js";

const home = xdgConfig("amp");

export const amp = defineHarness({
  id: "amp",
  label: "Amp",
  configRoot: { user: home, local: ".amp" },
  detect: configRootExists(home),
  dialect: dialect({ toolRef: proseToolRef, skillRef: proseSkillRef }),
  kinds: {
    skill: sharedSkills(),
    agent: unsupported("Amp has no user-defined subagents"),
    // Amp has no command files; a skill is its slash command.
    command: commandsAsSkills(sharedSkills()),
    mcpServer: mcpConfig({
      file: {
        user: ({ configRoot }: LocCtx) => jsonOrJsonc(configRoot, "settings"),
        local: ({ configRoot }: LocCtx) => jsonOrJsonc(configRoot, "settings"),
      },
      format: "jsonc",
      // One flat key with a dot in its name, not a nested object.
      keyPath: ["amp.mcpServers"],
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
  sources: [
    "https://ampcode.com/docs/markdown/customize/mcp",
    "https://ampcode.com/docs/markdown/cli/settings",
    "https://ampcode.com/docs/markdown/customize/skills",
  ],
});
