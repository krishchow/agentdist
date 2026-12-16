import { defineHarness } from "../harness/define.js";
import { dialect, noToolGrants, proseToolRef } from "../harness/dialect.js";
import { hookTarget, loc, mcpTarget, reads, specRoot, specSources } from "../harness/spec.js";
import { markdownAgents } from "../surfaces/agents.js";
import { markdownCommands } from "../surfaces/commands.js";
import { hooksConfig } from "../surfaces/hooks.js";
import { httpEntry, mcpConfig, stdioEntry } from "../surfaces/mcp.js";
import { sharedSkills } from "../surfaces/shared.js";

export const cursor = defineHarness({
  id: "cursor",
  label: "Cursor",
  ...specRoot("cursor"),
  // Subagent frontmatter has no tool list, and the docs do not give MCP tools a fixed identifier.
  dialect: dialect({ toolRef: proseToolRef, ...noToolGrants }),
  kinds: {
    // The shared directory is the one written; Cursor finds Claude Code's skills as well.
    skill: sharedSkills({
      dir: loc("cursor", "shared-skills"),
      alsoReads: [reads("cursor", "claude-skills")],
    }),
    // User-level subagents load in the editor but not in the Cursor CLI.
    agent: markdownAgents(loc("cursor", "agents")),
    command: markdownCommands(loc("cursor", "commands")),
    mcpServer: mcpConfig({
      ...mcpTarget("cursor"),
      // A server gets little more than PATH from the CLI, so each variable it needs is referenced.
      // Not the documented `${env:NAME}`: when NAME is unset the server gets that text literally.
      // `${NAME:-}` gives it an empty value instead (checked in the e2e image, CLI 2026.11.22).
      stdio: stdioEntry({ type: "stdio" }, { envRef: (name) => `\${${name}:-}` }),
      http: httpEntry({}, { envRef: (name) => `\${env:${name}}` }),
    }),
    hook: hooksConfig({
      ...hookTarget("cursor"),
      preamble: [{ keyPath: ["version"], value: 1 }],
      events: {
        SessionStart: "sessionStart",
        SessionEnd: "sessionEnd",
        UserPromptSubmit: "beforeSubmitPrompt",
        PreToolUse: "preToolUse",
        PostToolUse: "postToolUse",
        Stop: "stop",
        SubagentStop: "subagentStop",
        PreCompact: "preCompact",
      },
      // Claude Code's variable, which Cursor also sets, so a command is byte for byte the one
      // installed for Claude Code: Cursor runs Claude Code's hooks too, and drops one that is
      // identical to its own. It skips Claude Code's file when no group in it has a matcher, so
      // Cursor always gets its own copy.
      projectDir: "$CLAUDE_PROJECT_DIR",
      shareScriptsWith: "claude",
      // An edit is a Write here; there is no separate Edit tool.
      tools: { Bash: "Shell", Read: "Read", Write: "Write", Edit: "Write", Grep: "Grep", Task: "Task" },
      // Entries are flat: no group around the command.
      item: (hook) => ({
        command: hook.command,
        ...(hook.tools ? { matcher: hook.tools.join("|") } : {}),
        ...(hook.timeoutSec ? { timeout: hook.timeoutSec } : {}),
      }),
    }),
  },
  notes: [
    { scope: "local", text: "Cursor's CLI runs in a project only once you trust it" },
    {
      kinds: ["mcpServer"],
      scope: "local",
      text: "Cursor asks you to approve the project's MCP servers (or run `cursor-agent mcp enable <name>`)",
    },
    {
      kinds: ["agent"],
      scope: "user",
      text: "Cursor's CLI does not load user-level subagents; the editor does. Install at project scope for both",
    },
  ],
  sources: specSources("cursor"),
});
