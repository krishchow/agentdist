import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { install, missingEnv, status, uninstall } from "../src/api.js";
import { canonicalJson } from "../src/executor/config.js";
import { hashBytes } from "../src/executor/ledger.js";
import { defineHarness, unsupported } from "../src/harness/define.js";
import { dialect } from "../src/harness/dialect.js";
import { dotHome, inConfig, inHome, inProject } from "../src/harness/locations.js";
import { claude } from "../src/harnesses/claude.js";
import { cline } from "../src/harnesses/cline.js";
import { codex } from "../src/harnesses/codex.js";
import { copilot } from "../src/harnesses/copilot.js";
import { cursor } from "../src/harnesses/cursor.js";
import { devin } from "../src/harnesses/devin.js";
import { factory } from "../src/harnesses/factory.js";
import { gemini } from "../src/harnesses/gemini.js";
import { kilo } from "../src/harnesses/kilo.js";
import { opencode } from "../src/harnesses/opencode.js";
import { pi } from "../src/harnesses/pi.js";
import { qwen } from "../src/harnesses/qwen.js";
import { zed } from "../src/harnesses/zed.js";
import type { Package } from "../src/ir/nodes.js";
import { markdownAgents } from "../src/surfaces/agents.js";
import { httpEntry, mcpConfig, stdioEntry } from "../src/surfaces/mcp.js";
import { skillsDir } from "../src/surfaces/skills.js";
import { demo, read, sandbox } from "./helpers.js";

const types = (result: { actions: Array<{ type: string }> }) =>
  [...new Set(result.actions.map((a) => a.type))].sort();

