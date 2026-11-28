# Claude usage source: accept a window with no reset, and serve only `anthropic`

Bugfix on top of v3.17.0 (`odd/tasks/claude-usage.md`). The source has never produced a snapshot on a real
machine, and the shell's panel therefore reads `fetch failed · r to retry` for every Claude provider id.

## Specs

- **S1** — A universal bucket whose `resets_at` is JSON `null` is a window with nothing used yet (the route
  sends `{"utilization":0,"resets_at":null}` for `five_hour` while no 5-hour window is running). It parses as
  `resetAt: null`, never as a rejected snapshot. A `resets_at` of any other non-string type is still drift;
  absent is still drift.
- **S2** — The source serves exactly one provider id: `anthropic`. `claude-bridge` is no longer registered
  (`PROVIDERS`), so the extension emits no source for it and the panel falls back to the shell's own note.
  User's words: *"sacaria lo de claude bridge, dejaria que solo sea por provider antropic para obtener sub y
  consultar por api mi cuota"*.
- **S3** — Nothing else changes: token resolution (`~/.claude/.credentials.json` then the host `apiKey`),
  Console-key and expired/scope-less refusals, the fixed header set, the fixed reason codes, the per-wave
  dedupe, and `plan = <tier> · <schedule>` all stay exactly as they are.
- **S4** — `docs/reference.md` and `README.md` describe one served id, and the reason the `5h` row can arrive
  with no reset text.
- **S5** — The `Alert` page rows stop using the description as a sentence subtitle: each value carries one
  short clause about what the switch does, and a real read-only sample (the row the switch lets the shell
  draw, or the fact that none is drawn when it is Off), so the pane never prints `No read-only sample for
  this choice`. User's words: *"pusiste la descrip en subtitulo de alert, en ambas, revisaste el ejemplo y
  doc? o esta mal la api, en otras se ve bien"*.

## Tasks

- **T1** (S1) — done in `ba9e730`. RED first: a test feeding the live payload shape (`five_hour.resets_at === null`,
  `seven_day.resets_at` an ISO instant) asserts a snapshot with `5h` at 0% and `resetAt: null`; a second case
  keeps rejecting a `resets_at` of a wrong type and a bucket that omits the key. Then `parseWindow` in
  `lib/claude-usage.js`.
- **T2** (S2, S3) — done in `ba9e730`. `PROVIDERS` becomes `['anthropic']`; the tests that iterated both ids
  keep the served id covered and now assert `createUsageSource('claude-bridge')` returns `undefined`; the
  wave-dedupe test drives the same account twice through one source, so `duplicate-account` stays covered
  without a second served id.
- **T3** (S4) — done in `e3a450b`. `docs/reference.md` and `README.md` describe one served id and the
  nullable reset.
- **T4** (S5) — done in `2c31152`. The clause moved out of the sentence slot and a `preview()` was added per value in
  `lib/alert-rows.js`, with the sample built from the provider's own registry entry (label, windows, zone,
  weekdays) and never from invented copy.

## Evidence

- Live probe (2026-11-28, subscription `pro`): `GET /api/oauth/usage` → **200**, payload
  `five_hour: {utilization: 0, resets_at: null, …}`, `seven_day: {utilization: 20, resets_at:
  "2026-11-30T17:59:59.805478+00:00", …}`. `parseClaudeUsage` → `undefined`; replacing that `null` with any
  ISO instant → `5h: 0%`, `7d: 20%`. `requestUsage` -> `unexpected-shape`. That single field is the whole
  defect: token, headers, route, status and rate limiting all worked.
- Panel scope (gentle-shell `lib/shell-usage.ts:547-604`, `extensions/gentle-shell.ts:2121-2199`): rows are
  the session's provider plus the profile's routing refs. `anthropic` appears once the session model is an
  `anthropic` model; being connected is not an input.

## Log

- **L1** (user, verbatim): "[Image#1] habiamos agregado la cuota y alerta para claude antropic provider de pi
  y el claude-bridge plugin, pero no funciona, tengo el provide anthopic conectado pero no sale nada (sacaria
  lo de claude bridge, dejaria que solo sea por provider antropic para obtener sub y consultar por api mi
  cuota, aunque revisa si no es baneable) [Image#2] ahi focus modelo claude bridge y tira error.
  /home/jona/dev/upstream/pi-claude-bridge igual ese es el bridge por si necesitas revisarlo igual revisa la
  doc de pi y repo si necesitas /home/jona/dev/upstream/pi para ver como sacar lo de antropic si lo estas
  haciendo mal"
- **L2** (ban-risk research, answered in chat): the route is undocumented; Anthropic's Claude Code legal text
  says OAuth credentials are for native Anthropic applications and reserves enforcement without notice, but
  documented enforcement targets third-party *inference routing* (`400 This credential is only authorized for
  use with Claude Code`), not read-only usage reads; the route also 429s aggressively
  (claude-code#31637). No documented ban for reading it; no official quota API for Pro/Max. User's decision
  stands: read it via the `anthropic` provider only.
- **L3** (verification): `node --test tools/claude-usage.test.js` → 34/34 pass. Full `npm test` in the parent
  process → 3656 tests, 3649 pass, 5 skipped, 1 todo, 1 fail: `S3: session_shutdown drops the ended rows and
  clears the session context` in `tools/issues-section.test.js`, the suite already recorded as flaky in the
  v3.17.0 memory; that file alone then passed 102/102 on three consecutive reruns. Live probe on the fixed
  module: snapshot ok, `5h = 9%`, `7d = 21%`, `plan = pro · off-peak 1d 18hr`, readiness `ready`.
- **L4** (user, verbatim): "[Image#3] tambien esta mal implmenetado pusiste la descrip en subtitulo de alert,
  en ambas, revisaste el ejemplo y doc? o esta mal la api, en otras se ve bien [Image#4]"
- **L5** (host contract, verified): `lib/visual-customize-view.ts:742-749` computes
  `headline = focusedSetting?.hint ? \`${setting} — ${hint}\` : preview ? \`Preview · ${title}\` : "Preview unavailable"`
  and `sample = preview?.sample ?? "No read-only sample for this choice"`. The clause is a setting-wide
  subtitle; `preview()` is what supplies the sample. The host's own hinted rows use 33-53 character clauses
  and also carry `preview()`, and every shell-API provider that draws a sample ships `preview()` per value.
