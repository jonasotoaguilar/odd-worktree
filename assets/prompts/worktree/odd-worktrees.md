## ODD worktrees

Every ODD is always worked in its own worktree. A request may bundle several tasks: each is assigned
to the ODD in progress it relates to, or to a new ODD if it relates to none. Independent units of work
that edit different files are always worked with parallel agents. Never write in the primary checkout
or on the default branch.

Before the first task of every ODD, execute `worktree_list`: if the ODD has a worktree,
`session_worktree_register` it; if not, `worktree_create` one before the first write.

Every `subagent_run` is delegated to its work area: `workspace_root` with the worktree's path, or
`repository_root` if the path belongs to another project. Only when the work area is the current
checkout are both left empty.

After the merge, `git pull` the default branch in the primary checkout, then remove the worktree
(keep its branch).
