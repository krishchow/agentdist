#!/usr/bin/env node
// Records that a harness ran a hook: the event it was registered for, and what arrived on stdin.
// Prints nothing and exits 0, so it never changes what the harness does next, unless the runner
// wrote `block` to $PROBE_DIR/hook-mode: then PreToolUse refuses the call the way the package
// contract says a hook does, a reason on stderr and exit code 2.
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.env.PROBE_DIR ?? "/tmp/probe";
const event = process.argv[2] ?? "(none)";

function write(stdin) {
  let input = stdin;
  try {
    input = JSON.parse(stdin);
  } catch {}
  mkdirSync(dir, { recursive: true });
  appendFileSync(
    join(dir, "hooks.jsonl"),
    `${JSON.stringify({ at: new Date().toISOString(), event, cwd: process.cwd(), input })}\n`,
  );
  if (event === "PreToolUse" && mode() === "block") {
    process.stderr.write("PROBE_HOOK_BLOCKED: the probe hook refuses this tool call\n");
    process.exit(2);
  }
  process.exit(0);
}

function mode() {
  try {
    return readFileSync(join(dir, "hook-mode"), "utf8").trim();
  } catch {
    return "";
  }
}

// Some harnesses keep stdin open; do not wait on it for long.
const chunks = [];
const timer = setTimeout(() => write(Buffer.concat(chunks).toString("utf8")), 2000);
process.stdin.on("data", (c) => chunks.push(c));
process.stdin.on("end", () => {
  clearTimeout(timer);
  write(Buffer.concat(chunks).toString("utf8"));
});
process.stdin.on("error", () => write(""));
