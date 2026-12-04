'use strict';
// T6 (S2, S5c, S7, S9): what `bash` is FOR. The declaration description of a shell tool that says only
// "execute bash commands" reads as an invitation to explore and edit with it — `grep`, `sed`, `head`, `cat`,
// `find` and `python3` writes were the measured share of the calls (L9, L11) — so the text says the program
// families it is for and names the tools that own the rest. Two rules shape it, and both are visible in the
// text: the names come from what the session really HOLDS, so nobody reads the name of a tool it lacks, and
// it states where a need GOES, never what bash is not for (S5c: a prohibition blocks the combined commands
// that are valid).
//
// It is reached through two mechanisms, both proved by the spikes: `prepareLoadout` for the declaration
// description (owned by this package's `explore_code`, so it only runs while a session holds that tool) and
// the `before_agent_start` tool snippets and guidelines for the `<tools>` line and the rule Pi adds for
// `bash` on its own. Nothing here reads a file, spawns a process or writes anything.

const BASH_SNIPPET = 'Run git, gh, tests, builds and other command-line programs';

// The gate: without this tool the session is not this package's to advise, so `bash` keeps Pi's own text.
const GATE_TOOL = 'explore_code';

const FIRST =
  'Run a shell command in the working directory: git and gh (status, diff, log, show, branches, pull requests), tests, builds, linters, package managers and other command-line programs. Returns stdout and stderr, truncated to the last 2000 lines or 50KB, the full output saved to a temp file when it is truncated; optional timeout in seconds.';

// The order the read group is named in: the four exploration tools, then the native reader.
const READERS = ['explore_code', 'symbol_search', 'callers_of', 'impact_of', 'read'];

// `a`, `a and b`, `a, b and c`: no serial comma, so the sentence reads as one list.
function joinNames(names) {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * The declaration description of `bash` for a session declaring `declared` (an array of tool names). A group
 * with no declared name adds nothing: a session holding none of them reads the first part alone.
 */
function bashDescription(declared) {
  const names = Array.isArray(declared) ? declared.filter((name) => typeof name === 'string') : [];
  const parts = [FIRST];
  const readers = READERS.filter((name) => names.includes(name));
  if (readers.length > 0) parts.push(`Code is found and read with ${joinNames(readers)}.`);
  if (names.includes('edit')) {
    parts.push(names.includes('codemode')
      ? 'Files are changed with edit, and several files at once with codemode.'
      : 'Files are changed with edit.');
  }
  return parts.join(' ');
}

/**
 * Replace the `<tools>` line of `bash` and empty its guideline, in place, on a `before_agent_start` event.
 * Only a session declaring the gate gets either: Pi's own text stays wherever this package does not own it.
 * Never throws — a prompt hook must not break a session — and never adds a key that was not there, so a
 * frozen or partial loadout keeps what it had.
 */
function applyBashPrompt(event, declared) {
  try {
    if (!Array.isArray(declared) || !declared.includes(GATE_TOOL)) return;
    const options = event && typeof event === 'object' ? event.systemPromptOptions : undefined;
    if (!options || typeof options !== 'object') return;
    const snippets = options.toolSnippets;
    if (snippets && typeof snippets === 'object' && Object.prototype.hasOwnProperty.call(snippets, 'bash')) {
      try {
        snippets.bash = BASH_SNIPPET;
      } catch {
        // A frozen loadout keeps Pi's own line.
      }
    }
    const guidelines = options.toolGuidelines;
    if (guidelines && typeof guidelines === 'object' && Object.prototype.hasOwnProperty.call(guidelines, 'bash')) {
      try {
        guidelines.bash = [];
      } catch {
        // A frozen loadout keeps Pi's own rule.
      }
    }
  } catch {
    // The prompt hook must never break a session.
  }
}

module.exports = { bashDescription, applyBashPrompt, BASH_SNIPPET };
