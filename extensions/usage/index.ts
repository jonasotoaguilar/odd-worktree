// @ts-nocheck
// extensions/usage/index.ts — the USAGE group as its own Pi extension.
//
// S4 (T10): `extensions/` holds several extensions grouped by what they do, and Pi loads each one as
// an INDEPENDENT extension (its own jiti load with `moduleCache: false`, its own factory call, in
// `readdirSync` order), so no two entries share in-memory module state and none may rely on having
// loaded first. This entry carries the usage group the monolith owned: the OpenCode Go and the
// Anthropic usage sources it emits on `gentle-pi:usage-source/v1`, and the peak rows above the editor
// — their one timer, the widget seam they paint through, and every helper only they use.
//
// It registers no `pi.on` of its own, and that is the contract. WHERE each of its three moments sits
// is the core's: the two sources and the widget binding ride the ONE `session_start` handler, the
// timer and the rows are torn down by the ONE `session_shutdown` handler — before it clears the skills
// machine of the session, exactly where the monolith tore the rows down — and the re-sync rides the
// small `turn_end` observation that sits ahead of the warp boundary's. Pi's discovery order cannot
// promise any of that, so the core keeps the position and runs the pieces registered here on
// `odd-worktree/usage/<event>` (`lib/extension-support/process-slot.ts`); none of them answers, so
// every piece runs and the chain never ends early.
//
// The one thing this entry cannot own is the `Alert` page's switch rows: `registerAlertRows` is the
// core's, registered beside the other `/gentle:customize` pages at load, and its `onChange` re-syncs
// these rows. The sync it needs sits in `lib/extension-support/usage-alert.ts`, behind a process slot
// this entry fills at registration — a plain holder, so the core asks the question without owning an
// answer.
//
// `Skills+`-style module switches do not apply: no row, no source and no timer of this group was
// gated by one in the monolith.
//
// Plain JavaScript under a `.ts` name (`// @ts-nocheck`), like every entry, because
// `tests/fixtures/load-extension.js` copies an entry to a scratch `.mjs` and imports it under plain
// node. Everything below the header is moved byte-for-byte from the monolith.
import { libRequire } from "../../lib/extension-support/lib-seam.ts";
import { registerPiece } from "../../lib/extension-support/process-slot.ts";
import { issuesSidebarShellApi } from "../../lib/extension-support/shell-api.ts";
import { setUsageAlertSync } from "../../lib/extension-support/usage-alert.ts";
// The slot the gate at the bottom reads is THIS PACKAGE'S own, and `lib/shell-api/api.ts` publishes
// it at module load (first publish wins; every later copy hands back the same object). Pi's discovery
// is a directory listing, not a sorted walk, so this entry may be the first one loaded and the
// monolith's own import has not run yet: without this the gate would answer "absent", and a group the
// monolith registered inside that same gate would silently not register. It publishes the object and
// does nothing else — the shell surfaces are still armed by the monolith's own factory.
import "../../lib/shell-api/api.ts";

// opencode-usage-alert: the OpenCode Go usage source this package carries, and the peak
// rows above the editor that the `Alert` page owns. The two halves are one story:
//
// - The source registers `opencode-go` on `gentle-pi:usage-source/v1`, the same event a
//   built-in reader uses, so Gentle Shell keeps owning the refresh schedule, the status-bar
//   segment and the `/gentle:usage` panel. That panel prints `plan` between the provider
//   name and its `updated …` note, so the schedule rides there whether the window is peak
//   or not.
// - The rows above the editor belong to this package. `lib/peak-providers.js` is the
//   registry: today DeepSeek (fixed UTC windows, a published 2× price) and Claude (weekdays
//   05:00–11:00 Pacific, no published price multiplier — its window drains the subscription
//   faster instead), and a third provider needs no change here: one row per provider in
//   peak, in the registry's own order, each gated by its own switch.
//
// A row never depends on the model this session uses, on the provider being the session's, or
// on a usage key being present: the switch and the window are its only gates. Every switch is
// read on every sync, so a change lands in the running session without `/reload`.
//
// Nothing here polls: ONE timer goes to the earliest boundary among the ENABLED providers — a
// window that is closing or one that is about to open — and re-arms itself there.
const OPENCODE_ALERT_PLACEMENT = "aboveEditor";

