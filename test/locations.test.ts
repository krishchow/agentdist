import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Env } from "../src/harness/define.js";
import { HARNESSES } from "../src/harnesses/index.js";
import { configRootOf } from "../src/ops/plan.js";
import { SCOPES, type Scope } from "../src/schema/manifest.js";
import { sandbox } from "./helpers.js";
import { rawOps, where } from "./support/where.js";

/**
 * Where every harness puts things, spelled out. The golden files plan with no variables set on a
 * machine with no files, so they cannot see a relocation variable, XDG_CONFIG_HOME, a `.jsonc` the
 * user keeps, or OpenCode's older config dialect. This file can, and it states each path literally
 * so that moving where the paths come from cannot move the paths.
 *
 * A line is `<kind> <directory or config file>`, with `@ <key>` for the key registrations go under
 * and `(also …)` for the other places the harness reads the same thing from. See `where`.
 */

const machine = (vars: Record<string, string> = {}): Env => ({
  home: "/h",
  projectRoot: "/r",
  vars,
  platform: "linux",
});

const lines = (text: string): string[] =>
  text
    .trim()
    .split("\n")
    .map((line) => line.trim());

const DEFAULT: Record<string, Record<Scope, string>> = {
  claude: {
    user: `
      root /h/.claude
      skill /h/.claude/skills
      agent /h/.claude/agents
      command /h/.claude/commands
      mcpServer /h/.claude.json @ mcpServers
      hook /h/.claude/settings.json @ hooks
    `,
    local: `
      root /r/.claude
      skill /r/.claude/skills
      agent /r/.claude/agents
      command /r/.claude/commands
      mcpServer /r/.mcp.json @ mcpServers
      hook /r/.claude/settings.json @ hooks
    `,
  },
  codex: {
    user: `
      root /h/.codex
      skill /h/.agents/skills
      agent /h/.codex/agents
      command /h/.agents/skills
      mcpServer /h/.codex/config.toml @ mcp_servers
      hook /h/.codex/hooks.json @ hooks
    `,
    local: `
      root /r/.codex
      skill /r/.agents/skills
      agent /r/.codex/agents
      command /r/.agents/skills
      mcpServer /r/.codex/config.toml @ mcp_servers
      hook /r/.codex/hooks.json @ hooks
    `,
  },
  cursor: {
    user: `
      root /h/.cursor
      skill /h/.agents/skills (also /h/.claude/skills)
      agent /h/.cursor/agents
      command /h/.cursor/commands
      mcpServer /h/.cursor/mcp.json @ mcpServers
      hook /h/.cursor/hooks.json @ hooks
    `,
    local: `
      root /r/.cursor
      skill /r/.agents/skills (also /r/.claude/skills)
      agent /r/.cursor/agents
      command /r/.cursor/commands
      mcpServer /r/.cursor/mcp.json @ mcpServers
      hook /r/.cursor/hooks.json @ hooks
    `,
  },
  copilot: {
    user: `
      root /h/.copilot
      skill /h/.copilot/skills
      agent /h/.copilot/agents
      command /h/.copilot/skills
      mcpServer /h/.copilot/mcp-config.json @ mcpServers
      hook /h/.copilot/hooks
    `,
    local: `
      root /r/.github
      skill /r/.github/skills
      agent /r/.github/agents
      command /r/.github/skills
      mcpServer /r/.github/mcp.json @ mcpServers
      hook /r/.github/hooks (also /r/.claude/settings.json)
    `,
  },
  gemini: {
    user: `
      root /h/.gemini
      skill /h/.agents/skills
      agent /h/.gemini/agents
      command /h/.gemini/commands
      mcpServer /h/.gemini/settings.json @ mcpServers
      hook /h/.gemini/settings.json @ hooks
    `,
    local: `
      root /r/.gemini
      skill /r/.agents/skills
      agent /r/.gemini/agents
      command /r/.gemini/commands
      mcpServer /r/.gemini/settings.json @ mcpServers
      hook /r/.gemini/settings.json @ hooks
    `,
  },
  opencode: {
    user: `
      root /h/.config/opencode
      skill /h/.agents/skills
      agent /h/.config/opencode/agents
      command /h/.config/opencode/commands
      mcpServer /h/.config/opencode/opencode.json @ mcp > servers
    `,
    local: `
      root /r/.opencode
      skill /r/.agents/skills
      agent /r/.opencode/agents
      command /r/.opencode/commands
      mcpServer /r/opencode.json @ mcp > servers
    `,
  },
  factory: {
    user: `
      root /h/.factory
      skill /h/.agents/skills
      agent /h/.factory/droids
      command /h/.factory/commands
      mcpServer /h/.factory/mcp.json @ mcpServers
      hook /h/.factory/settings.json @ hooks
    `,
    local: `
      root /r/.factory
      skill /r/.agents/skills
      agent /r/.factory/droids
      command /r/.factory/commands
      mcpServer /r/.factory/mcp.json @ mcpServers
      hook /r/.factory/settings.json @ hooks
    `,
  },
  devin: {
    user: `
      root /h/.config/devin
      skill /h/.agents/skills (also /h/.claude/skills)
      agent /h/.config/devin/agents
      command /h/.config/devin/skills
      mcpServer /h/.config/devin/mcp_config.json @ mcpServers
      hook /h/.config/devin/config.json @ hooks (also /h/.claude/settings.json)
    `,
    local: `
      root /r/.devin
      skill /r/.agents/skills (also /r/.claude/skills)
      agent /r/.devin/agents
      command /r/.devin/skills
      mcpServer /r/.devin/mcp_config.json @ mcpServers
      hook /r/.devin/hooks.v1.json @ (top level) (also /r/.claude/settings.json)
    `,
  },
  cline: {
    user: `
      root /h/.cline
      skill /h/.cline/skills
      command /h/.cline/workflows
      mcpServer /h/.cline/data/settings/cline_mcp_settings.json @ mcpServers
    `,
    local: `
      root /r/.cline
      skill /r/.agents/skills
      command /r/.cline/workflows
    `,
  },
  kilo: {
    user: `
      root /h/.config/kilo
      skill /h/.agents/skills
      agent /h/.config/kilo/agents
      command /h/.config/kilo/commands
      mcpServer /h/.config/kilo/kilo.json @ mcp
    `,
    local: `
      root /r/.kilo
      skill /r/.agents/skills
      agent /r/.kilo/agents
      command /r/.kilo/commands
      mcpServer /r/kilo.json @ mcp
    `,
  },
  qwen: {
    user: `
      root /h/.qwen
      skill /h/.agents/skills
      agent /h/.qwen/agents
      command /h/.qwen/commands
      mcpServer /h/.qwen/settings.json @ mcpServers
      hook /h/.qwen/settings.json @ hooks
    `,
    local: `
      root /r/.qwen
      skill /r/.agents/skills
      agent /r/.qwen/agents
      command /r/.qwen/commands
      mcpServer /r/.qwen/settings.json @ mcpServers
      hook /r/.qwen/settings.json @ hooks
    `,
  },
  amp: {
    user: `
      root /h/.config/amp
      skill /h/.agents/skills
      command /h/.agents/skills
      mcpServer /h/.config/amp/settings.json @ amp.mcpServers
    `,
    local: `
      root /r/.amp
      skill /r/.agents/skills
      command /r/.agents/skills
      mcpServer /r/.amp/settings.json @ amp.mcpServers
    `,
  },
  pi: {
    user: `
      root /h/.pi/agent
      skill /h/.agents/skills
      command /h/.pi/agent/prompts
      mcpServer /h/.pi/agent/mcp.json @ mcpServers
    `,
    local: `
      root /r/.pi
      skill /r/.agents/skills
      command /r/.pi/prompts
      mcpServer /r/.pi/mcp.json @ mcpServers
    `,
  },
  goose: {
    user: `
      root /h/.config/goose
      skill /h/.agents/skills
      agent /h/.goose/agents
      command /h/.agents/skills
      mcpServer /h/.config/goose/config.yaml @ extensions
      hook /h/.agents/plugins
    `,
    local: `
      root /r/.goose
      skill /r/.agents/skills
      agent /r/.goose/agents
      command /r/.agents/skills
      hook /r/.agents/plugins
    `,
  },
  zed: {
    user: `
      root /h/.config/zed
      skill /h/.agents/skills
      command /h/.agents/skills
      mcpServer /h/.config/zed/settings.json @ context_servers
    `,
    local: `
      root /r/.zed
      skill /r/.agents/skills
      command /r/.agents/skills
    `,
  },
};

