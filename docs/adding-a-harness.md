# Adding a harness

A harness is one file in the path spec, one file in `src/harnesses/`, and two golden files. Nothing
else in the engine changes.

Where a harness keeps its files is not written in this repository. It comes from the agent-spec
package: one declarative JSON file per harness, with its own resolver, which other tools read too. A harness file here names the spec entries it
installs into and says everything else: the dialect, the shape of an MCP or hook entry, event and
tool names, notes, and what is unsupported and why.

## 1. Collect the facts, with sources

From the harness's own documentation, for both scopes (repository and user):

- the config directory, and any environment variable that relocates it;
- which skills directories it reads, in what order, and whether `.agents/skills` is one of them;
- where subagent definitions go and what their frontmatter is;
- where commands go;
- the MCP config file, its format, the key servers live under, and the shape of a stdio entry;
- how the model names an MCP tool, and how a user invokes a skill.

If the documentation does not say, do not guess a path: leave the entry out of the spec and mark
that kind or scope unsupported with the reason. An install that reports "skipped" is recoverable;
one that writes to a made-up path is not.

## 2. Put the locations in the spec

In the agent-spec repository, add `harnesses/<id>.json` (its README and `conformance/README.md`
describe the format). What the engine needs from it:

- a `config` root: the user directory, with its relocation variables, and the one fixed directory
  in a repository;
- an entry per location, with a stable id (`skills.user`, `skills.project`), its `sources`, and
  `install: "preferred"` or `"supported"` on each one that is a place to install into. A config
  file is one entry; what it holds is a `sections` list (`mcp`, `hook`) with the key registrations
  go under, and the `install` mark is on the section;
- a `ref` entry for each directory it shares or borrows: `shared#skills.user` for `.agents/skills`,
  `claude#skills.user` for Claude Code's skills. A ref to another harness's directory carries its
  own `at`, so it does not move when that harness's relocation variable does.

Then bring that spec here. The engine depends on a packed copy in `vendor/`, compiled into `dist`
at build time, so the paths that ship are exactly the ones the tests ran against:

```
# in agent-spec
pnpm run check && pnpm pack --pack-destination <this repository>/vendor
# here
pnpm install
```

Every spec change is brought over the same way, and shows up as a changed tarball and lockfile.

## 3. Write the file

```ts
export const factory = defineHarness({
  id: "factory",
  label: "Factory Droid",
  ...specRoot("factory"),
  dialect: dialect({ toolRef: proseToolRef }),
  kinds: {
    skill: sharedSkills({ dir: loc("factory", "shared-skills") }),
    agent: markdownAgents(loc("factory", "droids"), { tools: "list" }),
    command: markdownCommands(loc("factory", "commands")),
    mcpServer: mcpConfig({
      ...mcpTarget("factory"),
      stdio: stdioEntry({ type: "stdio" }),
      http: httpEntry({ type: "http" }, { envRef: (name) => `\${${name}}` }),
    }),
    hook: unsupported("why"),
  },
  sources: specSources("factory", "https://docs.factory.com/something-the-spec-does-not-cover"),
});
```

Locations come from `src/harness/spec.ts`, the only module that imports the spec:

| Function | Gives |
|---|---|
| `specRoot(id)` | `configRoot` and `detect`, from the spec's `config` root |
| `loc(id, "skills")` | a directory per scope: `skills.user` and `skills.project`, and the spec must have both. A full id (`loc(id, "skills.user")`) is that scope alone |
| `reads(id, "claude-skills")` | a location the harness also reads and nothing is installed into, for `alsoReads`. Short and full ids as for `loc` |
| `mcpTarget(id)` | `file`, `format` and `keyPath` for `mcpConfig`: the file the spec prefers at each scope. Name an entry (`mcpTarget(id, "settings")`) to choose one yourself; it must still be an install target |
| `hookTarget(id)` | the same for `hooksConfig`; the key is the spec's for the scope, then the event |
| `specSources(id, ...extra)` | the spec's sources for the harness and the entries named above it, then URLs for what the spec does not cover |

An id the spec does not have, an entry that is not marked as an install target, or one that is not
authored content or configuration, throws when the harness file loads, which fails every test and
the build. There is no fallback. A short id whose entry the spec has at one scope only throws too:
name the entry in full, and the other scope is left out of the location, which means the harness
has no such surface there, and the install says so. `mcpTarget(id)` and `hookTarget(id)` without an
entry id take the scopes the spec has a preferred file at.

A harness file assembles no path of its own: no `join`, no `env.home`, no helper from
`src/harness/locations.ts`. `test/spec.test.ts` reads the file's text and fails on one. (Those
helpers remain the public API for a harness defined outside the engine and passed to `runCli`,
which need not be in the spec.)

Choices that come up:

- **Skills.** If the harness reads `.agents/skills`, use `sharedSkills({ dir: loc(id,
  "shared-skills") })` even if it has a directory of its own, or it will list a skill twice when
  another harness installs there. Pass `alsoReads` for other directories it reads, such as
  `reads(id, "claude-skills")`.
- **An install target you do not use.** The spec is broader than the engine. If it marks a
  location as an install target and the harness file installs somewhere else (its own skills
  directory, when the shared one is used), add a row to `DECLINED` in `test/spec.test.ts` with the
  reason. The test fails on an install target that is neither used nor declined, and on a row that
  no longer applies.
- **Dialect.** Start from `dialect()` and override what differs. Use `proseToolRef` when the
  harness does not document a fixed MCP tool identifier, and `noToolGrants` when its subagents take
  no tool list. A tool name you cannot verify should map to `null`, which drops the grant with a
  warning, rather than to a guess.
- **Two scopes that work differently.** Wrap two handlers in `byScope({ user, local })`.
- **A config dialect that depends on the file.** `mcpConfig`'s `keyPath` may be a function of the
  file, as OpenCode's is: it overrides the key `mcpTarget` gives, which stays the default for a
  file with no servers yet.

If the harness needs something no surface does, add a surface, not a special case in the harness
file. The next harness will probably want it too.

## 4. Register, generate the goldens, and state the paths

Add it to `HARNESSES` in `src/harnesses/index.ts`, then:

```
pnpm vitest run -u test/harnesses.test.ts
```

This writes `test/golden/<id>.user.txt` and `test/golden/<id>.local.txt`: every file and config
entry the harness produces for the fixture package, in full. Read them against the documentation
before committing. They are the review artifact, and from then on any change to what the harness
writes shows up as a diff.

The same test checks, for every harness, that nothing lands outside the scope's root and that every
node is either installed or explained.

The goldens plan on a machine with no variables set and no files, so they cannot see a relocation
variable, `XDG_CONFIG_HOME`, or a `.jsonc` file the user keeps. Add the harness to
`test/locations.test.ts`, which states its paths literally for each of those. `test/spec.test.ts`
needs no entry: it runs for every registered harness, and holds each path it plans against the
spec resolved a second time, in both directions.
