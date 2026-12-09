// The Pi host packages, as this package uses them. They are peer dependencies and are NOT installed in
// this repository — every entry resolves them at run time, behind the loaders that degrade when a host
// lacks one — so this file is the whole boundary: what each module must export for the entries to
// type-check, and nothing else a real host might also carry.
//
// Each member is the narrowest shape the code relies on. The three text measurements are typed as the
// functions they are; a class a host may not export is `unknown` where only its presence is tested, and
// an object one entry calls into carries the member it calls and nothing more.

declare module "@earendil-works/pi-ai" {
	/**
	 * The schema builders a tool's `parameters` are written with. Every call answers the schema the host
	 * reads, whose own shape belongs to the host and is never inspected here.
	 */
	export const Type: {
		Object: (props: Record<string, unknown>) => unknown;
		String: (options?: { description?: string }) => unknown;
		Boolean: (options?: { description?: string }) => unknown;
		/** Marks a schema optional with the host's own marker; the entry hands the answer straight back. */
		Optional: (schema: unknown) => unknown;
	};
}

declare module "@earendil-works/pi-coding-agent" {
	/** Answers the definition it was given, which is the tool the entry then registers. */
	export const defineTool: <T>(definition: T) => T;
	/** The class the user prompt card wraps. Only its presence and its `typeof` are read. */
	export const UserMessageComponent: unknown;
	/** The session store `/warp` forks through: `forkFrom` is the one member called. */
	export const SessionManager: { forkFrom: (...args: unknown[]) => unknown };
}

declare module "@earendil-works/pi-tui" {
	/** The width of `text` in terminal cells, escape sequences excluded. */
	export function visibleWidth(text: string): number;
	/** `text` cut to `width` cells, with `ellipsis` marking the cut. */
	export function truncateToWidth(text: string, width: number, ellipsis?: string): string;
	/** `text` wrapped to `width` cells, one entry per row. */
	export function wrapTextWithAnsi(text: string, width: number): string[];
}
