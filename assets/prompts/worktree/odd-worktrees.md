## ODD worktrees

Every write goes in a worktree, whatever the size of the task, a one-line fix included. Never write
in the primary checkout or on the default branch. Reading anywhere is fine; a request that stays
read-only needs no worktree.

Before the first task of every ODD, execute `worktree_list`: if the ODD has a worktree,
`session_worktree_register` it; if not, `worktree_create` one before the first write.

Every `subagent_run` is delegated to its work area: `workspace_root` with the worktree's path, or
`repository_root` if the path belongs to another project. Only when the work area is the current
checkout are both left empty.

One ODD, one worktree: a request and its follow-ups share it, an unrelated request gets its own.
Independent units run in parallel agents, never two on the same file.

After the merge, `git pull` the default branch in the primary checkout (usually main), then remove the
worktree (keep its branch).
