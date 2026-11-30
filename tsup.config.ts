import { defineConfig } from "tsup";

export default defineConfig({
  entry: { index: "src/index.ts", cli: "src/cli/bin.ts" },
  format: ["esm"],
  platform: "node",
  target: "node20",
  outDir: "dist",
  clean: true,
  splitting: true,
  sourcemap: false,
  // The harness path spec is a devDependency compiled into dist: its data is part of what was
  // tested, so a consumer must not be able to resolve a different copy, and nothing is read from
  // disk at run time (a consumer may bundle agentdist into a single file).
  noExternal: ["agent-spec"],
  // dist/cli.js is the package's bin; the shebang is harmless on the library entry.
  banner: { js: "#!/usr/bin/env node" },
});
