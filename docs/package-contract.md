# The package contract

This is the seam between a package and the engine: the shape a package must have, and what the
engine promises in return. The manifest half of it is the Zod type `AgentDist` in
[`src/schema/manifest.ts`](../src/schema/manifest.ts), published as JSON Schema at
`agentdist/schema.json`.

A package is **content in one canonical dialect plus one manifest**. It contains no installer code,
and it never mentions a harness.

```
my-package/
  agentdist.json                  the only file the engine reads for intent
  skills/<name>/SKILL.md         plus any supporting files beside it
  agents/<name>.md               optional
  commands/<name>.md             optional
  hooks/…                        optional: files the hook commands run
```

## The four rules

1. **Content is written once, in the canonical dialect.** That is the Claude Code format: Agent
   Skills folders, markdown subagents and commands with YAML frontmatter, tool grants spelled with
   Claude Code's built-in tool names.
2. **Anything a harness spells its own way is a symbolic reference, never a literal.** See
   [References](#references).
3. **Everything that touches a user's config is declared, not performed.** MCP servers and hooks
   are entries in the manifest. The engine owns every write, the record of what it wrote, and the undo.
4. **Scope is invisible to the package.** A package cannot ask where it was installed. The one
   thing it may need, the directory a skill landed in, is the reference `{{skill_dir}}`.

If a package ever needs `if (harness === …)`, the seam has leaked and the engine is what should
change.

## `agentdist.json`

```jsonc
{
  "$schema": "https://unpkg.com/agentdist/schema/agentdist.schema.json",
  "engine": "v1",                 // contract version; a floating major
  "name": "notarize",             // identity and ownership namespace
  "version": "1.5.0",             // optional: defaults to the package.json beside it
  "description": "…",

  "skills": "./skills",           // each optional; a package needs at least one thing to install
  "agents": "./agents",
  "commands": "./commands",
  "mcpServers": {
    "notarize": {
      "command": "npx",
      "args": ["-y", "notarize-mcp@{{version}}"],
      "env": { "MODE": "1" },                 // literal values the package sets
      "envPassthrough": ["ASC_KEY_ID"],       // names the server reads from the user's environment
      "startupTimeoutSec": 60,
      "toolTimeoutSec": 300
    }
  },

  "hooks": {
    "guard": {
      "event": "PreToolUse",
      "matcher": ["Bash", "Edit"],
      "command": "node {{hooks_dir}}/guard.mjs",
      "timeoutSec": 10
    }
  },
  "hooksDir": "./hooks",
  "environment": {
    "ACME_TOKEN": { "description": "API token for the hosted server.", "required": true }
  },

  "namespace": "prefix",          // "prefix" (default) or "none"
  "onboardingSkill": "setup",
  "scopes": ["local", "user"],    // restrict where it may be installed; default both
  "harnesses": ["claude", "codex"], // restrict which harnesses; default all the engine knows

  "listing": { "displayName": "…", "category": "…", "author": { "name": "…" } },
  "pack": { "claude-plugin": {}, "codex-plugin": { "capabilities": ["Read", "Write"] } }
}
```

Unknown keys are an error, so a typo is caught instead of ignored. `{{version}}` and `{{name}}` are
filled into an MCP server's `command` and `args`.

| Field | Read by | Notes |
|---|---|---|
| `engine`, `name`, `version` | everything | `name` is lowercase letters, digits and hyphens |
| `skills`, `agents`, `commands` | install, pack | directories inside the package |
| `mcpServers` | install, pack | stdio or HTTP servers; see [MCP servers](#mcp-servers) |
| `serversDir` | install, pack | files a stdio server runs from the package itself; see [Servers in the package](#servers-in-the-package) |
| `hooks`, `hooksDir` | install, pack | lifecycle hooks and the files they run; see [Hooks](#hooks) |
| `environment` | install, status | what each variable is for and whether it is required; values are never read or stored |
| `namespace` | install | how vendored names avoid collisions (below) |
| `onboardingSkill` | install hint, pack | must name a skill the package has |
| `scopes`, `harnesses` | install | restrictions only; they never change what is written |
| `listing` | pack | marketplace metadata; a vendored install ignores it |
| `pack` | pack | which native plugin formats to generate, with per-target options |

## Content

| Kind | File | Required frontmatter | Notes |
|---|---|---|---|
| Skill | `skills/<name>/SKILL.md` | `name` (equal to the folder), `description` | every other file in the folder ships with it |
| Subagent | `agents/<name>.md` | `name` (equal to the file), `description` | optional `tools`, `model` |
| Command | `commands/<name>.md` | none | optional `description`, `argument-hint`; `$ARGUMENTS` in the body |

Tool grants (`tools`, `allowed-tools`) use Claude Code's built-in names, and `mcp:<server>.<tool>`
or `mcp:<server>` for the package's own MCP servers. Each harness maps them to its own names; a
grant a harness cannot express is dropped with a warning.

Symlinks inside a package are not followed, so a package cannot install bytes from outside itself.

## MCP servers

A server is one of two shapes.

```jsonc
"local":  { "command": "npx", "args": ["-y", "acme-mcp@{{version}}"],
            "env": { "MODE": "1" }, "envPassthrough": ["ACME_TOKEN"] },
"hosted": { "transport": "http", "url": "https://mcp.acme.dev/mcp",
            "headers": { "Authorization": "Bearer {{env:ACME_TOKEN}}" } }
```

### Servers in the package

A server does not have to be on npm, and neither does the package: see
[Install from a private repository](../README.md#install-from-a-private-repository). Put the built
files in `serversDir` and refer to them as `{{servers_dir}}` in `command`, `args` or an `env` value:

```jsonc
"scopes": ["user"],
"serversDir": "./dist",
"mcpServers": { "acme": { "command": "node", "args": ["{{servers_dir}}/server.js"] } }
```

- Install copies the directory to `$XDG_DATA_HOME/agentdist/<package>/`, by default
  `~/.local/share/agentdist/<package>/`. Every harness runs that one copy, so starting the server
  needs neither the network nor the original package.
- Installing a newer version replaces the files at the same path. Uninstall removes them once no
  harness uses them.
- Nothing is built and no dependencies are installed. Bundle the server into files that run as they
  are.
- The package must declare `"scopes": ["user"]`. A project's configuration is usually committed, and
  a path on one computer would not work for anyone else.
- `pack` points a Claude Code plugin at the files inside the plugin. The other formats leave the
  server out and say so.

**Credentials never go in the manifest, and the engine never writes one.** There are two ways a
remote server gets authenticated:

- **OAuth.** Declare only the `url`. Every harness the engine supports runs the login itself and
  keeps the token.
- **A token in an environment variable.** Reference it in a header value as `{{env:NAME}}`. Each
  harness is given a reference in its own syntax (`${NAME}`, `${env:NAME}`, `{env:NAME}`, Codex's
  `bearer_token_env_var`) and resolves it when it connects. A harness whose header values are
  literal does not get the server, and the install says why.

For a stdio server, `envPassthrough` does the same job: harnesses that start a server with the
user's whole environment need nothing, and the ones that do not are told which variables to let
through.

### What can be known about the environment

The engine can see one thing: whether a variable is set in the shell the installer runs in. It
cannot see what a harness will have when it starts, because an application launched from a desktop
does not inherit what a shell profile exports. So it does what is checkable and is plain about the
rest:

- `environment` documents each variable. `install` warns about a needed one that is not set, and
  `status` lists them all with their state.
- Needed means declared `required`, or referenced by a remote server's header.
- An unset variable may reach a server as an empty string, so a server should treat empty as
  unset.
- A check that has to be right belongs at run time, inside the harness: in the server itself, or
  in an onboarding skill that runs a script and reports what is missing.

## Hooks

A hook is a command the harness runs at a point in its lifecycle. The events are Claude Code's:
`SessionStart`, `SessionEnd`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `Stop`,
`SubagentStop`, `PreCompact`, `Notification`. Each harness maps them to its own names and skips,
with the reason, the ones it lacks.

- `matcher` lists canonical tool names for the two tool events. They are translated per harness
  (`Bash` is `Shell` in Cursor, `run_shell_command` in Gemini CLI, `Execute` in Factory). A hook
  whose tools a harness has none of is skipped rather than widened to every tool.
- `{{hooks_dir}}` expands to the directory containing the package's hook scripts. Each harness
  that needs the scripts gets them under its config directory, for example
  `.claude/hooks/<package>/` or `.codex/hooks/<package>/`. Harnesses that use the same registration
  or need identical commands share the scripts. Inline commands need no script directory.
- **The script contract is Claude Code's:** the event as JSON on stdin, exit code 2 to block. The
  harnesses that take hooks honour that much, but the payload differs between them, notably the
  tool's name. A script that inspects its input must accept each harness's names.
- OpenCode, Kilo Code, Amp and pi take hooks only as code plugins, Cline only as one script per
  event, and Zed not at all. They are reported as unsupported.
- A harness that also runs Claude Code's hooks (Devin, and Copilot in a project) is not given a
  second registration when Claude Code is installed alongside it, so a hook does not fire twice.
  Cursor is given its own with the same command, which it runs once.

## References

| Reference | Becomes |
|---|---|
| `{{tool:<server>.<tool>}}` | the harness's name for that MCP tool, e.g. `mcp__notarize__doctor` |
| `{{skill:<name>}}` | how that skill is invoked, e.g. `/notarize-setup` or `$notarize-setup` |
| `{{agent:<name>}}`, `{{command:<name>}}` | the installed name, in the harness's syntax |
| `{{skill_dir}}` | where this skill is installed: `~/.claude/skills/notarize-setup`, or repo-relative |
| `{{pkg.name}}`, `{{pkg.version}}` | the package's own |

References are resolved in markdown and text files. Scripts and other files are copied byte for
byte. Anything else in double braces (`${{ github.token }}`, a Handlebars sample) is left alone. A
reference to something the package does not declare fails validation; nothing is installed.

A package with no references at all is valid, and is the common case for one that already works as
a native plugin. References become necessary only when content must name a tool or path exactly.

## Namespacing

Vendored artifacts land in directories shared with the user's own skills and other packages, so by
default the engine installs skill `setup` of package `notarize` as `notarize-setup`, and rewrites
the `name` in its frontmatter to match. A name that already starts with the package name is left
alone. `"namespace": "none"` turns this off.

Native plugins are namespaced by the harness itself, so `pack` never prefixes.

## What the engine promises

- **It only deletes what it wrote.** The engine records files and config keys under
  `$XDG_STATE_HOME/agentdist/` (default `~/.local/state/agentdist/`). Each checkout has its own
  install record. A name or prefix alone never proves ownership.
- **It will not overwrite what it did not write.** An existing file or config entry that is not in
  the ledger is a conflict, reported before anything changes. `--force` replaces it after backing
  it up.
- **Your edits are backed up.** Before changing or removing an edited file, the engine copies it
  to a private directory in the system temporary folder and reports the path. Copy backups you
  want to keep before the system clears them. Uninstall leaves edited config entries in place.
- **Config files stay yours.** The engine changes one key, or one element of a list, and leaves
  every other byte, comment and formatting choice alone. A file it cannot parse is never touched.
- **What was already there stays.** A file or config entry that was present and identical before the install is
  recorded as adopted, and uninstall leaves it.
- **An install is all or nothing.** Conflicts are found before the first write, and a failure part
  way through restores every file it touched.
- **Unsupported is reported, not silent.** If a harness cannot take a kind of artifact, the install
  says which and why.
