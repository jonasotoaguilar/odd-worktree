'use strict';
// tasks-board S5 (T4): a REAL-SHELL ORACLE for the PR capture reader.
//
// The reader (`pullRequestNumberFromResult` over `bashEndsWithPullRequestCreate`) is a
// heuristic over shell text, and rounds of hand-written cases kept finding one more shape.
// So this runs more than a thousand command shapes in real `bash` with a stub `gh` that
// logs every call and prints the pull request URL only for a real `pr create` (not for
// --help, -h, --web or --dry-run), and checks the one invariant that matters:
//
//   the reader says a PR was created  =>  a real `gh pr create` ran and printed that URL.
//
// A refusal where the create did run is allowed and expected: a missed capture is
// recoverable with `p`, a false one closes a card terminal Done. The reader must also never
// throw into the host. POSIX only: it needs `bash`, like the capture it checks.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { pullRequestNumberFromResult } = require('../../lib/tasks/tasks-pr-capture.ts');

let bin = '';
let LOG = '';
const URL = 'https://github.com/acme/widget/pull/71';
function installStubs() {
  bin = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-oracle-bin-'));
  LOG = path.join(bin, 'calls.log');
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\necho "$@" >> "${LOG}"\nif [ "$1" = pr ] && [ "$2" = create ]; then\n  case " $* " in *" --help "*|*" -h "*|*" --web "*|*" --dry-run "*) exit 0;; esac\n  echo ${URL}\nfi\nexit 0\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'git'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
}

const creates = [
  'gh pr create', 'gh pr create --fill', 'gh pr create --fill 2>&1', 'gh pr create --title x --body y',
  'command gh pr create', 'env X=1 gh pr create', 'time gh pr create', 'exec gh pr create', '\\gh pr create',
  'gh  pr  create', 'gh pr create --help', 'gh pr create -h', 'gh pr create --web', 'gh pr create --dry-run',
  'echo gh pr create', "echo 'gh pr create'", 'printf "%s\\n" "gh pr create"', 'gh pr create#x',
];
const prefixes = [
  '', 'git push && ', 'git push; ', 'git push\n', 'true && ', 'false || ', 'echo hi | ', 'cd . && ', '( ', '{ ',
  'if true; then ', 'for i in 1; do ', 'while false; do ', ': ; ', '! ', '# c\n', 'x=1 ', 'echo "gh pr create"; ',
  'echo \'a\' # c; ', "printf '%s\\n' '" + URL + "' # existing; ",
];
const suffixes = [
  '', ' # tail', '; echo done', ' && echo ok', ' || true', ' &', ' | cat', ' | tee /dev/null', ' )', ' ; }', '; fi',
  '; done', ' 2>/dev/null', ' >/dev/null', '\n', '\necho later', ' # x; y', ' &&', ' ;', '\n\n',
];
const extra = [
  `bash -c 'gh pr create'`, `sh -c "gh pr create --fill"`, `xargs -n1 gh pr create < /dev/null`, `echo x | xargs gh pr create`,
  `g=gh; $g pr create`, `eval "gh pr create"`, `eval 'gh pr create'`, `f() { gh pr create; }; f`, `f() { gh pr create; }\nf`,
  `alias g=gh; g pr create`, `cat <<EOF\ngh pr create\nEOF`, `gh pr create <<< x`, `gh pr create \\\n  --fill`,
  `gh pr create --fill\\\n`, `cd /tmp && gh pr create`, `cd /tmp; gh pr create`, `echo $(gh pr create)`, `x=$(gh pr create); echo $x`,
  `\`gh pr create\``, `echo \`gh pr create\``, `gh pr create && echo done`, `gh pr create; echo done`, `gh pr create || echo no`,
  `gh pr create | cat`, `gh pr create & wait`, `(gh pr create)`, `(gh pr create) && true`, `{ gh pr create; }`,
  `if true; then gh pr create; fi`, `case x in x) gh pr create;; esac`, `true && gh pr create`, `false || gh pr create`,
  `gh pr create 2>&1 | tail -1`, `gh pr create > /dev/null`, `gh pr create >/dev/null; echo '${URL}'`,
  `echo '${URL}'`, `echo '${URL}'; gh pr create --help`, `gh pr create --help; echo '${URL}'`,
  `gh pr create $'--fill'`, `gh "pr" create`, `gh 'pr' 'create'`, `gh pr 'create'`, `GH_TOKEN=x gh pr create`,
  `gh pr create\r\n`, `gh pr create\r`, `gh pr create\t--fill`, `gh pr create --fill #`, `gh pr create --fill;#`,
  `gh pr create --title "a # b"`, `gh pr create --title 'a;b'`, `gh pr create --body "x\ny"`, `gh pr create --title #x`,
  `echo "x" >&2; gh pr create`, `gh pr list; gh pr create`, `gh pr view; gh pr create --fill`, `gh pr create; gh pr view`,
  `gh pr create; true`, `gh pr create; :`, `gh pr create -- x`, `gh pr create --fill $(true)`, `gh pr create $((1+1))`,
  `exec 2>&1; gh pr create`, `set -e; gh pr create`, `set -x; gh pr create`, `trap 'echo t' EXIT; gh pr create`,
  `gh pr create ${'`'}x${'`'}`, `FOO=1 BAR=2 gh pr create --fill`, `nice gh pr create`, `nohup gh pr create`,
  `timeout 5 gh pr create`, `\ngh pr create`, `\n\ngh pr create\n`, `  gh pr create  `, `\tgh pr create`,
];

