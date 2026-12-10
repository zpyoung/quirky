import { link, lstat, mkdir, realpath } from 'node:fs/promises'
import { basename, join, relative, sep } from 'node:path'
import { resolveSessionFilePath } from '../native-chat/session-file-resolver'
import { AgentSessionPreSpawnError } from '../native-chat/agent-session-wire/structured-agent-session-adapter'

/** Link a proved thread between host-owned homes without creating a second writable history. */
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
    const sourceRoot = join(from, 'sessions')
    const source = await resolveSessionFilePath('codex', threadId, {
      codexSessionsDirs: [sourceRoot],
      strictErrors: true
    })
    if (!source || (await realpath(source)) !== source) {
      throw new Error('No canonical rollout in the chat’s previous account.')
    }
    const parts = relative(sourceRoot, source).split(sep)
    if (
      parts.length !== 4 ||
      !/^\d{4}$/.test(parts[0]) ||
      !/^\d{2}$/.test(parts[1]) ||
      !/^\d{2}$/.test(parts[2]) ||
      !/^rollout-.+\.jsonl$/.test(parts[3])
    ) {
      throw new Error('Unexpected Codex rollout layout.')
    }
    const original = await lstat(source)
    if (!original.isFile()) {
      throw new Error('The Codex rollout is not a regular file.')
    }
    let dir = to
    for (const part of ['sessions', ...parts.slice(0, 3)]) {
      dir = join(dir, part)
      await mkdir(dir, { mode: 0o700 }).catch((error: unknown) => {
        if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) {
          throw error
        }
      })
      if (!(await lstat(dir)).isDirectory()) {
        throw new Error('The destination rollout path is not a canonical directory.')
      }
    }
    const target = join(dir, basename(source))
    const existing = await resolveSessionFilePath('codex', threadId, {
      codexSessionsDirs: [join(to, 'sessions')],
      strictErrors: true
    })
    if (existing && existing !== target) {
      throw new Error('Another rollout for this thread already occupies the selected home.')
    }
    await link(source, target).catch((error: unknown) => {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) {
        throw error
      }
    })
    const linked = await lstat(target)
    if (!linked.isFile() || linked.ino !== original.ino || linked.dev !== original.dev) {
      throw new Error('The selected home holds a different copy of this Codex rollout.')
    }
  } catch (cause) {
    throw new AgentSessionPreSpawnError(cause, { reason: 'historyInOtherAccount' })
  }
}
