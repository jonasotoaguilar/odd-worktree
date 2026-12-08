// The package's own settings panel: the `/odd-settings` command, one in-TUI panel over every
// customize page this package registers.
//
// Pi loads each entry as an independent module instance, so no two entries share in-memory module
// state.
//
// What the panel draws is the package's own, never a permission of the host: the rows its providers
// contribute on the package's own bus, plus the `Card style` switch. With a host the same rows keep
// going to its Customize as well; without one the panel is the only surface they appear on, which is
// what makes every page reachable with no host installed.
import { libRequire } from "../lib/extension-support/lib-seam.ts";
import { issuesSidebarShellApi } from "../lib/extension-support/shell-api.ts";
// The slot the gate below reads is THIS PACKAGE'S own, and `lib/shell-api/api.ts` publishes it at
// module load (first publish wins; every later copy hands back the same object). Pi's discovery is a
// directory listing, not a sorted walk, so this entry may be the first one loaded and the core's own
// import has not run yet: without this the gate would answer "absent" and the panel would silently not
// register. It publishes the object and does nothing else — the shell surfaces are still armed by the
// core's own factory.
import "../lib/shell-api/api.ts";
// The rows are asked for when the command RUNS, never here: `session_start` registers the lines that
// need the host (the card designs, the card-style line) after every entry is loaded, so a list
// captured at load would be missing those pages.
import { settingsPanelRows } from "../lib/shell-api/settings-rows.ts";

// A panel needs an overlay, and this package offers no second surface in its place: the one line says
// exactly that instead of throwing into the host's command dispatch.
const SETTINGS_NO_UI_LINE = "odd-settings: the settings panel needs an interactive session with overlay support";

// Enough room for a page of rows, and never wider than the terminal's own answer.
const SETTINGS_OVERLAY = Object.freeze({
  overlay: true,
  overlayOptions: Object.freeze({ anchor: "center", width: "80%", minWidth: 60, maxHeight: "90%" }),
});

// What `/odd-settings` asks of the host: one command registry, and the context whose UI owns the
// overlay panel and the notice a refusal is reported through. The panel's own pieces are handed
// straight to `lib/` and stay untyped, like every lib module.
interface SettingsUi {
  notify?: (text: string, level?: string) => void;
  custom?: (
    factory: (hostTui: unknown, theme: unknown, keybindings: unknown, done: unknown) => unknown,
    overlay: unknown,
  ) => Promise<unknown>;
}

interface SettingsCommandContext {
  ui?: SettingsUi;
}

interface SettingsHost {
  registerCommand?: (name: string, command: {
    description: string;
    handler: (args: string, ctx: SettingsCommandContext) => Promise<void>;
  }) => void;
}

// One fixed description: it names what the panel draws and that no host is needed for it.
const SETTINGS_DESCRIPTION =
  "Show this package's own settings panel: every page it registers — module switches, alert sources, card designs and the card style — with or without a host";

async function executeSettings(ctx: SettingsCommandContext | null | undefined, panel: any) {
  const ui = ctx === null || ctx === undefined ? null : ctx.ui ?? null;
  const notify =
    ui !== null && typeof ui.notify === "function"
      ? (text: string, level?: string) => {
          try {
            ui.notify?.(text, level);
          } catch {
            // A dead UI never fails the command.
          }
        }
      : null;
  if (!ctx || !ctx.ui || typeof ctx.ui.custom !== "function") {
    if (notify) notify(SETTINGS_NO_UI_LINE, "info");
    return;
  }
  await ctx.ui.custom(
    (hostTui: unknown, theme: unknown, _keybindings: unknown, done: unknown) =>
      panel.createSettingsPanel({
        rows: () => settingsPanelRows(theme),
        hostTui,
        done,
      }),
    SETTINGS_OVERLAY,
  );
}

// Settings for every page this package registers. A handler that threw would break the host's command
// dispatch, so the one unexpected failure is reported as a line.
function registerSettingsCommand(pi: SettingsHost | null | undefined) {
  if (typeof pi?.registerCommand !== "function") return;
  // The panel module is read HERE, never when the command runs: the first `libRequire` of a load
  // purges the lib require cache, and a purge in the middle of a session would drop the modules other
  // surfaces already bound.
  const panel = libRequire("settings-panel.js");
  pi.registerCommand("odd-settings", {
    description: SETTINGS_DESCRIPTION,
    handler: async (_args: string, ctx: SettingsCommandContext) => {
      try {
        await executeSettings(ctx, panel);
      } catch (err) {
        const notify = ctx && ctx.ui && typeof ctx.ui.notify === "function" ? ctx.ui.notify : undefined;
        if (typeof notify !== "function") return;
        const message = String((err && (err as { message?: unknown }).message) || err).split("\n")[0];
        try {
          notify(`odd-settings: the panel could not open: ${message}`, "error");
        } catch {
          // A dead UI never turns a failed open into a throw.
        }
      }
    },
  });
}

export default function settingsExtension(pi: SettingsHost) {
  // Nothing registers without a compatible published shell API: the rows live on the bus that object
  // owns, and a host without it has no page to draw and no row to apply.
  if (issuesSidebarShellApi() === null) return;
  registerSettingsCommand(pi);
}
