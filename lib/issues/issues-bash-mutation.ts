'use strict';
// T9 (S10): does one `bash` command string mutate a GitHub issue or pull
// request?
//
// The rail re-reads on its own floor (S10/T8, 20 s), and the user's own words
// were "y que de tool solo revise tools bash, si uso algun comando git bash de
// creacion/update de alguna issue o pr, luego de terminar la tool ahi si podria
// forzar un refrezco porque sabemos que algo cambios". This module is that
// question and nothing else: a `bash` command in, a boolean out.
//
// TEXT ONLY, exactly like lib/worktree-guard.js: the command is split into
// segments on `&&`, `||`, `|`, `&`, `;` and newlines, each segment is tokenized
// with one simple quote pair per token (nothing else about the text is
// interpreted), and a segment counts only when its COMMAND position names the
// `gh` binary — an absolute path to it is the same binary, and a leading `env`
// or `VAR=value` prefix is skipped. A mutation MENTIONED in an argument or a
// commit message names no command, so it forces no read.
//
// The verbs are the issue and pull-request writes `gh` ships: for `gh issue`
// create/edit/close/reopen/comment/delete/transfer/develop/lock/unlock; for
// `gh pr` the same set plus merge/review/ready. `gh api` is a write when its
// method is POST/PATCH/PUT/DELETE (`-X POST`, `-XPOST`, `--method PATCH`,
// `--method=PUT`, …) or when it carries the field flags that make `gh` POST
// (`-f`, `--field`, `-F`, `--raw-field`, `--input`). Everything else — `gh issue
// list`, `gh pr view`, a bare `gh api` GET, `gh repo view`, plain `git` — is not
// a write.
//
// Nothing here spawns a child, reads a file, touches the clock or caches
// anything: it is one decision over a string that runs on the hot path of a
// `bash` result, and it never throws, because the caller's refresh is best
// effort and a throw there would ride into a host handler.

/** The `gh` subcommands whose write is a mutation of an issue. */
const ISSUE_MUTATIONS = new Set([
  'create',
  'edit',
  'close',
  'reopen',
  'comment',
  'delete',
  'transfer',
  'develop',
  'lock',
  'unlock',
]);

/** The `gh` subcommands whose write is a mutation of a pull request. */
const PR_MUTATIONS = new Set([
  'create',
  'edit',
  'close',
  'reopen',
  'merge',
  'comment',
  'review',
  'ready',
  'lock',
  'unlock',
]);

/** `gh api` methods that write. */
const WRITE_METHODS = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);

/** `gh api` flags that make an unstated method POST. */
const FIELD_FLAGS = new Set(['-f', '--field', '-F', '--raw-field', '--input']);

/** The prefixes a shell uses in front of the command that really runs. */
const COMMAND_PREFIXES = new Set(['env', 'command', 'nohup', 'sudo', 'time']);

/** A `VAR=value` assignment in the command position. */
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

/**
 * Split one command string into segments of `{ text, quoted }` tokens. Separators end a segment,
 * one simple quote pair per token is stripped, and no escape is interpreted — the same reading
 * lib/worktree-guard.js does, without its substitution walk: what a segment's command position
 * names is the whole question here. `quoted` says the token BEGAN inside a quoted span, which is
 * what tells an option the program receives apart from the same text inside an argument.
 */