const RELOCATED: Array<{ harness: string; name: string; user: string }> = [
  {
    harness: "claude",
    name: "CLAUDE_CONFIG_DIR",
    user: `
      root /alt/claude
      skill /alt/claude/skills
      agent /alt/claude/agents
      command /alt/claude/commands
      mcpServer /alt/claude/.claude.json @ mcpServers
      hook /alt/claude/settings.json @ hooks
    `,
  },
  {
    harness: "codex",
    name: "CODEX_HOME",
    user: `
      root /alt/codex
      skill /h/.agents/skills
      agent /alt/codex/agents
      command /h/.agents/skills
      mcpServer /alt/codex/config.toml @ mcp_servers
      hook /alt/codex/hooks.json @ hooks
    `,
  },
  {
    harness: "copilot",
    name: "COPILOT_HOME",
    user: `
      root /alt/copilot
      skill /alt/copilot/skills
      agent /alt/copilot/agents
      command /alt/copilot/skills
      mcpServer /alt/copilot/mcp-config.json @ mcpServers
      hook /alt/copilot/hooks
    `,
  },
  {
    harness: "gemini",
    name: "GEMINI_CLI_HOME",
    user: `
      root /alt/gemini/.gemini
      skill /alt/gemini/.agents/skills
      agent /alt/gemini/.gemini/agents
      command /alt/gemini/.gemini/commands
      mcpServer /alt/gemini/.gemini/settings.json @ mcpServers
      hook /alt/gemini/.gemini/settings.json @ hooks
    `,
  },
  {
    harness: "opencode",
    name: "OPENCODE_CONFIG_DIR",
    user: `
      root /alt/opencode
      skill /h/.agents/skills
      agent /alt/opencode/agents
      command /alt/opencode/commands
      mcpServer /alt/opencode/opencode.json @ mcp > servers
    `,
  },
  {
    harness: "factory",
    name: "FACTORY_HOME_OVERRIDE",
    user: `
      root /alt/factory/.factory
      skill /alt/factory/.agents/skills
      agent /alt/factory/.factory/droids
      command /alt/factory/.factory/commands
      mcpServer /alt/factory/.factory/mcp.json @ mcpServers
      hook /alt/factory/.factory/settings.json @ hooks
    `,
  },
  {
    harness: "cline",
    name: "CLINE_DIR",
    user: `
      root /alt/cline
      skill /alt/cline/skills
      command /alt/cline/workflows
      mcpServer /alt/cline/data/settings/cline_mcp_settings.json @ mcpServers
    `,
  },
  {
    harness: "kilo",
    name: "KILO_CONFIG_DIR",
    user: `
      root /alt/kilo
      skill /h/.agents/skills
      agent /alt/kilo/agents
      command /alt/kilo/commands
      mcpServer /alt/kilo/kilo.json @ mcp
    `,
  },
  {
    harness: "qwen",
    name: "QWEN_HOME",
    user: `
      root /alt/qwen
      skill /h/.agents/skills
      agent /alt/qwen/agents
      command /alt/qwen/commands
      mcpServer /alt/qwen/settings.json @ mcpServers
      hook /alt/qwen/settings.json @ hooks
    `,
  },
  {
    harness: "pi",
    name: "PI_CODING_AGENT_DIR",
    user: `
      root /alt/pi
      skill /h/.agents/skills
      command /alt/pi/prompts
      mcpServer /alt/pi/mcp.json @ mcpServers
    `,
  },
  {
    harness: "cline",
    name: "CLINE_MCP_SETTINGS_PATH",
    user: `
      root /h/.cline
      skill /h/.cline/skills
      command /h/.cline/workflows
      mcpServer /alt/cline @ mcpServers
    `,
  },
];

