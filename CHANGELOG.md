# agentdist

## 0.2.1

### Patch Changes

- [#14](https://github.com/krishchow/agentdist/pull/14) [`bf0fa18`](https://github.com/krishchow/agentdist/commit/bf0fa1831a3a38fa0da4f29ec8ca8494d74a3ade) Thanks [@krishchow](https://github.com/krishchow)! - Kilo Code: do not add an MCP server for the user before Kilo has run once. Kilo took the new settings file for an old one and stopped asking before shell commands. The install now says to run `kilo config check` first, and an uninstall says when that permission is set.

## 0.2.0

### Minor Changes

- [#9](https://github.com/krishchow/agentdist/pull/9) [`2290738`](https://github.com/krishchow/agentdist/commit/2290738ce0b665445376a60b897ad70256a80401) Thanks [@krishchow](https://github.com/krishchow)! - Install hook scripts under each harness’s config directory. Keep install records in user state and backups in a private temporary directory. Existing `.agentdist/` installs migrate on reinstall. Each checkout now has its own install history.

- [#12](https://github.com/krishchow/agentdist/pull/12) [`9a3b2a0`](https://github.com/krishchow/agentdist/commit/9a3b2a055cc29bf521ad9896659c49e43ca7fcb1) Thanks [@krishchow](https://github.com/krishchow)! - Install an MCP server from files inside the package. Set `serversDir` and use `{{servers_dir}}` in the server's command, and every harness runs one copy from the user's data directory, without npm or the network.

### Patch Changes

- [#11](https://github.com/krishchow/agentdist/pull/11) [`339af45`](https://github.com/krishchow/agentdist/commit/339af45978a1452c6cbfdc28aae5ac1a19497c56) Thanks [@krishchow](https://github.com/krishchow)! - Keep a file that was already there, identical, when a package is uninstalled or stops shipping it. This matches what was already done for config entries.

## 0.1.1

### Patch Changes

- [#4](https://github.com/krishchow/agentdist/pull/4) [`d528cef`](https://github.com/krishchow/agentdist/commit/d528ceffd27c5711ddf67cf3665977d4511146f9) Thanks [@krishchow](https://github.com/krishchow)! - Types now resolve for consumers using `"module": "node16"` or `"nodenext"`. Before, every import from `agentdist` was `any` there, and `skipLibCheck` hid the error.
