# skill-triggers

A skill declares, next to its `SKILL.md`, the tool calls that should remind the model to read it, and the plugin
turns that declaration into one reminder per session, only while the skill is still unread. Package:
pi-odd-worktree. Branch: feat/skill-triggers (base main@1016b6d).

## Specs

S1. A skill declares its own triggers in one data file inside a `hooks` folder next to its `SKILL.md`:
`<baseDir>/hooks/triggers.json`. The user said: "se me ocurrio que podriamos hacer que las skills incluyan una carpeta hooks
y dentro algun script de .js que lo que hagan sea detectar cuales comandos invocan la skill o quizas en vez de eso algun
.json donde defina esos comandos."

S2. The manifest is DATA, never code: `triggers.json` is parsed and validated, and no `.js` inside a skill directory is
ever executed. The user left the choice open ("quizas en vez de eso algunos .json"); this spec takes the JSON form because
a skill directory can arrive from an npm or git package, another repository or a project, so executing discovered code at
session start would run third-party code with the session's privileges on every start.

S3. The manifest is keyed by tool, and the first supported kinds are `bash` (a list of literal command fragments, matched
case-insensitively against the whole `bash` command text) and `prompt` (a list of regular-expression strings matched
against the user's prompt). The user said: "crea esos hooks para revisar en las tools del .json, por ejemplo skill
branch-pr se lanza recordatorio cuando hace tool bash, comando \"gh pr create\", \"git bracnh\"".

S4. The reminder is user-facing text, not a tool: one `pi.sendMessage` with a `customType`, `display: true` and
`deliverAs: "steer"`, whose content names the skill and the exact `SKILL.md` path: "Leé la skill `<name>` si todavía no
la leíste en esta sesión: `<path>`".

S5. The reminder fires AT MOST ONCE per skill per session, and is silenced for a skill the session already read. The user
said: "el recordatorio seria 1 vez por sesion y solo en caso de que no haya leido esa skill en la sesion actual claro" and
"lo de 1 vez por sesion, tras mandarse en esa deberia apagarse ahi, para esa skill, es posible? pues no tiene sentido
seguir revisando si ya la leyo." A skill therefore ends in exactly one of three states per session — `pending`, `read`,
`notified` — and only `pending` is ever matched; once nothing is `pending`, the handler returns before matching anything.

S6. A skill counts as read when the session read its `SKILL.md` through the `read` tool, or when the user invoked it as
`/skill:<name>`. This is exact rather than heuristic because invariant 22 already refuses a `bash` reader pointed at a
skill file and redirects it to `read`.

S7. The whole feature follows the `Skills+` module. The user said: "igual esto solo activo si tiene opcion skills+ activo".
With `Skills+` off — its default — no manifest is read, no handler is registered, and no message is ever sent; no worktree
surface changes either way.

S8. A missing, unreadable, malformed or invalid manifest is silent: the skill simply has no triggers. A rejected file
contributes no trigger at all. The reminder is advisory and must never obstruct a tool call, block one, or throw.

S9. Skills whose frontmatter sets `disable-model-invocation: true` contribute no reminder: Pi already told the model not to
select them on its own.

## Non-goals

- `path`/glob triggers on `write`/`edit` and any trigger kind beyond `bash` and `prompt`.
- A user-level overlay for skills that ship no manifest, and any artifact under `.atl/`. The source of the skill list is
  the host's own `event.systemPromptOptions.skills`, which is what Pi actually loaded; `.atl/skill-registry.md` is a
  per-cwd Markdown table for delegators and carries no hooks.

## Tasks

| ID | Spec | Route | Commit |
| --- | --- | --- | --- |
| T1 | S1, S2, S3, S8 | RED test then `lib/skill-triggers.js`: manifest parse/validate, trigger index | 6b541a3 |
| T2 | S5, S6 | state machine per session: `pending`/`read`/`notified`, read signals, prune | 6b541a3 |
| T3 | S4, S7, S9 | wire in `extensions/odd-worktree-tools.ts` behind `oddModules.skills`, reminder text, docs | 6b541a3 |

**Slice boundary.** One commit, 897 authored lines, not the usual ~400: the wiring tests live in the same file
as the pure ones and would be red without the extension half, so splitting would create a failing bisect point.
The reviewable unit is the whole feature.

**Post-verification corrections** (the independent verifier's first pass was static-only and found these; all are in
T1-T3 above): the manifest is read once per session rather than once per run; `prompt` triggers are judged in
`before_agent_start`, because `input` fires before a turn exists and the first prompt of a session could never
match; a `bash` command that ran and failed still matches, the text deciding rather than the exit status; the
`input` observation is registered after every input guard; a `prompt` regular expression sees at most the opening
2000 characters of the prompt; and the read-silences-the-skill case now uses a fresh session per assertion instead
of one whose reminder was already spent.

## Log

L1 (verbatim): "o sea, lo de 1 vez por sesion, tras mandarse en esa deberia apagarse ahi, para esa skill, es posible?
pues no tiene sentido seguir revisando si ya la leyo."

L2 (verbatim): "bien, implementalo, igual esto solo activo si tiene opcion skills+ activo"