function scanSegments(command) {
  const segments = [];
  let tokens = [];
  let token = null;
  let startsQuoted = false;
  const flushToken = () => {
    if (token !== null) {
      tokens.push({ text: token, quoted: startsQuoted });
      token = null;
      startsQuoted = false;
    }
  };
  const flushSegment = () => {
    flushToken();
    if (tokens.length > 0) segments.push(tokens);
    tokens = [];
  };
  let i = 0;
  while (i < command.length) {
    const ch = command[i];
    if (ch === "'" || ch === '"') {
      const end = command.indexOf(ch, i + 1);
      const inner = end < 0 ? command.slice(i + 1) : command.slice(i + 1, end);
      // `--title '--repo=o/other'` is ONE argument whose first character the shell took from a
      // quoted span: the program receives `--repo=o/other` as a value, never as an option.
      if (token === null) startsQuoted = true;
      token = (token === null ? '' : token) + inner;
      i = end < 0 ? command.length : end + 1;
      continue;
    }
    if (ch === ' ' || ch === '\t') {
      flushToken();
      i += 1;
      continue;
    }
    if (ch === '\n' || ch === '\r' || ch === '&' || ch === '|' || ch === ';' || ch === '(' || ch === ')') {
      // A subshell `( … )` starts a segment of its own, exactly like a separator.
      flushSegment();
      i += 1;
      // `&&`, `||`, `|&`, `;;`: one separator, however it is spelled.
      while (i < command.length && (command[i] === '&' || command[i] === '|' || command[i] === ';')) i += 1;
      continue;
    }
    token = (token === null ? '' : token) + ch;
    i += 1;
  }
  flushSegment();
  return segments;
}

/** The text of the token at `index`, quotes removed, or undefined past the end. */
function textAt(tokens, index) {
  const token = tokens[index];
  return token === undefined ? undefined : token.text;
}

/** The index of the token that runs the command, past `env`/`VAR=value` prefixes. */
function commandIndex(tokens) {
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i].text;
    if (ASSIGNMENT.test(token)) {
      i += 1;
      continue;
    }
    if (COMMAND_PREFIXES.has(token)) {
      i += 1;
      // `env -u VAR gh …` / `sudo -E gh …`: the prefix's own options are skipped.
      while (i < tokens.length && tokens[i].text.startsWith('-')) i += 1;
      continue;
    }
    return i;
  }
  return -1;
}

/** Whether a command token names the `gh` binary, bare or by absolute path. */
function isGhToken(token) {
  return typeof token === 'string' && (token === 'gh' || token.endsWith('/gh'));
}

/** The method `gh api` states on its command line, or null when it states none. */
function statedMethod(tokens, apiIndex) {
  for (let i = apiIndex + 1; i < tokens.length; i += 1) {
    const token = tokens[i].text;
    if (token === '-X' || token === '--method') {
      const value = textAt(tokens, i + 1);
      if (typeof value === 'string' && value.length > 0) return value.toUpperCase();
      continue;
    }
    if (token.startsWith('--method=')) return token.slice('--method='.length).toUpperCase();
    if (token.startsWith('-X') && token.length > 2) return token.slice(2).toUpperCase();
  }
  return null;
}

/** Whether a `gh api` segment carries a field flag, which makes the call a POST. */
function carriesField(tokens, apiIndex) {
  for (let i = apiIndex + 1; i < tokens.length; i += 1) {
    const token = tokens[i].text;
    if (FIELD_FLAGS.has(token)) return true;
    // The `--field=key=value` spelling carries the flag and its value at once.
    if (token.startsWith('--field=') || token.startsWith('--raw-field=') || token.startsWith('--input=')) return true;
  }
  return false;
}

/** Whether one segment's `gh` command mutates an issue or a pull request. */
function segmentMutates(tokens) {
  const at = commandIndex(tokens);
  if (at < 0 || !isGhToken(textAt(tokens, at))) return false;
  const group = textAt(tokens, at + 1);
  const verb = textAt(tokens, at + 2);
  if (group === 'issue') return typeof verb === 'string' && ISSUE_MUTATIONS.has(verb);
  if (group === 'pr') return typeof verb === 'string' && PR_MUTATIONS.has(verb);
  if (group !== 'api') return false;
  const method = statedMethod(tokens, at);
  if (method !== null) return WRITE_METHODS.has(method);
  return carriesField(tokens, at);
}

/**
 * Whether one `bash` command mutates a GitHub issue or pull request. Answers
 * `false` for anything that is not a command string, and never throws.
 */
