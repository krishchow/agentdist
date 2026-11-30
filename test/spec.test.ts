import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { itemPath, loadSpec, type ResolvedPath, relocatingVars, resolvePaths } from "agent-spec";
import { describe, expect, it } from "vitest";
import type { Env } from "../src/harness/define.js";
import {
  hookTarget,
  loc,
  mcpTarget,
  reads,
  SPEC_VERSION,
  sharedUnder,
  specRoot,
  specSources,
  usedSpecPaths,
} from "../src/harness/spec.js";
import { HARNESSES } from "../src/harnesses/index.js";
import { installedName, type NodeKind } from "../src/ir/nodes.js";
import { SCOPES, type Scope } from "../src/schema/manifest.js";
import { CLAUDE_HOOKS } from "../src/surfaces/hooks.js";
import { AGENTS_SKILLS, CLAUDE_SKILLS, sharedSkills } from "../src/surfaces/shared.js";
import { demo } from "./helpers.js";
import { rawOps } from "./support/where.js";

/**
 * Locations come from the agent-spec package through `src/harness/spec.ts`. These tests resolve the
 * spec a second time, directly, and hold what every harness definition plans against it.
 */

/**
 * Install targets in the spec that the engine deliberately does not install into, keyed
 * `harness scope entry-id`, each with the reason. The spec is broader than the engine: a new
 * install target does not become one here until someone decides it should, and says so in the
 * harness file or in this table. A row nothing matches any more fails the test.
 */
const OWN_SKILLS =
  "the harness also reads the shared .agents/skills directory, and that is installed instead so one copy serves every harness";
const DECLINED: Record<string, string> = {
  "cursor user skills.user": OWN_SKILLS,
  "cursor local skills.project": OWN_SKILLS,
  "qwen user skills.user": OWN_SKILLS,
  "qwen local skills.project": OWN_SKILLS,
  "factory user skills.user": OWN_SKILLS,
  "factory local skills.project": OWN_SKILLS,
  // Within a scope Gemini prefers .agents/skills over .gemini/skills.
  "gemini user skills.user": OWN_SKILLS,
  "gemini local skills.project": OWN_SKILLS,
  "opencode user skills.user": OWN_SKILLS,
  "opencode local skills.project": OWN_SKILLS,
  "kilo user skills.user": OWN_SKILLS,
  "kilo local skills.project": OWN_SKILLS,
  "amp user skills.user": OWN_SKILLS,
  "pi user skills.user": OWN_SKILLS,
  "pi local skills.project": OWN_SKILLS,
  // A user's skills do go in Cline's own directory: the docs do not confirm ~/.agents/skills.
  "cline local skills.project": OWN_SKILLS,
};

/**
 * The spec entries the harness definitions name, taken before anything in this file calls the
 * adapter: its own calls below are recorded in the same list, and would otherwise vouch for a path
 * a harness file assembled by hand.
 */
const NAMED_BY_HARNESSES = usedSpecPaths();

const spec = loadSpec();
const pkg = demo();
const SPEC_SCOPE = { user: "user", local: "project" } as const;
/** The spec's name for each kind the engine installs. */
const SPEC_KIND: Record<NodeKind, string> = {
  skill: "skill",
  agent: "agent",
  command: "command",
  mcpServer: "mcp",
  hook: "hook",
};

const machine = (vars: Record<string, string> = {}): Env => ({
  home: "/h",
  projectRoot: "/r",
  vars,
  platform: "linux",
});

/** The machines a harness is checked on: nothing set, XDG moved, and each of its own variables. */
function machines(harness: string): Array<{ name: string; env: Env }> {
  return [
    { name: "nothing set", env: machine() },
    { name: "XDG_CONFIG_HOME", env: machine({ XDG_CONFIG_HOME: "/xdg" }) },
    ...relocatingVars(spec, harness).map((name) => ({ name, env: machine({ [name]: `/alt/${name}` }) })),
  ];
}

const resolve = (harness: string, scope: Scope, env: Env): ResolvedPath[] =>
  resolvePaths(
    spec,
    harness,
    { ...env, platform: "linux" },
    { scope: SPEC_SCOPE[scope], minConfidence: "unverified", includeDeprecated: true },
  );

const isTarget = (p: ResolvedPath): boolean => Boolean(p.install) || p.sections.some((s) => s.install);
const holds = (p: ResolvedPath, path: string): boolean =>
  p.shape === "file" ? path === p.path : path.startsWith(`${p.path}/`);

