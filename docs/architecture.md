# Architecture

```
agentdist.json ──Zod──▶ nodes ──harness──▶ ops ──planner──▶ plan ──executor──▶ disk
 + content            (IR)    (pure)            (merge)            (+ ledger, backup, rollback)
```

Each arrow is one module boundary, and data crosses it in one direction only.

| Stage | Code | Knows about | Does not know about |
|---|---|---|---|
| Schema | `src/schema` | the manifest and frontmatter contract | everything else |
| IR | `src/ir` | packages: skills, subagents, commands, MCP servers, references | harnesses, scopes, the filesystem beyond reading the package |
| Transforms | `src/transforms` | one markdown file and a dialect | where the file is going |
| Surfaces | `src/surfaces` | one kind of artifact and one way of storing it | which harness is asking |
| Harnesses | `src/harnesses` | one harness: which spec entries it installs into, its entry shapes and dialect | other harnesses, how anything is written, and how a path is put together |
| Planner | `src/ops/plan.ts` | merging what several harnesses asked for | what any op means |
| Executor | `src/executor` | files, config formats, ownership | packages and harnesses |
| Pack | `src/pack` | native plugin formats | installing |
| CLI | `src/cli` | prompts, flags, output | everything else, through `src/api.ts` |

## Nodes

`src/ir/nodes.ts` defines five node kinds: `skill`, `agent`, `command`, `mcpServer`, `hook`. A node holds
what the package author wrote, parsed and validated, with nothing harness-shaped in it. Loading
(`src/ir/load.ts`) reports every problem in a package at once.

## Ops

A harness never touches the filesystem. It answers one question per node: what should exist? The
answer is a list of three kinds of op (`src/ops/types.ts`):

- **`file`**: a whole file the package owns.
- **`config`**: one key the package owns inside a config file that belongs to the user, as a
  format (`json`, `jsonc`, `toml`, `yaml`), a key path and a value.
- **`config-item`**: one element the package owns inside a list in such a file, which is how hooks
  are registered. It is identified by its value, so it is never added twice, and only an element
  still equal to what was written is ever removed.

That is the entire vocabulary. Because adapters only describe, dry runs, uninstall, rollback,
conflict detection and the ownership ledger are written once, in the executor, and a harness is
tested by comparing the ops it produces with a golden file.

## Harnesses

A harness (`src/harness/define.ts`) is a config directory per scope, a dialect, and **one handler
per node kind**:

```ts
kinds: { [K in NodeKind]: Handler<K> }
```

The record is exhaustive, which is the point of the design. A new harness cannot be added without
saying what it does with each kind, even if the answer is `unsupported("why")`. A new node kind is
a compile error in every harness until each one answers. Nothing is ever dropped silently: an
unsupported kind, or a scope the harness has no surface for, becomes a diagnostic the user sees.

Handlers are not written per harness. They come from **surfaces**:

| Surface | Parameters | Used for |
|---|---|---|
| `skillsDir(dir)` | directory per scope, other directories the harness also reads | Agent Skills folders |
| `sharedSkills({dir})` | the same, for `.agents/skills` as the harness finds it | the cross-harness skills directory |
| `markdownAgents(dir, opts)` | directory, extension, tool-list style, folder layout | subagents as markdown |
| `tomlAgents(dir, opts)` | directory, field builder | subagents as TOML (Codex) |
| `markdownCommands(dir, opts)` / `tomlCommands` | directory, arguments placeholder | slash commands |
| `mcpConfig({file, format, keyPath, stdio, http})` | file per scope, format, key path, entry shapes | MCP registration |
| `hooksConfig({file, keyPath, item, events})` | file per scope, event names, registration shape | hooks in a config file's lists |
| `hooksDir({dir, file, events})` | directory per scope, event names, file shape | hooks as one definition file each |

So Factory's subagents are `markdownAgents` pointed at `droids/` instead of `agents/`, and twelve
harnesses share the single `sharedSkills()` handler. See [adding a harness](adding-a-harness.md).

### Where the paths come from

A harness file does not say where anything is. Locations come from the agent-spec package: one
declarative file per harness
(config root and its relocation variables, each directory and config file with a stable id, the
key a config file keeps MCP servers or hooks under, which entries are install targets, and the
documentation each rests on), and the resolver that turns an entry into a path on a given machine.
`src/harness/spec.ts` is the only module that imports it. It hands a harness file the engine's own
types:

```ts
...specRoot("claude"),                              // configRoot and detect
skill: skillsDir(loc("claude", "skills")),          // skills.user and skills.project
mcpServer: mcpConfig({ ...mcpTarget("claude"), stdio, http }),   // file, format, keyPath
hook: hooksConfig({ ...hookTarget("claude"), events, item }),
sources: specSources("claude"),
```

Only locations moved. Dialects, entry shapes, event and tool maps, the expression for the project
directory in a hook command, notes, unsupported reasons and OpenCode's detection of which config
dialect a file is in stay in TypeScript, as do the engine's state paths and the
plugin formats `pack` writes.

Three properties are held by tests rather than by convention:

- **No fallback.** The adapter checks what it is asked for when it is called, which for a harness
  file is at module load. An unknown harness or entry id, an entry the spec does not mark as an
  install target, or one that is not authored content or configuration, throws there. A short id
  (`loc("claude", "agents")`) names the entry at both scopes and throws if the spec has only one;
  a harness that has it at one scope names that entry in full (`loc("cline", "skills.user")`).
