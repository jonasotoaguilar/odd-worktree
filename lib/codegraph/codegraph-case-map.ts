'use strict';
// S2/S4: a test file's source in, the cases it declares out — each with its title, the suites it sits in, the span
// it occupies and the names its body calls. Also the local helpers, because a change in one of them belongs to the
// cases that call it, and there is no edge from one case to another.
//
// Pure by design: no fs, no index, no child process, so a fixture suite can describe every shape. The scanner is a
// state machine over strings and comments rather than a parser, which is why a brace inside a string never ends a
// body early; what it cannot read statically (a case generated in a loop, `test.each`) is counted as unresolved and
// the caller degrades to the file instead of inventing a title.

// The quote that closes each string state, so the scanner carries no table of escapes per kind.
const STRING_CLOSER = { single: "'", double: '"', template: '`' };

/** Marks every character that is code, and keeps each string literal with its span and its raw value. */
function scan(source) {
  const mask = new Uint8Array(source.length);
  const strings = [];
  let state = 'code';
  let opened = -1;
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    const next = source[i + 1];
    if (state === 'code') {
      if (char === '/' && next === '/') { state = 'line'; i++; continue; }
      if (char === '/' && next === '*') { state = 'block'; i++; continue; }
      if (char === "'" || char === '"' || char === '`') {
        state = char === "'" ? 'single' : char === '"' ? 'double' : 'template';
        opened = i;
        continue;
      }
      mask[i] = 1;
      continue;
    }
    if (state === 'line') { if (char === '\n') { state = 'code'; mask[i] = 1; } continue; }
    if (state === 'block') { if (char === '*' && next === '/') { state = 'code'; i++; } continue; }
    if (char === '\\') { i++; continue; }
    if (char === STRING_CLOSER[state]) {
      strings.push({ start: opened, end: i + 1, value: source.slice(opened + 1, i) });
      state = 'code';
    }
  }
  return { mask, strings };
}

/** The source with every non-code character blanked: regexes run over it and keep the original offsets. */
function maskedText(source, mask) {
  let text = '';
  for (let i = 0; i < source.length; i++) text += mask[i] === 1 ? source[i] : source[i] === '\n' ? '\n' : ' ';
  return text;
}

/** The index of the bracket that closes the one at `from`, in masked text. */
function closing(masked, from, open = '(', close = ')') {
  let depth = 0;
  for (let index = from; index < masked.length; index++) {
    if (masked[index] === open) depth++;
    else if (masked[index] === close) { depth--; if (depth === 0) return index; }
  }
  return -1;
}

/** The 1-based line of an index. */
function lineAt(source, index) {
  let line = 1;
  for (let at = 0; at < index && at < source.length; at++) if (source[at] === '\n') line++;
  return line;
}

/** The first string literal that starts inside a span, or null when the span opens on something else. */
function firstString(strings, from, to) {
  for (const entry of strings) if (entry.start >= from && entry.start < to) return entry;
  return null;
}

