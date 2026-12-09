'use strict';
// The one stdio client per session and checkout for the four native tools: `codegraph serve --mcp -p <root>`, started
// lazily on the first call for a root, handshaken once, then JSON-RPC `tools/call` with request ids, a per-call timeout
// and an output cap. The daemon behind it is upstream's — one per root, shared by every client, refcounted and lingering
// after the last one leaves — so nothing here starts, leases, refcounts or stops a daemon. Every launcher sets the tool
// allowlist, because the daemon inherits the environment of whichever launcher started it. A call that cannot answer — no
// CLI, a timeout, a dead proxy — answers one plain sentence: nothing here throws or fails the host. The command, the
// Windows handling and the project argument come from the paths module: this is a client, not a second spawner.

const { spawn: nodeSpawn } = require('node:child_process');
const { tmpdir } = require('node:os');
const { pathToFileURL } = require('node:url');
const nodeFs = require('node:fs');
const { dirname: nodePathDirname, join: nodePathJoin } = require('node:path');
const { canonicalRoot, CODEGRAPH_TOOLS_ENV, CODEGRAPH_TOOLS_VALUE, serveCommand } = require('./codegraph-paths.ts');

const SERVE = 'codegraph serve --mcp';
/** An explore on a cold daemon is slow; anything longer than this is a proxy worth abandoning for this call. */
const CALL_TIMEOUT_MS = 120_000;
/** How long a closing proxy gets between its stdin closing and the kill. */
const GRACE_MS = 250;
/** An explore answer is tens of kilobytes; anything near this is not one worth keeping in memory. */
const MAX_BUFFER_CHARS = 4_000_000;
const MAX_SENTENCE_CHARS = 600;
const START_FAILED = 'The code index could not start; nothing was read.';
const CLOSED = 'The code index closed before it answered; the next call starts it again.';
const TIMED_OUT = 'The code index did not answer in time; the call was stopped.';
const TOO_LARGE = 'The code index answered with more text than one call keeps; narrow the query.';
const REFUSED = 'The code index refused the call.';

/** One plain sentence: no newline and never a raw body of text. */
function sentenceOf(value, fallback) {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  if (text.length === 0) return fallback;
  return text.length > MAX_SENTENCE_CHARS ? `${text.slice(0, MAX_SENTENCE_CHARS)}...` : text;
}

/** The text of an MCP result: its text parts, joined. */
function textOf(result) {
  const parts = result !== null && typeof result === 'object' && Array.isArray(result.content) ? result.content : [];
  return parts.filter((part) => part && part.type === 'text' && typeof part.text === 'string').map((part) => part.text).join('\n');
}

/** One JSON-RPC reply as this client's answer: `{ ok: true, text }` or `{ ok: false, message }`. */
function answerOf(message) {
  if (message.error !== undefined) return { ok: false, message: sentenceOf(message.error && message.error.message, CLOSED) };
  const result = message.result !== null && typeof message.result === 'object' ? message.result : {};
  if (result.isError === true) return { ok: false, message: sentenceOf(textOf(result), REFUSED) };
  return { ok: true, text: textOf(result) };
}

/** The seams and bounds the proxy is built with. */
interface ProxyOptions {
  spawn?: (...args: any[]) => any;
  env?: any;
  clock?: any;
  timeoutMs?: number;
  graceMs?: number;
}

/** One stdio client of one root: what it said, what it waits for, and how it failed. */
interface ProxyClient {
  child: any;
  buffer: string;
  nextId: number;
  handshakeId: number;
  ready: boolean;
  dead: boolean;
  closed: boolean;
  failure: string;
  pending: Map<any, any>;
  settleReady: (ready: any) => void;
  settled?: Promise<any>;
  handshakeTimer?: any;
}