const XDG: Record<string, string> = {
  opencode: `
    root /xdg/opencode
    skill /h/.agents/skills
    agent /xdg/opencode/agents
    command /xdg/opencode/commands
    mcpServer /xdg/opencode/opencode.json @ mcp > servers
  `,
  devin: `
    root /xdg/devin
    skill /h/.agents/skills (also /h/.claude/skills)
    agent /xdg/devin/agents
    command /xdg/devin/skills
    mcpServer /xdg/devin/mcp_config.json @ mcpServers
    hook /xdg/devin/config.json @ hooks (also /h/.claude/settings.json)
  `,
  kilo: `
    root /xdg/kilo
    skill /h/.agents/skills
    agent /xdg/kilo/agents
    command /xdg/kilo/commands
    mcpServer /xdg/kilo/kilo.json @ mcp
  `,
  amp: `
    root /xdg/amp
    skill /h/.agents/skills
    command /h/.agents/skills
    mcpServer /xdg/amp/settings.json @ amp.mcpServers
  `,
  goose: `
    root /xdg/goose
    skill /h/.agents/skills
    agent /h/.goose/agents
    command /h/.agents/skills
    mcpServer /xdg/goose/config.yaml @ extensions
    hook /h/.agents/plugins
  `,
  zed: `
    root /xdg/zed
    skill /h/.agents/skills
    command /h/.agents/skills
    mcpServer /xdg/zed/settings.json @ context_servers
  `,
};

