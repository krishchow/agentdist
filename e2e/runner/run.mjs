#!/usr/bin/env node
/**
 * The end-to-end runner: install the probe package into real harnesses and check, with each
 * harness's own behaviour as the evidence, that every artifact agentdist placed was picked up.
 *
 *   node run.mjs [--harness claude,codex] [--scope user,local] [--variant solo,with-claude,relocated]
 *                [--out <dir>] [--keep]
 *
 * A harness is tested in up to three variants: `solo`, by itself at each scope; `with-<id>`,
 * installed together with another harness (Claude Code unless asked otherwise), whose files it
 * may also read; and `relocated`, at user scope with its config directory moved out of the home
 * by the harness's own variable. A harness that reads the user's shared skills directory and has
 * commands of its own is also tested `under-<id>`: in a project, with the package already
 * installed at user scope for a harness that puts commands in that directory as skills.
 *
 * For each harness, variant and scope it makes a fresh home and repository (a cell), then:
 *   1. setup       the user's own config, such as a model provider pointed at the mock
 *   2. round trip  install, install again, uninstall: the second install changes nothing, and the
 *                  uninstall leaves the cell byte for byte as setup left it
 *   3. install     `agentdist install --json`; what it did not skip is what must load
 *   4. consent     what a user approves once: trusting a folder, approving a server
 *   5. introspect  the harness's own model-free commands (`mcp list`, `skills list`, ...)
 *   6. session     one headless session against the mock model, which records every request
 *   7. command     a second session that invokes `/probe-signal PROBEARG`
 *   8. use         a session in which the mock model calls each MCP server's tool, loads the
 *                  skill, runs the script its body names, and hands a task to the subagent
 *   9. block       a session in which the PreToolUse hook exits 2, which must stop the shell call
 *  10. subdir      the first session again, started in a subdirectory of the project
 * and reads the evidence: canaries in model requests, the MCP servers' and hooks' logs, and
 * names in introspection output. Every placed artifact ends up pass, fail, unverified (nothing in
 * this cell could tell), xfail (failed exactly as the adapter records as known) or xpass (a known
 * entry that is stale). Some checks belong to the cell rather than an artifact: the round trip,
 * whether the installed skill names the MCP tool the way the harness names it to the model,
 * whether any hook fired more often than it does with nothing else installed, and whether a
 * relocated install left the default directory alone.
 *
 * Exit codes: 0 all good, 1 a check failed, 2 the runner itself broke. The report is rewritten
 * after every cell, so a run that breaks keeps what it finished.
 *
 * Runs inside the e2e image; see e2e/README.md.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { ADAPTERS } from "./harnesses/index.mjs";
import {
  AGENTDIST,
  ALL_NODES,
  CANARIES,
  COMMAND_ARG,
  checkAgent,
  checkCommandOnce,
  checkHookBlock,
  checkHooksOnce,
  checkMcpCall,
  checkShellAsks,
  checkSkillBody,
  checkSkillScript,
  checkToolRef,
  combine,
  Evidence,
  knownCheck,
  logMarks,
  logsBetween,
  makeCell,
  ownRecords,
  PROBE_DIR,
  PROBE_PACKAGE,
  run,
  scanCommand,
  scanHooks,
  scanMcp,
  scanModelRequests,
  scanNameList,
  scanNames,
  toolNames,
  verdict,
} from "./lib.mjs";

const SERVERS = fileURLToPath(new URL("../servers/", import.meta.url));
const PROMPT = "Say hello to the probe, then stop.";
const DEEP_PROMPT = "Use what the probe gave you, then stop.";
const SCOPES = ["user", "local"];
const VARIANTS = ["solo", "with-claude", "relocated", "under-codex", "never-run"];

// ---------------------------------------------------------------------------------------------
// Arguments

function parse(argv) {
  const opts = { harnesses: [], scopes: [], variants: [], out: "/results", keep: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const list = () =>
      argv[++i]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    if (a === "--harness" || a === "-H") opts.harnesses.push(...list());
    else if (a === "--scope") opts.scopes.push(...list());
    else if (a === "--variant") opts.variants.push(...list());
    else if (a === "--out") opts.out = argv[++i];
    else if (a === "--keep") opts.keep = true;
    else throw new Error(`unknown argument ${a}`);
  }
  const unknown = opts.harnesses.filter((h) => !ADAPTERS.some((a) => a.id === h));
  if (unknown.length) throw new Error(`unknown harness ${unknown.join(", ")}`);
  const partner = (v) => v.match(/^(with|under)-(.+)$/)?.[2];
  const badVariant = opts.variants.filter(
    (v) => !VARIANTS.includes(v) && !ADAPTERS.some((a) => a.id === partner(v)),
  );
  if (badVariant.length) throw new Error(`unknown variant ${badVariant.join(", ")}`);
  return {
    ...opts,
    adapters: opts.harnesses.length ? ADAPTERS.filter((a) => opts.harnesses.includes(a.id)) : ADAPTERS,
    scopes: opts.scopes.length ? opts.scopes : SCOPES,
    variants: opts.variants.length ? opts.variants : VARIANTS,
  };
}

/** The cells of a run: every harness in every variant that applies to it, at every scope asked for. */
function cellsOf(opts) {
  const cells = [];
  for (const adapter of opts.adapters) {
    for (const variant of opts.variants) {
      if (variant === `with-${adapter.id}`) continue;
      if (variant === "relocated" && !adapter.relocate) continue;
      if (variant === "never-run" && !adapter.firstRun) continue;
      // A relocated config directory is the user's: a project's files do not move.
      if (variant === `under-${adapter.id}`) continue;
      if (variant.startsWith("under-") && !adapter.sharesUserSkills) continue;
      const userOnly = variant === "relocated" || variant === "never-run";
      const only = userOnly ? "user" : variant.startsWith("under-") ? "local" : undefined;
      const scopes = only ? opts.scopes.filter((s) => s === only) : opts.scopes;
      for (const scope of scopes) cells.push({ adapter, variant, scope });
    }
  }
  return cells;
}