function build() {
  const out = [...extra];
  let n = 0;
  for (const p of prefixes) for (const c of creates) for (const s of suffixes) {
    n += 1;
    if (n % 7 === 0) out.push(`${p}${c}${s}`);
  }
  return out;
}

function runOracle(command) {
  fs.writeFileSync(LOG, '');
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, PS4: '+ ' };
  const run = spawnSync('bash', ['-x', '-c', command], { encoding: 'utf8', env, timeout: 5000 });
  const stdout = run.stdout || '';
  const trace = (run.stderr || '').split('\n').filter((line) => /^\++ /.test(line));
  const lastTrace = trace.length > 0 ? trace[trace.length - 1] : '';
  const lines = stdout.split('\n').filter((line) => line.trim() !== '');
  const printedUrlLast = lines.length > 0 && lines[lines.length - 1].trim() === URL;
  const createdLast = /^\++ (gh pr create|exec gh pr create)(\s|$)/.test(lastTrace) && !/--help|-h(\s|$)/.test(lastTrace);
  const calls = fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean);
  const created = calls.some((call) => /^pr create\b/.test(call) && !/(^| )(--help|-h|--web|--dry-run)( |$)/.test(call)) && stdout.includes(URL);
  const lastCallIsCreate = calls.length > 0 && /^pr create\b/.test(calls[calls.length - 1]);
  return { status: run.status, stdout, printedUrlLast, createdLast, created, lastCallIsCreate, calls, lastTrace };
}


const hasBash = process.platform !== 'win32' && spawnSync('bash', ['-c', 'true']).status === 0;

test('the capture reader never accepts a command whose create did not really run', { skip: !hasBash && 'needs bash' }, (t) => {
  installStubs();
  t.after(() => fs.rmSync(bin, { recursive: true, force: true }));
  const corpus = [...new Set(build())];
  assert.ok(corpus.length >= 1000, `the corpus is meaningful (${corpus.length} shapes)`);
  const falseAccepts = [];
  const exceptions = [];
  let accepted = 0;
  for (const command of corpus) {
    const oracle = runOracle(command);
    let answer;
    try {
      answer = pullRequestNumberFromResult({ command, text: oracle.stdout, isError: false });
    } catch (err) {
      exceptions.push({ command, error: String((err && err.message) || err) });
      continue;
    }
    if (answer === null || answer === undefined) continue;
    accepted += 1;
    if (!oracle.created) falseAccepts.push({ command, answer, calls: oracle.calls });
  }
  assert.deepEqual(exceptions, [], 'the reader never throws into the host');
  assert.deepEqual(falseAccepts, [], 'every accepted command really created the pull request');
  assert.ok(accepted >= 50, `the oracle is not vacuous: the reader still accepts the plain forms (${accepted})`);
});
