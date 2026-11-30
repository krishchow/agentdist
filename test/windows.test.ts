import { describe, expect, it, vi } from "vitest";
import type { Env } from "../src/harness/define.js";
import { hookTarget, loc, mcpTarget, reads, specRoot, usedSpecPaths } from "../src/harness/spec.js";
import { HARNESSES } from "../src/harnesses/index.js";
import { configRootOf } from "../src/ops/plan.js";
import { SCOPES, type Scope } from "../src/schema/manifest.js";
import { AGENTS_SKILLS, sharedSkills } from "../src/surfaces/shared.js";

/**
 * Locations on Windows. The spec's resolver works on POSIX paths; the engine's paths are the
 * machine's. Every module loaded here gets Windows' `node:path` in place of the host's, so this
 * runs the same code a Windows machine would, with Windows directories, wherever the suite runs.
 */
vi.mock("node:path", async () => {
  const { win32 } = await vi.importActual<typeof import("node:path")>("node:path");
  return { ...win32, default: win32 };
});

/** Taken before this file names anything itself. */
const NAMED_BY_HARNESSES = usedSpecPaths();

const machine = (vars: Record<string, string> = {}): Env => ({
  home: "C:\\Users\\u",
  projectRoot: "D:\\repo",
  vars,
  platform: "win32",
});

const root = (id: string, env: Env) => specRoot(id).configRoot.user(env);
const at = (id: string, scope: Scope, env: Env) => ({
  env,
  configRoot: configRootOf(HARNESSES.find((h) => h.id === id)!, scope, env),
});