describe("install into Claude Code", () => {
  it("writes skills, agents, commands and the MCP entry at user scope", () => {
    const env = sandbox();
    const result = install({ pkg: demo(), harnesses: [claude], scope: "user", env });
    expect(result.applied).toBe(true);
    expect(result.conflicts).toEqual([]);

    const skill = read(env.home, ".claude/skills/demo-setup/SKILL.md");
    expect(skill).toContain("name: demo-setup");
    expect(skill).toContain("Call mcp__demo__doctor first");
    expect(skill).toContain("node ~/.claude/skills/demo-setup/scripts/run.mjs check");
    expect(skill).toContain("continue with /demo-ship-it or hand off to `demo-reviewer`");
    expect(skill).toContain("This is demo 1.2.3. Leave ${{ github.token }} and {{ handlebars }} alone.");

    const script = join(env.home, ".claude/skills/demo-setup/scripts/run.mjs");
    expect(read(script)).toContain("{{skill_dir}} stays literal in a script");
    expect(statSync(script).mode & 0o111).not.toBe(0);
    expect(read(env.home, ".claude/skills/demo-ship-it/references/notes.md")).toContain("mcp__demo__status");

    const agent = read(env.home, ".claude/agents/demo-reviewer.md");
    expect(agent).toContain("tools: Read, Grep, Bash, mcp__demo__doctor");
    expect(agent).toContain("model: sonnet");
    expect(agent).toContain("color: blue");

    expect(read(env.home, ".claude/commands/demo-ship.md")).toContain("Ship $ARGUMENTS using /demo-ship-it.");

    expect(JSON.parse(read(env.home, ".claude.json"))).toEqual({
      mcpServers: {
        demo: {
          type: "stdio",
          command: "npx",
          args: ["-y", "demo-mcp@1.2.3"],
          env: { DEMO_MODE: "1" },
          timeout: 300000,
        },
        "demo-remote": {
          type: "http",
          url: "https://mcp.example.com/mcp",
          // A reference for Claude Code to resolve; the installer never sees the token.
          headers: { Authorization: "Bearer ${DEMO_API_TOKEN}", "X-Client": "demo" },
        },
      },
    });

    expect(JSON.parse(read(env.home, ".claude/settings.json"))).toEqual({
      hooks: {
        PreToolUse: [
          {
            matcher: "Bash|Edit",
            hooks: [{ type: "command", command: 'node "$HOME/.claude/hooks/demo"/guard.mjs', timeout: 10 }],
          },
        ],
        SessionStart: [{ hooks: [{ type: "command", command: "echo demo ready" }] }],
      },
    });
    expect(statSync(join(env.home, ".claude/hooks/demo/guard.mjs")).mode & 0o111).not.toBe(0);
    expect(status("demo", env).user?.harnesses).toEqual(["claude"]);
  });

  it("uses repo-relative paths and .mcp.json at local scope", () => {
    const env = sandbox();
    install({ pkg: demo(), harnesses: [claude], scope: "local", env });
    expect(read(env.projectRoot, ".claude/skills/demo-setup/SKILL.md")).toContain(
      "node .claude/skills/demo-setup/scripts/run.mjs check",
    );
    expect(JSON.parse(read(env.projectRoot, ".mcp.json")).mcpServers.demo.command).toBe("npx");
    expect(existsSync(join(env.projectRoot, ".agentdist"))).toBe(false);
    expect(status("demo", env).local?.harnesses).toEqual(["claude"]);
    expect(existsSync(join(env.home, ".claude"))).toBe(false);
  });

  it("honours CLAUDE_CONFIG_DIR", () => {
    const env = sandbox();
    env.vars.CLAUDE_CONFIG_DIR = join(env.home, "elsewhere");
    install({ pkg: demo(), harnesses: [claude], scope: "user", env });
    expect(existsSync(join(env.home, "elsewhere/skills/demo-setup/SKILL.md"))).toBe(true);
    expect(existsSync(join(env.home, "elsewhere/.claude.json"))).toBe(true);
  });

  it("puts shared skills under a variable that replaces the home directory, and only for that harness", () => {
    const env = sandbox({ DEMO_API_TOKEN: "t" });
    env.vars.GEMINI_CLI_HOME = join(env.home, "gemini-home");
    env.vars.FACTORY_HOME_OVERRIDE = join(env.home, "factory-home");
    install({ pkg: demo(), harnesses: [gemini, factory, codex], scope: "user", env });
    for (const home of ["gemini-home", "factory-home", "."]) {
      expect(existsSync(join(env.home, home, ".agents/skills/demo-setup/SKILL.md"))).toBe(true);
    }
    expect(existsSync(join(env.home, "factory-home/.factory/mcp.json"))).toBe(true);
    expect(existsSync(join(env.home, "gemini-home/.gemini/settings.json"))).toBe(true);
  });

  it.each([
    [codex, "CODEX_HOME", ".codex"],
    [copilot, "COPILOT_HOME", ".copilot"],
    [qwen, "QWEN_HOME", ".qwen"],
    [opencode, "OPENCODE_CONFIG_DIR", ".config/opencode"],
    [kilo, "KILO_CONFIG_DIR", ".config/kilo"],
    [cline, "CLINE_DIR", ".cline"],
    [pi, "PI_CODING_AGENT_DIR", ".pi"],
  ] as const)("writes %s's own directory where %s says, and nothing where it was", (harness, name, dir) => {
    const env = sandbox({ DEMO_API_TOKEN: "t" });
    const moved = join(dirname(env.home), "moved");
    env.vars[name] = moved;
    const result = install({ pkg: demo(), harnesses: [harness], scope: "user", env });
    expect(result.applied).toBe(true);
    expect(existsSync(moved)).toBe(true);
    expect(existsSync(join(env.home, dir))).toBe(false);
    uninstall({ pkgName: "demo", scope: "user", env });
    expect(existsSync(moved)).toBe(false);
  });

  it("installs a file with no references byte for byte, apart from its name", () => {
    const env = sandbox();
    const pkg = demo();
    pkg.manifest.namespace = "none";
    install({ pkg, harnesses: [claude], scope: "user", env });
    expect(read(env.home, ".claude/skills/ship-it/SKILL.md")).toBe(read(pkg.root, "skills/ship-it/SKILL.md"));
  });

  it("is idempotent", () => {
    const env = sandbox();
    install({ pkg: demo(), harnesses: [claude], scope: "user", env });
    expect(types(install({ pkg: demo(), harnesses: [claude], scope: "user", env }))).toEqual(["unchanged"]);
  });

  it("leaves the user's own config entries and comments alone", () => {
    const env = sandbox();
    const before = `{\n  "numStartups": 3,\n  "mcpServers": {\n    "mine": { "command": "x" }\n  }\n}\n`;
    writeFileSync(join(env.home, ".claude.json"), before);
    install({ pkg: demo(), harnesses: [claude], scope: "user", env });
    expect(read(env.home, ".claude.json")).toContain('"mine": { "command": "x" }');
    uninstall({ pkgName: "demo", scope: "user", env });
    expect(read(env.home, ".claude.json")).toBe(before);
  });

  it("writes nothing in a dry run", () => {
    const env = sandbox();
    const result = install({ pkg: demo(), harnesses: [claude], scope: "user", env, dryRun: true });
    expect(types(result)).toEqual(["create"]);
    expect(existsSync(join(env.home, ".claude"))).toBe(false);
    expect(existsSync(join(env.home, ".agentdist"))).toBe(false);
    expect(existsSync(join(env.home, ".local/state/agentdist"))).toBe(false);
  });
});

