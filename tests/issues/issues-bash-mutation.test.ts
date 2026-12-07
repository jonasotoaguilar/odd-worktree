'use strict';
// T9 (S10): the `bash` command classifier behind the issues rail's forced
// refresh.
//
// Contract under test, through the public surface only:
// - a `bash` command string that mutates a GitHub issue or pull request answers
//   `true`: the `gh issue` verbs create/edit/close/reopen/comment/delete/
//   transfer/develop/lock/unlock, the same for `gh pr` plus merge/review/ready,
//   and a `gh api` call with a POST/PATCH/PUT/DELETE method (spelled `-X`,
//   `-XPOST`, `--method` or `--method=`) or the field flags that make `gh` POST;
// - nothing else answers `true`: read-only verbs (`list`, `view`, `status`,
//   `diff`, `checks`), a bare `gh api` GET, `gh repo view`, plain `git`, and a
//   command that only MENTIONS a mutation inside an argument;
// - every segment of a compound command counts (`&&`, `||`, `|`, `;`, `&` and
//   newlines), and a leading `env`/`VAR=value`/absolute path spelling still
//   names the same `gh` binary;
// - it is a pure decision over text: no child process, no shell, and it never
//   throws — a non-string, an empty string or a command the scanner cannot read
//   is simply `false`.
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const {
  bashMutatesIssuesOrPullRequests,
  bashEndsWithIssueCreate,
  bashEndsWithPullRequestCreate,
  repositoryName,
} = require('../../lib/issues/issues-bash-mutation.ts');

const MUTATES = [
  ['gh issue create --title "Broken login" --body "..."', 'gh issue create'],
  ['gh issue edit 12 --add-label bug', 'gh issue edit'],
  ['gh issue close 12', 'gh issue close'],
  ['gh issue reopen 12', 'gh issue reopen'],
  ['gh issue comment 12 --body "fixed in 1.2"', 'gh issue comment'],
  ['gh issue delete 12 --yes', 'gh issue delete'],
  ['gh issue transfer 12 other/repo', 'gh issue transfer'],
  ['gh issue develop 12 --checkout', 'gh issue develop'],
  ['gh issue lock 12', 'gh issue lock'],
  ['gh issue unlock 12', 'gh issue unlock'],
  ['gh pr create --title "Feature" --body "..."', 'gh pr create'],
  ['gh pr edit 3 --add-reviewer me', 'gh pr edit'],
  ['gh pr close 3', 'gh pr close'],
  ['gh pr reopen 3', 'gh pr reopen'],
  ['gh pr merge 3 --squash', 'gh pr merge'],
  ['gh pr comment 3 --body "lgtm"', 'gh pr comment'],
  ['gh pr review 3 --approve', 'gh pr review'],
  ['gh pr ready 3', 'gh pr ready'],
  ['gh pr lock 3', 'gh pr lock'],
  ['gh pr unlock 3', 'gh pr unlock'],
  ['gh api repos/me/project/issues -X POST -f title=one', 'gh api -X POST'],
  ['gh api repos/me/project/issues/12 -X PATCH -f state=closed', 'gh api -X PATCH'],
  ['gh api --method PUT repos/me/project/issues/12', 'gh api --method PUT'],
  ['gh api --method=DELETE repos/me/project/issues/12', 'gh api --method=DELETE'],
  ['gh api -XDELETE repos/me/project/issues/12', 'gh api -XDELETE'],
  ['gh api repos/me/project/issues/12/comments -f body=hi', 'gh api -f implies POST'],
  ['gh api graphql -f query=@mutate.graphql', 'gh api graphql with a field'],
  ['git checkout main && gh issue close 12', 'a compound command'],
  ['gh issue list; gh pr merge 3', 'the second segment'],
  ['echo preparing\ngh issue reopen 12', 'a newline-separated segment'],
  ['(gh pr close 3)', 'a subshell segment'],
  ['/usr/local/bin/gh issue close 12', 'an absolute gh path'],
  ['env GITHUB_TOKEN=x gh issue close 12', 'an env prefix'],
  ['GITHUB_TOKEN=x gh pr merge 3', 'a VAR=value prefix'],
];

