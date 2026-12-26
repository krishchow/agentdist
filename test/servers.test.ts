import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { install, uninstall } from "../src/api.js";
import { HARNESSES } from "../src/harnesses/index.js";
import { loadPackage } from "../src/ir/load.js";
import { PACK_TARGETS } from "../src/pack/index.js";
import { runPack } from "../src/pack/run.js";
import { FIXTURE, sandbox } from "./helpers.js";

let dir: string;
const byId = (id: string) => HARNESSES.find((h) => h.id === id)!;
const [claude, codex] = [byId("claude"), byId("codex")];
const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const publish = (version: string, files: Record<string, string>, extra: object = {}) => {
  rmSync(join(dir, "built"), { recursive: true, force: true });
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(dir, "built", name, ".."), { recursive: true });
    writeFileSync(join(dir, "built", name), content);
  }
  const manifest = readJson(join(FIXTURE, "agentdist.json"));
  manifest.version = version;
  manifest.scopes = ["user"];
  manifest.serversDir = "./built/";
  manifest.mcpServers.own = {
    command: "node",
    args: ["{{servers_dir}}/server.mjs"],
    env: { DATA: "{{servers_dir}}/lib" },
  };
  writeFileSync(join(dir, "agentdist.json"), JSON.stringify({ ...manifest, ...extra }));
  return loadPackage(dir);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "agentdist-servers-"));
  cpSync(FIXTURE, dir, { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("a server in the package", () => {
  it("runs from one user copy that outlives the package, through update and uninstall", () => {
    const env = sandbox();
    const home = join(env.home, ".local/share/agentdist/demo");
    const v1 = publish("1.0.0", {
      "server.mjs": "import './lib/a.mjs'",
      "lib/a.mjs": "console.log(process.env.DATA)",
    });
    const done = install({ pkg: v1, harnesses: [claude, codex], scope: "user", env });
    expect(done.applied).toBe(true);
    expect(done.actions.filter((a) => a.target.endsWith("agentdist/demo/server.mjs"))).toHaveLength(1);

    const entry = readJson(join(env.home, ".claude.json")).mcpServers.own;
    expect(entry).toMatchObject({ command: "node", args: [join(home, "server.mjs")] });
    expect(readFileSync(join(env.home, ".codex/config.toml"), "utf8")).toContain(join(home, "server.mjs"));

    const v2 = publish("2.0.0", { "server.mjs": "console.log('two ' + process.env.DATA)" });
    rmSync(join(dir, "built"), { recursive: true });
    install({ pkg: v2, harnesses: [claude, codex], scope: "user", env });
    expect(existsSync(join(home, "lib"))).toBe(false);
    const output = execFileSync(process.execPath, entry.args, { env: entry.env, encoding: "utf8" });
    expect(output.trim()).toBe(`two ${join(home, "lib")}`);

    uninstall({ pkgName: "demo", scope: "user", env, harnessIds: ["claude"], pkg: v2 });
    expect(existsSync(join(home, "server.mjs"))).toBe(true);
    uninstall({ pkgName: "demo", scope: "user", env });
    expect(existsSync(home)).toBe(false);
  });

  it("follows XDG_DATA_HOME and copies nothing for other servers", () => {
    const data = join(mkdtempSync(join(tmpdir(), "agentdist-data-")), "data");
    const env = sandbox({ XDG_DATA_HOME: data });
    install({ pkg: publish("1.0.0", { "server.mjs": "" }), harnesses: [claude], scope: "user", env });
    expect(existsSync(join(data, "agentdist/demo/server.mjs"))).toBe(true);

    const plain = sandbox();
    const pkg = publish(
      "1.0.0",
      { "server.mjs": "" },
      {
        mcpServers: { demo: { command: "x" } },
        agents: undefined,
        commands: undefined,
        skills: undefined,
        onboardingSkill: undefined,
      },
    );
    install({ pkg, harnesses: [claude], scope: "user", env: plain });
    expect(existsSync(join(plain.home, ".local/share"))).toBe(false);
  });

  it("points a Claude Code plugin at its own files and says what other formats leave out", () => {
    const pkg = publish("1.0.0", { "server.mjs": "" }, { pack: { "claude-plugin": {}, "codex-plugin": {} } });
    const { notes } = runPack(pkg, PACK_TARGETS);
    const plugin = readJson(join(dir, ".claude-plugin/plugin.json"));
    expect(plugin.mcpServers.own.args).toEqual(["${CLAUDE_PLUGIN_ROOT}/built/server.mjs"]);
    expect(readFileSync(join(dir, "codex.mcp.json"), "utf8")).not.toContain("servers_dir");
    expect(notes.join("\n")).toMatch(/server "own" is left out/);
  });
});