describe("install records", () => {
  it("keeps a skills-only checkout clean and separates installations by scope and checkout", () => {
    const env = sandbox();
    const state = join(env.home, "custom-state");
    env.vars.XDG_STATE_HOME = state;
    const pkg = demo();
    pkg.nodes = pkg.nodes.filter((node) => node.kind === "skill");
    const request = { pkg, harnesses: [claude], env };
    const local = install({ ...request, scope: "local" });
    const user = install({ ...request, scope: "user" });
    expect(readdirSync(env.projectRoot)).toEqual([".claude"]);
    expect(existsSync(join(env.home, ".agentdist"))).toBe(false);
    expect(local.ledgerFile.startsWith(join(state, "agentdist/projects/"))).toBe(true);
    expect(user.ledgerFile).toBe(join(state, "agentdist/user/demo.json"));
    expect(status("demo", env).local?.package).toBe("demo");

    renameSync(env.projectRoot, `${env.projectRoot}-old`);
    mkdirSync(env.projectRoot);
    expect(status("demo", env).local).toBeUndefined();
    expect(uninstall({ pkgName: "demo", scope: "local", env }).applied).toBe(false);
    expect(status("demo", env).user?.package).toBe("demo");
  });

  it("migrates a legacy hook and its registration on reinstall, leaving unrelated files alone", () => {
    const env = sandbox();
    const root = env.projectRoot;
    const script = ".agentdist/demo/hooks/guard.mjs";
    const settings = ".claude/settings.json";
    const old = {
      hooks: [{ type: "command", command: 'node "$CLAUDE_PROJECT_DIR/.agentdist/demo/hooks"/guard.mjs' }],
    };
    const harnesses = ["claude"];
    mkdirSync(dirname(join(root, script)), { recursive: true });
    mkdirSync(join(root, ".claude"));
    writeFileSync(join(root, script), "old");
    writeFileSync(join(root, settings), JSON.stringify({ hooks: { PreToolUse: [old] } }));
    writeFileSync(join(root, ".agentdist/keep"), "mine");
    const legacy = join(root, ".agentdist/demo.json");
    writeFileSync(
      legacy,
      JSON.stringify({
        ledgerVersion: 1,
        package: "demo",
        version: "1.2.3",
        scope: "local",
        engine: "0.1.1",
        installedAt: new Date().toISOString(),
        harnesses,
        files: { [script]: { hash: hashBytes("old"), harnesses } },
        configs: [],
        items: [
          {
            path: settings,
            format: "json",
            keyPath: ["hooks", "PreToolUse"],
            hash: hashBytes(canonicalJson(old)),
            harnesses,
            createdFile: true,
            createdFrom: 1,
          },
        ],
      }),
    );

    const request = { pkg: demo(), harnesses: [claude], scope: "local" as const, env };
    expect(status("demo", env).local?.engine).toBe("0.1.1");
    const preview = install({ ...request, dryRun: true });
    expect(existsSync(legacy)).toBe(true);
    expect(existsSync(preview.ledgerFile)).toBe(false);
    const result = install(request);
    expect(existsSync(result.ledgerFile)).toBe(true);
    expect(readdirSync(join(root, ".agentdist"))).toEqual(["keep"]);
    expect(read(root, settings)).not.toContain(".agentdist");
    expect(read(root, settings).match(/guard\.mjs/g)).toHaveLength(1);
    expect(existsSync(join(root, ".claude/hooks/demo/guard.mjs"))).toBe(true);
    uninstall({ pkgName: "demo", scope: "local", env });
    expect(existsSync(join(root, ".claude"))).toBe(false);
    expect(read(root, ".agentdist/keep")).toBe("mine");
  });
});

