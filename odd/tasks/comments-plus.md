# comments-plus

Feature: a `Comments+` switch on the Tools page that puts the inline-comment rules in the
system prompt of the primary session and of `gentle-ai-worker` children only.
Branch: `feat/comments-plus` · Worktree: `odd-worktree-worktrees/comments-plus`

## Specs

S1. The section text is this exact block, and it lives in its own Markdown file so it can be
read and reviewed as prose:

```markdown
## Code comments

1. Add a comment only if omitting it would hide a non-obvious fact needed to use or change the code correctly.
2. State that fact next to the code. Keep task IDs, request quotes, and decision history in the project records. A comment must make sense without opening a reference.
```

S2. The switch is a `Comments+` row on the `Tools` page beside `Codegraph+`, `Worktrees+` and
`Skills+`: values `Off` / `On`, OFF for anyone who never set it (ON only when the stored value
is exactly `true`), persisted in the package's own store document, and it joins the row order
after `Skills+`. Its `sample` carries one read-only picture per value, in the same two-part
shape the other three rows use: the one line saying what that value wires, then the
`applies after /reload in a new session` notice.

S3. With the switch On, the primary session's `before_agent_start` appends S1 to
`systemPromptOptions.appendSystemPrompt`, after whatever text is already there. The block is
appended, never assigned: `event.systemPrompt` stays untouched, and every existing byte stays
the prefix of the new value.

S4. The block reaches `gentle-ai-worker` children and nobody else: in a child session
(`GENTLE_PI_AGENTS_CHILD=1`) it is appended when the child's agent is `gentle-ai-worker` and
omitted for every other child agent. On the primary session it is omitted for a named-agent
event. A switch that is Off leaves no `## Code comments` occurrence anywhere.

S5. Idempotent and fail-safe: at most one `## Code comments` occurrence in the assembled text,
the section is skipped when the marker is already present, a missing or empty text file falls
back to the heading alone, and no malformed event, broken store or unreadable file ever throws
out of the append.

S6. No environment escape: the switch is the only control for this block. `ODD_WORKTREE_PROMPT=0`
keeps disabling only the blocks that already honour it (docs/codebase/invariants.md:769).

S7. Documented where the other switches are: the module-switch table in `docs/reference.md`
gains the row, a section describes the block next to the ODD worktrees one, and
`docs/codebase/code-map.md` names the new text file and module.

## Tasks

| # | Specs | Route | Files | Commit |
| --- | --- | --- | --- | --- |
| T1 | S1-S7 | worker | `lib/comments-prompt/code-comments.md`, `lib/comments-prompt.js`, `lib/modules.js`, `extensions/odd-worktree-tools.ts`, `tools/comments-prompt.test.js`, `tools/modules.test.js`, `tools/modules-wiring.test.js`, `docs/reference.md`, `docs/codebase/code-map.md` | `f1606e2` + `b95aa42` + `cfb6e0d` + `8197ca8` |

## Log

L1 (user, verbatim): "entonces esta bien esas 2 reglas como estan.

Implementalo como dije con el switch en tools y para orchestrator y worker solamente."

L2 (decision, parent): the two rules are the ones the user approved after the audit of this
package's comments; the audit found 0 attribution markers, 0 commented-out code and 0
restatements, so the section targets excess and history-in-code, not those. The section is
injected as its own file, following `lib/worktree-prompt/odd-worktrees.md` and
`lib/codegraph-prompt/*.md`.

L3 (decision, parent): worker-only reach is a real seam, not a new one —
`appendCodegraphSection` (`lib/codegraph-rules.js:197-215`) already appends per-agent text
inside child sessions, reading the agent name from the child's own `process.argv`.

L4 (evidence, verifier, `f1606e2`): four blockers. S5: the marker was looked for only in
`appendSystemPrompt`, so a host whose own `systemPrompt` already carried the block got a second
copy (2 occurrences against 1 at baseline). S4: `agentNameFromArgv` matches a ROLE by prefix on
purpose, so a `gentle-ai-worker-review` child was read as the worker and got the block at
baseline nothing did. S7: the invariant rosters still said five preferences and three `Tools`
switches. S2 was reported as two lines per sample; read against the other three rows in
`lib/modules.js` the two-line shape is the package's own convention (the wiring line, then the
apply notice), so the row stands and S2's wording — "one read-only line per value" — was the
ambiguous part. It now says one picture per value in that same two-part shape.

L5 (fix, parent): S4 now reads the child's agent name locally (`workerChildOf`) and requires the
host's own `<agent>-<mkdtemp suffix>` directory, one token of letters and digits, so a
`-review` child is not the worker. S5 looks for the marker in `systemPrompt` too. Both pinned at
the hook level in `tools/modules-wiring.test.js` and at the module level in
`tools/comments-prompt.test.js`; the invariant rosters are corrected.

L6 (evidence, verifier, `b95aa42`): S4 was still unmet — `workerChildOf` scanned every argument, so an
explore child whose task text merely MENTIONED `/tmp/gentle-pi-subagent-gentle-ai-worker-<x>/agent.md`
got the block, and an unsuffixed directory was accepted. S7 was still unmet in two places:
`docs/reference.md` and `docs/codebase/code-map.md` still named `agentNameFromArgv` as the source.

L7 (fix, parent): only the host's own prompt file counts — an absolute argument with no whitespace,
named `instructions.md`, inside `gentle-pi-subagent-gentle-ai-worker-<random>` (`lib/agents-runner.ts`
builds exactly that with `mkdtempSync`). An argument without the suffix, without the basename, or with
whitespace in it is ignored. Pinned at both levels, and the two docs now name `workerChildOf`.

L8 (evidence, verifier, `cfb6e0d`): S4 was still unmet — the shape-only read accepted any argument
with a worker-shaped path, so an explore child whose whole task argument was a readable
`.../gentle-ai-worker-<x>/instructions.md` got the block, and so did a path no host ever made.

L9 (fix, parent): the identity now comes from the host's own contract, not from a shape scan. The
host passes the child's prompt file as the value of `--append-system-prompt`
(`lib/agents-runner.ts`, `childArguments`: `args.push("--append-system-prompt", instructionsPath)`),
so only that value is read: an absolute, whitespace-free `instructions.md` inside
`gentle-pi-subagent-gentle-ai-worker-<random>`, whose directory exists on disk. Inline instructions
text, another argument that happens to be a path, and a path the host never made all read as "not the
worker". Pinned at both levels.

## Slice

T1 holds four commits, 840 authored changed lines, above the ~400-line slice. They are one
behavior: `f1606e2` the feature, and `b95aa42`, `cfb6e0d`, `8197ca8` the three blocker rounds
the verifier raised against it (S5 double marker, S4 worker identity twice, S7 rosters). The
delivery shape is the publisher's call: one PR with the four commits, or a squash.
