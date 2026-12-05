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
after `Skills+`. Its `sample` carries one read-only line per value.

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
| T1 | S1-S7 | worker | `lib/comments-prompt/code-comments.md`, `lib/comments-prompt.js`, `lib/modules.js`, `extensions/odd-worktree-tools.ts`, `tools/comments-prompt.test.js`, `tools/modules.test.js`, `tools/modules-wiring.test.js`, `docs/reference.md`, `docs/codebase/code-map.md` | — |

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