/** Every name called in a span, never a method of another object, deduped in source order. */
function callsIn(masked, from, to) {
  const names = [];
  if (to <= from) return names;
  for (const match of masked.slice(from, to).matchAll(/(?<![.\w$])([A-Za-z_$][\w$]*)\s*\(/g)) {
    if (!names.includes(match[1])) names.push(match[1]);
  }
  return names;
}

/** The next index at or after `from` that is not a space, or `masked.length`. */
function skipSpaces(masked, from) {
  let index = from;
  while (index < masked.length && (masked[index] === ' ' || masked[index] === '\t')) index++;
  return index;
}

/** Every `describe` span with its title, so a case can carry the suite path it sits in. */
function describes(masked, strings) {
  const found = [];
  for (const match of masked.matchAll(/\bdescribe\b\s*(?:\.\s*[A-Za-z_$][\w$]*\s*)?\(/g)) {
    const open = masked.indexOf('(', match.index);
    if (open < 0) continue;
    const close = closing(masked, open);
    if (close < 0) continue;
    const title = firstString(strings, open, close);
    found.push({ start: match.index, end: close, title: title === null ? null : title.value });
  }
  return found;
}

/** The span a function body occupies from its opening index: braces when it has them, the statement otherwise. */
function bodyOf(masked, open) {
  const end = closing(masked, open, '{', '}');
  return end > open ? end : -1;
}

/** The local functions of the file: a declaration, or a const bound to an arrow or to a function expression. */
function helpers(masked) {
  const found = [];
  for (const match of masked.matchAll(/\bfunction\s+([A-Za-z_$][\w$]*)\s*\(/g)) {
    const params = masked.indexOf('(', match.index);
    const paramsEnd = params < 0 ? -1 : closing(masked, params);
    const body = paramsEnd < 0 ? -1 : masked.indexOf('{', paramsEnd);
    const end = body < 0 ? -1 : bodyOf(masked, body);
    if (end > body) found.push({ name: match[1], start: match.index, end, from: body, to: end });
  }
  for (const match of masked.matchAll(/\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?/g)) {
    const cursor = match.index + match[0].length;
    let from = -1;
    let end = -1;
    if (masked.startsWith('function', cursor)) {
      const params = masked.indexOf('(', cursor);
      const paramsEnd = params < 0 ? -1 : closing(masked, params);
      const body = paramsEnd < 0 ? -1 : masked.indexOf('{', paramsEnd);
      if (body >= 0) { from = body; end = bodyOf(masked, body); }
    } else if (masked[cursor] === '(') {
      const paramsEnd = closing(masked, cursor);
      const arrow = paramsEnd < 0 ? -1 : masked.indexOf('=>', paramsEnd);
      if (arrow >= 0) {
        const bodyStart = skipSpaces(masked, arrow + 2);
        if (masked[bodyStart] === '{') { from = bodyStart; end = bodyOf(masked, bodyStart); }
        else {
          const statementEnd = masked.indexOf(';', bodyStart);
          from = bodyStart;
          end = statementEnd < 0 ? masked.length : statementEnd;
        }
      }
    }
    if (from >= 0 && end > from) found.push({ name: match[1], start: match.index, end, from, to: end });
  }
  return found.sort((left, right) => left.start - right.start);
}

/** True when the name at an index is a property or the tail of a longer identifier, never a call site of its own. */
function isPropertyTail(masked, index) {
  let cursor = index - 1;
  while (cursor >= 0 && (masked[cursor] === ' ' || masked[cursor] === '\n')) cursor--;
  if (cursor < 0) return false;
  return masked[cursor] === '.' || /[\w$]/.test(masked[cursor]);
}

/** The case sites in a source: `test` and `it`, however they are chained, with the ones it cannot read counted. */
function sites(masked) {
  const found = [];
  let unresolved = 0;
  const pattern = /\b(test|it)\b/g;
  let match = pattern.exec(masked);
  while (match !== null) {
    if (isPropertyTail(masked, match.index)) { match = pattern.exec(masked); continue; }
    let cursor = match.index + match[0].length;
    let dynamic = false;
    for (;;) {
      cursor = skipSpaces(masked, cursor);
      if (masked[cursor] !== '.') break;
      const property = /^\.\s*([A-Za-z_$][\w$]*)/.exec(masked.slice(cursor));
      if (property === null) break;
      if (property[1] === 'each') dynamic = true;
      cursor += property[0].length;
    }
    const open = masked.indexOf('(', cursor);
    if (open < 0) break;
    // Only a call is a case site: a `#[test]` attribute carries the word and the next bracket is no argument list.
    if (masked.slice(cursor, open).trim().length > 0) { match = pattern.exec(masked); continue; }
    const close = closing(masked, open);
    if (close < 0) break;
    if (dynamic) {
      // `test.each(rows)('title', cb)`: the title is read from the rows, so there is none to attribute a line to.
      unresolved++;
      let after = skipSpaces(masked, close + 1);
      if (masked[after] === '(') {
        const secondClose = closing(masked, after);
        after = secondClose < 0 ? close + 1 : secondClose + 1;
      }
      pattern.lastIndex = after;
      match = pattern.exec(masked);
      continue;
    }
    found.push({ start: match.index, open, close });
    pattern.lastIndex = close + 1;
    match = pattern.exec(masked);
  }
  return { found, unresolved };
}

/** The names a case depends on: its own calls, plus what its named callback calls, to any depth inside the file. */
function resolveCalls(direct, byName, seen = new Set()) {
  const names = direct.slice();
  for (const name of direct) {
    const helper = byName.get(name);
    if (helper === undefined || seen.has(name)) continue;
    seen.add(name);
    for (const entry of resolveCalls(helper.calls, byName, seen)) if (!names.includes(entry)) names.push(entry);
  }
  return names;
}

/** The whole answer: the cases, the local helpers and how many case sites could not be read statically. */
function parseCaseMap(source) {
  const text = String(source === null || source === undefined ? '' : source);
  const { mask, strings } = scan(text);
  const masked = maskedText(text, mask);
  const scopes = describes(masked, strings);
  const locals = helpers(masked);
  const callsByName = new Map();
  for (const entry of locals) callsByName.set(entry.name, { calls: callsIn(masked, entry.from, entry.to) });
  const { found, unresolved: unreadable } = sites(masked);
  let unresolved = unreadable;
  const cases = [];
  for (const site of found) {
    const title = firstString(strings, site.open, site.close);
    if (title === null) { unresolved++; continue; }
    const named = /^\s*,\s*([A-Za-z_$][\w$]*)\s*$/.exec(masked.slice(title.end, site.close));
    const direct = callsIn(masked, title.end, site.close);
    const calls = named === null ? direct : resolveCalls([named[1], ...direct].filter((name, at, all) => all.indexOf(name) === at), callsByName);
    const suites = scopes
      .filter((scope) => scope.start < site.start && site.close < scope.end && scope.title !== null)
      .sort((left, right) => left.start - right.start)
      .map((scope) => scope.title);
    cases.push({ title: title.value, suites, line: lineAt(text, site.start), endLine: lineAt(text, site.close), calls });
  }
  return {
    cases,
    helpers: locals.map((entry) => ({
      name: entry.name,
      startLine: lineAt(text, entry.start),
      endLine: lineAt(text, entry.end),
      calls: callsIn(masked, entry.from, entry.to),
    })),
    unresolved,
  };
}

module.exports = { parseCaseMap };