function createCodegraphProxy(options: ProxyOptions = {}) {
  const spawn = options !== null && typeof options.spawn === 'function' ? options.spawn : nodeSpawn;
  const env = options !== null && options.env !== null && typeof options.env === 'object' ? options.env : process.env;
  const clock = { setTimeout, clearTimeout, ...(options !== null && options.clock ? options.clock : {}) };
  const timeoutMs = options !== null && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : CALL_TIMEOUT_MS;
  const graceMs = options !== null && Number.isFinite(options.graceMs) && options.graceMs >= 0 ? options.graceMs : GRACE_MS;
  const clients = new Map(); // canonical root -> client

  /**
   * A timer. While one is what a pending promise waits for — the handshake and every call — it must hold the event loop
   * open, or the promise is left pending when the loop empties and Node reports it as cancelled by its parent. Only the
   * closing grace, which waits for nothing, keeps the host free to exit.
   */
  function arm(ms, run, free = false) {
    const timer = clock.setTimeout(run, ms);
    if (free && timer && typeof timer.unref === 'function') timer.unref();
    return timer;
  }

  function write(client, message) {
    try {
      client.child.stdin.write(`${JSON.stringify(message)}\n`);
      return true;
    } catch {
      return false;
    }
  }

  /** A proxy that stopped answering fails every call it held, and the next call for its root starts a fresh one. */
  function fail(client, sentence) {
    if (client.dead) return;
    client.dead = true;
    client.failure = sentence;
    clock.clearTimeout(client.handshakeTimer);
    for (const waiter of client.pending.values()) {
      clock.clearTimeout(waiter.timer);
      waiter.settle({ ok: false, message: sentence });
    }
    client.pending.clear();
    client.settleReady(false);
  }

  function deliver(client, message) {
    if (client.dead) return;
    if (message.id === client.handshakeId && !client.ready) {
      client.ready = true;
      clock.clearTimeout(client.handshakeTimer);
      write(client, { jsonrpc: '2.0', method: 'notifications/initialized' });
      client.settleReady(true);
      return;
    }
    const waiter = client.pending.get(message.id);
    if (waiter === undefined) return;
    client.pending.delete(message.id);
    clock.clearTimeout(waiter.timer);
    waiter.settle(answerOf(message));
  }

  function receive(client, chunk) {
    if (client.dead) return;
    client.buffer += chunk.toString('utf8');
    if (client.buffer.length > MAX_BUFFER_CHARS) return fail(client, TOO_LARGE);
    let newline;
    while ((newline = client.buffer.indexOf('\n')) >= 0) {
      const line = client.buffer.slice(0, newline).trim();
      client.buffer = client.buffer.slice(newline + 1);
      if (line.length === 0) continue;
      try {
        deliver(client, JSON.parse(line));
      } catch {
        // a line that is not JSON is not a reply
      }
    }
  }

  function start(root) {
    const serve = serveCommand(SERVE, root);
    const child = spawn(serve.command, {
      cwd: tmpdir(),
      env: { ...env, ...serve.env, [CODEGRAPH_TOOLS_ENV]: CODEGRAPH_TOOLS_VALUE },
      shell: true,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    const client: ProxyClient = { child, buffer: '', nextId: 2, handshakeId: 1, ready: false, dead: false, closed: false, failure: START_FAILED, pending: new Map(), settleReady: null };
    client.settled = new Promise((settle) => {
      client.settleReady = settle;
    });
    client.handshakeTimer = arm(timeoutMs, () => fail(client, TIMED_OUT));
    child.stdout?.on('data', (chunk) => receive(client, chunk));
    child.on?.('error', () => fail(client, START_FAILED));
    child.on?.('close', () => fail(client, CLOSED));
    child.stdin?.on?.('error', () => { /* the server exited first */ });
    write(client, {
      jsonrpc: '2.0',
      id: client.handshakeId,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'odd-worktree', version: '0' }, rootUri: pathToFileURL(root).href },
    });
    return client;
  }

  function request(client, input) {
    const id = client.nextId++;
    return new Promise((settle) => {
      const timer = arm(timeoutMs, () => {
        client.pending.delete(id);
        settle({ ok: false, message: TIMED_OUT });
      });
      client.pending.set(id, { settle, timer });
      if (write(client, { jsonrpc: '2.0', id, method: 'tools/call', params: { name: input.tool, arguments: input.args } })) return;
      client.pending.delete(id);
      clock.clearTimeout(timer);
      settle({ ok: false, message: CLOSED });
    });
  }

  /**
   * The key one call's client is kept under: the indexed project a checkout directory belongs to, so every directory
   * inside one checkout (and any spelling of the checkout itself) shares a single client. A project is the nearest
   * directory holding `.codegraph/codegraph.db`, the same rule the index module follows: an empty `.codegraph` an
   * interrupted init left behind is not one. A directory no project covers keeps its own key, and the server answers for
   * it as it does for any other root.
   */
  function clientRoot(root) {
    const canonical = canonicalRoot(root);
    let current = canonical;
    for (;;) {
      try {
        if (nodeFs.existsSync(nodePathJoin(current, '.codegraph', 'codegraph.db'))) return current;
      } catch {
        return canonical;
      }
      const parent = nodePathDirname(current);
      if (parent === current || parent.length === 0) return canonical;
      current = parent;
    }
  }

  /** One call on the proxy of its root, started on demand. Never rejects: a failure is an answer. */
  async function call(input) {
    let root;
    try {
      root = clientRoot(input.root);
    } catch {
      return { ok: false, message: START_FAILED };
    }
    let client = clients.get(root);
    if (client === undefined || client.dead || client.closed) {
      try {
        client = start(root);
      } catch {
        return { ok: false, message: START_FAILED };
      }
      clients.set(root, client);
    }
    if ((await client.settled) !== true || client.dead) return { ok: false, message: client.failure };
    return await request(client, input);
  }

  /** Closes every proxy: its stdin ends, then its process is killed once the short grace is over. Never throws. */
  function dispose() {
    for (const client of clients.values()) {
      client.closed = true;
      client.dead = true;
      clock.clearTimeout(client.handshakeTimer);
      client.settleReady(false);
      for (const waiter of client.pending.values()) {
        clock.clearTimeout(waiter.timer);
        waiter.settle({ ok: false, message: CLOSED });
      }
      client.pending.clear();
      try {
        client.child.stdin.end();
      } catch {
        // already closed
      }
      arm(graceMs, () => {
        try {
          client.child.kill();
        } catch {
          // already gone
        }
      }, true);
    }
    clients.clear();
  }

  return { call, dispose };
}

module.exports = { createCodegraphProxy };