function bashMutatesIssuesOrPullRequests(command) {
  try {
    if (typeof command !== 'string' || command.length === 0) return false;
    for (const tokens of scanSegments(command)) {
      if (segmentMutates(tokens)) return true;
    }
    return false;
  } catch {
    // A command this scanner cannot read names nothing, so it forces no read.
    return false;
  }
}

/**
 * Whether one `bash` command runs `gh pr create` in command position. The tasks
 * board asks it of a finished call to learn that a session opened a pull request.
 * Same reading as above: a mention in an argument names no command. Never throws.
 */
function bashCreatesPullRequest(command) {
  try {
    if (typeof command !== 'string' || command.length === 0) return false;
    for (const tokens of scanSegments(command)) {
      const at = commandIndex(tokens);
      if (at >= 0 && isGhToken(textAt(tokens, at)) && textAt(tokens, at + 1) === 'pr' && textAt(tokens, at + 2) === 'create') return true;
    }
    return false;
  } catch {
    return false;
  }
}

// Whether the text has a `||` outside quotes. A create behind `||` runs only when
// the left side FAILED, so a command that exits 0 through `||` proves nothing about
// a new pull request; the board prefers a missed capture (the person presses `p`)
// to a false one.
function hasOrOperator(command) {
  let quote = null;
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    if (quote !== null) {
      if (ch === quote) quote = null;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (ch === '|' && command[i + 1] === '|') {
      return true;
    }
  }
  return false;
}

// Redirections that move a stream (`2>&1`, `>&2`) are not a command of their own,
// and `&` inside them must not be read as a separator.
function withoutStreamRedirections(command) {
  return command.replace(/\s\d*>&\d+/g, ' ').replace(/\s&>>?\s*\S+/g, ' ');
}

// The unquoted characters after which a `#` STARTS a comment: POSIX says a `#`
// begins a comment at the start of a word, so one inside a word (`foo#bar`, a URL
// fragment) is text.
const COMMENT_STARTS_AFTER = new Set([' ', '\t', '\r', '\n', ';', '&', '|', '(']);

/**
 * Whether one `bash` command is ONE line the tasks board's pull-request capture can
 * read: no unquoted shell comment, no heredoc (`<<`) and no newline outside quotes
 * that leaves a second command. The shell's own reading is the point, so `'…'`,
 * `"…"` and `$'…'` hide their content, `\#` is an escaped character, `$#` and
 * `${#x}` put the `#` inside a word, and a backslash-newline continues the same
 * line instead of ending it. Blank lines before or after one command add none, so
 * they change nothing. Conservative on purpose: a create hidden by a comment, a
 * heredoc or a second line leaves the card in progress for `p`, while a false
 * close cannot be undone. Never throws.
 */
