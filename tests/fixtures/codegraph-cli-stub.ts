'use strict';
// The body of a fake `codegraph` binary: it records its own argv where the test can read it, and then either
// stays alive (the timeout case, which needs a real process to terminate) or finishes at once (the create
// case, which needs an invocation to observe and an index to find afterwards). It touches no other index and
// reaches nothing.
//
//   CODEGRAPH_STUB_PID_FILE  where to write its own pid
//   CODEGRAPH_STUB_LOG       append one JSON line of its arguments per invocation, then exit 0
//   CODEGRAPH_STUB_INDEX     on `init`, create the `.codegraph` a real init leaves in the last argument
//
// Without CODEGRAPH_STUB_LOG it sleeps: the process a timeout test kills has to be a live one.

const fs = require('node:fs');
const path = require('node:path');

const file = process.env.CODEGRAPH_STUB_PID_FILE;
if (file) {
  try {
    fs.writeFileSync(file, String(process.pid));
  } catch {
    // The test reports the missing pid.
  }
}

const args = process.argv.slice(2);
const project = args[args.length - 1];

const log = process.env.CODEGRAPH_STUB_LOG;
if (log) {
  try {
    fs.appendFileSync(log, `${JSON.stringify(args)}\n`);
  } catch {
    // The test reports the missing invocation.
  }
  // The init the create's own decision asks for; the copy the CLI would build is a plausible index so the
  // preparation's own validation accepts what it finds.
  if (process.env.CODEGRAPH_STUB_INDEX !== undefined && args.includes('init') && project) {
    try {
      fs.mkdirSync(path.join(project, '.codegraph'), { recursive: true });
      fs.writeFileSync(path.join(project, '.codegraph', 'codegraph.db'), 'SQLite format 3\u0000stub index');
    } catch {
      // The test reports the missing directory.
    }
  }
  process.exit(0);
}

setTimeout(() => {}, 120_000);
