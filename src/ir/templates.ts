/**
 * The placeholders that appear in manifest strings rather than in content.
 *
 *   {{env:NAME}}    in an HTTP server's header value: a variable from the user's environment
 *   {{hooks_dir}}   in a hook's command: where the package's hook files are installed
 *   {{servers_dir}} in a stdio server's command, args or env: where its own files are installed
 */

const ENV = /\{\{\s*env:([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;
const HOOKS_DIR = /\{\{\s*hooks_dir\s*\}\}/g;
const SERVERS_DIR = /\{\{\s*servers_dir\s*\}\}/g;

/** The environment variables a string refers to. */
export function envRefs(value: string): string[] {
  return [...value.matchAll(ENV)].map((m) => m[1] as string);
}

export function renderEnvRefs(value: string, render: (name: string) => string): string {
  return value.replace(ENV, (_whole, name: string) => render(name));
}

export function usesHooksDir(value: string): boolean {
  HOOKS_DIR.lastIndex = 0;
  return HOOKS_DIR.test(value);
}

export function renderHooksDir(value: string, dir: string): string {
  return value.replace(HOOKS_DIR, () => dir);
}

type ServerStrings = { command: string; args: string[]; env: Record<string, string> };

export function usesServersDir(server: ServerStrings): boolean {
  return [server.command, ...server.args, ...Object.values(server.env)].some(
    (value) => value.search(SERVERS_DIR) >= 0,
  );
}

export function renderServersDir<T extends ServerStrings>(server: T, dir: string): T {
  const render = (value: string) => value.replace(SERVERS_DIR, () => dir);
  return {
    ...server,
    command: render(server.command),
    args: server.args.map(render),
    env: Object.fromEntries(Object.entries(server.env).map(([name, value]) => [name, render(value)])),
  };
}
