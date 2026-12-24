import { link, lstat, mkdir, realpath } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import { resolveSessionFilePath } from '../native-chat/session-file-resolver'
import { AgentSessionPreSpawnError } from '../native-chat/agent-session-wire/structured-agent-session-adapter'
import { codexInheritedRolloutSegments } from './codex-rollout-history-base'

const LIVE_DIRS = ['sessions']
const INHERITED_DIRS = ['sessions', 'archived_sessions']
const ROLLOUT_LAYOUT = /^(?:sessions\/\d{4}\/\d{2}\/\d{2}|archived_sessions)\/rollout-[^/]+\.jsonl$/

/** Link a proved thread, and any it was forked from, between host-owned homes without creating a
 *  second writable history. */
export async function linkCodexChatAccountHistory(
  threadId: string,
  fromHome: string,
  toHome: string
): Promise<void> {
  try {
    if (!(await lstat(fromHome)).isDirectory() || !(await lstat(toHome)).isDirectory()) {
      throw new Error('A Codex account home is not a canonical directory.')
    }
    const [from, to] = await Promise.all([realpath(fromHome), realpath(toHome)])
    if (from === to) {
      return
    }
    const source = await findCanonicalRollout(threadId, from, LIVE_DIRS)
    if (!source) {
      throw new Error('No canonical rollout in the chat’s previous account.')
    }
    const existing = await findCanonicalRollout(threadId, to, LIVE_DIRS)
    if (existing && relative(to, existing) !== relative(from, source)) {
      throw new Error('Another rollout for this thread already occupies the selected home.')
    }
    // Oldest first, so a failure never leaves the thread resumable without what it inherits.
    for (const rollout of [...(await inheritedRolloutsToLink(source, from, to)), source]) {
      await linkRollout(rollout, from, to)
    }
  } catch (cause) {
    throw new AgentSessionPreSpawnError(cause, { reason: 'historyInOtherAccount' })
  }
}

/** The rollouts `source` inherits from that the selected home lacks, oldest first. */
async function inheritedRolloutsToLink(
  source: string,
  from: string,
  to: string
): Promise<string[]> {
  const missing: string[] = []
  await codexInheritedRolloutSegments(source, async (parentId) => {
    const held = await findCanonicalRollout(parentId, from, INHERITED_DIRS)
    const present = await findCanonicalRollout(parentId, to, INHERITED_DIRS)
    if (held && present && !(await isSameRegularFile(held, present))) {
      throw new Error('The selected home holds a different copy of an inherited Codex rollout.')
    }
    if (held && !present) {
      missing.unshift(held)
    }
    return present ?? held
  })
  return missing
}

async function findCanonicalRollout(
  threadId: string,
  home: string,
  dirs: readonly string[]
): Promise<string | null> {
  const found = await resolveSessionFilePath('codex', threadId, {
    codexSessionsDirs: dirs.map((dir) => join(home, dir)),
    strictErrors: true
  })
  if (found && (await realpath(found)) !== found) {
    throw new Error('The Codex rollout is not at a canonical path in its account home.')
  }
  return found
}

async function linkRollout(source: string, from: string, to: string): Promise<void> {
  const path = relative(from, source)
  if (!ROLLOUT_LAYOUT.test(path)) {
    throw new Error('Unexpected Codex rollout layout.')
  }
  let dir = to
  for (const part of dirname(path).split(sep)) {
    dir = join(dir, part)
    await mkdir(dir, { mode: 0o700 }).catch(ignoreExisting)
    if (!(await lstat(dir)).isDirectory()) {
      throw new Error('The destination rollout path is not a canonical directory.')
    }
  }
  const target = join(to, path)
  await link(source, target).catch(ignoreExisting)
  if (!(await isSameRegularFile(source, target))) {
    throw new Error('The selected home holds a different copy of this Codex rollout.')
  }
}

function ignoreExisting(error: unknown): void {
  if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) {
    throw error
  }
}

async function isSameRegularFile(left: string, right: string): Promise<boolean> {
  const [a, b] = await Promise.all([lstat(left), lstat(right)])
  return a.isFile() && b.isFile() && a.ino === b.ino && a.dev === b.dev
}
