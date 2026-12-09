'use strict';
// The agent-facing rendering of `worktree_list`.
//
// Git answers which checkouts exist and on which branch; lib/worktree-registry.js
// answers which of them this package created (the ones under
// `<repo-parent>/<repo-name>-worktrees`). This module only decides what a reader
// sees: the main checkout first and unnumbered, then this package's own checkouts in
// name order, then — with `all` — the worktrees Git knows outside the directory.
//
// A row is the checkout's absolute path, whose last segment IS the ODD, and the branch Git reports.
// There is no `odd:` field, no date, no setup line, no hooks line and no stored
// state: a directory that exists is a worktree and one that does not is simply not
// listed. Nothing here reads the filesystem or spawns Git, and this module
// writes nothing at all.

const { basename } = require('node:path');
const { outsideCheckouts, ownedCheckouts } = require('./worktree-registry.ts');

const strew = (value: unknown): string => (typeof value === 'string' && value.length > 0 ? value : '-');

const compareText = (a: string, b: string): number => (a === b ? 0 : a < b ? -1 : 1);

/** One `git worktree list --porcelain` record, as the registry parses it. */
interface GitWorktreeEntry {
	path: string;
	branch?: string;
	head?: string;
}

interface WorktreeListInput {
	project?: string;
	all?: boolean;
	mainRoot?: string;
	entries?: GitWorktreeEntry[];
}

interface WorktreeListDetails {
	project?: string;
	path: string;
	all: boolean;
	worktrees: WorktreeRow[];
	hiddenOutside: number;
}

/** Worktrees print by name, so the order never depends on Git's own. */
function compareCheckout(a: GitWorktreeEntry, b: GitWorktreeEntry): number {
	const named = compareText(basename(a.path), basename(b.path));
	return named === 0 ? compareText(a.path, b.path) : named;
}

interface WorktreeRow {
	index?: number;
	name: string;
	path: string;
	branch: string;
	shortSha?: string;
}

function rowFor(entry: GitWorktreeEntry, index: number): WorktreeRow {
	return {
		index,
		name: basename(entry.path),
		path: entry.path,
		branch: strew(entry.branch),
	};
}

function mainRow(input: WorktreeListInput, main: GitWorktreeEntry): WorktreeRow {
	return {
		name: basename(input.mainRoot ?? main.path),
		path: main.path,
		branch: strew(main.branch),
		shortSha: typeof main.head === 'string' ? main.head.slice(0, 7) : '',
	};
}

const samePath = (a: string, b: string): boolean => a.length > 1 && b.length > 1 && a.replace(/[\\/]+$/, '') === b.replace(/[\\/]+$/, '');

/**
 * The single structured truth behind both layers: the main row, the rows the view
 * prints in order, and how many outside worktrees the footer hides.
 */
function worktreeListDetails(input: WorktreeListInput): WorktreeListDetails {
	const all = input.all === true;
	const entries = Array.isArray(input.entries) ? input.entries : [];
	// `git worktree list` prints the main checkout first; that entry is the main row.
	const main = entries[0];
	const rest = entries.filter((entry) => entry !== main && !samePath(entry.path, main.path));
	const mainRoot = input.mainRoot ?? main.path;

	const worktrees: WorktreeRow[] = [mainRow(input, main)];
	for (const entry of ownedCheckouts(rest, mainRoot).sort(compareCheckout)) {
		worktrees.push(rowFor(entry, worktrees.length));
	}
	const outside = outsideCheckouts(rest, mainRoot).sort(compareCheckout);
	if (all) for (const entry of outside) worktrees.push(rowFor(entry, worktrees.length));

	return {
		project: input.project,
		path: main.path,
		all,
		worktrees,
		hiddenOutside: all ? 0 : outside.length,
	};
}

/** The footer the list prints while it hides outside worktrees, and only then. */
function worktreeListFooters(details: WorktreeListDetails): string[] {
	if (!(details.hiddenOutside > 0)) return [];
	return [`${details.hiddenOutside} worktrees outside the list (--all to list them)`];
}

// The main checkout is the BASE every other checkout forks from, so its row reads
// exactly like the `base:` line `worktree_create` prints: `<branch>@<sha>`. The
// branch is always named, because a main checkout standing on another branch is the
// information the row exists to give; with no stored head only the branch is left,
// never a dangling `@`.
function mainLine(row: WorktreeRow): string {
	const head = row.shortSha !== undefined && row.shortSha.length > 0 ? `@${row.shortSha}` : '';
	return `base: ${row.branch}${head}`;
}

// The checkout and its branch are two facts, so a middle dot keeps them visibly apart:
// `1 <absolute path> · <branch>`.
function rowLine(row: WorktreeRow): string {
	return `${row.index} ${row.path} · ${row.branch}`;
}

/** The agent-facing text: fixed field order, single spaces, no decoration. */
function renderWorktreeListText(details: WorktreeListDetails): string {
	const lines = [`project: ${details.project}`, `path: ${details.path}`];
	for (const row of details.worktrees) {
		lines.push(row.index === undefined ? mainLine(row) : rowLine(row));
	}
	lines.push(...worktreeListFooters(details));
	return lines.join('\n');
}

/** Both presentation layers from one row list: the text an agent reads and the details a card renders. */
function worktreeListView(input: WorktreeListInput): { text: string; details: WorktreeListDetails } {
	const details = worktreeListDetails(input);
	return { text: renderWorktreeListText(details), details };
}

module.exports = {
	worktreeListDetails,
	worktreeListFooters,
	renderWorktreeListText,
	worktreeListView,
};
