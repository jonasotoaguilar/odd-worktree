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

S3. The manifest is keyed by tool, one key per tool: `bash` (literal command fragments matched against
the whole `bash` command text), `read`/`write`/`edit` (S11, path patterns) and `prompt` (literal PHRASES matched
against the user's prompt, both edges on a word boundary: `pr` is never read inside `chained-pr` and `chained pr`
is). `bash` and `prompt` fragments are not regular expressions: an author-supplied pattern would
run synchronously inside an awaited handler, where one catastrophic backtrack stalls the run and no length cap bounds
the time. The user said: "crea esos hooks para revisar en las tools del .json, por ejemplo skill branch-pr se lanza
recordatorio cuando hace tool bash, comando \"gh pr create\", \"git bracnh\"". A phrase, not a substring, is
what the user asked for later: `"pr"` must not fire on `chained-pr`, which names the skill. The two text kinds are
compared case- AND accent-insensitively, on the fragment's side and on the text's, with every run of whitespace
collapsed to one space: `armá la cadena` finds `arma    la cadena` and the reverse, because a skipped accent or a
second space must never cost the reminder. A path entry is never folded: a path matches as the file system spells
it.

S4. The reminder is user-facing text, not a tool: ONE message per moment, in English, whose content names every skill
that moment matched and each exact `SKILL.md` path — "Read and follow the skill `<name>`: `<path>`" for one, "Read
and follow the skills `<name>`, `<name>`: `<path>`, `<path>`" for several — with no condition to weigh, because it
only fires for a skill the session never read. A `bash` match leaves as
`pi.sendMessage({ customType, display: true, content }, { deliverAs: "steer" })`; a `prompt` match is judged in
`before_agent_start` — the only place the first prompt of a session can count — and leaves as that handler's own
`message` for the run. Neither is a tool call. In the transcript it is drawn as a `✦ Skill trigger` card in
whichever card style the shell has chosen (`lib/message-card.js`, S12).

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
contributes no trigger at all, and only a regular file of at most 16 KiB is read — decided on ONE open descriptor (a
non-blocking open, `fstat` on that descriptor, a read bounded at the cap), so a FIFO or a directory named
`triggers.json` cannot block the awaited handler and a file cannot be swapped or grown between a check and the read. The reminder is advisory and must never obstruct a tool call, block
one, or throw.

S9. Skills whose frontmatter sets `disable-model-invocation: true` contribute no reminder: Pi already told the model not to
select them on its own.

S10. Every tool entry declares its MOMENT, so one key serves both: an entry is a bare string (an `after` rule) or
`{ match: [...], when?: "before" | "after" }`, and `after` is the default. `before` acts on the call's preflight and
refuses it once — `{ block: true, reason: <the reminder> }` — because 'read it first' cannot be true of a message
delivered after the call; `after` acts on the result and sends the reminder. A skill that needs both declares two
entries, and because settling is per skill it still speaks once: the first moment that matches. The user said:
"tambien modifica bash/before, hasta unna sola, \"bash\" y le pone dentro la opcion para definir si antes o despues.
SI necesita de ambos crea 2 bash una con befor y otra con after. Esto para lo nuevo de read/write/edit igual (separadas
claro) y con opcion de before/after, si no es especifica es por defecto after".
S11. `read`, `write` and `edit` entries match the PATH the call names, by glob: `**` spans any depth, `*` and `?` stay
inside one segment, everything else is literal, and a pattern matches the absolute path, the path relative to the
session, or the file NAME — so `**/auth/**` is that folder wherever it is and `login.*` is that file name with any
extension. Each tool is matched against its own key. The user said: "**/auth/** eso, que pueda ser por ruta o por
arhivo para read/write/edit que agregue el recordatorio".

S12. The reminder is drawn, not left to Pi's default box: `odd-worktree.skill-trigger` is a design in
`lib/message-card.js` like the two Gentle Shell alerts, headed `✦ Skill trigger` — the title a person reads, never
the custom type — with no detail, in the `info` tone, following the same `Card tool` → `activity` switch, the whole
body at every content level, in whichever of `float`/`neon` the shell has chosen. The user said: "le falta el diseno
de neon/float lo siga, como lo hicimos para los budget exploration" and "el titulo esta mal deberi ser solo \"Skill
trigger\", nada mas, sin eso de odd".