const defaults = (id: string, scope: Scope): string[] => lines(DEFAULT[id]![scope]);

describe("locations with nothing set", () => {
  it("covers every harness", () => {
    expect(Object.keys(DEFAULT)).toEqual(HARNESSES.map((h) => h.id));
  });

  for (const harness of HARNESSES) {
    it(`${harness.id}`, () => {
      expect(where(harness, "user", machine())).toEqual(defaults(harness.id, "user"));
      expect(where(harness, "local", machine())).toEqual(defaults(harness.id, "local"));
    });
  }
});

describe("a relocation variable", () => {
  for (const { harness, name, user } of RELOCATED) {
    const env = machine({ [name]: `/alt/${harness}` });

    it(`${name} moves ${harness}'s user locations`, () => {
      expect(where(harness, "user", env)).toEqual(lines(user));
    });

    it(`${name} moves nothing in a project, and nothing of another harness`, () => {
      expect(where(harness, "local", env)).toEqual(defaults(harness, "local"));
      for (const other of HARNESSES) {
        if (other.id === harness) continue;
        expect(where(other, "user", env), other.id).toEqual(defaults(other.id, "user"));
        expect(where(other, "local", env), other.id).toEqual(defaults(other.id, "local"));
      }
    });

    // One rule for every variable: it relocates only when it is set, not empty and absolute. A
    // relative value would otherwise install under whatever directory the command was run from.
    it(`${name} is ignored when it is empty or relative`, () => {
      for (const value of ["", "alt", "./alt", "alt/dir", "~/alt"]) {
        expect(where(harness, "user", machine({ [name]: value })), JSON.stringify(value)).toEqual(
          defaults(harness, "user"),
        );
      }
    });

    // A location that is the variable's value is the value as the user wrote it, so it is the same
    // string an earlier install recorded. What is under it is joined on, which tidies it.
    it(`${name} is taken as written, with a trailing slash or a ".." in it`, () => {
      const tidy = `/alt/${harness}`;
      for (const value of [`${tidy}/`, `/alt/x/../${harness}`]) {
        const expected = lines(user).map((line) =>
          line === `root ${tidy}`
            ? `root ${value}`
            : line.startsWith(`mcpServer ${tidy} @`)
              ? line.replace(tidy, value)
              : line,
        );
        expect(where(harness, "user", machine({ [name]: value })), value).toEqual(expected);
      }
    });
  }

  it("is taken as written by XDG_CONFIG_HOME's harnesses too, which are all under it", () => {
    for (const value of ["/xdg/", "/x/../xdg"]) {
      for (const [id, moved] of Object.entries(XDG)) {
        expect(where(id, "user", machine({ XDG_CONFIG_HOME: value })), `${id} ${value}`).toEqual(
          lines(moved),
        );
      }
    }
  });

  // Cline keeps its data directory inside its config directory unless CLINE_DATA_DIR moves it,
  // and the MCP settings file is in the data directory.
  describe("CLINE_DATA_DIR", () => {
    const mcp = (vars: Record<string, string>) =>
      where("cline", "user", machine(vars)).filter((line) => line.startsWith("mcpServer "));

    it("moves Cline's MCP settings and nothing else", () => {
      const env = machine({ CLINE_DATA_DIR: "/alt/data" });
      expect(where("cline", "user", env)).toEqual([
        "root /h/.cline",
        "skill /h/.cline/skills",
        "command /h/.cline/workflows",
        "mcpServer /alt/data/settings/cline_mcp_settings.json @ mcpServers",
      ]);
      expect(where("cline", "local", env)).toEqual(defaults("cline", "local"));
      for (const other of HARNESSES) {
        if (other.id !== "cline") expect(where(other, "user", env)).toEqual(defaults(other.id, "user"));
      }
    });

    it("wins over CLINE_DIR for the data directory, and loses to CLINE_MCP_SETTINGS_PATH", () => {
      expect(mcp({ CLINE_DIR: "/alt/cline", CLINE_DATA_DIR: "/alt/data" })).toEqual([
        "mcpServer /alt/data/settings/cline_mcp_settings.json @ mcpServers",
      ]);
      expect(mcp({ CLINE_DATA_DIR: "/alt/data", CLINE_MCP_SETTINGS_PATH: "/alt/mcp.json" })).toEqual([
        "mcpServer /alt/mcp.json @ mcpServers",
      ]);
    });

    it("is ignored when it is empty or relative", () => {
      for (const value of ["", "data", "./data"]) {
        expect(mcp({ CLINE_DATA_DIR: value }), JSON.stringify(value)).toEqual([
          "mcpServer /h/.cline/data/settings/cline_mcp_settings.json @ mcpServers",
        ]);
      }
    });
  });
});

