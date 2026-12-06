'use strict';
// tasks-board T5 (S6, S7, S10, D5): the board's view of Pi sessions.
//
// `createSessionIndex` turns the host's session list into the two answers the
// board needs: what to call a stored id (`sessionOf`: `{ id, name? }`, or `null`
// when no such session exists any more) and whether it exists (`isAlive`). The
// list is the host's, read by the wiring; nothing here reads the session store.
//
// `sessionLineage` is the id of a session plus the ids of its ancestors, found by
// the `parentSession` link each session file's header carries (a `/warp` fork
// writes it). A task whose session was forked is still the same work, so the PR
// capture matches any id of the lineage. Only each ancestor's first line is read,
// the walk is bounded and cycle-proof, and an unreadable ancestor just ends it.

const fs = require('node:fs');

const MAX_ANCESTORS = 25;
const HEADER_BYTES = 65536;

function createSessionIndex(infos) {
  const byId = new Map();
  for (const info of Array.isArray(infos) ? infos : []) {
    if (!info || typeof info !== 'object' || typeof info.id !== 'string' || info.id === '') continue;
    const name = typeof info.name === 'string' ? info.name.trim() : '';
    byId.set(info.id, name === '' ? { id: info.id } : { id: info.id, name });
  }
  return {
    size: byId.size,
    isAlive: (id) => byId.has(id),
    sessionOf: (id) => byId.get(id) || null,
  };
}

// The header of one session file: its first line, when it is a session header.
function readSessionHeader(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buffer = Buffer.alloc(HEADER_BYTES);
    const read = fs.readSync(fd, buffer, 0, HEADER_BYTES, 0);
    const line = buffer.toString('utf8', 0, read).split('\n')[0];
    const header = JSON.parse(line);
    return header && header.type === 'session' && typeof header.id === 'string' ? header : null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // Nothing to release.
      }
    }
  }
}

function sessionLineage(sessionId, parentSessionPath, readHeader = readSessionHeader) {
  const ids = [sessionId];
  const seen = new Set(ids);
  let next = parentSessionPath;
  for (let depth = 0; depth < MAX_ANCESTORS && typeof next === 'string' && next !== ''; depth += 1) {
    const header = readHeader(next);
    if (!header || seen.has(header.id)) break;
    seen.add(header.id);
    ids.push(header.id);
    next = header.parentSession;
  }
  return ids;
}

module.exports = { createSessionIndex, sessionLineage };
