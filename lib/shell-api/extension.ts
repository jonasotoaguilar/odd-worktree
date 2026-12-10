/**
 * The shell API's runtime: the shell surfaces odd-worktree installs in this process.
 *
 * odd-worktree's own extension entry (`extensions/odd-worktree-tools.ts`) imports this module and
 * calls its factory first, so everything described here is odd-worktree's own code, not a second
 * plugin loaded beside it. Three responsibilities, no more:
 * 1. publish the runtime handshake and announce it. Importing `./api.ts` publishes the frozen API
 *    object at `Symbol.for("odd-worktree/shell-api/v1")` at module load, before any
 *    `session_start`, so a plugin that registers from its own `session_start` handler finds the
 *    object or learns the API is absent. When Pi loads the plugin BEFORE this package — the
 *    real TUI order — an absent symbol is only "not yet", so the factory also announces the
 *    publication on `pi.events` (`odd-worktree:shell-ready`), once per process and never for an
 *    incompatible slot (`announceShellReady`). A plugin therefore needs no path, no environment
 *    variable and no import.
 * 2. arm the row surfaces on `session_start`, only when the context has a UI AND the required host
 *    package `gentle-pi` is present at RUNTIME (`pi.getCommands()` names `gentle:customize`, see
 *    `./presence.ts`). Arming is already idempotent (the capture target and the hook registry carry
 *    non-enumerable markers), so this module adds no second guard layer: a double load, a `/reload`
 *    or a rebind all resolve to "already armed". The same event flushes the notices buffered before
 *    any context existed through `ctx.ui.notify` — the in-TUI channel — exactly once per message.
 *    Without `gentle-pi` nothing is armed, one warning names the package and later events stay
 *    quiet while the absence lasts: the check runs before any arming.
 * 3. install the sidebar surface: the `Sections` rows provider (needs no `tui`) and a
 *    `ui.setWidget` factory whose only job is to be handed the real `tui` (see `armSidebar`).
 *
 * The API surface used here was confirmed against `docs/extensions.md`: `pi.on("session_start",
 * async (_event, ctx) => …)` and `ctx.ui.setWidget(key, (tui, theme) => Component)` — the only
 * documented way an extension receives a `tui`.
 *
 * At import time the only global write is the API publication above: no arming and no
 * registration.
 */

import { armShellApi } from "./arm.ts";
import { announceShellReady, publishShellApi, type ShellEventBus } from "./api.ts";
import { flushNotices } from "./notices.ts";
import { checkGentlePi, warnMissingGentlePi } from "./presence.ts";
import { isRecord } from "./rows.ts";
import { installCardStyleRows } from "./card-style-rows.ts";
import { installCardStyleTransform, installRailCardStyleTransform } from "./card-style-wiring.ts";
import { installSectionRows } from "./sections-rows.ts";
import { setSectionTheme } from "./section-panel.ts";
import { installSidebarBackend, noteSidebarUnavailable, type SidebarTuiLike } from "./sidebar.ts";
import { requestSurfaceRepaint, setRepaintHost } from "./repaint.ts";
import { clearPluginStatus, installPluginStatus } from "./plugin-lines.ts";
import { installSectionRail } from "./sidebar-render.ts";
import { installMessageDesignRows } from "./message-design-rows.ts";
import { installToolDesignRows } from "./tool-design-rows.ts";
import { installToolDesignResolver, type ToolDesignResolver } from "./tool-design-wiring.ts";

/** The part of the session context this extension reads. */
export interface ShellSessionContext {
  hasUI?: boolean;
  ui?: unknown;
}

export type ShellSessionHandler = (event: unknown, ctx: ShellSessionContext) => unknown;

/** Key of the widget whose only purpose is to receive the host's `tui`. */
export const SIDEBAR_WIDGET_KEY = "odd-worktree.sidebar";

/** Why a rail wired from a retry asks for one frame: the rail must show the sections now. */
const LATE_RAIL_MAP_CAUSE =
  "the host published its rail map after Pi mounted the sidebar widget, so the sections were wired late";