function isOneUncommentedLine(command) {
  let quote = null;
  let previous = null; // the last character the shell would read outside quotes
  let lines = 0;
  let lineHasText = false;
  let i = 0;
  while (i < command.length) {
    const ch = command[i];
    if (quote !== null) {
      lineHasText = true;
      if (quote === "'") {
        if (ch === "'") quote = null;
        i += 1;
        continue;
      }
      if (ch === '\\') {
        i += 2; // an escape never closes the quote
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '\\') {
      // An escape consumes the next character: `\#` is no comment, and a
      // backslash-newline (CRLF included) is one continued line, not two commands.
      lineHasText = true;
      previous = 'escaped';
      i += command[i + 1] === '\r' && command[i + 2] === '\n' ? 3 : 2;
      continue;
    }
    if (ch === '\n') {
      if (lineHasText) lines += 1;
      lineHasText = false;
      previous = ch;
      i += 1;
      continue;
    }
    lineHasText = true;
    if (ch === "'" || ch === '"') {
      quote = ch;
      previous = ch;
      i += 1;
      continue;
    }
    if (ch === '$' && command[i + 1] === "'") {
      quote = "$'"; // ANSI-C quoting takes a backslash escape, unlike `'…'`
      previous = ch;
      i += 2;
      continue;
    }
    if (ch === '#') {
      if (previous === null || COMMENT_STARTS_AFTER.has(previous)) return false;
      previous = ch;
      i += 1;
      continue;
    }
    if (ch === '<' && command[i + 1] === '<') return false; // a heredoc, here-string too
    previous = ch;
    i += 1;
  }
  if (lineHasText) lines += 1;
  return lines === 1;
}

// Whether one `bash` command runs `gh <group> create` as the one command it ENDS with: the
// reading the two task captures share, since a URL printed by a later command (or by a create
// the shell never ran) proves nothing about a creation.
//
// `repository` is the `owner/repo` the session's own checkout works in (null when it names
// none): a create that targets another repository explicitly (`-R owner/other`, `--repo`,
// `--repo=`) is not this session's creation, whatever it prints. Both the issue and the
// pull-request capture read that decision here, once.
function bashEndsWithGhCreate(command, group, repository) {
  try {
    if (typeof command !== 'string' || command.length === 0 || hasOrOperator(command)) return false;
    // One line the shell reads as one command, with no comment hiding the rest of it:
    // `printf … # existing PR; gh pr create --fill` creates no pull request at all.
    if (!isOneUncommentedLine(command)) return false;
    // A continued line is one command: `||` split across a backslash-newline is
    // the same operator, so it must be seen before anything is split.
    // A trailing `&` backgrounds the create: its own exit status is not the
    // call's, so a printed URL proves nothing about a new pull request or issue.
    if (/&\s*$/.test(command.trim())) return false;
    const joined = command.replace(/\\\r?\n/g, '');
    if (hasOrOperator(joined)) return false;
    const segments = scanSegments(withoutStreamRedirections(joined));
    if (segments.length === 0) return false;
    const tokens = segments[segments.length - 1];
    const at = commandIndex(tokens);
    if (at < 0 || !isGhToken(textAt(tokens, at)) || textAt(tokens, at + 1) !== group || textAt(tokens, at + 2) !== 'create') return false;
    // `--help` prints usage and creates nothing, and it exits 0.
    if (tokens.some((token, index) => index > at + 2 && (token.text === '--help' || token.text === '-h'))) return false;
    return targetsOwnRepository(tokens, at, repository);
  } catch {
    return false;
  }
}

/**
 * Whether the create in this segment, which starts at `at`, leaves the repository alone: no
 * `-R`/`--repo`, the checkout's own, or a checkout that names no repository to compare with.
 * gh spells the flag `-R o/other`, `--repo o/other`, `--repo=o/other`, `-R=o/other` and, since
 * the value a person writes may be host-qualified, the VALUE is read through
 * `repositoryIdentity` instead of compared as text. Only a whole, unquoted token is a flag: a
 * `--repo=` inside a quoted title is the title's own text. A checkout with no origin has nothing
 * to compare, so it keeps the reading it had before the repository was known instead of inventing
 * a match.
 */
function targetsOwnRepository(tokens, at, repository) {
  const own = repositoryIdentity(repository);
  if (own === null) return true;
  for (let i = at + 3; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token.quoted) continue;
    let value = null;
    // `-R value` and `--repo value` take the NEXT token as the value, whatever it spells.
    if (token.text === '-R' || token.text === '--repo') value = textAt(tokens, i + 1);
    else if (token.text.startsWith('--repo=')) value = token.text.slice('--repo='.length);
    else if (token.text.startsWith('-R=')) value = token.text.slice('-R='.length);
    if (typeof value !== 'string') continue;
    // A value that does not spell the checkout's own repository is another repository, and one
    // this reader cannot spell at all names none of its own: refusing costs a capture the
    // person can make by hand.
    return sameIdentity(own, repositoryIdentity(value));
  }
  return true;
}

/**
 * The host a reference's authority names, folded to lowercase: the user info (`git@`) and a port
 * (`:443`) are not part of the host two references are compared by.
 */
function hostOf(authority) {
  const at = authority.lastIndexOf('@');
  const host = (at < 0 ? authority : authority.slice(at + 1)).replace(/:\d+$/, '');
  return host.toLowerCase();
}