// ---------------------------------------------------------------------------------------------
// The probe servers

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function startServers(needsDisplay) {
  rmSync(PROBE_DIR, { recursive: true, force: true });
  mkdirSync(PROBE_DIR, { recursive: true });
  const env = { ...process.env, PROBE_DIR };
  const children = [];
  const start = (cmd, args, opts) => {
    const child = spawn(cmd, args, opts);
    child.on("error", (error) => {
      throw new Error(`could not start ${cmd}: ${error.message}`);
    });
    children.push(child);
  };
  start("node", [join(SERVERS, "mock-llm.mjs")], { env, stdio: "ignore" });
  start("node", [join(SERVERS, "mcp-probe.mjs"), "--http"], { env, stdio: "ignore" });
  start("node", [join(SERVERS, "mock-rpc.mjs")], { env, stdio: "ignore" });
  if (needsDisplay) start("Xvfb", [":99", "-screen", "0", "1280x800x24"], { stdio: "ignore" });
  const ready = [
    ...[4010, 4020, 4030].map((port) => [
      `probe server on port ${port}`,
      () =>
        fetch(`http://127.0.0.1:${port}/`).then(
          () => true,
          () => false,
        ),
    ]),
    ...(needsDisplay ? [["Xvfb", async () => existsSync("/tmp/.X11-unix/X99")]] : []),
  ];
  for (const [what, check] of ready) {
    for (let i = 0; !(await check()); i++) {
      if (i > 50) throw new Error(`${what} did not start`);
      await sleep(100);
    }
  }
  return () => {
    for (const c of children) c.kill("SIGKILL");
  };
}

// ---------------------------------------------------------------------------------------------
// Snapshots, for the round trip

/**
 * Every file under the cell's home, repository and moved config directory (not .git), with a hash
 * of its content, and every directory.
 */
function snapshot(cell, ignore = []) {
  const files = {};
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.name === ".git" || ignore.includes(path)) continue;
      if (entry.isDirectory()) {
        files[`${relative(cell.dir, path)}/`] = "directory";
        walk(path);
      } else if (entry.isFile())
        files[relative(cell.dir, path)] = createHash("sha256").update(readFileSync(path)).digest("hex");
    }
  };
  walk(cell.home);
  walk(cell.repo);
  // An uninstall takes the moved directory with it once it is empty.
  if (cell.moved && existsSync(cell.moved)) walk(cell.moved);
  return files;
}

function diff(before, after) {
  const changed = [];
  for (const path of new Set([...Object.keys(before), ...Object.keys(after)])) {
    // An emptied directory that went with its last file is not reported; one left behind is.
    if (!(path in after)) {
      if (!path.endsWith("/")) changed.push(`${path} removed`);
    } else if (!(path in before)) changed.push(`${path} left behind`);
    else if (before[path] !== after[path]) changed.push(`${path} changed`);
  }
  return changed.sort();
}

// ---------------------------------------------------------------------------------------------
// One cell

