/**
 * The rows this package's OWN panel draws (`/odd-settings`), built on demand.
 *
 * Two sources, and they are not the same kind:
 *
 * - the pages its row PROVIDERS contribute, through the same fan-out the host's menu build uses
 *   (`./rows.ts` `buildRows`): one call per provider, in subscription order, a provider that throws
 *   losing exactly its own rows. Reading them here changes nothing the host sees, and the bus is read
 *   at CALL time, so a provider the core registers later — a design line, a page registered on
 *   `session_start` — is in the next build;
 * - the package's own `Card style` switch, through the pure builder beside its installer. It has NO
 *   provider on purpose: the host owns that same choice while it runs, so a provider would put a
 *   second `Card style` line in the host's own Customize. This module is the only way it reaches a
 *   menu.
 *
 * This module is internal: `index.ts` does not re-export it, and it is not a row provider.
 */

import { cardStyleSwitchRows } from "./card-style-rows.ts";
import { buildRows, createRowContext } from "./rows.ts";
import type { CustomizeRow } from "./types.ts";

/**
 * Every row the panel shows, in menu order: the providers' pages first, the card-style switch last.
 * `theme` is handed to the providers as the host hands its own theme, untouched.
 */
export function settingsPanelRows(theme?: unknown): CustomizeRow[] {
  const built = buildRows(createRowContext(theme)).rows;
  return [...built, ...cardStyleSwitchRows()];
}
