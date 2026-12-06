// The one way two extensions share state: a slot on `globalThis`, created by whichever
// entry reads it first.
//
// Pi loads every extension with its own module instances and in the order the file system
// lists them, so no entry can own state another one reads, and none can rely on having
// loaded first. A slot is the answer: `Symbol.for` is the same symbol in every module
// instance, and `??=` makes creation order irrelevant.

/** The process-wide object behind `name`, created by `create` on first read. */
export function processSlot<T extends object>(name: string, create: () => T): T {
  const key = Symbol.for(name);
  const root = globalThis as unknown as Record<symbol, T | undefined>;
  return (root[key] ??= create());
}

/** One contribution to a channel: where it runs in the chain, and what it does. */
export interface Piece<T = unknown> {
  /** Names the piece; registering the same id again replaces it, so a reload never doubles one. */
  id: string;
  /** Lower runs first. Equal priorities keep the order they were registered in. */
  priority: number;
  run: T;
}

interface Channel {
  pieces: Piece[];
}

const channelOf = (channel: string): Channel =>
  processSlot<Channel>(`odd-worktree/pieces/${channel}/v1`, () => ({ pieces: [] }));

/**
 * Adds a piece to a channel and returns the function that withdraws it. Withdrawing removes
 * only the piece this call registered, never a later one that replaced it under the same id.
 */
export function registerPiece<T>(channel: string, piece: Piece<T>): () => void {
  const { pieces } = channelOf(channel);
  const at = pieces.findIndex((existing) => existing.id === piece.id);
  if (at >= 0) pieces.splice(at, 1);
  pieces.push(piece);
  return () => {
    const now = channelOf(channel).pieces;
    const index = now.indexOf(piece);
    if (index >= 0) now.splice(index, 1);
  };
}

/** The channel's pieces in run order. A snapshot: a piece registered while it runs waits for the next call. */
export function piecesOf<T>(channel: string): Array<Piece<T>> {
  return channelOf(channel)
    .pieces.map((piece, order) => ({ piece, order }))
    .sort((a, b) => a.piece.priority - b.piece.priority || a.order - b.order)
    .map(({ piece }) => piece as Piece<T>);
}