S13. The whole half belongs to the PRIMARY session. A delegated child — the process that carries
`GENTLE_PI_AGENTS_CHILD=1` — reads no manifest, refuses no call and receives no reminder: the orchestrator that
launched it is what tells it to read a skill, by naming the feature document, the task and the specs. The user said:
"el trigger de skill deberia ser solo para principal los que ttine GENTLE_PI_AGENTS_CHILD o sea delegacion no funciona
ese trigger, pues por lo que recuerdo el orchestrator le dice que leer, puedes revisarlo en gentle shell igual". It is
the same split the two worktree guards make, and it is read per call from the environment, so nothing needs a restart.
`Skills+` still gates the half as a whole (S7); this is the session gate inside it.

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
| T4 | S3, S4, S12 | English grouped reminder, `✦ Skill trigger` card design, and `prompt` fragments matched as phrases | b426515 |
| T5 | S13 | `oddChildSession()` gate on all five observations in `extensions/odd-worktree-tools.ts`, with the primary/child witness in `tools/modules-wiring.test.js` | `e02e254` |

**Fifth round, the user's own correction:** `before` (S10) refuses a command once so the skill is read before it
runs — the existing kinds could only speak after the call, which is what "debe leerla previo a crear la pr" rules out.

**Sixth round, the user's own extension:** one key per tool (`bash`, `read`, `write`, `edit`, `prompt`) with the moment
inside each entry (`{ match, when }`, `after` by default) instead of a `before` key of its own, and path globs for
`read`/`write`/`edit` — walked with memoisation rather than compiled, because `**` as `.*` is the same backtracking
hazard the `prompt` kind lost.

**Slice boundary.** 1523 authored lines over 10 commits, past the usual ~400: the wiring tests live in the same
file as the pure ones and would be red without the extension half, so splitting the feature would create a failing
bisect point. The nine commits after the feature are the rounds an independent verifier forced — plus the two probes it
reproduced, kept as permanent tests — each one its own diagnosable step, and that is the reviewable unit here.

**Post-verification corrections** (the independent verifier's first pass was static-only and found these; all are in
T1-T3 above): the manifest is read once per session rather than once per run, and a skill whose file is MISSING is marked
judged too; `prompt` triggers are judged in `before_agent_start`, because `input` fires before a turn exists and the first
prompt of a session could never match; a `bash` command that ran and failed still matches, the text deciding rather than
the exit status; the `input` observation is registered after every input guard; and the read-silences-the-skill case now
uses a fresh session per assertion instead of one whose reminder was already spent.

**Second verifier pass, applied here:** `prompt` triggers are LITERAL fragments, not regular expressions — a 41-character
nonmatch against `^(a+)+$` stalled the awaited `before_agent_start` handler past 200 ms, and capping the input does not
bound a backtracking pattern, so the manifest stays data end to end. The `read` signal expands a leading `~` the host
already expanded, so a home-relative read settles its skill.

**Third verifier pass, applied here:** the manifest is decided on ONE open descriptor — a non-blocking open, `fstat`
on that descriptor, a read bounded at the cap plus one byte. A pathname `stat` followed by a pathname `read` let the
file be swapped for a directory or a FIFO, or grown to 20,023 bytes past the 16 KiB cap, both reproduced.

**Fourth verifier pass, applied here:** a `prompt` match was delivered two ways depending on the turn — the run message
on the first prompt, an `input`-sent steer later, which can land after the model first step. Every prompt is now judged
in `before_agent_start` and rides the message of the run it starts; `input` decides invocations only.

