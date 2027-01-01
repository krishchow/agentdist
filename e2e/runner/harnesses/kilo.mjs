import { jsonNames, openaiCompatible } from "./opencode.mjs";

export const kilo = {
  id: "kilo",
  sharesUserSkills: true,
  version: ["kilo", "--version"],
  mock: "llm",
  relocate: (dir) => ({ env: { KILO_CONFIG_DIR: dir }, from: ".config/kilo", untouched: [".config/kilo"] }),
  env: () => ({ KILO_CONFIG_CONTENT: openaiCompatible() }),
  // With a server in its settings before it first runs, Kilo stops asking before shell commands, so
  // agentdist adds none until it has run.
  firstRun: ["kilo", "config", "check"],
  async introspect(_cell, ctx) {
    const skills = await ctx.run(["kilo", "debug", "skill"]);
    ctx.scanNameList(jsonNames(skills.stdout), ["skill"], "kilo debug skill");
    const agents = await ctx.run(["kilo", "agent", "list"]);
    ctx.scanNames(agents.stdout, ["agent"], "kilo agent list");
    const config = await ctx.run(["kilo", "debug", "config"]);
    ctx.scanNameList(jsonNames(config.stdout, "command"), ["command"], "kilo debug config");
    await ctx.run(["kilo", "mcp", "list"]);
  },
  // --auto: a headless run rejects a shell call that would otherwise ask, such as a skill's script.
  session: (_cell, prompt) => ["kilo", "run", "--auto", "-m", "probe/probe-model", prompt],
  unapproved: (_cell, prompt) => ["kilo", "run", "-m", "probe/probe-model", prompt],
  command: (_cell, name, arg) => ["kilo", "run", "-m", "probe/probe-model", "--command", name, arg],
  listed: ["skill", "agent", "mcpServer"],
  toolCall: false,
  hookEvents: [],
};