- **One resolver.** The adapter finds entries and maps names (the spec's `project` scope is the
  engine's `local`); which candidate applies and what is under it is the spec's resolver's answer.
  `test/spec.test.ts` reads each harness file and the shared surfaces as text and fails on a path
  assembled beside the spec.
- **The machine's own paths.** The spec's resolver works on POSIX paths. The adapter gives it a
  stand-in for the home directory, the repository and each relocation variable, and puts what it
  returns back together with `node:path`. So a variable relocates when it is absolute by the
  machine's rule (`D:\cfg` on Windows), a location that is exactly a variable's value is the value
  as the user wrote it, and a path has one separator. `test/windows.test.ts` runs the adapter with
  Windows' `node:path`.
- **A location follows `configRoot`.** A location is handed the config directory of the harness
  being planned (`LocCtx.configRoot`), and whatever the spec puts under the harness's `config` root
  is resolved under that directory. For a built-in harness the two are the same. They differ for a
  harness made by spreading a built-in one with a `configRoot` of its own, whose files follow it;
  what the spec keeps outside the root (`~/.claude.json`, `.agents/skills`) does not move.
- **Parity in both directions.** For every harness, scope, and relocation variable, every planned
  path must be inside a spec install target of the right kind, with the layout and key the spec
  states; and every install target the spec has must be used, or listed in that test's `DECLINED`
  table with a reason. The spec is broader than the engine, so a new install target in it does not
  become one here until someone decides it should.

The spec is a devDependency, vendored as a packed tarball in `vendor/` until it is published, and
compiled into `dist` (`noExternal` in `tsup.config.ts`). Nothing is read from disk at run time, so
a consumer that bundles agentdist into one file still works, and cannot resolve a different copy
of the data than the goldens were run against. `SPEC_VERSION` in the adapter is the version built
in. `test/locations.test.ts` states every harness's paths literally, with each relocation variable
set, so that a spec update which moves an install location is a failing test, not a surprise.

A **dialect** is how a harness spells what content refers to symbolically: an MCP tool's name, a
skill invocation, the built-in tool names in a subagent's allowlist. Rendering references is the
only rewriting of content the engine does.

## The planner

`planInstall` asks every selected harness about every node, then merges:

- Two harnesses that produce the same file are planned once and both **claim** it. This is how
  `.agents/skills` is written a single time however many harnesses read it.
- A shared directory is rendered in the **portable dialect** (tools and skills named in prose), so
  every harness that reads it produces identical bytes.
- A file op may list other paths the harness would also read the artifact from. If another harness
  in the plan already writes one of them, the op is dropped and that file is claimed instead.
  Cursor reads both `.agents/skills` and `.claude/skills`; installed alongside Claude Code it uses
  Claude Code's copy rather than listing every skill twice.
- A hook registration works the same way: Devin also runs Claude Code's hooks, and Copilot a
  project's, so with Claude Code in the plan they claim its registration instead of adding one
  that would fire twice. Cursor runs Claude Code's hooks too, but not every file of them, so it
  always gets its own, spelled the way Claude Code's is: Cursor drops a hook of Claude Code's
  whose command is one of its own. The planner assigns scripts to the selected registration
  and gives each harness that uses it a claim on those files.
- A project plan is made knowing what the package's user install owns. A harness with commands of
  its own goes without a command the user install already has as a skill in a directory that
  harness reads, since it would show both.
- If two harnesses want different content at one path, the first wins and the user is told.

Removing a package for one harness and not another plans the ones that stay again, the same way,
when the package is at hand: a harness that claimed a removed one's file gets its own. With the
ledger alone, such a file is kept where it is and the result says so.

## The executor

`applyInstall` makes a scope match a plan, in two phases.

1. **Decide.** Every file and config key is classified before anything is written: create,
   update, unchanged, adopt (already there and identical), or conflict (there, different, and not
   in the ledger). Whatever the previous install owned and the plan no longer wants is marked for
   removal. Any conflict stops the run here.
2. **Apply.** Writes go through a transaction that remembers what each path held, so a failure
   restores all of them. Files are written to a temporary name and renamed. A config file that is
   a symlink is written through, not replaced.

The **ledger** records file and config hashes and the harnesses that claim each entry. Uninstall
can work from the ledger alone and removes an entry only when its last claiming harness goes.
Under `$XDG_STATE_HOME/agentdist/` (default `~/.local/state/agentdist/`), user installs use
`user/<package>.json` and local installs use `projects/<id>/<package>.json`. The project ID hashes
the checkout's real path, device and inode to separate worktrees and replacement checkouts.
The executor reads legacy `.agentdist/<package>.json` records and migrates each on its next
successful install. Backups go to a private system temporary directory per run.

Config edits (`src/executor/config.ts`) are textual and surgical: one key changes and every other
byte stays. Each edit is re-parsed and checked against the intended value before it is written, and
a file that does not parse is never touched.

## Delivery: vendored and plugin

The same nodes reach a harness two ways.

| | Vendored (`install`) | Plugin (`pack`) |
|---|---|---|
| Who delivers | the engine copies into harness directories | the harness, from its marketplace |
| Scope | repository or user | whatever the harness's plugin system offers, usually user |
| Updates | re-run the installer | the harness updates it |
| Names | prefixed with the package name | namespaced by the harness |
| Runs | on the user's machine | in the package's CI, output committed |

`pack` reuses the same surfaces. Content with no symbolic references is already valid everywhere,
so a plugin manifest points at the source directories. Content with references is rendered in the
plugin's dialect into a directory the target owns.

## Extending

`runCli` takes a `harnesses` array, so a package or a wrapper can add a harness the engine does not
ship, or narrow the list. Such a harness need not be in the spec: `defineHarness`, the surfaces and
the location helpers in `src/harness/locations.ts` (`dotHome`, `xdgConfig`, `inConfig`, `inHome`,
`inProject`) are exported from the package root, and it builds its locations with those. The spec
adapter is not exported.