/**
 * The `{ host, name }` a reference names, or null when it names no repository. `name` is the
 * `owner/repo` pair folded to lowercase; `host` is the lowercased host the reference carries, or
 * null for the bare `owner/repo` gh resolves against its own default host. An `owner/repo` pair,
 * the host-qualified `github.com/owner/repo` gh scope, a remote URL
 * (`https://host/owner/repo[.git]`, `git@host:owner/repo.git`, `ssh://host/owner/repo`) and a
 * created URL (`https://host/owner/repo/issues/12`) all read the same way. This is ONE reader,
 * because the checkout's origin, the `-R` value and the created URL must be compared exactly the
 * same way. Never throws.
 */
function repositoryIdentity(reference) {
  try {
    if (typeof reference !== 'string') return null;
    let text = reference.trim();
    if (text === '') return null;
    // An absolute path is a local remote, never a GitHub repository.
    if (text.startsWith('/')) return null;
    let host = null;
    let fromUrl = false;
    const scp = /^[^/@:]+@([^/:]+):(.+)$/.exec(text);
    if (scp !== null) {
      // `git@host:owner/repo.git`: the host precedes the colon and the path follows it.
      host = scp[1].toLowerCase();
      text = scp[2];
      fromUrl = true;
    } else if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(text)) {
      // A URL: its AUTHORITY follows the scheme and its path follows the host, and everything
      // under `owner/repo` is ignored.
      const afterHost = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/([^/]*)\/(.*)$/.exec(text);
      if (afterHost === null) return null;
      host = hostOf(afterHost[1]);
      text = afterHost[2];
      fromUrl = true;
    }
    const segments = text.split('/').filter((segment) => segment !== '');
    if (segments.length < 2) return null;
    // A URL (or another repository's object URL) puts `owner/repo` FIRST under the host; the
    // bare and host-qualified spellings (`-R owner/repo`, `github.com/owner/repo`) put it last,
    // and a bare spelling of three or more segments leads with the host.
    const pair = fromUrl ? segments.slice(0, 2) : segments.slice(-2);
    if (!fromUrl && segments.length >= 3) host = segments[0].toLowerCase();
    const owner = pair[0].toLowerCase();
    const repo = pair[1].replace(/\.git$/, '').toLowerCase();
    if (owner === '' || repo === '') return null;
    return { host: host === '' ? null : host, name: `${owner}/${repo}` };
  } catch {
    return null;
  }
}

/**
 * Whether two identities name the same repository: the owner and name must agree, and so must the
 * host they carry — except that a reference spelling no host (a bare `owner/repo`, which gh
 * resolves against its own default host) matches on owner and name alone.
 */
function sameIdentity(left, right) {
  if (left === null || right === null) return false;
  if (left.name !== right.name) return false;
  return left.host === null || right.host === null || left.host === right.host;
}

/**
 * Whether two references name the same repository. The checkout's origin, the `-R` value and the
 * created URL are compared through this one reading, so no two of them can drift apart.
 */
function sameRepository(left, right) {
  return sameIdentity(repositoryIdentity(left), repositoryIdentity(right));
}

/**
 * The `owner/repo` a reference names, folded to lowercase, or null when it names none. The host a
 * reference carries is answered by `repositoryIdentity`, which is this same reading.
 */
function repositoryName(reference) {
  const identity = repositoryIdentity(reference);
  return identity === null ? null : identity.name;
}

function bashEndsWithPullRequestCreate(command, repository) {
  return bashEndsWithGhCreate(command, 'pr', repository);
}

function bashEndsWithIssueCreate(command, repository) {
  return bashEndsWithGhCreate(command, 'issue', repository);
}

module.exports = {
  bashCreatesPullRequest,
  bashEndsWithIssueCreate,
  bashEndsWithPullRequestCreate,
  bashMutatesIssuesOrPullRequests,
  repositoryIdentity,
  repositoryName,
  sameRepository,
};