// HARNESSES is public, and so is spreading one of its members into a harness of one's own. Such a
// harness says where its config directory is, and what the built-in one keeps in its directory
// has to be in that one: a location is handed `configRoot` and must use it.
describe("a harness defined from a built-in one, with a config directory of its own", () => {
  const own = { user: () => "/opt/corp", local: ".corp" };
  const fork = (id: string) => {
    const base = HARNESSES.find((h) => h.id === id)!;
    return { ...base, id: `${id}-fork`, configRoot: own };
  };

  it("keeps Claude Code's files in its own directory, and the two beside it where they are", () => {
    expect(where(fork("claude"), "user", machine())).toEqual([
      "root /opt/corp",
      "skill /opt/corp/skills",
      "agent /opt/corp/agents",
      "command /opt/corp/commands",
      "mcpServer /h/.claude.json @ mcpServers",
      "hook /opt/corp/settings.json @ hooks",
    ]);
    expect(where(fork("claude"), "local", machine())).toEqual([
      "root /r/.corp",
      "skill /r/.corp/skills",
      "agent /r/.corp/agents",
      "command /r/.corp/commands",
      "mcpServer /r/.mcp.json @ mcpServers",
      "hook /r/.corp/settings.json @ hooks",
    ]);
  });

  it("does the same for a directory the built-in one finds through XDG or a variable", () => {
    for (const env of [
      machine(),
      machine({ XDG_CONFIG_HOME: "/xdg", OPENCODE_CONFIG_DIR: "/alt/opencode" }),
    ]) {
      expect(where(fork("opencode"), "user", env)).toEqual([
        "root /opt/corp",
        "skill /h/.agents/skills",
        "agent /opt/corp/agents",
        "command /opt/corp/commands",
        "mcpServer /opt/corp/opencode.json @ mcp > servers",
      ]);
    }
    expect(where(fork("copilot"), "local", machine())).toEqual([
      "root /r/.corp",
      "skill /r/.corp/skills",
      "agent /r/.corp/agents",
      "command /r/.corp/skills",
      "mcpServer /r/.corp/mcp.json @ mcpServers",
      "hook /r/.corp/hooks (also /r/.claude/settings.json)",
    ]);
  });

  for (const harness of HARNESSES) {
    it(`${harness.id}: what is in its config directory moves, and nothing else does`, () => {
      for (const scope of SCOPES) {
        const env = machine();
        const from = configRootOf(harness, scope, env);
        const to = configRootOf(fork(harness.id), scope, env);
        const moved = (path: string) =>
          path === from ? to : path.startsWith(`${from}/`) ? `${to}${path.slice(from.length)}` : path;
        const builtIn = rawOps(harness, scope, env).map(({ op }) => op.path);
        expect(builtIn.length).toBeGreaterThan(0);
        expect(
          rawOps(fork(harness.id), scope, env).map(({ op }) => op.path),
          scope,
        ).toEqual(builtIn.map(moved));
      }
    });
  }
});