describe("ownership", () => {
  it("refuses to overwrite a file or entry it did not install, unless forced", () => {
    const env = sandbox();
    const mine = join(env.home, ".claude/skills/demo-setup/SKILL.md");
    mkdirSync(dirname(mine), { recursive: true });
    writeFileSync(mine, "mine");
    writeFileSync(
      join(env.home, ".claude.json"),
      JSON.stringify({ mcpServers: { demo: { command: "other" } } }),
    );

    const refused = install({ pkg: demo(), harnesses: [claude], scope: "user", env });
    expect(refused.applied).toBe(false);
    expect(refused.conflicts.map((c) => c.target)).toEqual([
      "~/.claude/skills/demo-setup/SKILL.md",
      "~/.claude.json → mcpServers.demo",
    ]);
    expect(read(mine)).toBe("mine");
    expect(existsSync(join(env.home, ".claude/agents"))).toBe(false);

    const forced = install({ pkg: demo(), harnesses: [claude], scope: "user", env, force: true });
    expect(forced.applied).toBe(true);
    expect(read(mine)).toContain("name: demo-setup");
    expect(dirname(forced.backupDir!)).toBe(tmpdir());
    expect(statSync(forced.backupDir!).mode & 0o077).toBe(0);
    expect(read(forced.backupDir!, ".claude/skills/demo-setup/SKILL.md")).toBe("mine");
    expect(JSON.parse(read(forced.backupDir!, ".claude.json")).mcpServers.demo.command).toBe("other");
  });

  it("adopts an identical entry that is already there", () => {
    const env = sandbox();
    const entry = {
      type: "stdio",
      command: "npx",
      args: ["-y", "demo-mcp@1.2.3"],
      env: { DEMO_MODE: "1" },
      timeout: 300000,
    };
    writeFileSync(join(env.home, ".claude.json"), JSON.stringify({ mcpServers: { demo: entry } }));
    const result = install({ pkg: demo(), harnesses: [claude], scope: "user", env });
    expect(result.actions.find((a) => a.target.includes("mcpServers.demo"))?.type).toBe("adopt");
  });

  it("keeps a file that was already there, through updates and uninstall", () => {
    const env = sandbox();
    install({ pkg: demo(), harnesses: [claude], scope: "local", env });
    const skill = join(env.projectRoot, ".claude/skills/demo-ship-it/SKILL.md");
    const setup = join(env.projectRoot, ".claude/skills/demo-setup/SKILL.md");
    const original = read(skill);
    // A fresh machine: the files are committed, and only one of them is still missing.
    const fresh = { ...env, home: sandbox().home };
    rmSync(setup);
    const adopted = install({ pkg: demo(), harnesses: [claude], scope: "local", env: fresh });
    expect(adopted.actions.find((a) => a.target.endsWith("demo-ship-it/SKILL.md"))?.type).toBe("adopt");
    install({ pkg: demo(), harnesses: [claude], scope: "local", env: fresh });

    const next = demo();
    next.nodes = next.nodes.filter((n) => n.name !== "ship-it");
    const dropped = install({ pkg: next, harnesses: [claude], scope: "local", env: fresh });
    expect(dropped.actions.find((a) => a.target.endsWith("demo-ship-it/SKILL.md"))?.type).toBe("keep");

    install({ pkg: demo(), harnesses: [claude], scope: "local", env: fresh });
    uninstall({ pkgName: "demo", scope: "local", env: fresh });
    expect(read(skill)).toBe(original);
    expect(existsSync(setup)).toBe(false);
  });

  it("backs up a file the user edited before updating it", () => {
    const env = sandbox();
    install({ pkg: demo(), harnesses: [claude], scope: "user", env });
    const skill = join(env.home, ".claude/skills/demo-ship-it/SKILL.md");
    writeFileSync(skill, "my edits");
    const result = install({ pkg: demo(), harnesses: [claude], scope: "user", env });
    expect(read(skill)).toContain("# Ship it");
    expect(read(result.backupDir!, ".claude/skills/demo-ship-it/SKILL.md")).toBe("my edits");
  });

  it("removes what a new version no longer ships, and nothing else", () => {
    const env = sandbox();
    install({ pkg: demo(), harnesses: [claude], scope: "user", env });
    const neighbour = join(env.home, ".claude/skills/demo-mine/SKILL.md");
    mkdirSync(dirname(neighbour), { recursive: true });
    writeFileSync(neighbour, "the prefix alone is not ownership");

    const next: Package = demo();
    next.nodes = next.nodes.filter(
      (n) => n.name !== "ship-it" && n.kind !== "mcpServer" && n.kind !== "command",
    );
    const result = install({ pkg: next, harnesses: [claude], scope: "user", env });
    expect(result.applied).toBe(true);
    expect(existsSync(join(env.home, ".claude/skills/demo-ship-it"))).toBe(false);
    expect(existsSync(join(env.home, ".claude/commands"))).toBe(false);
    // The engine created .claude.json, and nothing is left in it, so it goes too.
    expect(existsSync(join(env.home, ".claude.json"))).toBe(false);
    expect(read(neighbour)).toBe("the prefix alone is not ownership");
  });

  it("keeps a config entry the user edited when uninstalling", () => {
    const env = sandbox();
    install({ pkg: demo(), harnesses: [claude], scope: "user", env });
    const file = join(env.home, ".claude.json");
    const config = JSON.parse(readFileSync(file, "utf8"));
    config.mcpServers.demo.args = ["-y", "demo-mcp@latest"];
    writeFileSync(file, JSON.stringify(config, null, 2));
    const result = uninstall({ pkgName: "demo", scope: "user", env });
    expect(result.actions.find((a) => a.type === "keep")?.target).toBe("~/.claude.json → mcpServers.demo");
    expect(JSON.parse(read(file)).mcpServers.demo.args).toEqual(["-y", "demo-mcp@latest"]);
    expect(existsSync(join(env.home, ".claude/skills"))).toBe(false);
    expect(status("demo", env)).toEqual({});
  });

  it("gives the user's own config file back byte for byte on uninstall", () => {
    const env = sandbox({ DEMO_API_TOKEN: "t" });
    const files = {
      // Gemini: MCP servers and hooks in one settings file, written before the install.
      ".gemini/settings.json": `{\n  "security": { "auth": { "selectedType": "gemini-api-key" } }\n}\n`,
      // Zed: JSONC with a comment.
      ".config/zed/settings.json": `// mine\n{\n  "theme": "One Dark"\n}\n`,
    };
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(env.home, path)), { recursive: true });
      writeFileSync(join(env.home, path), content);
    }
    install({ pkg: demo(), harnesses: [gemini, zed], scope: "user", env });
    expect(JSON.parse(read(env.home, ".gemini/settings.json")).hooks).toBeDefined();
    uninstall({ pkgName: "demo", scope: "user", env });
    for (const [path, content] of Object.entries(files)) expect(read(env.home, path)).toBe(content);
  });

  it("keeps a container it created once the user has put something of theirs in it", () => {
    const env = sandbox({ DEMO_API_TOKEN: "t" });
    mkdirSync(join(env.home, ".gemini"));
    writeFileSync(join(env.home, ".gemini/settings.json"), "{}\n");
    install({ pkg: demo(), harnesses: [gemini], scope: "user", env });
    const file = join(env.home, ".gemini/settings.json");
    const config = JSON.parse(read(file));
    config.mcpServers.mine = { command: "mine" };
    writeFileSync(file, JSON.stringify(config, null, 2));
    uninstall({ pkgName: "demo", scope: "user", env });
    expect(JSON.parse(read(file))).toEqual({ mcpServers: { mine: { command: "mine" } } });
  });

  it("rolls every write back when one fails", () => {
    const env = sandbox();
    install({ pkg: demo(), harnesses: [claude], scope: "user", env });
    const skill = join(env.home, ".claude/skills/demo-ship-it/SKILL.md");
    const before = read(skill);
    const next = demo();
    const ship = next.nodes.find((n) => n.kind === "skill" && n.name === "ship-it");
    if (ship?.kind === "skill") ship.doc.body = "changed";
    // An inline TOML-style trap is not available in JSON, so break the config file's directory instead.
    const server = next.nodes.find((n) => n.kind === "mcpServer");
    if (server?.kind === "mcpServer" && server.transport === "stdio") server.command = "changed";
    const broken = defineHarness({
      ...claude,
      kinds: {
        ...claude.kinds,
        mcpServer: mcpConfig({
          file: { user: inHome(".claude", "skills", "demo-setup", "SKILL.md", "impossible.json") },
          format: "json",
          keyPath: ["mcpServers"],
          stdio: stdioEntry(),
          http: httpEntry(),
        }),
      },
    });
    expect(() =>
      install({ pkg: next, harnesses: [broken], scope: "user", env, registry: [broken] }),
    ).toThrow();
    expect(read(skill)).toBe(before);
  });
});

