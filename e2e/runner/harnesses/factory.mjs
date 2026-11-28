import { ALL_EVENTS, MOCK_LLM, writeFile } from "../lib.mjs";

const exec = (prompt) => [
  "droid",
  "exec",
  "--model",
  "custom:probe-model",
  "--skip-permissions-unsafe",
  prompt,
];

export const factory = {
  id: "factory",
  sharesUserSkills: true,
  version: ["droid", "--version"],
  mock: "llm",
  // Takes the place of the home directory: .factory and .agents/skills are looked for inside it.
  relocate: (dir) => ({ env: { FACTORY_HOME_OVERRIDE: dir }, from: "", untouched: [".factory", ".agents"] }),
  // The same file agentdist registers hooks in, so the install has to keep this.
  setup(cell) {
    writeFile(
      cell.config(".factory", "settings.json"),
      `${JSON.stringify(
        {
          customModels: [
            {
              model: "probe-model",
              displayName: "Probe",
              baseUrl: MOCK_LLM,
              apiKey: "probe",
              provider: "anthropic",
              maxOutputTokens: 1024,
            },
          ],
        },
        null,
        2,
      )}\n`,
    );
  },
  async introspect(_cell, ctx) {
    await ctx.run(["droid", "mcp", "list"]);
  },
  session: (_cell, prompt) => exec(prompt),
  listed: ["skill", "agent", "mcpServer"],
  // MCP tools are deferred: only `<server>___<tool>` names reach the model.
  markers: { "mcpServer:probe": "stdio_listed", "mcpServer:probe-remote": "http_listed" },
  // A guard process outlives the session for a few seconds.
  leftovers: "droid-mcp-guard",
  hookEvents: ALL_EVENTS,
  // A subagent runs in Factory's daemon, which a headless `droid exec` here cannot reach.
  delegate: false,
  known: {
    "local/check:subdir": {
      because:
        "Started in a subdirectory of the project, Factory Droid 1.20.0 runs none of the project's hooks; it still loads the project's skills, subagents and MCP servers",
      detail: "lost: SessionStart .*SessionEnd never fired\\)$",
    },
  },
};
