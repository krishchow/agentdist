import { join } from "node:path";
import type { Handler, PlanCtx, ScopedLoc } from "../harness/define.js";
import { portableDialect } from "../harness/dialect.js";
import { renderDoc } from "../ir/markdown.js";
import type { SkillNode } from "../ir/nodes.js";
import { configRootOf } from "../ops/plan.js";
import type { Op } from "../ops/types.js";
import { pipe, resolveRefs, setFields, type Transform } from "../transforms/doc.js";

export interface SkillsDirOptions {
  /**
   * Other skills directories the harness also reads. When another harness being installed already
   * puts the skill in one of them, this harness uses that copy instead of writing a second one.
   */
  alsoReads?: ScopedLoc[];
  /**
   * The directory is shared between harnesses, so references are rendered in the portable dialect
   * and every harness that reads it produces the same bytes.
   */
  portable?: boolean;
  /** Extra passes over `SKILL.md`, after the standard ones. */
  transform?: (node: SkillNode, ctx: PlanCtx) => Transform;
}

/** The harnesses in this install, other than this one, that may load a skill from `dir` in place of their own copy. */
function alsoLoadedBy(dir: string, ctx: PlanCtx): string[] {
  return ctx.harnesses
    .filter((other) => other.id !== ctx.harness.id)
    .filter((other) =>
      (other.loadsSkillsFrom ?? []).some(
        (loc) =>
          loc[ctx.scope]?.({ env: ctx.env, configRoot: configRootOf(other, ctx.scope, ctx.env) }) === dir,
      ),
    )
    .map((other) => other.label);
}

/**
 * Agent Skills folders: `<dir>/<name>/SKILL.md` plus supporting files. Every harness that reads
 * skills reads this layout, so the only thing that varies is the directory.
 */
export function skillsDir(dir: ScopedLoc, options: SkillsDirOptions = {}): Handler<"skill"> {
  return {
    plan(node, harnessCtx) {
      const base = dir[harnessCtx.scope];
      if (!base) return { skip: `no ${harnessCtx.scope}-scope skills directory` };
      // A harness installed alongside may load this copy in place of its own, at random.
      const takers = options.portable ? [] : alsoLoadedBy(base(harnessCtx), harnessCtx);
      if (takers.length > 0) {
        harnessCtx.warn(
          `skills for ${harnessCtx.harness.label} name tools and skills in prose, not by ${harnessCtx.harness.label}'s own names: ${takers.join(" and ")} loads a skill from ${harnessCtx.displayPath(base(harnessCtx))} as readily as from its own directory`,
        );
      }
      const ctx =
        options.portable || takers.length > 0 ? harnessCtx.withDialect(portableDialect) : harnessCtx;
      const name = ctx.installed(node.name);
      const skillDir = join(base(ctx), name);
      const others = (options.alsoReads ?? []).flatMap((loc) => {
        const other = loc[ctx.scope];
        return other ? [join(other(ctx), name)] : [];
      });
      const elsewhere = (...rel: string[]) =>
        others.length ? { satisfiedBy: others.map((dir) => join(dir, ...rel)) } : {};

      const convert = pipe(
        setFields({ name }),
        resolveRefs(ctx, skillDir),
        options.transform?.(node, ctx) ?? ((d) => d),
      );
      const ops: Op[] = [
        {
          type: "file",
          path: join(skillDir, "SKILL.md"),
          content: renderDoc(convert(node.doc)),
          ...elsewhere("SKILL.md"),
        },
      ];
      for (const file of node.files) {
        ops.push({
          type: "file",
          path: join(skillDir, ...file.rel.split("/")),
          content: file.text ? ctx.render(Buffer.from(file.bytes).toString("utf8"), skillDir) : file.bytes,
          executable: file.executable,
          ...elsewhere(...file.rel.split("/")),
        });
      }
      return ops;
    },
  };
}