describe("hooks", () => {
  const settings = (env: { home: string }) => join(env.home, ".claude/settings.json");

  it("adds one element to the user's hook lists and takes only that one back out", () => {
    const env = sandbox();
    const before = `{
  // my settings
  "model": "opus",
  "hooks": {
    "PreToolUse": [
      { "matcher": "Bash", "hooks": [{ "type": "command", "command": "mine.sh" }] }
    ]
  }
}
`;
    mkdirSync(join(env.home, ".claude"));
    writeFileSync(settings(env), before);
    install({ pkg: demo(), harnesses: [claude], scope: "user", env });
    const after = read(settings(env));
    expect(after).toContain("// my settings");
    expect(after).toContain('{ "matcher": "Bash", "hooks": [{ "type": "command", "command": "mine.sh" }] }');
    expect(after).toContain("guard.mjs");
    expect(after).toContain("echo demo ready");

    // Installing again does not register the hook twice.
    install({ pkg: demo(), harnesses: [claude], scope: "user", env });
    expect(read(settings(env)).match(/guard\.mjs/g)).toHaveLength(1);

    uninstall({ pkgName: "demo", scope: "user", env });
    expect(read(settings(env))).toBe(before);
    expect(existsSync(join(env.home, ".agentdist"))).toBe(false);
    expect(existsSync(join(env.home, ".local/state/agentdist"))).toBe(false);
  });

  it("replaces its own registration when the hook changes, and leaves one the user edited", () => {
    const env = sandbox();
    install({ pkg: demo(), harnesses: [claude], scope: "user", env });
    const next = demo();
    const guard = next.nodes.find((n) => n.kind === "hook" && n.name === "guard");
    if (guard?.kind === "hook") guard.timeoutSec = 30;
    install({ pkg: next, harnesses: [claude], scope: "user", env });
    const hooks = JSON.parse(read(settings(env))).hooks;
    expect(hooks.PreToolUse).toHaveLength(1);
    expect(hooks.PreToolUse[0].hooks[0].timeout).toBe(30);

    // The user changes the registration: it no longer matches what was written, so it is theirs.
    hooks.PreToolUse[0].matcher = "Bash";
    writeFileSync(settings(env), JSON.stringify({ hooks }, null, 2));
    uninstall({ pkgName: "demo", scope: "user", env });
    expect(JSON.parse(read(settings(env))).hooks).toEqual({ PreToolUse: [hooks.PreToolUse[0]] });
  });

  it("puts scripts under each harness root and removes them independently", () => {
    const env = sandbox();
    env.vars.CODEX_HOME = join(env.home, "custom codex");
    install({ pkg: demo(), harnesses: [claude, codex], scope: "user", env });
    const script = "hooks/demo/guard.mjs";
    expect(read(env.home, ".claude", script)).toBe(read(env.vars.CODEX_HOME, script));
    const config = JSON.parse(read(env.vars.CODEX_HOME, "hooks.json"));
    expect(config.hooks.PreToolUse[0].hooks[0].command).toBe(
      'node "$HOME/custom codex/hooks/demo"/guard.mjs',
    );
    uninstall({ pkgName: "demo", scope: "user", env, harnessIds: ["claude"] });
    expect(existsSync(join(env.home, ".claude", script))).toBe(false);
    expect(existsSync(join(env.vars.CODEX_HOME, script))).toBe(true);
  });

  it("does not register a hook twice for a harness that also runs Claude Code's", () => {
    const env = sandbox();
    install({ pkg: demo(), harnesses: [claude, devin], scope: "local", env });
    expect(read(env.projectRoot, ".claude/settings.json")).toContain("guard.mjs");
    expect(existsSync(join(env.projectRoot, ".devin/hooks.v1.json"))).toBe(false);
  });

  it("lets Copilot run Claude Code's project hooks instead of a file of its own", () => {
    // In a project Copilot runs both, so a hook in each would fire twice per Copilot session.
    const env = sandbox();
    const hookFile = join(env.projectRoot, ".github/hooks/demo-guard.json");
    install({ pkg: demo(), harnesses: [claude, copilot], scope: "local", env });
    expect(existsSync(join(env.projectRoot, ".github/hooks"))).toBe(false);
    const settings = join(env.projectRoot, ".claude/settings.json");
    expect(read(settings)).toContain("guard.mjs");
    const item = status("demo", env).local?.items.find((i) => i.keyPath.join(".") === "hooks.PreToolUse");
    expect(item?.harnesses).toEqual(["claude", "copilot"]);

    // Without the package, removing Claude Code keeps the registration Copilot still uses, and
    // says that it did.
    const kept = uninstall({ pkgName: "demo", scope: "local", env, harnessIds: ["claude"] });
    expect(read(settings)).toContain("guard.mjs");
    expect(existsSync(join(env.projectRoot, ".claude/hooks/demo/guard.mjs"))).toBe(true);
    expect(kept.diagnostics.map((d) => `${d.level} ${d.harness}`)).toEqual(["warn claude", "next copilot"]);
    expect(kept.diagnostics[0]!.message).toContain(".claude/settings.json");
    // The next install gives Copilot a file of its own and takes the registration back out.
    install({ pkg: demo(), harnesses: [copilot], scope: "local", env });
    expect(existsSync(hookFile)).toBe(true);
    expect(existsSync(settings)).toBe(false);

    uninstall({ pkgName: "demo", scope: "local", env });
    expect(existsSync(join(env.projectRoot, ".github"))).toBe(false);
  });

  it("plans the harnesses that stay again when one is removed and the package is at hand", () => {
    const env = sandbox({ DEMO_API_TOKEN: "t" });
    const pkg = demo();
    const settings = join(env.projectRoot, ".claude/settings.json");
    install({ pkg, harnesses: [claude, copilot, cursor], scope: "local", env });
    expect(existsSync(join(env.projectRoot, ".github/hooks"))).toBe(false);
    expect(existsSync(join(env.projectRoot, ".agents/skills"))).toBe(false);

    const dry = uninstall({
      pkgName: "demo",
      scope: "local",
      env,
      harnessIds: ["claude"],
      pkg,
      dryRun: true,
    });
    expect(dry.actions.some((a) => a.type === "create" && a.target.includes(".github/hooks"))).toBe(true);
    expect(existsSync(settings)).toBe(true);

    // Copilot gets the hook file it left to Claude Code, Cursor the skills it read from
    // .claude/skills, and nothing of Claude Code's is left for Claude Code to run.
    const result = uninstall({ pkgName: "demo", scope: "local", env, harnessIds: ["claude"], pkg });
    expect(result.applied).toBe(true);
    expect(result.diagnostics).toEqual([]);
    expect(existsSync(join(env.projectRoot, ".github/hooks/demo-guard.json"))).toBe(true);
    expect(existsSync(join(env.projectRoot, ".agents/skills/demo-setup/SKILL.md"))).toBe(true);
    expect(existsSync(join(env.projectRoot, ".claude"))).toBe(false);
    expect(status("demo", env).local?.harnesses).toEqual(["copilot", "cursor"]);

    // The same as installing for those two in the first place.
    const fresh = sandbox({ DEMO_API_TOKEN: "t" });
    install({ pkg, harnesses: [copilot, cursor], scope: "local", env: fresh });
    const ledgerOf = (e: typeof env) => {
      const { installedAt: _, ...rest } = status("demo", e).local!;
      return rest;
    };
    expect(ledgerOf(env)).toEqual(ledgerOf(fresh));

    uninstall({ pkgName: "demo", scope: "local", env, pkg });
    expect(readdirSync(env.projectRoot)).toEqual([]);
  });

  it("plans a project install knowing what the user install put in the shared skills", () => {
    const env = sandbox({ DEMO_API_TOKEN: "t" });
    install({ pkg: demo(), harnesses: [codex], scope: "user", env });
    expect(existsSync(join(env.home, ".agents/skills/demo-ship/SKILL.md"))).toBe(true);
    const result = install({ pkg: demo(), harnesses: [cursor, claude], scope: "local", env });
    expect(existsSync(join(env.projectRoot, ".cursor/commands/demo-ship.md"))).toBe(false);
    expect(existsSync(join(env.projectRoot, ".claude/commands/demo-ship.md"))).toBe(true);
    expect(result.diagnostics.filter((d) => d.node === "command:ship" && d.level === "info")).toHaveLength(1);

    // Once the user install is gone, the next project install gives Cursor its own command.
    uninstall({ pkgName: "demo", scope: "user", env });
    install({ pkg: demo(), harnesses: [cursor], scope: "local", env });
    expect(existsSync(join(env.projectRoot, ".cursor/commands/demo-ship.md"))).toBe(true);
  });

  it("removes with the ledger alone when the package at hand is another version", () => {
    const env = sandbox();
    install({ pkg: demo(), harnesses: [claude, copilot], scope: "local", env });
    const newer = { ...demo(), version: "9.9.9" };
    const result = uninstall({ pkgName: "demo", scope: "local", env, harnessIds: ["claude"], pkg: newer });
    expect(read(env.projectRoot, ".claude/settings.json")).toContain("guard.mjs");
    expect(result.diagnostics[0]!.message).toContain("this is 9.9.9");
  });

  it("gives Copilot its own user hooks, since it does not run Claude Code's", () => {
    const env = sandbox();
    install({ pkg: demo(), harnesses: [claude, copilot], scope: "user", env });
    expect(read(env.home, ".claude/settings.json")).toContain("guard.mjs");
    expect(existsSync(join(env.home, ".copilot/hooks/demo-guard.json"))).toBe(true);
  });

  it("gives Cursor its own hooks, with Claude Code's command so Cursor runs one of the two", () => {
    // Cursor skips a Claude Code settings file whose groups have no matcher, so it cannot rely on
    // Claude Code's copy; it drops a Claude Code hook whose command is identical to its own.
    const env = sandbox();
    install({ pkg: demo(), harnesses: [claude, cursor], scope: "local", env });
    const claudeHook = JSON.parse(read(env.projectRoot, ".claude/settings.json")).hooks.PreToolUse[0]
      .hooks[0];
    expect(JSON.parse(read(env.projectRoot, ".cursor/hooks.json"))).toEqual({
      version: 1,
      hooks: {
        preToolUse: [{ command: claudeHook.command, matcher: "Shell|Write", timeout: 10 }],
        sessionStart: [{ command: "echo demo ready" }],
      },
    });
    expect(claudeHook.command).toBe('node "$CLAUDE_PROJECT_DIR/.claude/hooks/demo"/guard.mjs');
    uninstall({ pkgName: "demo", scope: "local", env });
    expect(existsSync(join(env.projectRoot, ".cursor"))).toBe(false);
  });

  it("leaves a key that was already there when it arrived", () => {
    const env = sandbox();
    mkdirSync(join(env.projectRoot, ".cursor"));
    const mine = { version: 1, hooks: { stop: [{ command: "mine.sh" }] } };
    writeFileSync(join(env.projectRoot, ".cursor/hooks.json"), JSON.stringify(mine, null, 2));
    install({ pkg: demo(), harnesses: [cursor], scope: "local", env });
    uninstall({ pkgName: "demo", scope: "local", env });
    expect(JSON.parse(read(env.projectRoot, ".cursor/hooks.json"))).toEqual(mine);
  });
});

