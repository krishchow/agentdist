import { defineHarness } from "../harness/define.js";
import { dialect, noToolGrants, proseToolRef } from "../harness/dialect.js";
import { hookTarget, loc, mcpTarget, reads, specRoot, specSources } from "../harness/spec.js";
import { markdownAgents } from "../surfaces/agents.js";
import { commandsAsSkills } from "../surfaces/commands.js";
import { anchored, claudeStyleHook, hooksConfig } from "../surfaces/hooks.js";
import { httpEntry, mcpConfig, stdioEntry } from "../surfaces/mcp.js";
import { sharedSkills } from "../surfaces/shared.js";
import { skillsDir } from "../surfaces/skills.js";

/** Devin CLI and Devin Local in Devin Desktop, which is what Windsurf became. */
export const devin = defineHarness({
  id: "devin",
  label: "Devin (Windsurf)",
  ...specRoot("devin"),
  dialect: dialect({ toolRef: proseToolRef, ...noToolGrants }),
  kinds: {
    // .claude/skills is imported for projects only.
    // Devin reads Claude Code's skills at both scopes, and lists a skill in both places twice.
    skill: sharedSkills({
      dir: loc("devin", "shared-skills"),
      alsoReads: [reads("devin", "claude-skills")],
    }),
    agent: markdownAgents(loc("devin", "agents"), { folderFile: "AGENT.md" }),
    // Workflows have no documented user-level directory under the Devin config home.
    // The CLI's slash commands are skills; it does not read .devin/workflows, and `devin migrate
    // workflows` turns workflows into skills. In Devin's own directories, not the shared one.
    command: commandsAsSkills(skillsDir(loc("devin", "skills"))),
    mcpServer: mcpConfig({
      ...mcpTarget("devin"),
      stdio: stdioEntry(),
      http: httpEntry({ transport: "http" }, { envRef: (name) => `\${env:${name}}` }),
    }),
    hook: hooksConfig({
      // A project has a hooks file of its own, with the events at its top level; a user's hooks
      // are under the `hooks` key of the main config file.
      ...hookTarget("devin"),
      events: {
        SessionStart: "SessionStart",
        SessionEnd: "SessionEnd",
        UserPromptSubmit: "UserPromptSubmit",
        PreToolUse: "PreToolUse",
        PostToolUse: "PostToolUse",
        Stop: "Stop",
      },
      projectDir: "$DEVIN_PROJECT_DIR",
      tools: { Bash: "exec", Read: "read", Write: "write", Edit: "edit" },
      // Devin also runs Claude Code's hooks, so one installed there is not registered again.
      alsoReads: [reads("devin", "claude-settings")],
      // The matcher is an unanchored regular expression, so it is pinned to whole tool names.
      item: (hook) => claudeStyleHook({ ...hook, tools: hook.tools ? [anchored(hook.tools)] : undefined }),
    }),
  },
  notes: [
    {
      scope: "local",
      text: "Devin runs in a project only once you have trusted it in an interactive session",
    },
  ],
  sources: specSources(
    "devin",
    "https://docs.devin.ai/cli/extensibility/mcp/configuration.md",
    "https://docs.devin.ai/cli/extensibility/skills/overview.md",
    "https://docs.devin.ai/cli/subagents.md",
    "https://docs.devin.ai/desktop/cascade.md",
    "https://docs.devin.ai/cli/extensibility/hooks/overview.md",
  ),
});