/**
 * How often, and how long, an install that found no rail map is retried. gentle-shell polls its own
 * layout rebind at the same cadence (`lib/shell-sidebar-layout.ts` `attach`: `setInterval(attach, 100)`
 * + `timer.unref()`), and the host publishes its rail map within the first frames of a session, so
 * ~5 s covers a slow start without a timer that outlives its reason.
 */
const RAIL_RETRY_DELAY_MS = 100;
const RAIL_RETRY_ATTEMPTS = 50;

/**
 * The retry the CURRENT session armed, if any. It belongs to that session alone: the tui it reads
 * dies with the session, so shutdown and the next arm both end it before anything else can read a
 * stale tui or rewrite the diagnostics.
 */
let railRetry: ReturnType<typeof setInterval> | undefined;

/** Which arm is current. A retry or a widget render from an older arm checks it before it reads a tui. */
let railGeneration = 0;

function stopRailRetry(): void {
  railGeneration += 1;
  if (railRetry !== undefined) clearInterval(railRetry);
  railRetry = undefined;
}

/** What one sidebar wiring attempt achieved. */
export type SidebarArmOutcome =
  | "widget-installed"
  | "awaiting-factory"
  | "no-set-widget"
  | "set-widget-threw";

export interface SidebarArmResult {
  outcome: SidebarArmOutcome;
  /** Present when nothing could be installed. */
  reason?: string;
}

/** The `ctx.ui` members this module reads. */
interface ShellUiSurface {
  setWidget?: (key: string, factory: (tui: unknown, theme: unknown) => unknown) => void;
}

/**
 * Reach the sidebar rail through Pi's one documented hand-out of a `tui`.
 *
 * Pi has no `tui` getter (`ExtensionUIContext` in `dist/core/extensions/types.d.ts` exposes `TUI` only
 * as a factory parameter), and gentle-shell itself obtains one the same way
 * (`extensions/gentle-agents.ts:2165-2175`). So: register a widget factory, keep the `tui` it
 * receives, and return a component that renders NO rows.
 *
 * UNCONFIRMED: whether a widget whose component renders zero rows leaves the editor area visually
 * untouched has not been observed in a real Pi TUI. It is the reason this component paints nothing
 * at all rather than a small marker.
 *
 * Failure paths are recorded, never thrown: a missing `setWidget` or a factory the host never runs
 * records why the rail could not be reached, and the row side keeps working.
 */
