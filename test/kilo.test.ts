import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { install, uninstall } from "../src/api.js";
import { kilo } from "../src/harnesses/kilo.js";
import { demo, read, sandbox } from "./helpers.js";

const DIR = ".config/kilo";

/** A home with these files in Kilo's global directory. */
function home(files: Record<string, string> = {}, vars: Record<string, string> = {}) {
  const env = sandbox({ DEMO_API_TOKEN: "t", ...vars });
  for (const [name, text] of Object.entries(files)) {
    const path = join(env.home, DIR, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  return env;
}

const servers = (env: ReturnType<typeof home>, file = "kilo.json") =>
  Object.keys(JSON.parse(read(env.home, DIR, file)).mcp ?? {});

describe("an MCP server for Kilo at user scope", () => {
  it.each([
    ["nothing", {}],
    ["a file with only $schema", { "kilo.jsonc": '{ "$schema": "https://app.kilo.ai/config.json" }' }],
    ["an empty file", { "kilo.json": "" }],
  ])("waits until Kilo has run, when its directory has %s", (_what, files) => {
    const env = home(files);
    const result = install({ pkg: demo(), harnesses: [kilo], scope: "user", env });
    expect(result.plan.configs).toEqual([]);
    // Said once for the two servers, and the rest of the package is installed.
    const warnings = result.diagnostics.filter((d) => d.message.includes("kilo config check"));
    expect(warnings.map((d) => d.level)).toEqual(["warn"]);
    expect(existsSync(join(env.home, DIR, "commands/demo-ship.md"))).toBe(true);
    for (const name of ["kilo.json", "kilo.jsonc"]) {
      expect(existsSync(join(env.home, DIR, name))).toBe(name in files);
    }
    expect(existsSync(join(env.home, DIR, ".bash-permission-migrated"))).toBe(false);
  });

  it.each([
    ["Kilo has run", { ".bash-permission-migrated": "" }],
    ["the user chose a shell permission", { "kilo.json": '{ "permission": { "bash": "ask" } }' }],
    ["the user has other settings, which Kilo changes either way", { "kilo.json": '{ "model": "x/y" }' }],
    ["another of Kilo's files has settings", { "opencode.json": '{ "model": "x/y" }' }],
    ["the settings are in the old TOML file", { config: 'model = "x"' }],
  ])("is added when %s", (_what, files) => {
    const env = home(files);
    install({ pkg: demo(), harnesses: [kilo], scope: "user", env });
    expect(servers(env)).toEqual(["demo", "demo-remote"]);
  });

  it("is added by a second install, once Kilo has run", () => {
    const env = home();
    install({ pkg: demo(), harnesses: [kilo], scope: "user", env });
    writeFileSync(join(env.home, DIR, ".bash-permission-migrated"), "");
    install({ pkg: demo(), harnesses: [kilo], scope: "user", env });
    expect(JSON.parse(read(env.home, DIR, "kilo.json")).mcp).toEqual({
      demo: {
        type: "local",
        command: ["npx", "-y", "demo-mcp@1.2.3"],
        environment: { DEMO_MODE: "1" },
        enabled: true,
      },
      "demo-remote": {
        type: "remote",
        enabled: true,
        url: "https://mcp.example.com/mcp",
        headers: { Authorization: "Bearer {env:DEMO_API_TOKEN}", "X-Client": "demo" },
      },
    });
  });

  it("waits in XDG_CONFIG_HOME, and not in a project or a KILO_CONFIG_DIR, which Kilo leaves alone", () => {
    const xdg = home();
    xdg.vars.XDG_CONFIG_HOME = join(xdg.home, "xdg");
    expect(install({ pkg: demo(), harnesses: [kilo], scope: "user", env: xdg }).plan.configs).toEqual([]);
    const moved = home();
    moved.vars.KILO_CONFIG_DIR = join(moved.home, "moved");
    expect(install({ pkg: demo(), harnesses: [kilo], scope: "user", env: moved }).plan.configs).toHaveLength(
      2,
    );
    const project = install({ pkg: demo(), harnesses: [kilo], scope: "local", env: home() });
    expect(project.plan.configs).toHaveLength(1);
  });
});

describe("uninstalling from Kilo", () => {
  const ran = { ".bash-permission-migrated": "" };
  const notes = (env: ReturnType<typeof home>, scope: "user" | "local" = "user") => {
    install({ pkg: demo(), harnesses: [kilo], scope, env });
    return uninstall({ pkgName: "demo", scope, env }).diagnostics.map((d) => d.message);
  };

  it("says which file allows shell commands, and leaves the permission there", () => {
    const text = '{ "permission": { "bash": "allow" } }';
    const env = home({ ...ran, "kilo.jsonc": text });
    expect(notes(env)).toEqual([
      `Kilo allows shell commands without asking. If you did not choose this, remove permission.bash from ${join(env.home, DIR, "kilo.jsonc")}`,
    ]);
    expect(JSON.parse(read(env.home, DIR, "kilo.jsonc"))).toEqual(JSON.parse(text));
  });

  it("says nothing when Kilo asks, or when a project install is removed", () => {
    expect(notes(home(ran))).toEqual([]);
    expect(notes(home({ ...ran, "kilo.json": '{ "permission": { "bash": "ask" } }' }))).toEqual([]);
    expect(notes(home({ ...ran, "kilo.json": '{ "permission": { "bash": "allow" } }' }), "local")).toEqual(
      [],
    );
  });
});