**Follow-up round, the user's own two messages (L5, L6), applied here:** the reminder is English and grouped — one
sentence naming every skill the same moment matched, one `pi.sendMessage` for all of them, and no condition to weigh —
it is drawn as a `✦ Skill trigger` card (`lib/message-card.js`, S12) instead of Pi's default box titled with the
custom type, and a `prompt` fragment is a PHRASE: both edges fall on a word boundary, so a manifest's `pr` no longer
fires on `chained-pr` (L6's own case) and `chained pr` still does; both text kinds fold to lowercase without
accents (L7, L8), and whitespace runs are one space on both sides (L9): `saca release` in a manifest matches
`saca    release`, a tab or a line break, so a phrase is its words and nothing about the gaps between them.
`bash` fragments keep their substring rule: a command line is a command and its arguments, not prose.

**Slice boundary.** 439 authored lines in one commit (`b426515`), past the usual ~400: the reminder sentence, the
card design and the matcher rule share `tools/skill-triggers.test.js`, `tools/message-card.test.js` and the same two
paragraphs of `docs/reference.md`, so a mid-file split would leave a commit whose own tests are red — a failing
bisect point, not a smaller review. The three changes are one round of one feature and are reviewed together.

## Log

L1 (verbatim): "o sea, lo de 1 vez por sesion, tras mandarse en esa deberia apagarse ahi, para esa skill, es posible?
pues no tiene sentido seguir revisando si ya la leyo."

L2 (verbatim): "bien, implementalo, igual esto solo activo si tiene opcion skills+ activo"

L3 (verbatim): "debe leerla previo a crear la pr"

L4 (verbatim): "**/auth/** eso, que pueda ser por ruta o por arhivo para read/write/edit que agregue el
recordatorio."

L5 (verbatim): "el budget de skills funciona pero 2 detalles. el pirmero es que le falta el diseno de neon/float lo
siga, como lo hicimos para los budget exploration. Lo otro es que el recordatorio debe ser en ingles nose porque lo
hiciste en espanol, terrible. y debe ser mas simple, es solo \"lee y sigue la skill <name>\" porque si salta es
porque no la leyo. Ademas esta la posibilidad de que salten mas de uno juntos, ahi no deberia saltar 2 o mas budget
sino que juntarse en 1 budge/recordatorio \"lee y sigue las skills <name1>, <name2>. Ademas el titulo esta mal
deberi ser solo \"Skill trigger\", nada mas, sin eso de odd."

L6 (verbatim): "igual revisa como funciona, ahi nose porque me salto. /home/jona/.agents/skills/chained-pr/hooks/
triggers.json pues es el trigger es ese, deberia saltar en caso de prompt para frase exacta, por ejemplo puse ahi
\"pr\" o sea que \"chained-pr\" no deberia activarlo pero si \"chained pr\" ahi si estan separadas."

L7 (verbatim): "igual no debe distinguir entre minuscula, mayuscula o tildes, eso los omites"

L8 (verbatim): "o sea, revision con o sin tilde en el hook lo comprueba para ambos en el prompt, son lo mismo, con
y sin tilde"

L9 (verbatim): "ahi igual me salto pr, nose porque, revisa mi hook de la skill, no debio saltar ahi, haber si esta mal
el hook o el comprobador, y si ya esta parchado. ahi pienso que es por \"pr\" y \"prueba\". o sea, el bug es que
comprobador, que matchea sub string dentro de palabra, o eso creo, como \"pr\" que lo matecha con \"prueba\" que
tiene pr adentro cuando deberia ser la palabra suelta \"pr\". Otra como \"saca release\" ahi deberia comproba la
seuencia exacta de esa 2 palabras con el espacio que diferencia como 2 palabra \"saca release\" aunque el espacio es
generico y puede ser varios o sea si ponog ahi \"saca    release\" con vario espacio salta igual el trigger, pues son
esas 2 palabras/frase seguida, da igual la cantidad de espacion. El detector o sea es por palabra/frases, da igual y
no distngue/diferencia cantidad de esapcion, tildes, minusculas/mayusculas. nose si ya esta parchado"

L10 (verbatim): "el trigger de skill con los hooks es para cualquier sesion o son en principal? en agentes delegados
tambien funciona? los CHILD"

L11 (verbatim): "el trigger de skill deberia ser solo para principal los que ttine GENTLE_PI_AGENTS_CHILD o sea
delegacion no funciona ese trigger, pues por lo que recuerdo el orchestrator le dice que leer, puedes revisarlo en
gentle shell igual"

L12 (verbatim): "asi que arregla lo del color en read tool y lo de skill trigger en delegaciones"
