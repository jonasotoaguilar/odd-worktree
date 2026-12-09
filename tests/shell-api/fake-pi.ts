/**
 * Pi's `ExtensionAPI` as the shell-API suites fake it.
 *
 * `ShellExtensionApi` is the part of Pi this package uses, and it has no command registry because the
 * shell API registers no command. The fakes supply one anyway — a command that ever reached it is
 * recorded instead of disappearing — so they need this wider shape, not a cast.
 */

import type { ShellExtensionApi } from "../../lib/shell-api/extension.ts";

/** One command a host would register: the fields the recorders in these suites read. */
export interface FakeShellCommand {
  description?: string;
  handler: (args: string, ctx: unknown) => unknown;
}

export type FakeShellApi = ShellExtensionApi & {
  registerCommand(name: string, command: FakeShellCommand): void;
};
