// The one way an extension entry reaches `lib/`: `libRequire` / `libModule` and the
// once-per-load require-cache purge behind them. Every entry imports this module instead of
// carrying its own copy, so two entries cannot drift into two ways of resolving a lib file.
//
// Nothing here is cross-extension mutable state: the purge set and the index cache are keyed by
// the lib directory, and every load resolves that directory the same way, from THIS file's own
// URL (`lib/extension-support/` → `lib/`), never from the importing entry's location.
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);

// One load of an extension reads lib/ from disk ONCE, fresh, and then reuses
// what it read for the rest of its life. Two facts make that the whole contract:
//
//   * the host loads the extension with jiti `moduleCache: false`, so THIS file is
//     re-read on every load — which is why an updated extension reaches a resumed
//     session at all;
//   * Node's own `require` cache is a different cache, and it survives that load.
//     These lib modules are CommonJS, reached through `require`, so a load that
//     never purged would keep binding the modules an earlier load compiled.
//
// So the seam drops this load's lib subtree from the require cache once, before
// its first module read, and never again: nothing is re-read per call, and no
// module survives into the next load.
export const purgedLibDirs = new Set<string>();

// The lib directory this call resolves, read from the environment each time: the
// tests' `GENTLE_WORKTREE_LIB_DIR` override wins as given, and everything else
// resolves from this file.
export function libDir(): string {
  const override = process.env.GENTLE_WORKTREE_LIB_DIR;
  if (typeof override === "string" && override.length > 0) return override;
  // This file sits in `lib/extension-support/`, so its parent IS `lib/`, wherever the importing
  // entry sits.
  return path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
}

// Every spelling of `dir` a cache key may carry: as given, and symlink-resolved
// (require keys are the real paths Node loaded).
export function libDirSpellings(dir: string): string[] {
  const spellings = [dir];
  try {
    const resolved = fs.realpathSync(dir);
    if (resolved !== dir) spellings.push(resolved);
  } catch {
    // An unresolvable directory simply has the one spelling; require will fail.
  }
  return spellings;
}

// Drop the lib subtree from the require cache, so the next require of anything
// under it compiles the file as it is on disk now. Only this package's own lib
// directory is touched — never node_modules, never the host.
export function purgeLibRequireCache(dir: string): void {
  const prefixes = libDirSpellings(dir).map((spelling) => (spelling.endsWith(path.sep) ? spelling : `${spelling}${path.sep}`));
  const cache: Record<string, unknown> | null = require.cache;
  if (cache === null || typeof cache !== "object") return;
  for (const key of Object.keys(cache)) {
    if (prefixes.some((prefix) => key.startsWith(prefix))) delete cache[key];
  }
}

// `lib/` groups its modules by what they do (`lib/<module>/<name>.ts`) while a caller names one
// by its bare file name ("worktree-git.js"), so a name resolves to the one file that carries that
// stem. A path that exists under `dir` as given wins: a test's `GENTLE_WORKTREE_LIB_DIR` may
// point at a flat directory, and a module that keeps its own subdirectory ("image-generation/...")
// is reached the same way. A stem two groups carry is ambiguous and resolves to nothing.
export const libIndexes = new Map<string, Map<string, string>>();

export function libIndex(dir: string): Map<string, string> {
  let index = libIndexes.get(dir);
  if (index !== undefined) return index;
  index = new Map<string, string>();
  const ambiguous = new Set<string>();
  try {
    for (const group of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!group.isDirectory()) continue;
      for (const entry of fs.readdirSync(path.join(dir, group.name))) {
        const stem = entry.replace(/\.(ts|js)$/, "");
        if (stem === entry) continue;
        if (index.has(stem)) ambiguous.add(stem);
        else index.set(stem, path.join(dir, group.name, entry));
      }
    }
  } catch {
    // An unreadable directory has no index; the require below reports the missing file.
  }
  for (const stem of ambiguous) index.delete(stem);
  libIndexes.set(dir, index);
  return index;
}

export function libFile(dir: string, name: string): string {
  const direct = path.join(dir, name);
  if (fs.existsSync(direct)) return direct;
  const typed = direct.replace(/\.js$/, ".ts");
  if (typed !== direct && fs.existsSync(typed)) return typed;
  return libIndex(dir).get(name.replace(/\.(ts|js)$/, "")) ?? direct;
}

export function libRequire(name: string): any {
  const dir = libDir();
  if (!purgedLibDirs.has(dir)) {
    purgedLibDirs.add(dir);
    purgeLibRequireCache(dir);
  }
  return require(libFile(dir, name));
}

// Test seam only, never a public surface: the lib module instance the extension
// load that called this actually uses, by file name ("worktree-git.js"). Because one load
// compiles its own lib modules (see above), a test that needs to replace or observe a
// module's behaviour — an injected runner, a fake `gh` client, the pending-warp
// queue — must patch the instance the extension calls, not a `require` of the
// same path, which is a different object after the last load. Production code
// never calls this; `libRequire` is how an entry reaches lib/.
export function libModule(name: string): any {
  return libRequire(name);
}

/** The injected-runner convention every lib helper accepts: `(bin, args, cwd) => Promise<…>`. */
export interface LibRunner {
  (bin: string, args: string[], cwd: string): Promise<unknown>;
}

/** The async runner a lib helper is handed: the one seam no interactive path may bypass. */
export interface RunnerHost {
  runArgvAsync: (bin: string, args: string[], options: { cwd: string }) => Promise<unknown>;
}

// No INTERACTIVE path may block the host event loop. Every child reached from
// a session command, a tool handler or a TUI action — create, close, warp,
// list/open/enter, delete-from-warp, and their preflight/evidence reads — goes
// through this seam, the shared async runner, and is awaited. A synchronous
// spawn there freezes the whole session for the child's lifetime, and the
// timeouts reach 120 s.
//
// The binary, the fixed argv and its element order, the per-call timeout and the
// order of side effects stay the caller's: the runner only resolves the same
// `{status, stdout, stderr, error}` shape off the event loop.
export function libRunner(git: RunnerHost): LibRunner {
  return (bin, args, cwd) => git.runArgvAsync(bin, args, { cwd });
}