let opencodeAlertTimer = null;
// Only the bound `setWidget` seam is held, never the context around it: the timer can outlive
// the turn that armed it.
let opencodeAlertWidgetUi = null;
// The labels module this load read at REGISTRATION (see `registerUsagePieces`): the sync needs it
// before it can paint anything, so holding it here is what keeps the load's first lib read where it
// belongs. A load that could not read it holds nothing and tries again per sync.
let opencodeAlertLabels = null;

function opencodeAlertLib(name) {
	try {
		return libRequire(name);
	} catch {
		return null;
	}
}

// One provider's switch: On only when the stored value says On, and an unreadable store answers
// the documented default, Off — the same answer a first run gets.
function opencodePeakAlertEnabled(providerId) {
	const mode = opencodeAlertLib("alert-mode.js");
	if (!mode || typeof mode.readPeakAlert !== "function") return false;
	try {
		return mode.readPeakAlert(issuesSidebarShellApi(), providerId) === true;
	} catch {
		return false;
	}
}

function opencodeAlertKey() {
	const labels = opencodeAlertLabels || opencodeAlertLib("peak-labels.js");
	return labels && typeof labels.PEAK_WIDGET_KEY === "string" ? labels.PEAK_WIDGET_KEY : null;
}

function paintOpenCodeAlert(key, content) {
	const ui = opencodeAlertWidgetUi;
	if (ui === null) return;
	try {
		ui.setWidget(key, content, { placement: OPENCODE_ALERT_PLACEMENT });
	} catch {
		// A host that cannot paint this zone shows no row, and nothing else changes.
	}
}

function clearOpenCodeAlertTimer() {
	if (opencodeAlertTimer === null) return;
	clearTimeout(opencodeAlertTimer);
	opencodeAlertTimer = null;
}

// The rows and the timer, in one place: no row is ever left behind by a state it no longer
// describes, and the timer always points at the nearest boundary of an ENABLED provider.
function syncOpenCodePeakAlert(now = Date.now()) {
	clearOpenCodeAlertTimer();
	const key = opencodeAlertKey();
	if (key === null) return;
	// A session that is over owns no seam, so nothing arms a timer for a UI that no longer exists:
	// the next `session_start` binds one again and syncs from there.
	if (opencodeAlertWidgetUi === null) return;
	const peak = opencodeAlertLib("peak-schedule.js");
	const labels = opencodeAlertLib("peak-labels.js");
	const registry = opencodeAlertLib("peak-providers.js");
	if (!peak || !labels || !registry || !Array.isArray(registry.PROVIDERS)) {
		paintOpenCodeAlert(key, undefined);
		return;
	}
	const lines = [];
	let earliest = Infinity;
	for (const provider of registry.PROVIDERS) {
		// Besides the window itself, the switch is the only gate — never the session's model.
		if (!opencodePeakAlertEnabled(provider.id)) continue;
		const state = peak.peakStateFor(provider, now);
		if (state.kind === "peak") lines.push(labels.peakWidgetLine(provider, state, now));
		// A provider that is off-peak still owns the instant its window opens.
		if (Number.isFinite(state.until) && state.until > now && state.until < earliest) earliest = state.until;
	}
	if (lines.length === 0) {
		paintOpenCodeAlert(key, undefined);
	} else {
		// One row per provider, in the registry's order: they read as a list instead of one
		// truncated sentence, and a third provider costs no layout change.
		paintOpenCodeAlert(key, lines);
	}
	if (!Number.isFinite(earliest)) return;
	// The timer goes to the boundary ITSELF. A timer that fires a hair early finds the same state and
	// re-arms for the remainder, so no row outlives the window it describes.
	const delay = Math.max(1, earliest - now);
	opencodeAlertTimer = setTimeout(() => syncOpenCodePeakAlert(), delay);
	const timer = opencodeAlertTimer;
	if (timer && typeof timer.unref === "function") timer.unref();
}

function registerOpenCodeUsageSource(pi) {
	try {
		if (!pi || !pi.events || typeof pi.events.emit !== "function") return;
		const usage = opencodeAlertLib("opencode-usage.js");
		if (!usage || typeof usage.createUsageSource !== "function") return;
		// Re-registering replaces the source, so this is safe on every session start and keeps
		// this extension's load order irrelevant. Nothing here gates a row: whether the panel can
		// read the key is the panel's business, and an alert follows the switch and the clock.
		pi.events.emit("gentle-pi:usage-source/v1", usage.createUsageSource());
	} catch {
		// The source is optional: a host without the seam keeps every other surface.
	}
}