describe("remote MCP servers", () => {
  it("are written in each harness's own shape, never with a credential", () => {
    const env = sandbox();
    env.vars.DEMO_API_TOKEN = "s3cret";
    install({ pkg: demo(), harnesses: [codex, cursor, gemini], scope: "user", env });
    const toml = read(env.home, ".codex/config.toml");
    expect(toml).toContain('bearer_token_env_var = "DEMO_API_TOKEN"');
    expect(
      JSON.parse(read(env.home, ".cursor/mcp.json")).mcpServers["demo-remote"].headers.Authorization,
    ).toBe("Bearer ${env:DEMO_API_TOKEN}");
    expect(JSON.parse(read(env.home, ".gemini/settings.json")).mcpServers["demo-remote"].httpUrl).toBe(
      "https://mcp.example.com/mcp",
    );
    for (const file of [
      ".codex/config.toml",
      ".cursor/mcp.json",
      ".gemini/settings.json",
      ".local/state/agentdist/user/demo.json",
    ]) {
      expect(read(env.home, file)).not.toContain("s3cret");
    }
  });

  it("are skipped, with the reason, where a header cannot read the environment", () => {
    const env = sandbox();
    const result = install({ pkg: demo(), harnesses: [zed], scope: "user", env });
    expect(result.diagnostics.find((d) => d.node === "mcpServer:demo-remote")?.message).toMatch(
      /Zed cannot read DEMO_API_TOKEN from the environment/,
    );
    expect(Object.keys(JSON.parse(read(env.home, ".config/zed/settings.json")).context_servers)).toEqual([
      "demo",
    ]);
  });

  it("says which variables are not set where the installer runs", () => {
    const env = sandbox();
    expect(missingEnv(demo(), env).map((m) => [m.name, m.reason])).toEqual([
      ["DEMO_API_TOKEN", "sent to the demo-remote server"],
    ]);
    env.vars.DEMO_API_TOKEN = "x";
    expect(missingEnv(demo(), env)).toEqual([]);
  });
});