describe("locations on Windows", () => {
  it("are under the home directory and the repository, in Windows' own separator", () => {
    const env = machine();
    expect(root("claude", env)).toBe("C:\\Users\\u\\.claude");
    expect(loc("claude", "skills").user!(at("claude", "user", env))).toBe("C:\\Users\\u\\.claude\\skills");
    expect(loc("claude", "skills").local!(at("claude", "local", env))).toBe("D:\\repo\\.claude\\skills");
    expect(mcpTarget("claude").file.user!(at("claude", "user", env))).toBe("C:\\Users\\u\\.claude.json");
    expect(mcpTarget("claude").file.local!(at("claude", "local", env))).toBe("D:\\repo\\.mcp.json");
    expect(hookTarget("claude").file.user!(at("claude", "user", env))).toBe(
      "C:\\Users\\u\\.claude\\settings.json",
    );
    expect(root("opencode", env)).toBe("C:\\Users\\u\\.config\\opencode");
    expect(root("pi", env)).toBe("C:\\Users\\u\\.pi\\agent");
    expect(AGENTS_SKILLS.user!({ env, configRoot: "" })).toBe("C:\\Users\\u\\.agents\\skills");
    expect(AGENTS_SKILLS.local!({ env, configRoot: "" })).toBe("D:\\repo\\.agents\\skills");
    expect(mcpTarget("cline").file.user!(at("cline", "user", env))).toBe(
      "C:\\Users\\u\\.cline\\data\\settings\\cline_mcp_settings.json",
    );
  });

  it("follow a relocation variable that names a drive, a share or a rooted path", () => {
    for (const [value, dir] of [
      ["D:\\cfg", "D:\\cfg"],
      ["D:/cfg", "D:\\cfg"],
      ["\\\\srv\\share\\cfg", "\\\\srv\\share\\cfg"],
      ["\\cfg", "\\cfg"],
      ["/cfg", "\\cfg"],
    ] as const) {
      const env = machine({ CLAUDE_CONFIG_DIR: value, CODEX_HOME: value, GEMINI_CLI_HOME: value });
      // The directory itself is the value as written; what is under it is joined on.
      expect(root("claude", env), value).toBe(value);
      expect(root("codex", env), value).toBe(value);
      expect(loc("claude", "skills").user!(at("claude", "user", env)), value).toBe(`${dir}\\skills`);
      expect(mcpTarget("claude").file.user!(at("claude", "user", env)), value).toBe(`${dir}\\.claude.json`);
      expect(mcpTarget("codex").file.user!(at("codex", "user", env)), value).toBe(`${dir}\\config.toml`);
      expect(root("gemini", env), value).toBe(`${dir}\\.gemini`);
      expect(loc("gemini", "shared-skills").user!(at("gemini", "user", env)), value).toBe(
        `${dir}\\.agents\\skills`,
      );
      expect(sharedSkills({ homeVar: "CODEX_HOME" }).shared!.user!({ env, configRoot: "" }), value).toBe(
        `${dir}\\.agents\\skills`,
      );
      // Nothing in a project moves.
      expect(loc("claude", "skills").local!(at("claude", "local", env))).toBe("D:\\repo\\.claude\\skills");
    }
    const env = machine({ XDG_CONFIG_HOME: "D:\\xdg", CLINE_MCP_SETTINGS_PATH: "D:\\m.json" });
    expect(root("opencode", env)).toBe("D:\\xdg\\opencode");
    expect(mcpTarget("opencode").file.user!(at("opencode", "user", env))).toBe(
      "D:\\xdg\\opencode\\opencode.json",
    );
    expect(mcpTarget("cline").file.user!(at("cline", "user", env))).toBe("D:\\m.json");
    expect(root("opencode", machine({ XDG_CONFIG_HOME: "D:\\xdg", OPENCODE_CONFIG_DIR: "E:\\oc" }))).toBe(
      "E:\\oc",
    );
  });

  it("ignore a variable that is empty, relative, or relative to a drive's current directory", () => {
    for (const value of ["", "cfg", ".\\cfg", "D:cfg", "~\\cfg"]) {
      const env = machine({
        CLAUDE_CONFIG_DIR: value,
        XDG_CONFIG_HOME: value,
        CLINE_MCP_SETTINGS_PATH: value,
      });
      expect(root("claude", env), value).toBe("C:\\Users\\u\\.claude");
      expect(mcpTarget("claude").file.user!(at("claude", "user", env)), value).toBe(
        "C:\\Users\\u\\.claude.json",
      );
      expect(root("opencode", env), value).toBe("C:\\Users\\u\\.config\\opencode");
      expect(mcpTarget("cline").file.user!(at("cline", "user", env)), value).toBe(
        "C:\\Users\\u\\.cline\\data\\settings\\cline_mcp_settings.json",
      );
    }
  });

  it("never mix separators, for any entry any harness names, wherever it has been moved to", () => {
    const names = [...new Set(NAMED_BY_HARNESSES.map((u) => u.harness))];
    expect(names).toEqual(expect.arrayContaining(HARNESSES.map((h) => h.id)));
    const moved = Object.fromEntries(
      [
        "CLAUDE_CONFIG_DIR",
        "CODEX_HOME",
        "COPILOT_HOME",
        "GEMINI_CLI_HOME",
        "FACTORY_HOME_OVERRIDE",
        "OPENCODE_CONFIG_DIR",
        "KILO_CONFIG_DIR",
        "CLINE_DIR",
        "CLINE_DATA_DIR",
        "QWEN_HOME",
        "PI_CODING_AGENT_DIR",
        "XDG_CONFIG_HOME",
      ].map((name) => [name, `E:\\moved\\${name}`]),
    );
    let checked = 0;
    for (const env of [machine(), machine(moved)]) {
      for (const { harness, pathId } of NAMED_BY_HARNESSES) {
        for (const scope of SCOPES) {
          const where = reads(harness, pathId)[scope];
          if (!where) continue;
          const def = HARNESSES.find((h) => h.id === harness);
          const path = where({ env, configRoot: def ? configRootOf(def, scope, env) : "" });
          expect(path, `${harness}#${pathId}`).toMatch(/^[C-E]:\\/);
          expect(path, `${harness}#${pathId}`).not.toContain("/");
          expect(path, `${harness}#${pathId}`).not.toContain("\0");
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(100);
  });
});