// S1/S4 (claude-usage): the Anthropic side of the same event. One source per id the module serves —
// `anthropic` and `claude-bridge`, the two names one subscription lists itself under — so a bridge
// row gets the tier and the peak schedule too, and the account still answers once per refresh wave.
// The ids come from the module's own `PROVIDERS`, so another cannot appear here by accident and the same id is emitted once per pass. Re-registering replaces the source, exactly
// like the OpenCode Go one, so this is safe at load and at every session start.
function registerClaudeUsageSources(pi) {
	try {
		if (!pi || !pi.events || typeof pi.events.emit !== "function") return;
		const usage = opencodeAlertLib("claude-usage.js");
		if (!usage || typeof usage.createUsageSource !== "function") return;
		if (!Array.isArray(usage.PROVIDERS)) return;
		const emitted = new Set();
		for (const providerId of usage.PROVIDERS) {
			if (typeof providerId !== "string" || emitted.has(providerId)) continue;
			const source = usage.createUsageSource(providerId);
			if (!source) continue;
			emitted.add(providerId);
			pi.events.emit("gentle-pi:usage-source/v1", source);
		}
	} catch {
		// The source is optional: a host without the seam keeps every other surface.
	}
}

function bindOpenCodeAlertUi(ctx) {
	const ui = ctx && ctx.ui ? ctx.ui : null;
	opencodeAlertWidgetUi = ui && typeof ui.setWidget === "function" ? ui : null;
}

function teardownOpenCodePeakAlert() {
	clearOpenCodeAlertTimer();
	const key = opencodeAlertKey();
	if (key !== null) paintOpenCodeAlert(key, undefined);
	opencodeAlertWidgetUi = null;
}

// The group's registration, and the only thing this entry does to the host: the sync the core's
// switch rows ask for, the load's one lib read, the two sources at load, and one piece per channel.
// The `libRequire` is HERE, at registration, and not left to the session's own first `session_start`:
// it drops this load's lib subtree from the require cache on its FIRST call (one load, one fresh
// read), and a first call made from an event purges mid-session — handing the next reader a fresh
// module and forgetting every seam a suite had patched onto the old one. `peak-labels.js` is the
// module the sync reads before it can paint, so the read a session needs is the read this load makes.
// The ids are stable, so a `/reload` replaces its own pieces instead of doubling them.
function registerUsagePieces(pi) {
	// The core's `Alert` page rows re-sync through this: filled before any row can be clicked.
	setUsageAlertSync(syncOpenCodePeakAlert);
	opencodeAlertLabels = opencodeAlertLib("peak-labels.js");
	registerOpenCodeUsageSource(pi);
	registerClaudeUsageSources(pi);
	registerPiece("odd-worktree/usage/session_start", {
		id: "usage-session-start",
		priority: 10,
		run: (event, ctx) => {
			// The rows belong to the session that draws them: the widget seam is bound first, the
			// sources are re-targeted, and the sync paints and arms from that seam.
			bindOpenCodeAlertUi(ctx);
			registerOpenCodeUsageSource(pi);
			registerClaudeUsageSources(pi);
			syncOpenCodePeakAlert();
		},
	});
	registerPiece("odd-worktree/usage/session_shutdown", {
		id: "usage-session-shutdown",
		priority: 10,
		// The timer and the rows belong to the session that armed them, so the ended session leaves
		// neither behind.
		run: () => teardownOpenCodePeakAlert(),
	});
	registerPiece("odd-worktree/usage/turn_end", {
		id: "usage-turn-end",
		priority: 10,
		// A turn can cross a peak boundary, and the next one re-reads the clock. It also settles the
		// row right after the switch's own action.
		run: () => syncOpenCodePeakAlert(),
	});
}

export default function (pi) {
	// Invariant 32 is unchanged by the move: nothing of this package registers without a compatible
	// published object, and both usage sources registered inside that same gate in the monolith —
	// `registerOddWorktreeSurfaceEntries` runs only after the slot check, and the `session_start`
	// block, the `session_shutdown` teardown and the `turn_end` sync were all registered from it.
	// The object is published at module load above; a slot another plugin filled with an incompatible
	// object first ("first wins") is not one this package may load on, so nothing registers.
	if (issuesSidebarShellApi() === null) return;
	registerUsagePieces(pi);
}