describe("harnesses that share a directory", () => {
  const shared = (id: string, agents: string) => {
    const home = dotHome(`.${id}`);
    return defineHarness({
      id,
      label: id,
      configRoot: { user: home, local: `.${id}` },
      detect: () => false,
      dialect: dialect(),
      kinds: {
        skill: skillsDir({ user: inHome(".agents", "skills"), local: inProject(".agents", "skills") }),
        agent: markdownAgents({ user: inConfig(agents), local: inConfig(agents) }),
        command: unsupported("no command surface"),
        mcpServer: mcpConfig({
          file: { user: inConfig("mcp.json") },
          format: "json",
          keyPath: ["mcpServers"],
          stdio: stdioEntry(),
          http: "no remote servers",
        }),
        hook: unsupported("no hooks"),
      },
      sources: [],
    });
  };
  const alpha = shared("alpha", "agents");
  const beta = shared("beta", "droids");
  const registry = [alpha, beta];

  it("writes the shared skills once and keeps them until the last harness leaves", () => {
    const env = sandbox();
    const result = install({ pkg: demo(), harnesses: [alpha, beta], scope: "user", env, registry });
    const skill = join(env.home, ".agents/skills/demo-setup/SKILL.md");
    expect(result.actions.filter((a) => a.target === "~/.agents/skills/demo-setup/SKILL.md")).toHaveLength(1);
    expect(status("demo", env).user?.files[".agents/skills/demo-setup/SKILL.md"]?.harnesses).toEqual([
      "alpha",
      "beta",
    ]);
    expect(existsSync(join(env.home, ".alpha/agents/demo-reviewer.md"))).toBe(true);
    expect(existsSync(join(env.home, ".beta/droids/demo-reviewer.md"))).toBe(true);

    uninstall({ pkgName: "demo", scope: "user", env, harnessIds: ["alpha"] });
    expect(existsSync(skill)).toBe(true);
    expect(existsSync(join(env.home, ".alpha"))).toBe(false);
    expect(existsSync(join(env.home, ".beta/droids/demo-reviewer.md"))).toBe(true);
    expect(status("demo", env).user?.harnesses).toEqual(["beta"]);

    uninstall({ pkgName: "demo", scope: "user", env, harnessIds: ["beta"] });
    expect(existsSync(join(env.home, ".agents"))).toBe(false);
    expect(status("demo", env)).toEqual({});
  });

  it("re-plans harnesses from an earlier install so they are not dropped", () => {
    const env = sandbox();
    install({ pkg: demo(), harnesses: [alpha], scope: "user", env, registry });
    const result = install({ pkg: demo(), harnesses: [beta], scope: "user", env, registry });
    expect(result.harnessIds).toEqual(["beta", "alpha"]);
    expect(existsSync(join(env.home, ".alpha/agents/demo-reviewer.md"))).toBe(true);
  });

  it("reports what a harness cannot take, and why", () => {
    const env = sandbox();
    const result = install({ pkg: demo(), harnesses: [alpha], scope: "local", env, registry });
    const messages = result.diagnostics.map((d) => `${d.node}: ${d.message}`);
    expect(messages).toContain("command:ship: skipped: no command surface");
    expect(messages).toContain("mcpServer:demo: skipped: no local-scope MCP configuration");
    // Non-canonical harnesses drop Claude-only frontmatter and model aliases.
    const agent = read(env.projectRoot, ".alpha/agents/demo-reviewer.md");
    expect(agent).not.toContain("model:");
    expect(agent).not.toContain("color:");
  });
});

describe("next steps", () => {
  it("says a harness's note only for its scope and for what was installed", () => {
    const noted = {
      ...claude,
      id: "noted",
      notes: [
        { kinds: ["mcpServer" as const], scope: "local" as const, text: "approve the servers" },
        { kinds: ["hook" as const], text: "review the hooks" },
        { kinds: ["agent" as const], text: "never said: no agent is installed" },
        { text: "always said" },
      ],
    };
    const steps = (scope: "user" | "local", pkg: Package) =>
      install({ pkg, harnesses: [noted], scope, env: sandbox({ DEMO_API_TOKEN: "t" }), dryRun: true })
        .diagnostics.filter((d) => d.level === "next")
        .map((d) => d.message);
    const noAgents: Package = { ...demo(), nodes: demo().nodes.filter((n) => n.kind !== "agent") };
    expect(steps("local", noAgents)).toEqual(["approve the servers", "review the hooks", "always said"]);
    expect(steps("user", noAgents)).toEqual(["review the hooks", "always said"]);
  });
});