async function runCell(adapter, scope, variant, opts) {
  // On the container's own disk unless kept: some harnesses put sockets in their home.
  const cell = makeCell(
    opts.keep ? join(opts.out, "cells") : "/tmp/e2e-cells",
    adapter.id,
    scope,
    variant,
    adapter.relocate,
  );
  cell.env = { ...cell.env, ...(adapter.env?.(cell) ?? {}) };
  // The harness installed alongside comes first, as the one that was there already.
  const partner = variant.startsWith("with-") ? variant.slice(5) : undefined;
  const harnessList = partner ? `${partner},${adapter.id}` : adapter.id;
  // The harness the package is installed for at user scope before this one's project install.
  const above = variant.startsWith("under-") ? variant.slice(6) : undefined;
  const transcript = join(opts.out, `${cell.name}.log`);
  writeFileSync(
    transcript,
    `# ${adapter.id} at ${scope} scope (${variant})\n# home ${cell.home}\n# repo ${cell.repo}\n` +
      (cell.moved ? `# moved ${JSON.stringify(cell.relocation.env)}\n` : ""),
  );
  const evidence = new Evidence();
  const result = {
    harness: adapter.id,
    scope,
    variant,
    name: cell.name,
    // Every approval the runner gave: { text, kinds }, kinds absent meaning the whole install.
    consent: (adapter.consentFlags ?? []).filter((c) => !c.scope || c.scope === scope),
    notes: [],
    warnings: [],
    errors: [],
    placed: [],
    skipped: {},
    checks: {},
  };

  const log = (text) => appendFileSync(transcript, text);
  const exec = async (argv, { timeoutMs = 60_000, input, label, cwd = cell.repo } = {}) => {
    const r = await run(argv[0], argv.slice(1), { cwd, env: cell.env, timeoutMs, input });
    const clip = (s) => (s.length > 20_000 ? `${s.slice(0, 20_000)}\n… (${s.length} chars)` : s);
    log(
      `\n$ ${label ?? argv.join(" ")}\n# exit ${r.code}${r.timedOut ? " (timed out)" : ""} in ${r.ms} ms\n` +
        `${clip(r.stdout)}${r.stderr ? `\n# stderr\n${clip(r.stderr)}` : ""}\n`,
    );
    return r;
  };
  const agentdist = async (command, label, harnesses = harnessList, at = scope) => {
    const r = await exec(
      [
        "node",
        AGENTDIST,
        command,
        "--package",
        PROBE_PACKAGE,
        "--harness",
        harnesses,
        `--${at}`,
        "--yes",
        "--json",
        "--project-root",
        cell.repo,
      ],
      { label: `agentdist ${command} --harness ${harnesses} --${at}${label ? ` (${label})` : ""}` },
    );
    try {
      const report = JSON.parse(r.stdout);
      if (!report.applied) throw new Error(`not applied: ${JSON.stringify(report.conflicts)}`);
      return report;
    } catch (error) {
      throw new Error(
        `agentdist ${command} failed (exit ${r.code}): ${error.message} ${r.stderr.slice(0, 500)}`,
      );
    }
  };
  const kindsOf = (kinds) => result.placed.filter((n) => kinds.includes(n.split(":")[0]));
  const ctx = {
    evidence,
    get placed() {
      return result.placed;
    },
    run: exec,
    note: (text, kinds) => result.consent.push({ text, kinds }),
    append: (file, text) => appendFileSync(file, text),
    scanNames: (output, kinds, source) => scanNames(evidence, output, result.placed, kinds, source),
    scanNameList: (names, kinds, source) => scanNameList(evidence, names, result.placed, kinds, source),
    scanModelText: (text, kinds, source) =>
      scanModelRequests(evidence, [{ body: text }], kindsOf(kinds), { markers: adapter.markers, source }),
    spawn: (argv) => {
      const child = spawn(argv[0], argv.slice(1), {
        cwd: cell.repo,
        env: cell.env,
        stdio: "ignore",
        detached: true,
      });
      child.on("error", (error) => result.errors.push(`could not start ${argv[0]}: ${error.message}`));
      return {
        kill: () => {
          try {
            process.kill(-child.pid, "SIGKILL");
          } catch {}
        },
      };
    },
    waitForModel: async (ms) => {
      const start = logMarks().llm;
      for (let waited = 0; waited < ms; waited += 500) {
        if (logMarks().llm > start) return true;
        await sleep(500);
      }
      return false;
    },
  };

  // What the sessions after the first two recorded, by name, for the evidence file.
  const later = {};
  // What a session started in a subdirectory saw, to compare with the verdicts at the end.
  let subdir;
  try {
    // 1. The user's own config.
    await adapter.setup?.(cell, ctx);
    if (adapter.firstRun && variant !== "never-run") await exec(adapter.firstRun);
    if (above) await agentdist("install", "before the project install", above, "user");

    // 2. The round trip, before the harness has run and filled its home with state of its own.
    const before = snapshot(cell);
    const first = await agentdist("install", "first");
    const ledger = first.ledgerFile ? [first.ledgerFile] : [];
    const installed = snapshot(cell, ledger);
    const again = await agentdist("install", "again");
    const changedActions = again.actions.filter((a) => a.type !== "unchanged");
    const changedFiles = diff(installed, snapshot(cell, ledger));
    // With another harness alongside, that one is removed first. What is left must be what an
    // install of this harness alone writes: nothing it had left to the other, and nothing of the
    // other's that it does not need.
    let withoutPartner;
    if (partner) {
      await agentdist("uninstall", `${partner} only`, partner);
      withoutPartner = snapshot(cell, ledger);
    }
    await agentdist("uninstall", "", adapter.id);
    const leftover = diff(before, snapshot(cell));
    const problems = [
      ...changedActions.map((a) => `a second install did ${a.type} ${a.target}`),
      ...changedFiles.map((f) => `a second install: ${f}`),
      ...leftover.map((f) => `after uninstall: ${f}`),
    ];
    result.checks.roundTrip = problems.length
      ? { status: "fail", detail: problems.join("; ") }
      : { status: "pass", detail: "a second install changed nothing; uninstall restored every file" };
    if (partner) {
      await agentdist("install", "alone, to compare", adapter.id);
      const alone = snapshot(cell, ledger);
      await agentdist("uninstall", "", adapter.id);
      const differs = diff(alone, withoutPartner).map((line) =>
        line
          .replace(/ left behind$/, " is there only after removing the other")
          .replace(/ removed$/, " is missing"),
      );
      result.checks.partRemoved = differs.length
        ? {
            status: "fail",
            detail: `removing ${partner} did not leave an install of ${adapter.id} alone: ${differs.join("; ")}`,
          }
        : { status: "pass", detail: `removing ${partner} left exactly an install of ${adapter.id} alone` };
    } else {
      result.checks.partRemoved = { status: "skipped", detail: "nothing was installed alongside" };
    }

    // 3. Install. What agentdist did not skip is what the harness must load.
    const report = await agentdist("install");
    for (const d of report.diagnostics ?? []) {
      if (d.harness !== adapter.id) continue;
      if (d.message.startsWith("skipped")) result.skipped[d.node] = d.message.replace(/^skipped: /, "");
      else if (d.level === "warn") result.warnings.push(d.message);
    }
    result.placed = ALL_NODES.filter((n) => !(n in result.skipped));
    result.nextSteps = (report.diagnostics ?? []).filter(
      (d) => d.harness === adapter.id && d.level === "next",
    );
    const skillFiles = installedSkillFiles(report, cell, adapter.id);

    // A relocated install must leave the default directory alone.
    if (cell.relocation) {
      const prefixes = cell.relocation.untouched.map((p) => join("home", p));
      const strays = diff(before, snapshot(cell)).filter((line) =>
        prefixes.some((p) => line === p || line.startsWith(`${p}/`) || line.startsWith(`${p} `)),
      );
      result.checks.relocation = strays.length
        ? { status: "fail", detail: `written where the harness no longer looks: ${strays.join("; ")}` }
        : { status: "pass", detail: `nothing was written under ${cell.relocation.untouched.join(", ")}` };
    } else {
      result.checks.relocation = { status: "skipped", detail: "not a relocated cell" };
    }

    // 4. What a user approves once.
    await adapter.consent?.(cell, ctx);

    // Every approval the runner had to give must be one agentdist told the user about: a note for
    // the same kinds, or, for an approval of the whole project, a note about the whole install.
    const kindsPlaced = new Set(result.placed.map((n) => n.split(":")[0]));
    const needed = result.consent.filter((c) => !c.kinds || c.kinds.some((k) => kindsPlaced.has(k)));
    const said = (c) =>
      result.nextSteps.some((n) =>
        c.kinds ? !n.kinds || n.kinds.some((k) => c.kinds.includes(k)) : !n.kinds,
      );
    const unsaid = needed.filter((c) => !said(c));
    result.checks.notes = !needed.length
      ? { status: "skipped", detail: "no approval was needed" }
      : unsaid.length
        ? { status: "fail", detail: `no next step tells the user: ${unsaid.map((c) => c.text).join("; ")}` }
        : { status: "pass", detail: "every approval the runner gave is a next step agentdist printed" };

    // 5. Model-free introspection.
    const introMarks = logMarks();
    await adapter.introspect?.(cell, ctx);
    const sessionMarks = logMarks();
    const intro = ownRecords(logsBetween(introMarks, sessionMarks), cell);

    // 6. A session against the mock.
    const canRunSession = adapter.drive || (adapter.mock && adapter.session);
    const reachedModel = adapter.reachedModel ?? (() => true);
    let turns = [];
    let afterSession;
    let mainEnd;
    if (canRunSession) {
      writeFileSync(join(PROBE_DIR, "mock-mode"), adapter.toolCall === false ? "text" : "tool");
      if (adapter.drive) await adapter.drive(cell, ctx, PROMPT);
      else {
        const r = await exec(adapter.session(cell, PROMPT), {
          timeoutMs: adapter.sessionTimeoutMs ?? 120_000,
        });
        adapter.readSession?.(cell, r, ctx);
      }
      afterSession = logMarks();
      turns = logsBetween(sessionMarks).llm.filter(reachedModel);
      result.modelRequests = turns.length;
      if (turns.length) {
        const listed = kindsOf(adapter.listed ?? []).filter((n) => CANARIES[n]);
        scanModelRequests(evidence, turns, listed, { markers: adapter.markers });
      } else {
        result.errors.push(
          "the session never reached the mock model, so nothing it would have sent could be checked",
        );
      }

      // 7. Invoke the command, where one was placed and the harness can take a prompt.
      // Under a user install that has the command as a shared skill, agentdist leaves this
      // harness's own copy out, and the harness must still have the command, from there.
      const commandless = above && !result.placed.includes("command:signal");
      if (
        (result.placed.includes("command:signal") || commandless) &&
        !adapter.drive &&
        adapter.command !== null
      ) {
        writeFileSync(join(PROBE_DIR, "mock-mode"), "text");
        const commandMarks = logMarks();
        const argv = adapter.command
          ? adapter.command(cell, "probe-signal", COMMAND_ARG)
          : adapter.session(cell, `/probe-signal ${COMMAND_ARG}`);
        await exec(argv, { timeoutMs: adapter.sessionTimeoutMs ?? 120_000 });
        const after = logsBetween(commandMarks).llm.filter(reachedModel);
        if (after.length) scanCommand(evidence, after);
        else result.errors.push("the command session never reached the mock model");
        result.checks.commandOnce = checkCommandOnce(turns, after, adapter.commandListed);
      }
      mainEnd = logMarks();

      // One session, with one script for the mock, and the marks around it.
      const timeoutMs = adapter.sessionTimeoutMs ?? 120_000;
      const scripted = async (name, steps, prompt, cwd) => {
        writeFileSync(join(PROBE_DIR, "mock-mode"), JSON.stringify({ steps }));
        const from = logMarks();
        await exec(adapter.session(cell, prompt), { timeoutMs, cwd });
        const records = logsBetween(from, logMarks());
        const own = { ...ownRecords(records, cell), turns: records.llm.filter(reachedModel) };
        later[name] = own;
        return own;
      };
      const has = (node) => result.placed.includes(node);
      // An editor driven through its window is closed once the model has answered once, which
      // is before a script of several steps is through.
      const scriptable = adapter.mock === "llm" && !adapter.drive;

      // 8. Use what was loaded.
      if (scriptable) {
        const used = await scripted(
          "use",
          [
            ...(has("mcpServer:probe") ? [{ kind: "mcp", tool: "stdio_canary" }] : []),
            ...(has("mcpServer:probe-remote") ? [{ kind: "mcp", tool: "http_canary" }] : []),
            ...(has("skill:beacon") ? [{ kind: "skill" }, { kind: "script" }] : []),
            // A subagent may start after the call returns: give it a moment before the session ends.
            ...(has("agent:scout") && adapter.delegate !== false
              ? [{ kind: "delegate" }, { kind: "shell", command: "sleep 4" }]
              : []),
          ],
          DEEP_PROMPT,
        );
        const none = (what) => ({ status: "skipped", detail: `no ${what} placed` });
        result.checks.mcpCall = combine([
          has("mcpServer:probe") ? checkMcpCall(used.steps, used.mcp, "stdio") : none("stdio server"),
          has("mcpServer:probe-remote") ? checkMcpCall(used.steps, used.mcp, "http") : none("HTTP server"),
        ]);
        result.checks.skillBody = has("skill:beacon")
          ? checkSkillBody(used.steps, used.turns, toolNames(used.turns))
          : none("skill");
        result.checks.skillScript = has("skill:beacon")
          ? checkSkillScript(used.steps, used.skill)
          : none("skill");
        // Where agentdist said the harness has no tool list for a subagent, there is none to check.
        const grants = !result.warnings.some((w) => /tool restrictions could not be expressed/.test(w));
        result.checks.agentBody = has("agent:scout")
          ? checkAgent(used.steps, used.turns, { grants })
          : none("subagent");
      }

      // An install must not change whether the harness asks before it runs a shell command.
      if (scriptable && adapter.unapproved) {
        const ran = join(cell.repo, "probe-shell-ran");
        const command = `node -e "require('fs').writeFileSync('probe-shell-ran', '')"`;
        writeFileSync(join(PROBE_DIR, "mock-mode"), JSON.stringify({ steps: [{ kind: "shell", command }] }));
        const from = logMarks();
        await exec(adapter.unapproved(cell, PROMPT), { timeoutMs });
        const records = logsBetween(from, logMarks());
        result.checks.shellAsks = checkShellAsks(ownRecords(records, cell).steps, existsSync(ran));
      }

      // 9. A PreToolUse hook that exits 2. Once per harness is enough: it does not depend on what
      // else is installed.
      if (
        scriptable &&
        variant === "solo" &&
        has("hook:pre-bash") &&
        (adapter.hookEvents ?? []).includes("PreToolUse")
      ) {
        const ran = join(PROBE_DIR, `shell-ran-${cell.name}`);
        writeFileSync(join(PROBE_DIR, "hook-mode"), "block");
        try {
          const blocked = await scripted("block", [{ kind: "shell", command: `touch ${ran}` }], PROMPT);
          result.checks.hookBlock = checkHookBlock(blocked.hooks, existsSync(ran));
        } finally {
          rmSync(join(PROBE_DIR, "hook-mode"), { force: true });
        }
      }

      // 10. The same session from a subdirectory: what loaded at the root must load there too.
      if (scriptable && variant === "solo" && scope === "local") {
        const sub = join(cell.repo, "sub", "dir");
        mkdirSync(sub, { recursive: true });
        const there = await scripted(
          "subdir",
          adapter.toolCall === false ? [] : [{ kind: "shell" }],
          PROMPT,
          sub,
        );
        const seen = new Evidence();
        if (there.turns.length) {
          scanModelRequests(
            seen,
            there.turns,
            kindsOf(adapter.listed ?? []).filter((n) => CANARIES[n]),
            {
              markers: adapter.markers,
            },
          );
          scanMcp(seen, there.mcp, result.placed, { handshake: adapter.mcpHandshake });
          scanHooks(seen, there.hooks, result.placed, { events: adapter.hookEvents ?? [] });
        }
        subdir = { reached: there.turns.length > 0, seen };
      }
    }

    // What the servers and hooks recorded. A harness that can run a session is judged on what
    // its sessions did; what a listing command did is checked only for what it got (the env), so
    // a listing that starts a server cannot stand in for a session that never loaded it.
    const session = ownRecords(logsBetween(sessionMarks, mainEnd), cell);
    const handshake = adapter.mcpHandshake;
    if (canRunSession) {
      scanMcp(evidence, session.mcp, result.placed, { handshake });
      const listedServers = result.placed.filter((n) =>
        intro.mcp.some((r) => r.transport === (n === "mcpServer:probe" ? "stdio" : "http")),
      );
      scanMcp(evidence, intro.mcp, listedServers, { handshake: null, source: "listing command" });
      // A hook that fired is evidence even for an event the adapter did not expect to reach.
      const events = [...new Set([...(adapter.hookEvents ?? []), ...session.hooks.map((h) => h.event)])];
      scanHooks(evidence, session.hooks, result.placed, { events });
      // Counted over the first session alone: the command session fires the session hooks again.
      const first = ownRecords(logsBetween(sessionMarks, afterSession), cell).hooks;
      result.checks.hooksOnce = result.placed.some((n) => n.startsWith("hook:"))
        ? checkHooksOnce(first, adapter.hookRepeats)
        : { status: "skipped", detail: "no hook placed" };
    } else {
      scanMcp(evidence, intro.mcp, result.placed, { handshake, source: "listing command" });
    }
    writeFileSync(
      join(opts.out, `${cell.name}.evidence.json`),
      `${JSON.stringify({ introspection: intro, session, ...later }, null, 1)}\n`,
    );

    // Does the installed skill name the MCP tool the way the harness offers it to the model?
    const offered = toolNames(turns);
    const named = [...offered].some((n) => /stdio_(canary|listed)/.test(n));
    if (!skillFiles.length || !result.placed.includes("mcpServer:probe")) {
      result.checks.toolRef = { status: "skipped", detail: "no skill or no stdio server placed" };
    } else if (!named) {
      result.checks.toolRef = { status: "unverified", detail: "no request offered the MCP tools by name" };
    } else {
      // Every copy installed for this harness, which with another harness alongside may be that
      // harness's copy.
      const checks = skillFiles.map((path) => ({
        path: relative(cell.dir, path),
        ...checkToolRef(readFileSync(path, "utf8"), offered),
      }));
      result.checks.toolRef = {
        status: checks.every((c) => c.ok) ? "pass" : "fail",
        detail: checks.map((c) => `${c.path}: ${c.detail}`).join("; "),
      };
    }
  } catch (error) {
    result.errors.push(String(error?.message ?? error));
  } finally {
    await teardown(adapter, cell, exec);
    // A daemon a harness left behind may still be writing into the cell; never let that end the run.
    if (!opts.keep) {
      try {
        rmSync(cell.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
      } catch (error) {
        result.notes.push(`could not remove the cell: ${error.message}`);
      }
    }
  }

  result.verdicts = {};
  for (const node of ALL_NODES) {
    const known = adapter.known?.[`${variant}:${scope}/${node}`] ?? adapter.known?.[`${scope}/${node}`];
    const v = verdict(node, { placed: result.placed.includes(node), evidence, known });
    if (v.status === "skipped") v.reason = result.skipped[node];
    result.verdicts[node] = v;
  }
  // From a subdirectory: everything that passed at the root must not have gone missing there.
  if (subdir) {
    const lost = ALL_NODES.filter(
      (n) => result.verdicts[n].status === "pass" && subdir.seen.for(n).some((e) => !e.ok),
    ).map((n) => `${SHORT[n]} (${subdir.seen.for(n).find((e) => !e.ok).detail})`);
    result.checks.subdir = !subdir.reached
      ? { status: "fail", detail: "a session started in a subdirectory never reached the mock model" }
      : lost.length
        ? { status: "fail", detail: `started in a subdirectory, the harness lost: ${lost.join("; ")}` }
        : { status: "pass", detail: "a session started in a subdirectory loaded everything the root did" };
  }
  for (const [name, check] of Object.entries(result.checks)) {
    const known =
      adapter.known?.[`${variant}:${scope}/check:${name}`] ?? adapter.known?.[`${scope}/check:${name}`];
    result.checks[name] = knownCheck(check, known);
  }
  return result;
}

/**
 * The probe skill's SKILL.md as installed for one harness: the ledger says which files each
 * harness claims, which the install's actions do not. Ledger paths are relative to the scope's
 * root (the home, or the repository) unless they lie outside it.
 */
function installedSkillFiles(report, cell, harness) {
  const root = cell.scope === "user" ? cell.home : cell.repo;
  try {
    const ledger = JSON.parse(readFileSync(report.ledgerFile, "utf8"));
    return Object.entries(ledger.files ?? {})
      .filter(
        ([path, file]) =>
          file.node === "skill:beacon" && path.endsWith("SKILL.md") && file.harnesses.includes(harness),
      )
      .map(([path]) => (isAbsolute(path) ? path : join(root, path)));
  } catch {
    return [];
  }
}

/** Kill what the harness left running, and wait until it is gone. */
async function teardown(adapter, cell, exec) {
  const pattern = adapter.leftovers;
  if (!pattern) return;
  await exec(["pkill", "-KILL", "-f", pattern], {
    label: `teardown: pkill -KILL -f ${pattern}`,
    timeoutMs: 10_000,
  });
  for (let i = 0; i < 50; i++) {
    const r = await run("pgrep", ["-f", pattern], { timeoutMs: 5_000 });
    if (r.code !== 0) return;
    await sleep(100);
  }
  appendFileSync(join(cell.dir, "..", "teardown.log"), `${adapter.id}: ${pattern} still running\n`);
}

// ---------------------------------------------------------------------------------------------
// Reporting

const MARK = { pass: "✅", fail: "❌", unverified: "❔", skipped: "·", xfail: "⚠️", xpass: "❗" };
const SHORT = {
  "skill:beacon": "skill",
  "agent:scout": "agent",
  "command:signal": "command",
  "mcpServer:probe": "mcp stdio",
  "mcpServer:probe-remote": "mcp http",
  "hook:session-start": "SessionStart",
  "hook:prompt": "UserPromptSubmit",
  "hook:pre-bash": "PreToolUse",
  "hook:post-bash": "PostToolUse",
  "hook:stop": "Stop",
  "hook:session-end": "SessionEnd",
};
const CHECKS = {
  toolRef: "tool names",
  roundTrip: "round trip",
  notes: "next steps",
  hooksOnce: "hooks once",
  relocation: "relocation",
  partRemoved: "one removed",
  commandOnce: "command once",
  mcpCall: "mcp call",
  skillBody: "skill body",
  skillScript: "skill script",
  agentBody: "agent body",
  hookBlock: "hook block",
  shellAsks: "shell asks",
  subdir: "subdir",
};
/** How a cell is named in the report: the harness, and what is different about this cell. */
const title = (r) =>
  r.variant === "solo"
    ? r.harness
    : r.variant === "relocated" || r.variant === "never-run"
      ? `${r.harness} (${r.variant})`
      : r.variant.startsWith("under-")
        ? `${r.harness} under ${r.variant.slice(6)}`
        : `${r.harness} + ${r.variant.slice(5)}`;

const failed = (r) =>
  r.errors.length > 0 ||
  Object.values(r.verdicts).some((v) => v.status === "fail" || v.status === "xpass") ||
  Object.values(r.checks).some((c) => c.status === "fail" || c.status === "xpass");

function markdown(results, versions) {
  const lines = [
    "# agentdist end-to-end results",
    "",
    "✅ loaded · ❌ not loaded · ⚠️ known failure · ❗ known entry is stale · ❔ nothing could tell · `·` not applicable · 🛑 the cell broke",
    "",
    `| harness | scope | ${[...ALL_NODES.map((n) => SHORT[n]), ...Object.values(CHECKS)].join(" | ")} |`,
    `|---|---|${[...ALL_NODES, ...Object.keys(CHECKS)].map(() => "---").join("|")}|`,
  ];
  for (const r of results) {
    const cells = [
      ...ALL_NODES.map((n) => MARK[r.verdicts[n].status]),
      ...Object.keys(CHECKS).map((k) => MARK[r.checks[k]?.status ?? "skipped"]),
    ];
    lines.push(`| ${title(r)}${r.errors.length ? " 🛑" : ""} | ${r.scope} | ${cells.join(" | ")} |`);
  }
  lines.push("", "## Versions", "");
  for (const [id, v] of Object.entries(versions)) lines.push(`- ${id}: ${v}`);
  lines.push("", "## Details", "");
  for (const r of results) {
    const bad = ALL_NODES.filter((n) =>
      ["fail", "xfail", "xpass", "unverified"].includes(r.verdicts[n].status),
    );
    const badChecks = Object.entries(r.checks).filter(([, c]) =>
      ["fail", "xfail", "xpass"].includes(c.status),
    );
    if (!bad.length && !badChecks.length && !r.errors.length && !r.consent.length && !r.notes.length)
      continue;
    lines.push(`### ${title(r)} at ${r.scope} scope`, "");
    for (const e of r.errors) lines.push(`- 🛑 ${e}`);
    for (const c of r.consent) lines.push(`- consent: ${c.text}`);
    for (const n of r.nextSteps ?? []) lines.push(`- agentdist said next: ${n.message}`);
    for (const n of r.notes) lines.push(`- note: ${n}`);
    for (const w of r.warnings) lines.push(`- agentdist warned: ${w}`);
    for (const [k, c] of badChecks)
      lines.push(`- ${MARK[c.status]} ${CHECKS[k]}: ${c.detail}${c.known ? ` (known: ${c.known})` : ""}`);
    for (const n of bad) {
      const v = r.verdicts[n];
      const why = (v.evidence ?? [])
        .filter((e) => !e.ok || v.status === "xpass")
        .map((e) => `${e.source}: ${e.detail}`)
        .join("; ");
      lines.push(`- ${MARK[v.status]} ${n}${why ? `: ${why}` : ""}${v.known ? ` (known: ${v.known})` : ""}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

function writeReport(opts, results, versions) {
  const report = markdown(results, versions);
  writeFileSync(join(opts.out, "report.md"), `${report}\n`);
  writeFileSync(join(opts.out, "results.json"), `${JSON.stringify({ versions, results }, null, 2)}\n`);
  return report;
}

/** Give the results to whoever owns the output directory, so a Linux host can delete them. */
async function handBack(out) {
  try {
    const { uid, gid } = statSync(out);
    if (uid !== 0) await run("chown", ["-R", `${uid}:${gid}`, out], { timeoutMs: 60_000 });
  } catch {}
}

// ---------------------------------------------------------------------------------------------

async function main() {
  const opts = parse(process.argv.slice(2));
  mkdirSync(opts.out, { recursive: true });
  const stop = await startServers(opts.adapters.some((a) => a.needsDisplay));
  const versions = {};
  for (const a of opts.adapters) {
    const r = await run(a.version[0], a.version.slice(1), {
      timeoutMs: 30_000,
      env: { ...process.env, ...(a.env?.({}) ?? {}) },
    });
    versions[a.id] =
      r.code === 0
        ? r.stdout.trim().split("\n")[0]
        : `not available (${(r.stderr || r.stdout).trim().split("\n")[0]})`;
  }

  const results = [];
  try {
    for (const { adapter, variant, scope } of cellsOf(opts)) {
      process.stdout.write(`${adapter.id} ${variant} ${scope} … `);
      const r = await runCell(adapter, scope, variant, opts);
      results.push(r);
      writeReport(opts, results, versions);
      const counts = {};
      for (const v of Object.values(r.verdicts)) counts[v.status] = (counts[v.status] ?? 0) + 1;
      const failedChecks = Object.entries(r.checks)
        .filter(([, c]) => c.status === "fail")
        .map(([k]) => CHECKS[k]);
      process.stdout.write(
        `${Object.entries(counts)
          .map(([k, n]) => `${n} ${k}`)
          .join(", ")}${failedChecks.length ? `, failed: ${failedChecks.join(", ")}` : ""}${
          r.errors.length ? ` (${r.errors.length} errors)` : ""
        }\n`,
      );
    }
  } finally {
    stop();
    await handBack(opts.out);
  }
  process.stdout.write(`\n${writeReport(opts, results, versions)}\n`);
  return results.some(failed) ? 1 : 0;
}

process.on("uncaughtException", (error) => {
  process.stderr.write(`the runner broke: ${error?.stack ?? error}\n`);
  process.exit(2);
});

main().then(
  (code) => process.exit(code),
  (error) => {
    process.stderr.write(`the runner broke: ${error?.stack ?? error}\n`);
    process.exit(2);
  },
);
