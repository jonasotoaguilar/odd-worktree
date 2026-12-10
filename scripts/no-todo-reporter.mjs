// A test reported as `todo` still runs on Node 26, and a failed assertion inside it is counted as
// `todo`, so a run can print a red diff and still report `fail 0` and exit 0. This reporter reads what
// the runner itself reported and fails the run when any test is a todo, however it was written:
// `test.todo`, a `todo` option, an alias, a shared options object. A deferred check is `skip`, which
// the runner reports as skipped and never runs.
//
// It sits beside the spec reporter (see the `test` scripts in package.json) and only adds a verdict.

export default async function* noTodoReporter(source) {
  const todos = [];
  for await (const event of source) {
    if ((event.type === 'test:pass' || event.type === 'test:fail') && event.data.todo) {
      todos.push(`${event.data.file ?? '(unknown file)'}: ${event.data.name}`);
    }
  }
  if (todos.length === 0) return;
  process.exitCode = 1;
  yield `\n${todos.length} test(s) reported as todo: a todo runs its body and hides a failure behind exit 0.\n`
    + `Make each a real test, or \`skip\` it with the reason.\n${todos.map((line) => `  - ${line}`).join('\n')}\n`;
}
