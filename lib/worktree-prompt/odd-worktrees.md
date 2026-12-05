## ODD worktrees

Every write goes in a worktree, whatever the size of the task, a one-line fix included. Never write
in the primary checkout or on the default branch. Reading anywhere is fine; a request that stays
read-only needs no worktree.

Before the first write, yours or an agent's:
1. `worktree_list`: if the ODD has a worktree, work there.
2. If not, `worktree_create` (`copy_changes: true` when the current checkout's pending changes belong
   to that work).

Delegate from the checkout where the task belongs. For a different checkout in the same clone, set
`workspace_root`. For a separate Git repository, set `repository_root` with the user's confirmation.

One ODD, one worktree: a request and its follow-ups share it, an unrelated request gets its own.
Independent units run in parallel agents, never two on the same file.

After the merge, update the default branch, then remove the worktree (keep its branch) unless its
tree is dirty or a session is standing in it.