const READ_ONLY = [
  ['', 'the empty command'],
  ['   \n\t ', 'whitespace only'],
  ['git status', 'plain git'],
  ['git commit -m "cleanup"', 'a commit'],
  ['gh issue list --limit 20', 'gh issue list'],
  ['gh issue view 12', 'gh issue view'],
  ['gh issue status', 'gh issue status'],
  ['gh pr list', 'gh pr list'],
  ['gh pr view 3', 'gh pr view'],
  ['gh pr diff 3', 'gh pr diff'],
  ['gh pr checks 3', 'gh pr checks'],
  ['gh pr status', 'gh pr status'],
  ['gh api repos/me/project/issues', 'a bare gh api GET'],
  ['gh api -X GET repos/me/project/issues', 'an explicit GET'],
  ['gh api --method HEAD repos/me/project', 'an explicit HEAD'],
  ['gh repo view --json nameWithOwner', 'gh repo view'],
  ['gh auth status', 'gh auth status'],
  ['echo "gh issue close 12"', 'a mutation mentioned inside an argument'],
  ['git commit -m "gh pr merge 3"', 'a mutation inside a commit message'],
  ['grep -rn "gh pr merge" docs/', 'a mutation in a search pattern'],
  ['echo gh pr close', 'a bare mention after echo'],
];

test('S10 (T9): every mutating gh verb answers true', () => {
  for (const [command, label] of MUTATES) {
    assert.equal(bashMutatesIssuesOrPullRequests(command), true, `${label}: ${JSON.stringify(command)}`);
  }
});

test('S10 (T9): nothing else answers true', () => {
  for (const [command, label] of READ_ONLY) {
    assert.equal(bashMutatesIssuesOrPullRequests(command), false, `${label}: ${JSON.stringify(command)}`);
  }
});

test('S10 (T9): a value that is not a command is false, never a throw', () => {
  for (const value of [null, undefined, 42, {}, [], true, { command: 'gh issue close 12' }]) {
    assert.equal(bashMutatesIssuesOrPullRequests(value), false, `answered true for ${JSON.stringify(value)}`);
  }
});

