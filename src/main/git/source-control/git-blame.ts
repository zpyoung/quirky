import { parseGitBlameIncremental } from '../../../shared/git-blame-incremental-parser'
import type { GitBlameResult } from '../../../shared/git-blame-types'
import { readGitCommandFailureStderr } from '../../../shared/git-command-failure-text'
import { InFlightPromiseDedupe } from '../../../shared/in-flight-promise-dedupe'
import { gitReadOptionsForWorktree, type GitRuntimeOptions } from '../git-runtime-options'
import { isMaxBufferOverflowError } from '../max-buffer-overflow'
import { gitExecFileAsync } from '../runner'
import { readRawGitBlobAtOidPath } from './git-blob-read'

const MAX_ENTRIES = 64
const MAX_CACHE_BYTES = 16 * 1024 * 1024
const MAX_SOURCE_CHARS = 1024 * 1024
const MAX_BLAME_OUTPUT_BYTES = 4 * 1024 * 1024
const UNAVAILABLE: GitBlameResult = { kind: 'unavailable' }
const TOO_LARGE: GitBlameResult = { kind: 'too-large' }
const cache = new Map<string, { result: GitBlameResult; bytes: number }>()
const reads = new InFlightPromiseDedupe<GitBlameResult>(180_000)
let retainedBytes = 0

export async function getGitBlame(
  worktreePath: string,
  filePath: string,
  options: GitRuntimeOptions,
  knownHeadOid?: string
): Promise<GitBlameResult> {
  const readOptions = gitReadOptionsForWorktree(worktreePath, {
    ...options,
    admissionTier: 'background'
  })
  let baseline: string
  let oid: string
  try {
    const { stdout } = await gitExecFileAsync(
      [
        'rev-parse',
        '--is-shallow-repository',
        '--show-prefix',
        '--verify',
        '--quiet',
        'HEAD^{commit}'
      ],
      readOptions
    )
    const [shallow, prefix, head] = stdout.trimEnd().split('\n')
    if (prefix !== '' || !head || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head)) {
      return UNAVAILABLE
    }
    oid = head
    baseline = shallow === 'true' ? `${oid}+shallow` : oid
  } catch {
    return UNAVAILABLE
  }
  if (baseline === knownHeadOid) {
    return { kind: 'unchanged' }
  }

  const key = `${worktreePath}\0${baseline}\0${filePath}`
  const hit = cache.get(key)
  if (hit) {
    cache.delete(key)
    cache.set(key, hit)
    return hit.result
  }
  return reads.run(key, async () => {
    const blob = await readRawGitBlobAtOidPath(worktreePath, oid, filePath, {
      ...options,
      admissionTier: 'background'
    })
    if (blob.failed || blob.isBinary) {
      return UNAVAILABLE
    }
    if (!blob.exists) {
      return { kind: 'untracked' }
    }
    if (blob.content.length > MAX_SOURCE_CHARS) {
      return TOO_LARGE
    }
    const args = [
      '--literal-pathspecs',
      'blame',
      '--encoding=UTF-8',
      '--root',
      '--incremental',
      '--no-textconv',
      oid,
      '--',
      filePath
    ]
    const blameOptions = { ...readOptions, maxBuffer: MAX_BLAME_OUTPUT_BYTES }
    try {
      const { stdout } = await gitExecFileAsync(args, blameOptions).catch((error: unknown) => {
        // A global blame.ignoreRevsFile may point to a file this repository does not have.
        if (!readGitCommandFailureStderr(error)?.includes('could not open object name list')) {
          throw error
        }
        return gitExecFileAsync(args, {
          ...blameOptions,
          env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' }
        })
      })
      const { commits, ranges } = parseGitBlameIncremental(stdout)
      const result: GitBlameResult = {
        kind: 'ready',
        headOid: baseline,
        headText: blob.content,
        commits,
        ranges
      }
      const bytes = 2 * (blob.content.length + stdout.length) + 8 * ranges.length
      if (bytes <= MAX_CACHE_BYTES) {
        retainedBytes -= cache.get(key)?.bytes ?? 0
        cache.set(key, { result, bytes })
        retainedBytes += bytes
        for (const [oldestKey, oldest] of cache) {
          if (cache.size <= MAX_ENTRIES && retainedBytes <= MAX_CACHE_BYTES) {
            break
          }
          cache.delete(oldestKey)
          retainedBytes -= oldest.bytes
        }
      }
      return result
    } catch (error) {
      return isMaxBufferOverflowError(error) ? TOO_LARGE : UNAVAILABLE
    }
  })
}