// The text of a harness file: a path must come from the spec, not be assembled beside it.
const STRAY = [
  "inConfig(",
  "inHome(",
  "inProject(",
  "dotHome(",
  "xdgConfig(",
  "configRootExists(",
  "fromEnv(",
  "jsonOrJsonc",
  "env.home",
  "env.projectRoot",
  "env.vars",
  "harness/locations",
  "node:path",
  "existsSync",
];

describe("the spec adapter", () => {
  it("reports the version of the spec it was built with", () => {
    expect(SPEC_VERSION).toBe(spec.specVersion);
    expect(SPEC_VERSION).toMatch(/^1\./);
  });

  it("refuses a harness or an entry the spec does not have", () => {
    expect(() => specRoot("nope")).toThrow(/no harness "nope"/);
    expect(() => specRoot("constructor")).toThrow(/no harness/);
    expect(() => loc("nope", "skills")).toThrow(/no harness "nope"/);
    expect(() => loc("claude", "skillz")).toThrow(/no entry "skillz" for harness "claude"/);
    expect(() => mcpTarget("claude", "nope")).toThrow(/no entry "nope"/);
    expect(() => hookTarget("nope")).toThrow(/no harness/);
    expect(() => specSources("nope")).toThrow(/no harness/);
    // The cross-harness pseudo-harness has no config directory of its own.
    expect(() => specRoot("shared")).toThrow(/no user config root/);
  });

  it("refuses an entry that is not something to install into", () => {
    // Read by the harness, but not an install target.
    expect(() => loc("claude", "rules")).toThrow(/claude#rules\.\w+ is not an install target/);
    expect(() => loc("codex", "legacy-skills.user")).toThrow(/not an install target/);
    // Not authored content or configuration at all.
    expect(() => loc("claude", "credentials")).toThrow(/secret data/);
    expect(() => loc("claude", "transcripts")).toThrow(/accumulated data/);
    expect(() => loc("claude", "plugins")).toThrow(/cache data/);
    // A managed location is neither of the engine's scopes.
    expect(() => loc("claude", "settings.managed")).toThrow(/no entry/);
    // A config file is named with the function for what goes in it, and only for that.
    expect(() => loc("claude", "settings")).toThrow(/single file/);
    expect(() => mcpTarget("claude", "skills")).toThrow(/not a config file/);
    expect(() => mcpTarget("claude", "settings")).toThrow(/0 mcp sections/);
    expect(() => hookTarget("claude", "state-file.user")).toThrow(/0 hook sections/);
    expect(() => hookTarget("cline")).toThrow(/no config file to install hook into/);
  });

  it("gives one scope for a full entry id, and only the scopes an id has", () => {
    expect(Object.keys(loc("claude", "skills")).sort()).toEqual(["local", "user"]);
    expect(Object.keys(loc("claude", "skills.project"))).toEqual(["local"]);
    expect(Object.keys(loc("claude", "skills.user"))).toEqual(["user"]);
    // Cline has no project-level MCP file.
    expect(Object.keys(mcpTarget("cline").file)).toEqual(["user"]);
    expect(Object.keys(mcpTarget("claude").file).sort()).toEqual(["local", "user"]);
  });

  it("refuses a short id the spec has at one scope only, naming the entry that is missing", () => {
    // Were this one scope quietly, an entry renamed in the spec would turn into "this harness has
    // no such thing at that scope" instead of failing where the harness is defined.
    expect(() => loc("codex", "legacy-skills")).toThrow(
      /no entry "legacy-skills\.project" for harness "codex": "legacy-skills" names an entry at each scope \(to use one scope alone, name "legacy-skills\.user"\)/,
    );
    expect(() => reads("copilot", "claude-settings")).toThrow(/no entry "claude-settings\.user"/);
    expect(() => reads("kilo", "claude-skills")).toThrow(/no entry "claude-skills\.user"/);
    expect(() => mcpTarget("cline", "mcp")).toThrow(/no entry "mcp\.project"/);
    expect(Object.keys(loc("cline", "skills.user"))).toEqual(["user"]);
    expect(Object.keys(mcpTarget("cline", "mcp.user").file)).toEqual(["user"]);
  });

  it("derives the config directory and detection from the spec's root", () => {
    const { configRoot } = specRoot("claude");
    expect(configRoot.local).toBe(".claude");
    expect(configRoot.user(machine())).toBe("/h/.claude");
    expect(configRoot.user(machine({ CLAUDE_CONFIG_DIR: "/alt" }))).toBe("/alt");
    expect(configRoot.user(machine({ CLAUDE_CONFIG_DIR: "alt" }))).toBe("/h/.claude");
    expect(specRoot("copilot").configRoot.local).toBe(".github");
    expect(specRoot("pi").configRoot.user(machine())).toBe("/h/.pi/agent");
    expect(specRoot("pi").configRoot.local).toBe(".pi");
  });

  it("takes the key registrations go under from the spec, per scope", () => {
    const ctx = (scope: Scope) => ({ scope }) as never;
    const hook = { name: "h", event: "Start", command: "x" };
    expect(mcpTarget("codex")).toMatchObject({ format: "toml", keyPath: ["mcp_servers"] });
    expect(hookTarget("codex").format).toBe("json");
    expect(hookTarget("codex").keyPath(hook, ctx("user"))).toEqual(["hooks", "Start"]);
    // Devin's project hooks file has the events at its top level; its user file under `hooks`.
    expect(hookTarget("devin").keyPath(hook, ctx("user"))).toEqual(["hooks", "Start"]);
    expect(hookTarget("devin").keyPath(hook, ctx("local"))).toEqual(["Start"]);
  });

  it("lists sources once each: the harness's, its entries', then the caller's", () => {
    const sources = specSources("claude", "https://example.com/extra", "https://code.claude.com/docs/en/mcp");
    expect(new Set(sources).size).toBe(sources.length);
    expect(sources.slice(0, 2)).toEqual(spec.harnesses.claude!.sources);
    expect(sources).toContain("https://code.claude.com/docs/en/hooks");
    expect(sources.at(-1)).toBe("https://example.com/extra");
  });

  it("keeps the shared skills directory out of every harness's relocation", () => {
    for (const { env } of machines("claude")) {
      expect(AGENTS_SKILLS.user!({ env, configRoot: "" })).toBe("/h/.agents/skills");
      expect(AGENTS_SKILLS.local!({ env, configRoot: "" })).toBe("/r/.agents/skills");
    }
    expect(usedSpecPaths()).toContainEqual({ harness: "shared", pathId: "skills.user" });
    expect(usedSpecPaths()).toContainEqual({ harness: "shared", pathId: "skills.project" });
  });

  it("reads another harness's directory where the reader looks, not where its owner moved it", () => {
    const at = (dir: typeof CLAUDE_SKILLS, env: Env) => [
      dir.user!({ env, configRoot: "" }),
      dir.local!({ env, configRoot: "" }),
    ];
    const claudeMoved = machine({ CLAUDE_CONFIG_DIR: "/alt/claude" });
    // Claude Code's own skills follow CLAUDE_CONFIG_DIR. Nobody else's view of them does.
    const ownRoot = specRoot("claude").configRoot.user(claudeMoved);
    expect(loc("claude", "skills").user!({ env: claudeMoved, configRoot: ownRoot })).toBe(
      "/alt/claude/skills",
    );
    for (const env of [machine(), claudeMoved, machine({ XDG_CONFIG_HOME: "/xdg" })]) {
      expect(at(CLAUDE_SKILLS, env)).toEqual(["/h/.claude/skills", "/r/.claude/skills"]);
      // Every harness that reads the directory states the same place.
      for (const [id, harness] of Object.entries(spec.harnesses)) {
        if (!harness.paths.some((p) => p.id === "claude-skills.user")) continue;
        expect(reads(id, "claude-skills").user!({ env, configRoot: "" }), id).toBe("/h/.claude/skills");
      }
    }
    expect(Object.keys(reads("kilo", "claude-skills.project"))).toEqual(["local"]);
    // Still only authored content or configuration of the engine's two scopes.
    expect(() => reads("claude", "credentials")).toThrow(/secret data/);
    expect(() => reads("cursor", "nope")).toThrow(/no entry "nope"/);
  });

  it("reads Claude Code's hooks where the reader looks, at the scopes it reads them", () => {
    const claudeMoved = machine({ CLAUDE_CONFIG_DIR: "/alt/claude" });
    for (const env of [machine(), claudeMoved, machine({ XDG_CONFIG_HOME: "/xdg" })]) {
      expect(CLAUDE_HOOKS.user!({ env, configRoot: "" })).toBe("/h/.claude/settings.json");
      expect(CLAUDE_HOOKS.local!({ env, configRoot: "" })).toBe("/r/.claude/settings.json");
      for (const [id, harness] of Object.entries(spec.harnesses)) {
        for (const scope of SCOPES) {
          if (!harness.paths.some((p) => p.id === `claude-settings.${SPEC_SCOPE[scope]}`)) continue;
          const theirs = reads(id, `claude-settings.${SPEC_SCOPE[scope]}`);
          expect(theirs[scope]!({ env, configRoot: "" }), `${id} ${scope}`).toBe(
            CLAUDE_HOOKS[scope]!({ env, configRoot: "" }),
          );
        }
      }
    }
    // Claude Code's own file does follow its variable.
    const own = hookTarget("claude").file.user!({ env: claudeMoved, configRoot: "/alt/claude" });
    expect(own).toBe("/alt/claude/settings.json");
    // Copilot runs a project's Claude Code hooks and ignores the user's.
    expect(Object.keys(reads("copilot", "claude-settings.project"))).toEqual(["local"]);
    expect(Object.keys(reads("devin", "claude-settings")).sort()).toEqual(["local", "user"]);
  });

  it("moves a shared directory with a home variable through the spec's resolver", () => {
    const dir = sharedUnder("MY_HOME", "skills");
    const user = (vars: Record<string, string>) => dir.user!({ env: machine(vars), configRoot: "" });
    expect(user({})).toBe("/h/.agents/skills");
    expect(user({ MY_HOME: "/alt/mine" })).toBe("/alt/mine/.agents/skills");
    // The one rule for a relocation variable: set, not empty, absolute.
    for (const value of ["", "alt", "./alt", "~/alt"])
      expect(user({ MY_HOME: value })).toBe("/h/.agents/skills");
    expect(dir.local!({ env: machine({ MY_HOME: "/alt/mine" }), configRoot: "" })).toBe("/r/.agents/skills");
    expect(() => sharedUnder("MY_HOME", "nope")).toThrow(/no entry "nope"/);

    // `sharedSkills({ homeVar })` is that, and agrees with what the spec says of the harnesses it has.
    for (const [id, homeVar] of [
      ["gemini", "GEMINI_CLI_HOME"],
      ["factory", "FACTORY_HOME_OVERRIDE"],
    ] as const) {
      const mine = loc(id, "shared-skills");
      const generic = sharedSkills({ homeVar }).shared!;
      for (const env of [machine(), machine({ [homeVar]: "/alt/x" }), machine({ [homeVar]: "x" })]) {
        for (const scope of SCOPES) {
          expect(generic[scope]!({ env, configRoot: "" }), `${id} ${scope}`).toBe(
            mine[scope]!({ env, configRoot: "" }),
          );
        }
      }
    }
  });

  it("gives OpenCode's current dialect as the key for a file with no servers yet", () => {
    const opencode = HARNESSES.find((h) => h.id === "opencode")!;
    const [op] = rawOps(opencode, "user", machine()).filter(({ node }) => node.kind === "mcpServer");
    const key = mcpTarget("opencode").keyPath;
    expect(Array.isArray(key) && op?.op.type !== "file" && op?.op.keyPath.slice(0, key.length)).toEqual(key);
  });

  it("assembles no path in the shared-skills surface", () => {
    const source = readFileSync(join(__dirname, "..", "src", "surfaces", "shared.ts"), "utf8");
    for (const stray of [...STRAY, "node:fs", "join(", '".agents', '".claude']) {
      expect(source.includes(stray), `shared.ts has ${stray}`).toBe(false);
    }
  });

  it("names no harness directory in the hooks surface", () => {
    // It does join paths: under the engine's own state directory, and a file name onto a directory
    // a harness gave it. What it must not have is a harness's location.
    const source = readFileSync(join(__dirname, "..", "src", "surfaces", "hooks.ts"), "utf8");
    for (const stray of [
      "env.home",
      "env.projectRoot",
      "env.vars",
      "harness/locations",
      '".claude',
      '".agents',
    ]) {
      expect(source.includes(stray), `hooks.ts has ${stray}`).toBe(false);
    }
  });
});

describe("harnesses on the spec", () => {
  it("are every harness the engine has, each one in the spec", () => {
    expect(HARNESSES).toHaveLength(15);
    for (const { id } of HARNESSES) {
      expect(Object.hasOwn(spec.harnesses, id), id).toBe(true);
      expect(spec.harnesses[id]!.pseudo, id).not.toBe(true);
    }
  });

  for (const harness of HARNESSES) {
    const { id } = harness;

    it(`${id} assembles no path of its own`, () => {
      const source = readFileSync(join(__dirname, "..", "src", "harnesses", `${id}.ts`), "utf8");
      for (const stray of STRAY) expect(source.includes(stray), `${id}.ts has ${stray}`).toBe(false);
      // Only OpenCode opens a file itself: the user's config, to tell its two dialects apart.
      if (id !== "opencode") expect(source.includes("node:fs"), `${id}.ts has node:fs`).toBe(false);
    });

    it(`${id} cites a source for every entry it uses, or the spec records how it was observed`, () => {
      const mine = NAMED_BY_HARNESSES.filter((u) => u.harness === id);
      expect(mine.length).toBeGreaterThan(0);
      for (const { pathId } of mine) {
        const entry = spec.harnesses[id]!.paths.find((p) => p.id === pathId)!;
        const backed = (entry.sources?.length ?? 0) > 0 || Boolean(entry.evidence?.trim());
        expect(backed, `${id}#${pathId} has neither a source nor evidence`).toBe(true);
        for (const source of entry.sources ?? []) expect(harness.sources).toContain(source);
      }
    });

    for (const scope of SCOPES) {
      for (const { name, env } of machines(id)) {
        it(`${id} at ${scope} scope, ${name}: every path is a spec install target of its kind`, () => {
          const resolved = resolve(id, scope, env);
          const usedIds = NAMED_BY_HARNESSES.filter((u) => u.harness === id).map((u) => u.pathId);
          const names = pkg.nodes.map((node) => installedName(pkg, node.name));
          const landed = new Set<string>();
          const ops = rawOps(harness, scope, env);
          expect(ops.length).toBeGreaterThan(0);

          for (const { node, op } of ops) {
            const entry = resolved.find((p) => usedIds.includes(p.id) && holds(p, op.path));
            expect(entry, `${op.path} is in no spec entry ${id} names`).toBeDefined();
            if (!entry) continue;
            landed.add(entry.id);
            expect(isTarget(entry), `${id}#${entry.id} is not an install target`).toBe(true);

            // The kind of thing is the kind the entry holds. A command may be installed as a skill.
            const wanted = [SPEC_KIND[node.kind]];
            if (node.kind === "command" && harness.kinds.command.asSkill) wanted.push("skill");
            const section = entry.sections.find((s) => wanted.includes(s.kind) && s.install);
            const asItself = wanted.includes(entry.kind) && Boolean(entry.install);
            expect(Boolean(section) || asItself, `${id}#${entry.id} does not take a ${node.kind}`).toBe(true);

            if (op.type === "file") {
              // Layout: the file is the entry's item for one of the package's names, or inside it.
              expect(entry.shape, `${id}#${entry.id}`).toBe("items");
              const fits = names.some((item) => {
                const marker = itemPath(entry, { name: item });
                return op.path === marker || (entry.bundle && op.path.startsWith(`${dirname(marker)}/`));
              });
              expect(fits, `${op.path} does not fit ${entry.layout} in ${id}#${entry.id}`).toBe(true);
            } else {
              expect(op.format, `${op.path} format`).toBe(entry.format);
              const keys = [section!.keyPath, ...(section!.keyPathAlternates ?? [])];
              const under = keys.some((key) => key.every((segment, i) => op.keyPath[i] === segment));
              expect(under, `${op.keyPath.join(".")} is not under ${id}#${entry.id}'s key`).toBe(true);
            }
          }

          // The other direction: every install target the spec has is used, or declined with a reason.
          const unused = resolved
            .filter(isTarget)
            .filter((p) => !landed.has(p.id))
            .map((p) => `${id} ${scope} ${p.id}`);
          expect(unused.filter((key) => !DECLINED[key])).toEqual([]);
          for (const key of Object.keys(DECLINED).filter((key) => key.startsWith(`${id} ${scope} `))) {
            expect(unused, `DECLINED has a stale row: ${key}`).toContain(key);
          }
        });
      }
    }
  }

  it("declines nothing for a harness that does not exist, and always with a reason", () => {
    for (const key of Object.keys(DECLINED)) {
      const [id, scope] = key.split(" ");
      expect(
        HARNESSES.map((h) => h.id),
        key,
      ).toContain(id);
      expect(SCOPES as readonly string[], key).toContain(scope);
      expect(DECLINED[key], key).toMatch(/\S/);
    }
  });
});
