# agentdist

## 0.2.0

### Minor Changes

- [#9](https://github.com/krishchow/agentdist/pull/9) [`2290738`](https://github.com/krishchow/agentdist/commit/2290738ce0b665445376a60b897ad70256a80401) Thanks [@krishchow](https://github.com/krishchow)! - Install hook scripts under each harness’s config directory. Keep install records in user state and backups in a private temporary directory. Existing `.agentdist/` installs migrate on reinstall. Each checkout now has its own install history.

## 0.1.1

### Patch Changes

- [#4](https://github.com/krishchow/agentdist/pull/4) [`d528cef`](https://github.com/krishchow/agentdist/commit/d528ceffd27c5711ddf67cf3665977d4511146f9) Thanks [@krishchow](https://github.com/krishchow)! - Types now resolve for consumers using `"module": "node16"` or `"nodenext"`. Before, every import from `agentdist` was `any` there, and `skipLibCheck` hid the error.
