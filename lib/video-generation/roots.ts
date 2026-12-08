'use strict';
// The three directories of a video production, decided in ONE place.
//
//   workspaceRoot  <project>/.pi/video                  the seven artifacts, renders/ and publish/ of each slug
//   cacheRoot      <agentDir>/video/cache               fetched and generated media, by SHA-256
//   installRoot    <agentDir>/video/models              the installed local voice and its binary
//
// The project keeps what the person edits and ships; the agent dir keeps what is heavy and can be
// fetched again. The agent dir is the one `image-generation` already uses: `PI_CODING_AGENT_DIR`,
// else `~/.pi/agent`, read through the same `documentPath` rule so the two slices cannot disagree.

const path = require('node:path');

const { WorkspaceError } = require('./errors.ts');
const { documentPath } = require('./settings.ts');

const MESSAGES = Object.freeze({
  cwd_invalid: 'The video roots need the absolute directory of the open project.',
});

function agentDirectory(env: NodeJS.ProcessEnv | undefined): string {
  return path.dirname(documentPath({ document: 'global', env }));
}

type VideoRoots = Readonly<{ workspaceRoot: string; cacheRoot: string; installRoot: string }>;

function videoRoots({ ctx, env = process.env }: { ctx?: { cwd?: string }; env?: NodeJS.ProcessEnv } = {}): VideoRoots {
  const cwd = ctx !== null && typeof ctx === 'object' ? ctx.cwd : undefined;
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) throw new WorkspaceError('cwd_invalid', MESSAGES.cwd_invalid);
  const agentDir = agentDirectory(env);
  return Object.freeze({
    workspaceRoot: path.join(cwd, '.pi', 'video'),
    cacheRoot: path.join(agentDir, 'video', 'cache'),
    installRoot: path.join(agentDir, 'video', 'models'),
  });
}

module.exports = {
  MESSAGES,
  videoRoots,
};
