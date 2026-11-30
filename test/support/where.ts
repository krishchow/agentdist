import { sep } from "node:path";
import type { Env, HarnessDef, PlanCtx, Skip } from "../../src/harness/define.js";
import { HARNESSES } from "../../src/harnesses/index.js";
import type { Node } from "../../src/ir/nodes.js";
import { configRootOf, makeCtx } from "../../src/ops/plan.js";
import type { Op } from "../../src/ops/types.js";
import type { Scope } from "../../src/schema/manifest.js";
import { demo } from "../helpers.js";

const pkg = demo();

function find(harness: HarnessDef | string): HarnessDef {
  const def = typeof harness === "string" ? HARNESSES.find((h) => h.id === harness) : harness;
  if (!def) throw new Error(`no harness ${String(harness)}`);
  return def;
}

/**
 * Every op a harness's handlers plan for the fixture package, before the planner merges anything,
 * so an op still says where else the harness would read the same thing from.
 */
export function rawOps(harness: HarnessDef | string, scope: Scope, env: Env): Array<{ node: Node; op: Op }> {
  const def = find(harness);
  const ctx = makeCtx(pkg, def, scope, env, [def], () => {});
  return pkg.nodes.flatMap((node) => {
    const handler = def.kinds[node.kind] as { plan(n: Node, c: PlanCtx): Op[] | Skip };
    const ops = handler.plan(node, ctx);
    // The engine's own state directory is not a harness location.
    return Array.isArray(ops)
      ? ops.filter((op) => !op.path.split(sep).includes(".agentdist")).map((op) => ({ node, op }))
      : [];
  });
}

/** The directory an artifact of the fixture package is in: the path up to its `demo-…` segment. */
function container(path: string): string {
  const parts = path.split(sep);
  const at = parts.findIndex((part) => part.startsWith(`${pkg.name}-`));
  return at < 0 ? path : parts.slice(0, at).join(sep);
}

/**
 * Where a harness puts each kind of thing in `env`, as lines a reader can check against the
 * harness's documentation: `root <config dir>`, then per kind the directory files go in or the
 * config file and the key registrations go under, with `(also …)` for the other places the harness
 * reads the same thing from. Names inside those places are layout, which the golden files cover.
 */
export function where(harness: HarnessDef | string, scope: Scope, env: Env): string[] {
  const def = find(harness);
  const lines = [`root ${configRootOf(def, scope, env)}`];
  for (const { node, op } of rawOps(def, scope, env)) {
    const others = [
      ...((op.type === "file" && op.satisfiedBy) || []),
      ...((op.type !== "config" && op.coveredBy) || []),
    ];
    const also = others.length ? ` (also ${[...new Set(others.map(container))].join(", ")})` : "";
    // The last segment is the server's name or the event, which is not a location.
    const key = op.type === "file" ? "" : ` @ ${op.keyPath.slice(0, -1).join(" > ") || "(top level)"}`;
    const line = `${node.kind} ${op.type === "file" ? container(op.path) : op.path}${key}${also}`;
    if (!lines.includes(line)) lines.push(line);
  }
  return lines;
}