export function armSidebar(ui: unknown): SidebarArmResult {
  let captured: SidebarTuiLike | undefined;
  // A re-arm replaces the session: the previous session's retry must not outlive its tui.
  stopRailRetry();
  const generation = railGeneration;
  try {
    // Reading `setWidget` can itself throw (a getter on the host's UI object), so the whole
    // acquisition happens inside this guard: a broken accessor must never escape the session
    // handler and take the row side with it.
    const surface = isRecord(ui) ? (ui as ShellUiSurface) : undefined;
    const setWidget = surface?.setWidget;
    if (surface === undefined || typeof setWidget !== "function") {
      noteSidebarUnavailable("ctx.ui has no setWidget, so a tui cannot be acquired");
      return { outcome: "no-set-widget" };
    }

    // `this` matters: Pi's setWidget is a method on the UI context.
    //
    // The factory's SECOND argument is Pi's theme (`dist/core/extensions/types.d.ts:113`: `(tui:
    // theme) => Component`), the same documented hand-out gentle-shell's own parts take their theme
    // from. The shell API keeps it so a section header and its rows paint in the host's roles instead
    // of the terminal's defaults; without it the drawing is uncoloured and the recorded
    // outcome says so.
    setWidget.call(surface, SIDEBAR_WIDGET_KEY, (tui: unknown, theme?: unknown) => {
      captured = isRecord(tui) ? (tui as SidebarTuiLike) : undefined;
      setSectionTheme(theme);
      // The renderer and the interception are installed from inside the factory: that is the first
      // moment a `tui` exists, and the resolver keeps working for a later re-install.
      installSectionRail();
      let wired = installSidebarBackend(() => captured).installed;
      // The same hand-out is the only way to the conversation component and to the rail component,
      // so both card-style wrappers arm here too — never at module load, never twice
      // (their marker decides), and every absence is a reported outcome instead of a throw inside
      // the host's factory. The captured `tui` is also what a shell API-owned write asks for a frame
      // through, so it is remembered first: a later rail attach (the fullscreen layout may not
      // be mounted yet) reads it from there.
      setRepaintHost(captured);
      installCardStyleTransform(captured);
      installRailCardStyleTransform(captured);
      // Pi mounts this widget BEFORE gentle-shell's own rail parts register, so the attempt above
      // finds no map (`no-sidebar-state`) and the whole session used to stay unwired: the rail painted
      // AGENTS and INTEGRATIONS with no GITHUB and no ODD. Measured on pi 1.9.0 at 140x45: the map
      // (agents, footer, jobs, header, statusbar) exists later in the session, while this widget's
      // `render` is called only during the first frames — so `render` alone is not a reliable trigger.
      // One bounded retry therefore repeats the attempt until the map appears; the frame it succeeds in
      // is asked for explicitly, exactly the pair the host's own part owners perform, and the retry
      // stops for good once wired. Nothing else about the widget changes: it still paints no rows.
      const wire = (): boolean => {
        if (wired) return true;
        // This arm's session is over: its tui is not read again.
        if (generation !== railGeneration) return false;
        if (!installSidebarBackend(() => captured).installed) return false;
        wired = true;
        requestSurfaceRepaint({ cause: LATE_RAIL_MAP_CAUSE, surfaces: ["rail"] });
        return true;
      };
      let attempts = wired ? 0 : RAIL_RETRY_ATTEMPTS;
      if (!wired && generation === railGeneration) {
        const retry = setInterval(() => {
          if (wire() || --attempts <= 0) {
            clearInterval(retry);
            if (railRetry === retry) railRetry = undefined;
          }
        }, RAIL_RETRY_DELAY_MS);
        // Never hold Pi's process open for a host that never publishes a rail map.
        retry.unref?.();
        railRetry = retry;
      }
      return {
        // A frame is the free second trigger: a host that publishes the map between two retries is
        // wired before the rows are drawn, and the retry above stops on its next tick.
        render: () => {
          wire();
          return [];
        },
        invalidate: () => {},
      };
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    noteSidebarUnavailable(`setWidget threw: ${reason}`);
    return { outcome: "set-widget-threw", reason };
  }

  if (captured === undefined) {
    // The host accepted the factory but has not run it yet: there is nothing to intercept until it
    // does, and the reason is recorded instead of guessed.
    noteSidebarUnavailable("the setWidget factory has not run yet, so no tui is available");
    return { outcome: "awaiting-factory" };
  }
  return { outcome: "widget-installed" };
}

/** One entry of Pi's command list, as this module reads it: only the name is ever inspected. */
export interface ShellCommandEntry {
  readonly name?: string;
}

/**
 * Pi's command list (`pi.getCommands()`). The host is a TRUST BOUNDARY: `./presence.ts` re-validates
 * every shape (a non-array answer, an entry without a name, a throwing accessor), so nothing here
 * relies on the declared type being honoured.
 */
export type ShellCommandList = readonly ShellCommandEntry[];

/** The part of Pi's `ExtensionAPI` this extension uses. */
export interface ShellExtensionApi {
  on(event: "session_start" | "session_shutdown", handler: ShellSessionHandler): void;
  /**
   * Pi's command list (`docs/extensions.md`): the runtime evidence of which extensions are loaded.
   * The shell API reads it for the REQUIRED host package: an entry named `gentle:customize` means
   * `gentle-pi` is there. Optional, because a bare harness may expose no command surface at all —
   * which is MISSING, not an error.
   */
  getCommands?(): ShellCommandList;
  /** Pi's cross-extension bus (`docs/extensions.md:1965-1972`); absent only in a bare harness. */
  events?: ShellEventBus;
  /**
   * Pi's tool-renderer hook (`docs/extensions.md:2123`;
   * `dist/core/extensions/types.d.ts:546`): the sanctioned way to choose how a tool's card is drawn.
   * Optional, so a bare harness stays a valid host — a missing hook is a reported outcome, never a
   * throw inside `session_start`.
   */
  registerToolRenderer?(resolver: ToolDesignResolver): void;
}

export default function shellApiExtension(pi: ShellExtensionApi): void {
  // The module load above already published the object; this factory is the first moment `pi` —
  // and therefore `pi.events` — exists, so it is where the process is told. Both calls are
  // idempotent: publishing again hands back the slot's object, and the announcement happens once
  // per process even when two copies of this package are loaded.
  publishShellApi();
  announceShellReady(pi.events);

  pi.on("session_start", (_event, ctx) => {
    // Without a UI there is no customize menu to reach, so there is nothing to arm. There is also
    // no `notify` to show a buffered notice with: those stay pending for the next UI session.
    if (ctx.hasUI !== true) return;

    // The REQUIRED host package, checked at RUNTIME and BEFORE anything is armed. Every
    // extension is loaded before `session_start`, so this answer is real; the check runs again on
    // every later event, which is how a host that appears late is picked up (and how a host that
    // disappears again is reported). `checkGentlePi` records the answer and decides the warning
    // budget; a missing host warns once per absence and then stays silent.
    const presence = checkGentlePi(pi);
    // The in-TUI diagnostics channel. A notice produced at module load (an incompatible API slot)
    // has been waiting for this moment; delivered notices stay in the buffer afterwards.
    flushNotices(ctx.ui);
    if (!presence.present) {
      // Nothing below this line runs: no capture, no rows, no resolver, no widget, no footer line
      // The one warning names the missing package; the reason rides with it.
      if (presence.warnNow) {
        warnMissingGentlePi(ctx.ui, presence.reason ?? "the host does not advertise gentle-pi");
      }
      return;
    }
    armShellApi(ctx.ui);
    // The `Sections` provider needs no `tui`, so it is installed even when the rail cannot be
    // reached: the user can still see and toggle a section. Re-installing is idempotent — the bus
    // replaces a provider with the same id in place.
    installSectionRows();
    // The card-style fallback line needs no `tui`: it is the shell API's own `API card style` line,
    // registered only while the host's own line cannot be extended (the capture decides that, and
    // disposes this provider the moment it extends the host's line instead).
    installCardStyleRows();
    // The per-tool DESIGN bus, at this same arming point:
    //
    // - the customize rows need no `tui`, so they are installed here like every other row surface;
    // - the ONE `pi.registerToolRenderer` resolver is installed here too, and nowhere else. Pi
    //   resolves renderers when it CONSTRUCTS a card, so this is early enough for every card of the
    //   session; returning `next()` composes with gentle-shell instead of replacing it. Both calls
    //   are idempotent through process-global markers, so a second load or a rebind registers
    //   neither twice.
    installToolDesignRows();
    installToolDesignResolver(pi);
    // The MESSAGE-design lines, at this same arming point and for the same reason: the rows need
    // no `tui`, and a design registered later shows up on the next menu build. Installing twice is
    // a no-op through a process-global marker.
    installMessageDesignRows();
    armSidebar(ctx.ui);
    // The ONE INTEGRATIONS line each plugin gets. A plugin that registered before any `ui`
    // existed is painted here; a plugin that registers later repaints its own key in place. A host
    // whose `ctx.ui` has no `setStatus` is recorded as unavailable instead of throwing.
    installPluginStatus(ctx.ui);
  });

  // The footer row is session state, like everything else these surfaces paint: the host is told
  // to drop every key this module set (`undefined`) before the next bind, and the records survive
  // so the next `session_start` paints the same keys again.
  pi.on("session_shutdown", () => {
    stopRailRetry();
    clearPluginStatus();
  });
}