describe("XDG_CONFIG_HOME", () => {
  const env = machine({ XDG_CONFIG_HOME: "/xdg" });

  for (const harness of HARNESSES) {
    const moved = XDG[harness.id];
    it(`${moved ? "moves" : "does not move"} ${harness.id}`, () => {
      expect(where(harness, "user", env)).toEqual(moved ? lines(moved) : defaults(harness.id, "user"));
      expect(where(harness, "local", env)).toEqual(defaults(harness.id, "local"));
    });
  }

  it("is ignored when it is relative or empty", () => {
    for (const value of ["xdg", "./xdg", ""]) {
      for (const id of Object.keys(XDG)) {
        expect(where(id, "user", machine({ XDG_CONFIG_HOME: value })), id).toEqual(defaults(id, "user"));
      }
    }
  });

  it("gives way to the harness's own variable", () => {
    const both = (name: string) => machine({ XDG_CONFIG_HOME: "/xdg", [name]: "/own" });
    expect(where("opencode", "user", both("OPENCODE_CONFIG_DIR"))[0]).toBe("root /own");
    expect(where("kilo", "user", both("KILO_CONFIG_DIR"))[0]).toBe("root /own");
  });
});

describe("a .jsonc config the user keeps", () => {
  const touch = (path: string, content = "{}\n") => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  };
  const mcp = (id: string, scope: Scope, env: Env) =>
    where(id, scope, env).filter((line) => line.startsWith("mcpServer "));

  const cases: Array<{ harness: string; user: string[]; local: string[]; key: string }> = [
    {
      harness: "opencode",
      user: [".config", "opencode", "opencode"],
      local: ["opencode"],
      key: "mcp > servers",
    },
    { harness: "kilo", user: [".config", "kilo", "kilo"], local: ["kilo"], key: "mcp" },
    {
      harness: "amp",
      user: [".config", "amp", "settings"],
      local: [".amp", "settings"],
      key: "amp.mcpServers",
    },
  ];

  for (const { harness, user, local, key } of cases) {
    it(`${harness} uses .json when there is no .jsonc`, () => {
      const env = sandbox();
      // A .json beside it changes nothing: it is the default either way.
      touch(`${join(env.home, ...user)}.json`);
      expect(mcp(harness, "user", env)).toEqual([`mcpServer ${join(env.home, ...user)}.json @ ${key}`]);
      expect(mcp(harness, "local", env)).toEqual([
        `mcpServer ${join(env.projectRoot, ...local)}.json @ ${key}`,
      ]);
    });

    it(`${harness} uses the .jsonc when there is one, at each scope on its own`, () => {
      const env = sandbox();
      touch(`${join(env.home, ...user)}.jsonc`);
      touch(`${join(env.home, ...user)}.json`);
      expect(mcp(harness, "user", env)).toEqual([`mcpServer ${join(env.home, ...user)}.jsonc @ ${key}`]);
      expect(mcp(harness, "local", env)).toEqual([
        `mcpServer ${join(env.projectRoot, ...local)}.json @ ${key}`,
      ]);
      touch(`${join(env.projectRoot, ...local)}.jsonc`);
      expect(mcp(harness, "local", env)).toEqual([
        `mcpServer ${join(env.projectRoot, ...local)}.jsonc @ ${key}`,
      ]);
    });
  }

  it("is looked for in the relocated directory", () => {
    const env = sandbox();
    const xdg = join(env.home, "xdg");
    const own = join(env.home, "own");
    touch(join(xdg, "opencode", "opencode.jsonc"));
    touch(join(xdg, "amp", "settings.jsonc"));
    touch(join(own, "kilo.jsonc"));
    const moved = { ...env, vars: { XDG_CONFIG_HOME: xdg, KILO_CONFIG_DIR: own } };
    expect(mcp("opencode", "user", moved)).toEqual([
      `mcpServer ${join(xdg, "opencode", "opencode.jsonc")} @ mcp > servers`,
    ]);
    expect(mcp("amp", "user", moved)).toEqual([
      `mcpServer ${join(xdg, "amp", "settings.jsonc")} @ amp.mcpServers`,
    ]);
    expect(mcp("kilo", "user", moved)).toEqual([`mcpServer ${join(own, "kilo.jsonc")} @ mcp`]);
  });

  it("OpenCode keeps the flat dialect of a file that already uses it", () => {
    const env = sandbox();
    const file = join(env.projectRoot, "opencode.json");
    touch(file, `{ "mcp": { "theirs": { "type": "local", "command": ["x"] } } }\n`);
    expect(mcp("opencode", "local", env)).toEqual([`mcpServer ${file} @ mcp`]);
    // The user file has no servers, so it gets the current dialect.
    touch(join(env.home, ".config", "opencode", "opencode.jsonc"), `{ // theirs\n  "mcp": {} }\n`);
    expect(mcp("opencode", "user", env)).toEqual([
      `mcpServer ${join(env.home, ".config", "opencode", "opencode.jsonc")} @ mcp > servers`,
    ]);
    // A file already in the current dialect stays in it, whatever else is beside `servers`.
    touch(file, `{ "mcp": { "servers": {}, "theirs": { "type": "local", "command": ["x"] } } }\n`);
    expect(mcp("opencode", "local", env)).toEqual([`mcpServer ${file} @ mcp > servers`]);
  });
});

describe("detection", () => {
  it("is whether the user config directory exists, wherever it has been moved to", () => {
    for (const harness of HARNESSES) {
      const env = sandbox();
      expect(harness.detect(env), harness.id).toBe(false);
      mkdirSync(harness.configRoot.user(env), { recursive: true });
      expect(harness.detect(env), harness.id).toBe(true);
    }
    for (const { harness: id, name } of RELOCATED) {
      if (name === "CLINE_MCP_SETTINGS_PATH") continue;
      const harness = HARNESSES.find((h) => h.id === id)!;
      const env = sandbox();
      mkdirSync(harness.configRoot.user(env), { recursive: true });
      const moved = { ...env, vars: { [name]: join(env.home, "moved") } };
      expect(harness.detect(moved), `${id} with ${name}`).toBe(false);
      mkdirSync(harness.configRoot.user(moved), { recursive: true });
      expect(harness.detect(moved), `${id} with ${name}`).toBe(true);
    }
  });
});
