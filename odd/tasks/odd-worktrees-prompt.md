# odd-worktrees-prompt

Rewrite `lib/odd-prompt/odd-worktrees.md`, the `## ODD worktrees` block of the system prompt, with fewer tokens and a clearer workflow.
Worktree `odd-worktree-worktrees/odd-worktrees-prompt`, branch `refactor/odd-worktrees-prompt`.
Risk: none (prompt wording; the tests that pin it are updated with it).

## Specs

S1. User: "igual revisa el prompt de /home/jona/dev/projects/odd-worktree-worktrees/codegraph-more-tools/lib/odd-prompt/odd-worktrees.md con todo lo que sabemos ahora de buen prompting haber si requiere algun ajust (funciona bien, pero haber si se puede mejorar su uso o reducir tokens)"
S2. User: "y worktree_create define lo de copy changes? haber si esta demas igual ese punto o debe se mas simple o sacar de ahi o no en el suystem prompt" and "y el woskpace root del paso 3 es a cada agente (ya sea escritura o lectura pues tambien puede delegar exploraciones)." and "considerando eso y esta bien el cambio, para que lo implementes".
S3. Approved text (the whole file after the change, exactly):

```
## ODD worktrees

Every write goes in a worktree, whatever the size of the task, a one-line fix included. Never write
in the primary checkout or on the default branch. Reading anywhere is fine; a request that stays
read-only needs no worktree.

Before the first write, yours or an agent's:
1. `worktree_list`: if the ODD has a worktree, work there.
2. If not, `worktree_create` (`copy_changes: true` when the current checkout's pending changes belong
   to that work).
3. Pass that worktree as `workspace_root` to every agent you delegate to, reading or writing.

One ODD, one worktree: a request and its follow-ups share it, an unrelated request gets its own.
Independent units run in parallel agents, never two on the same file.

After the merge, update the default branch, then remove the worktree (keep its branch) unless its
tree is dirty or a session is standing in it.
```

S4. What the change means. (a) The condition is "the first write, yours or an agent's", because the block is injected only into the primary session (a child or named agent gets none) and in full delegation that session never calls `edit` or `write` itself. (b) The worktree path and "the directory IS the ODD" are not restated: the `worktree_create` and `worktree_list` descriptions already carry them. (c) `copy_changes` keeps only the rule for WHEN to use it, in the short form above; what it does is in the `worktree_create` description. (d) Step 3 applies to every agent the session delegates to, reading or writing, so exploration runs in the ODD's checkout. (e) The "one ODD" paragraph and the parallel-units paragraph are merged and shortened; the lifecycle paragraph keeps its rule.

## Tasks

- T1 (S1-S4) Replace the file with S3; update the tests that pin the old phrases; update the docs that quote the old text. Route: writer. Commit: `refactor(prompt): shorten the ODD worktrees block, delegate with workspace_root`.

## Log

L1. Review (parent, read-only): the block is 1,163 B and works (followed correctly in a full-delegation session); the proposal is 850 characters, about 27% fewer. `worktree_create` description: "`copy_changes` carries the uncommitted changes of the checkout the call was made from"; `worktree_list`: "each row is the checkout's absolute path, whose last segment is the ODD". The sentence "A worktree lives at <repo-parent>/<repo-name>-worktrees/<odd>: the directory IS the ODD it serves" is also quoted in `odd/tasks/worktree-guards.md` (line 197, a historical spec: leave it).
L2. Result: the block went from 1,163 B to 876 B (24.7% fewer; the 850 in L1 was a character estimate of the proposal before the final wording). Parent spot check: targeted 62/62; full suite 4144 tests with one failure in the known intermittent family of tools/issues-section.test.js (S3 T13), which fails 2 of 3 isolated runs here and also fails on main without these changes.