// S8 verification: a create that names a repository EXPLICITLY (`-R`/`--repo`) and names
// another one than the checkout's is not this session's creation. The two task captures read
// this decision here, once, so neither of them can drift from it.
describe('the repository a create command targets', () => {
  test('a create that names no repository is the checkout\'s own', () => {
    assert.equal(bashEndsWithIssueCreate('gh issue create --title t', 'o/local'), true);
    assert.equal(bashEndsWithPullRequestCreate('gh pr create --fill', 'o/local'), true);
    assert.equal(bashEndsWithIssueCreate('gh issue create --fill 2>&1', 'o/local'), true);
  });

  test('a create aimed at another repository is refused', () => {
    for (const command of [
      'gh issue create -R o/other --title t',
      'gh issue create --repo o/other --title t',
      'gh issue create --repo=o/other --title t',
      'gh issue create -R=o/other --title t',
      'git push && gh issue create -R o/other --title t',
    ]) assert.equal(bashEndsWithIssueCreate(command, 'o/local'), false, command);
    for (const command of [
      'gh pr create -R o/other --fill',
      'gh pr create --repo o/other --fill',
      'gh pr create --repo=o/other --fill',
    ]) assert.equal(bashEndsWithPullRequestCreate(command, 'o/local'), false, command);
  });

  test('a create aimed at the checkout\'s own repository is accepted, whatever it spells', () => {
    for (const command of [
      'gh issue create -R o/local --title t',
      'gh issue create --repo O/Local --title t',
      'gh issue create --repo=o/local --title t',
      'gh issue create -R github.com/o/local --title t',
    ]) assert.equal(bashEndsWithIssueCreate(command, 'o/local'), true, command);
    assert.equal(bashEndsWithPullRequestCreate('gh pr create -R o/local --fill', 'o/local'), true);
  });

  test('a checkout that names no repository compares to nothing and is never invented', () => {
    for (const repository of [null, undefined, '']) {
      assert.equal(bashEndsWithIssueCreate('gh issue create -R o/other', repository), true, String(repository));
      assert.equal(bashEndsWithPullRequestCreate('gh pr create -R o/other --fill', repository), true, String(repository));
    }
  });

  // The host is part of the repository: two hosts may both carry `owner/local`, and a create
  // naming the other one is not this checkout's. A bare `owner/repo` spells no host — gh
  // resolves it against its own default host — so it still matches on owner and name.
  test('the same owner and name on another host is another repository', () => {
    const origin = 'https://github.com/o/local';
    assert.equal(bashEndsWithIssueCreate('gh issue create -R github.example/o/local --title t', origin), false);
    assert.equal(bashEndsWithIssueCreate('gh issue create --repo github.example/o/local --title t', origin), false);
    assert.equal(bashEndsWithPullRequestCreate('gh pr create -R github.example/o/local --fill', origin), false);
    assert.equal(bashEndsWithIssueCreate('gh issue create -R github.com/o/local --title t', origin), true);
    assert.equal(bashEndsWithPullRequestCreate('gh pr create -R github.com/o/local --fill', origin), true);
    assert.equal(bashEndsWithIssueCreate('gh issue create -R o/local --title t', origin), true, 'a bare value carries no host');
    assert.equal(bashEndsWithIssueCreate('gh issue create -R o/local --title t', 'git@github.example:o/local.git'), true);
    assert.equal(bashEndsWithIssueCreate('gh issue create -R github.com/o/local --title t', 'git@github.example:o/local.git'), false);
  });

  // The repository a create targets is read from its ARGUMENTS, not from its text: a `--repo=`
  // inside a quoted title is the title's own words, and gh never reads it as an option.
  test('a `--repo=` inside a quoted argument is text, not a flag', () => {
    assert.equal(bashEndsWithPullRequestCreate("gh pr create --title '--repo=o/other' --body details", 'o/local'), true);
    assert.equal(bashEndsWithPullRequestCreate('gh pr create --title "--repo=o/other" --body details', 'o/local'), true);
    assert.equal(bashEndsWithIssueCreate("gh issue create --title '--repo=o/other'", 'o/local'), true);
    assert.equal(bashEndsWithIssueCreate("gh issue create --title '--repo o/other'", 'o/local'), true, 'the split spelling is text too');
    assert.equal(bashEndsWithPullRequestCreate("gh pr create --title 'x' -R o/other --fill", 'o/local'), false, 'a real override still counts');
    assert.equal(bashEndsWithPullRequestCreate('gh pr create --repo=o/other --fill', 'o/local'), false, 'an unquoted whole token is still a flag');
  });
});

// The one reader for "which repository does this text name": the checkout's origin, the
// `-R` value and the created URL are all compared through it.
describe('repositoryName', () => {
  test('reads owner/repo from every spelling a reference uses', () => {
    for (const [reference, expected] of [
      ['o/r', 'o/r'],
      ['O/R', 'o/r'],
      ['github.com/o/r', 'o/r'],
      ['https://github.com/o/r', 'o/r'],
      ['https://github.com/o/r.git', 'o/r'],
      ['https://github.com/o/r/', 'o/r'],
      ['https://github.com/o/r/issues/12', 'o/r'],
      ['https://github.com/o/r/pull/31', 'o/r'],
      ['git@github.com:o/r.git', 'o/r'],
      ['ssh://git@github.com/o/r.git', 'o/r'],
      ['  https://github.com/o/r  ', 'o/r'],
    ]) assert.equal(repositoryName(reference), expected, JSON.stringify(reference));
  });

  test('names nothing for text that carries no repository', () => {
    // An absolute path is a local remote, never a GitHub repository: it names nothing, so the
    // capture keeps today's behaviour instead of comparing a pair of directory names.
    for (const value of [null, undefined, 42, '', '   ', 'r', 'https://github.com/o', '/home/me/x']) {
      assert.equal(repositoryName(value), null, JSON.stringify(value));
    }
  });
});
