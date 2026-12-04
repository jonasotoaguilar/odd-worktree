# Worktree commit guard

Close the gap that let this session create a commit on `main` in the primary checkout and discover it only when the remote refused the push. The worktree guard refuses `git worktree add` and leaving the default branch from the primary checkout, and the write guard refuses `edit`/`write` into that checkout, but nothing refuses a command that CREATES A COMMIT there.

## Specs

- S1. In the primary checkout whose current branch is the repository's default branch, a `bash` command that creates a commit is refused before it runs, with one fixed sentence naming the checkout, the branch and the way out: work in a worktree (`worktree_list` / `worktree_create`). The same command in a linked worktree, in a directory outside version control, in another repository, or on any other branch still runs.
- S2. The refused commands are the ones that write a commit onto the current branch: `git commit`, `git merge`, `git rebase`, `git cherry-pick`, `git revert`, `git am`, and a `git pull` that is not `--ff-only`. Anything else passes: inspection, `git add`, `git reset`, `git restore`, `git stash`, `git fetch`, `git push`, `git tag`, every `git branch` form, `git worktree remove|prune|move`, and every non-`bash` tool call.
- S3. The existing refusals keep their exact sentences and their exact scope: the `worktree add` refusal, the branch-switch refusal, and the `edit`/`write` refusal are unchanged, and no command they already refuse changes its sentence.
- S4. The guard stays best effort and never guesses: a cwd outside version control, an unreadable identity, a detached HEAD, or a default branch that does not resolve all pass. A refusal never names a path or a branch it did not read.
- S5. The refusal is available wherever the guard is: the same tool-call seam that already carries the bash and write guards, no new tool, no new command, no hook per turn.

## Tasks

- [ ] T1 (S1, S2, S4) worker: detect commit-creating `git` invocations in `lib/worktree-guard.js` and refuse them in the primary checkout on the default branch, reusing the existing scanners and the existing lazy branch reads. Risk: item 3.
- [ ] T2 (S3) worker, same unit: keep every existing refusal byte-identical and prove it with the existing pinned sentences. Risk: none.
- [ ] T3 (S5) worker, same unit: docs — `docs/reference.md`, `docs/codebase/invariants.md` and the code map as they describe the guard. Risk: none.

## Log

- L1. User request, verbatim: «y revisa los guards de worktree+, deberia haber un guard que prohiba hacer commits en main/master/checkout prinipal en local»
- L2 (evidence). The hole, observed in this session: on 2026-12-04 a `git add package.json && git commit -m "chore(release): 5.7.0"` ran in `/home/jona/dev/projects/odd-worktree` on `main`, produced `8c67d08`, and no guard refused it; the remote rejected the push instead ("Changes must be made through a pull request"). The bash guard only refuses `worktree add` and leaving the default branch; the write guard only sees `edit`/`write` tool calls, never a shell command that writes through git.
- L3 (decision). The guard is scoped to commit-creating invocations and nothing else. Refusing `git add`, `git reset`, `git stash` or `git tag` was considered and rejected: none of them writes a commit onto the branch, and refusing them would break ordinary tidying in the primary checkout while leaving the real hole open.
- L4 (decision, evidence). The narrowing asks for each verb's own no-commit form to pass, and lists `git commit --dry-run` and `git commit -n` as the commit family's. The second spelling is wrong: in git `-n` is `--no-verify`, not a dry run. Observed with git 2.56.1 in a scratch repository: `git commit -n -m x` returned 0 and CREATED commit `1a05e33` (`[master 1a05e33] x`), while `--dry-run` has no short spelling. Allowing `-n` would leave a one-character bypass of S1 (`git commit -n -m x` on `main` would pass), so `-n` stays refused together with its long spelling `--no-verify`, and only `--dry-run` is allowed. S1/S2 are authoritative here: the rule is which commands write a commit, not which spellings were guessed. Both spellings are pinned as one git flag in the tests, and the refused rows beside the other two allowances are unchanged.
- L5 (decision, evidence). Verifying the allowance found it widening into argument text: the flag scan saw a token equal to `--dry-run` anywhere in the argument list, so `git commit -m "--dry-run"` and `git merge -m "--ff-only"` were ALLOWED while they write the commit (observed through `decideBashGuard`). The allowance now counts only a flag git reads as an option: the value of `-m`/`--message`/`-F`/`-x`/the other value-taking options is skipped, and `--` ends the flags. Both cases are pinned as refused rows, and `git commit -m wip --dry-run` stays allowed.
